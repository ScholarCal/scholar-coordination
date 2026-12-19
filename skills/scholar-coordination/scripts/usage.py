#!/usr/bin/env python3
"""Sum token usage and API-equivalent cost from Claude Code agent transcripts (JSONL).

Usage: python3 -I usage.py <transcript.jsonl> [--since ISO] [--until ISO]
Prints one JSON object per model, plus a total. Cost is an estimate at Anthropic
first-party API list prices; a subscription plan bills differently.
"""
import argparse
import datetime
import json
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import load_json, state_dir

# $ per million tokens (cached 2026-11-03 from the claude-api skill).
# cache_write = 1.25x input (5-minute TTL); Haiku cache read assumed 0.1x input.
PRICES = {
    "claude-opus-5-5":   {"in": 4.00, "out": 20.00, "cache_read": 0.20, "cache_write": 5.00},
    "claude-sonnet-5-5": {"in": 2.00, "out": 10.00, "cache_read": 0.10, "cache_write": 2.50},
    "claude-haiku-5-5":  {"in": 0.10, "out": 0.50,  "cache_read": 0.01, "cache_write": 0.125},
}

def percent(value):
    if type(value) not in (int, float) or not 0 <= value <= 100:
        raise ValueError("invalid usage percentage")
    return value


def parse_usage(provider, output):
    """Percentage used in the most constrained window. Unknown means full."""
    try:
        if provider == "claude":
            return percent(json.loads(output)["usedPercent"])
        if provider == "codex":
            data = json.loads(output)
            limits = data.get("rateLimits", data)
            return max(percent(limits[k]["usedPercent"]) for k in ("primary", "secondary"))
        if provider == "gemini":
            match = re.search(r"(?m)^Gemini Models[ \t]+Weekly Limit Remaining[ \t]+(\d+(?:\.\d+)?)%(?=\s|$)", output)
            if match:
                return 100 - percent(float(match[1]))
    except (ValueError, KeyError, AttributeError, TypeError):
        pass
    return 100


def sample(config, lane, provider):
    commands = config.get("usage_commands") or {}
    argv = commands.get(lane, commands.get(provider)) if isinstance(commands, dict) else None
    if not isinstance(argv, list) or not argv or not all(isinstance(a, str) for a in argv):
        return 100
    try:
        result = subprocess.run(argv, capture_output=True, text=True, encoding="utf-8",
                                timeout=30, check=True)
    except (OSError, ValueError, subprocess.SubprocessError):
        return 100
    return parse_usage(provider, result.stdout)


def transcript(path, since=None, until=None):
    per = {}
    seen = set()
    first = last = None
    with open(path) as fh:
        for line in fh:
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if row.get("type") != "assistant":
                continue
            ts = row.get("timestamp")
            if since and ts and ts < since:
                continue
            if until and ts and ts > until:
                continue
            msg = row.get("message") or {}
            mid = msg.get("id") or row.get("requestId")
            if mid in seen:
                continue  # one transcript row per content block repeats the message's usage
            seen.add(mid)
            u = msg.get("usage") or {}
            model = msg.get("model") or row.get("requestedModel") or "unknown"
            p = per.setdefault(model, {"in": 0, "out": 0, "cache_read": 0, "cache_write": 0, "turns": 0})
            p["in"] += u.get("input_tokens", 0) or 0
            p["out"] += u.get("output_tokens", 0) or 0
            p["cache_read"] += u.get("cache_read_input_tokens", 0) or 0
            p["cache_write"] += u.get("cache_creation_input_tokens", 0) or 0
            p["turns"] += 1
            first = first or ts
            last = ts or last
    total = 0.0
    for model, p in per.items():
        price = PRICES.get(model)
        cost = None
        if price:
            cost = sum(p[k] * price[k] for k in ("in", "out", "cache_read", "cache_write")) / 1e6
            total += cost
        p["cost_usd"] = round(cost, 4) if cost is not None else None
    return per, {"total_cost_usd": round(total, 4), "first": first, "last": last}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", nargs="?")
    parser.add_argument("--since")
    parser.add_argument("--until")
    parser.add_argument("--repo")
    parser.add_argument("--lane")
    parser.add_argument("--record", type=json.loads, help="append a JSON ticket/session object")
    parser.add_argument("--quota-before", type=float)
    args = parser.parse_args()
    if not args.lane:
        if not args.path or args.record is not None:
            parser.error("provide a transcript or --lane")
        models, summary = transcript(args.path, args.since, args.until)
        for model, data in models.items():
            print(json.dumps(dict(model=model, **data)))
        print(json.dumps(summary))
        return

    sd = state_dir(args.repo)
    routing = load_json(os.path.join(sd, "routing.json"), {})
    lane = routing.get("lanes", {}).get(args.lane)
    if not lane:
        parser.error("unknown lane")
    provider = lane["provider"]
    quota = None
    if provider != "claude":
        quota = sample(load_json(os.path.join(sd, "config.json"), {}), args.lane, provider)
    row = args.record
    if row is None:
        print(json.dumps(dict(lane=args.lane, provider=provider, usedPercent=quota)))
        return
    if not isinstance(row, dict):
        parser.error("--record needs a JSON object")
    row.setdefault("date", datetime.date.today().isoformat())
    row.setdefault("kind", "ticket")
    before = args.quota_before if args.quota_before is not None else 100
    row.update(provider=provider, lane=args.lane, model=lane["model"],
               quota_before=None if provider == "claude" else percent(before), quota_after=quota)
    if provider == "claude":
        if args.path:
            models, summary = transcript(args.path, args.since, args.until)
            row["cost_usd"] = (summary["total_cost_usd"] if models and
                               all(m["cost_usd"] is not None for m in models.values()) else None)
    else:
        row.pop("cost_usd", None)
        row.pop("total_cost_usd", None)
    with open(os.path.join(sd, "ledger.jsonl"), "a", encoding="utf-8") as ledger:
        ledger.write(json.dumps(row) + "\n")
    print(json.dumps(row))


if __name__ == "__main__":
    main()
