#!/usr/bin/env node
import { jsonLine, load_ledger } from "./common.ts";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { appendFileSync } from "node:fs";
import { jsonLines, load_json, state_dir, today, type Row } from "./common.ts";
import { options, fail, runCli } from "./args.ts";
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
export type Windows = { five_hour_left?: number; weekly_left?: number };
export function parse_usage(
  provider: string,
  output: string,
  fallback = 100,
  windows: Windows = {},
) {
  try {
    if (provider === "claude" || provider === "grok")
      return percent(JSON.parse(output).usedPercent);
    if (provider === "codex") {
      const data = JSON.parse(output),
        limits = data.rateLimits ?? data;
      const primary = percent(limits.primary.usedPercent),
        secondary = percent(limits.secondary.usedPercent);
      windows.five_hour_left = 100 - primary;
      windows.weekly_left = 100 - secondary;
      return Math.max(primary, secondary);
    }
    if (provider === "gemini") {
      const m =
        /^Gemini Models[ \t]+Weekly Limit Remaining[ \t]+(\d+(?:\.\d+)?)%(?=\s|$)/m.exec(
          output,
        );
      if (m) {
        windows.weekly_left = percent(Number(m[1]));
        // Only the weekly limit participates in the existing Gemini gate.
        const short =
          /^Gemini Models[ \t]+5[ -]?(?:h|hours?) Limit Remaining[ \t]+(\d+(?:\.\d+)?)%(?=\s|$)/im.exec(
            output,
          );
        if (short && Number(short[1]) <= 100)
          windows.five_hour_left = Number(short[1]);
        return 100 - windows.weekly_left;
      }
    }
  } catch {
    /* Dispatch fails closed. Accounting can request a missing sample. */
  }
  return fallback;
}
export function sample(
  config: Row,
  lane: string,
  provider: string,
  fallback = 100,
  windows?: Windows,
) {
  const cmds = config.usage_commands ?? {};
  const argv = Object.hasOwn(cmds, lane) ? cmds[lane] : cmds[provider];
  if (
    !Array.isArray(argv) ||
    !argv.length ||
    !argv.every((x) => typeof x === "string")
  )
    return fallback;
  try {
    const p = spawnSync(argv[0], argv.slice(1), {
      encoding: "utf8",
      timeout: 30000,
    });
    return p.status === 0
      ? parse_usage(provider, p.stdout, fallback, windows)
      : fallback;
  } catch {
    return fallback;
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
    const amount = cost(model, p);
    p.cost_usd = null;
    if (amount !== null) {
      total += amount;
      p.cost_usd = Number(amount.toFixed(4));
    }
  }
  return {
    per,
    summary: { total_cost_usd: Number(total.toFixed(4)), first, last },
  };
}
function cost(model: string, p: Row) {
  if (!Object.hasOwn(prices, model)) return null;
  return (
    ["in", "out", "cache_read", "cache_write"].reduce(
      (sum, k, i) => sum + p[k] * prices[model][i],
      0,
    ) / 1e6
  );
}
function epoch(value: string) {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw Error("invalid date " + value);
  return ms / 1000;
}
export function hermes(
  path: string,
  since?: string,
  until?: string,
  session?: string,
) {
  const sqlite = process.getBuiltinModule("node:sqlite") as
    typeof import("node:sqlite") | undefined;
  if (!sqlite?.DatabaseSync)
    throw Error(
      "Hermes requires node:sqlite on Node >=22.18 with SQLite enabled",
    );
  const db = new sqlite.DatabaseSync(path, { readOnly: true });
  try {
    const per = new Map<string, Row>();
    const rows = db
      .prepare(
        `SELECT u.model, sum(u.api_call_count) calls, sum(u.input_tokens) inputs,
 sum(u.output_tokens) outputs, sum(u.cache_read_tokens) reads,sum(u.cache_write_tokens) writes,
 sum(u.reasoning_tokens) reasoning
 FROM session_model_usage u JOIN sessions s ON s.id=u.session_id
 WHERE s.started_at>=? AND s.started_at<? AND (? IS NULL OR s.id=?)
 GROUP BY u.model ORDER BY u.model`,
      )
      .all(
        since ? epoch(since) : -1e15,
        until ? epoch(until) : 1e15,
        session ?? null,
        session ?? null,
      );
    for (const row of rows) {
      const model = String(row.model).replace(/\[[^\]]*\]$/, "");
      const p = per.get(model) ?? {
        in: 0,
        out: 0,
        cache_read: 0,
        cache_write: 0,
        turns: 0,
        reasoning: 0,
      };
      for (const [key, col] of Object.entries({
        in: "inputs",
        out: "outputs",
        cache_read: "reads",
        cache_write: "writes",
        turns: "calls",
        reasoning: "reasoning",
      }))
        p[key] += Number(row[col]);
      per.set(model, p);
    }
    let total = 0,
      known = true;
    for (const [model, p] of per) {
      p.cost_usd = cost(model, p);
      if (p.cost_usd === null) known = false;
      else total += p.cost_usd;
    }
    return { per, summary: { total_cost_usd: known ? total : null } };
  } finally {
    db.close();
  }
}
export function report(sd: string, day: string, path?: string) {
  const start = new Date(day + "T00:00:00"),
    end = new Date(start);
  if (
    !/^\d{4}-\d\d-\d\d$/.test(day) ||
    start.toLocaleDateString("sv-SE") !== day
  )
    throw Error("provide --day YYYY-MM-DD");
  end.setDate(end.getDate() + 1);
  const db =
    path ?? load_json(join(sd, "config.json"), {}).coordinator?.hermes_db;
  const data = db ? hermes(db, start.toISOString(), end.toISOString()) : null;
  const coordinator = data
    ? { models: Object.fromEntries(data.per), ...data.summary }
    : null;
  const lanes = new Map<string, Row>();
  let total = 0,
    recorded = 0;
  const routing = load_json(join(sd, "routing.json"), {});
  const configured = routing.lanes?.[routing.roles?.coordinator]?.model;
  const model: string | null =
    data?.per.size === 1
      ? [...data.per.keys()][0]
      : (configured?.replace(/\[[^\]]*\]$/, "") ?? null);
  for (const row of load_ledger(sd)) {
    if (
      row.kind !== "session" ||
      !row.lane ||
      row.finished == null ||
      row.finished * 1000 < start.getTime() ||
      row.finished * 1000 >= end.getTime()
    )
      continue;
    const lane = lanes.get(row.lane) ?? {
      jobs: 0,
      quota_used: null,
      quota_jobs: 0,
      tokens: null,
      token_jobs: 0,
    };
    lane.jobs++;
    if (
      typeof row.quota_after === "number" &&
      typeof row.quota_before === "number"
    ) {
      lane.quota_used =
        (lane.quota_used ?? 0) + row.quota_after - row.quota_before;
      lane.quota_jobs++;
    }
    if (row.tokens) {
      lane.token_jobs++;
      const t = row.tokens;
      lane.tokens ??= {
        input: 0,
        cached_input: 0,
        output: 0,
        reasoning: 0,
        total: 0,
      };
      for (const k of Object.keys(lane.tokens)) lane.tokens[k] += t[k];
      recorded += t.total;
      if (model)
        total +=
          cost(model, {
            in: t.input - t.cached_input,
            out: t.output,
            cache_read: t.cached_input,
            cache_write: 0,
          }) ?? 0;
    }
    lanes.set(row.lane, lane);
  }
  const covered = [...lanes.values()].some((l) => l.token_jobs);
  return {
    day,
    coordinator,
    lanes: Object.fromEntries(lanes),
    offloaded_estimate: {
      model,
      tokens: covered ? recorded : null,
      cost_usd: covered && model && Object.hasOwn(prices, model) ? total : null,
    },
  };
}

function main() {
  const { values: a, positionals } = options(
    "[path | report --day YYYY-MM-DD | --hermes DB] [options]",
    [
      "hermes",
      "day",
      "session",
      "since",
      "until",
      "repo",
      "lane",
      "record",
      "quota-before",
    ],
    ["json"],
  );
  if (positionals.length > 1) fail("unexpected argument: " + positionals[1]);
  const [path] = positionals;
  if (path === "report") {
    const r = report(state_dir(a.repo), a.day, a.hermes);
    if (a.json) console.log(jsonLine(r));
    else {
      console.log("Local day", r.day);
      console.log("Coordinator", r.coordinator ?? "unavailable");
      for (const [name, lane] of Object.entries(r.lanes))
        console.log(name, lane);
      console.log("Offloaded (estimate)", r.offloaded_estimate);
    }
    return;
  }
  if (a.hermes) {
    const { per, summary } = hermes(a.hermes, a.since, a.until, a.session);
    if (a.json)
      console.log(jsonLine({ models: Object.fromEntries(per), ...summary }));
    else {
      for (const [model, p] of per) console.log(jsonLine({ model, ...p }));
      console.log(jsonLine(summary));
    }
    return;
  }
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
    : sample(
        load_json(join(sd, "config.json"), {}),
        a.lane,
        provider,
        provider === "grok" ? NaN : 100,
      );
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
if (import.meta.main) runCli(main);
