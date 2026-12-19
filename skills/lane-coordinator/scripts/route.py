#!/usr/bin/env python3
"""Resolve a size:kind:stack ticket or coordinator role."""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import describe, load_json, route_ticket, state_dir


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("ticket", nargs="?")
    target.add_argument("--role")
    parser.add_argument("--issue", type=int)
    parser.add_argument("--attempt", type=int, default=0, help="number of prior failures")
    parser.add_argument("--previous-lane")
    parser.add_argument("--repo")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    if args.attempt < 0:
        parser.error("--attempt cannot be negative")
    sd = state_dir(args.repo)
    routing = load_json(os.path.join(sd, "routing.json"))
    if routing is None:
        parser.error(f"no routing.json in {sd}; run init.sh first")
    if args.role:
        if args.role not in routing["roles"]:
            parser.error(f"unknown role {args.role}")
        result = describe(routing, routing["roles"][args.role])
    else:
        cfg = load_json(os.path.join(sd, "config.json"), {})
        modulo = int(cfg.get("exploration_modulo", 10))
        explore = (args.ticket.split(":")[0] in ("S", "M") and args.issue is not None
                   and modulo > 0 and args.issue % modulo == 0)
        result = route_ticket(routing, args.ticket, explore, args.attempt, args.previous_lane)
    if args.json:
        print(json.dumps(result))
    else:
        if "lanes" not in routing:
            result.pop("provider")
            result.pop("lane")
        print(" ".join(f"{k}={str(v).lower() if isinstance(v, bool) else v}"
                       for k, v in result.items() if v is not None))


if __name__ == "__main__":
    main()
