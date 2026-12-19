#!/usr/bin/env node
import { jsonLine } from "./common.ts";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { appendFileSync } from "node:fs";
import { jsonLines, load_json, state_dir, today, type Row } from "./common.ts";
import { options, fail } from "./args.ts";
const prices: Record<string, number[]> = {
  "claude-opus-5-5": [4, 20, 0.2, 5],
  "claude-sonnet-5-5": [2, 10, 0.1, 2.5],
  "claude-haiku-5-5": [0.1, 0.5, 0.01, 0.125],
};
export function percent(value: unknown) {
  if (typeof value !== "number" || !(value >= 0 && value <= 100))
    throw Error("invalid usage percentage");
  return value;
}
export function parse_usage(provider: string, output: string) {
  try {
    if (provider === "claude") return percent(JSON.parse(output).usedPercent);
    if (provider === "codex") {
      const data = JSON.parse(output),
        limits = data.rateLimits ?? data;
      return Math.max(
        percent(limits.primary.usedPercent),
        percent(limits.secondary.usedPercent),
      );
    }
    if (provider === "gemini") {
      const m =
        /^Gemini Models[ \t]+Weekly Limit Remaining[ \t]+(\d+(?:\.\d+)?)%(?=\s|$)/m.exec(
          output,
        );
      if (m) return 100 - percent(Number(m[1]));
    }
  } catch {
    /* Treat unreadable quota reports as full. */
  }
  return 100;
}
export function sample(config: Row, lane: string, provider: string) {
  const cmds = config.usage_commands ?? {};
  const argv = Object.hasOwn(cmds, lane) ? cmds[lane] : cmds[provider];
  if (
    !Array.isArray(argv) ||
    !argv.length ||
    !argv.every((x) => typeof x === "string")
  )
    return 100;
  try {
    const p = spawnSync(argv[0], argv.slice(1), {
      encoding: "utf8",
      timeout: 30000,
    });
    return p.status === 0 ? parse_usage(provider, p.stdout) : 100;
  } catch {
    return 100;
  }
}
export function transcript(path: string, since?: string, until?: string) {
  const per = new Map<string, Row>(),
    seen = new Set<string>();
  let first = null,
    last = null,
    total = 0;
  for (const row of jsonLines(path)) {
    const ts = row.timestamp;
    if (
      row.type !== "assistant" ||
      (ts && ((since && ts < since) || (until && ts > until)))
    )
      continue;
    const msg = row.message ?? {},
      id = msg.id || row.requestId;
    if (seen.has(id)) continue;
    seen.add(id);
    const model = msg.model || row.requestedModel || "unknown",
      u = msg.usage ?? {};
    const p = per.get(model) ?? {
      in: 0,
      out: 0,
      cache_read: 0,
      cache_write: 0,
      turns: 0,
    };
    p.in += u.input_tokens || 0;
    p.out += u.output_tokens || 0;
    p.cache_read += u.cache_read_input_tokens || 0;
    p.cache_write += u.cache_creation_input_tokens || 0;
    p.turns++;
    per.set(model, p);
    first = first || ts || null;
    last = ts || last;
  }
  for (const [model, p] of per) {
    const price = Object.hasOwn(prices, model) ? prices[model] : null;
    p.cost_usd = null;
    if (price) {
      const cost =
        ["in", "out", "cache_read", "cache_write"].reduce(
          (sum, k, i) => sum + p[k] * price[i],
          0,
        ) / 1e6;
      total += cost;
      p.cost_usd = Number(cost.toFixed(4));
    }
  }
  return {
    per,
    summary: { total_cost_usd: Number(total.toFixed(4)), first, last },
  };
}
function main() {
  const { values: a, positionals } = options("[path] [options]", [
    "since",
    "until",
    "repo",
    "lane",
    "record",
    "quota-before",
  ]);
  if (positionals.length > 1) fail("unexpected argument: " + positionals[1]);
  const [path] = positionals;
  if (!a.lane) {
    if (!path || a.record !== undefined) fail("provide a transcript or --lane");
    const { per, summary } = transcript(path, a.since, a.until);
    for (const [model, p] of per) console.log(jsonLine({ model, ...p }));
    console.log(jsonLine(summary));
    return;
  }
  const sd = state_dir(a.repo),
    lane = load_json(join(sd, "routing.json"), {}).lanes?.[a.lane];
  if (!lane?.provider) fail("unknown lane");
  const { provider, model } = lane,
    claude = provider === "claude";
  const quota = claude
    ? null
    : sample(load_json(join(sd, "config.json"), {}), a.lane, provider);
  if (a.record === undefined) {
    console.log(jsonLine({ lane: a.lane, provider, usedPercent: quota }));
    return;
  }
  let row: Row;
  try {
    row = JSON.parse(a.record);
  } catch {
    fail("--record needs a JSON object");
  }
  if (!row || typeof row !== "object" || Array.isArray(row))
    fail("--record needs a JSON object");
  if (!Object.hasOwn(row, "date")) row.date = today();
  if (!Object.hasOwn(row, "kind")) row.kind = "ticket";
  Object.assign(row, {
    provider,
    lane: a.lane,
    model,
    quota_before: claude ? null : percent(Number(a["quota-before"] ?? 100)),
    quota_after: quota,
  });
  if (!claude) {
    delete row.cost_usd;
    delete row.total_cost_usd;
  } else if (path) {
    const { per, summary } = transcript(path, a.since, a.until);
    row.cost_usd =
      per.size && [...per.values()].every((m) => m.cost_usd !== null)
        ? summary.total_cost_usd
        : null;
  }
  appendFileSync(join(sd, "ledger.jsonl"), jsonLine(row) + "\n");
  console.log(jsonLine(row));
}
if (import.meta.main) main();
