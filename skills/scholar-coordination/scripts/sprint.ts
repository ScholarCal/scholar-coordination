#!/usr/bin/env node
import { jsonLine } from "./common.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  state_dir,
  load_json,
  load_ledger,
  resolve,
  shift,
  retry_lane,
  provider_lanes,
  today,
  type Row,
} from "./common.ts";
import { options, runCli } from "./args.ts";
import { round, iso } from "./utils.ts";
const escalated = (r: Row) => r.attempt > 0 || r.escalations > 0;
function stats(rows: Row[]) {
  const n = rows.length,
    costs = rows.map((r) => r.cost_usd).filter((x) => typeof x === "number");
  return {
    n,
    first_pass: n
      ? round(rows.filter((r) => r.first_pass && !escalated(r)).length / n, 2)
      : 0,
    reverts: rows.filter((r) => r.reverted_7d === true).length,
    unchecked_reverts: rows.filter((r) => r.reverted_7d == null).length,
    cost_per: costs.length
      ? round(costs.reduce((a, b) => a + b, 0) / costs.length, 2)
      : null,
  };
}
function adjacent(r: Row, type: string, label: string, step: number) {
  if (!r.lanes) return shift(label, step);
  if (step > 0) return retry_lane(r, label, 1);
  const provider = r.lanes[label].provider,
    lower =
      provider === "claude" ? "codex" : provider === "codex" ? "gemini" : "";
  return (
    provider_lanes(r, lower).find(
      (candidate) =>
        resolve({ ...r, overrides: { [type]: candidate } }, type) === candidate,
    ) ?? label
  );
}
const print = (row: Row) => console.log(jsonLine(row));
if (import.meta.main)
  runCli(() => {
    const { values: a } = options(
      "[--repo PATH] [--today YYYY-MM-DD] [--apply]",
      ["repo", "today"],
      ["apply"],
    );
    const sd = state_dir(a.repo),
      path = join(sd, "routing.json"),
      r = load_json(path);
    if (!r) throw Error("no routing.json in " + sd);
    const cfg = load_json(join(sd, "config.json"), {}),
      date = a.today || today();
    const ago = (days: number) => iso(Date.parse(date) - days * 86400000);
    const since = ago(cfg.window_days ?? 28);
    const tickets = load_ledger(sd).filter(
      (t) => t.kind === "ticket" && t.date >= since,
    );
    const field = r.lanes ? "lane" : "model",
      moves: string[][] = [];
    for (const type of [
      ...new Set(tickets.map((t) => t.type).filter(Boolean)),
    ].sort()) {
      const current = resolve(r, type),
        cheaper = adjacent(r, type, current, -1);
      const on = (label: string) =>
        tickets.filter((t) => t.type === type && t[field] === label);
      const rows = on(current),
        sc = stats(rows),
        sk = stats(cheaper === current ? [] : on(cheaper));
      const line: Row = {
        type,
        current,
        on_current: sc,
        on_cheaper: sk.n ? sk : null,
      };
      if (
        sk.n >= 5 &&
        sk.first_pass >= 0.8 &&
        !sk.reverts &&
        (sk.cost_per == null ||
          sc.cost_per == null ||
          sk.cost_per < sc.cost_per)
      ) {
        line.suggest = "DOWN -> " + cheaper;
        if (sk.unchecked_reverts)
          line.warn =
            sk.unchecked_reverts +
            " cheaper-tier tickets have reverted_7d unset";
        moves.push([type, cheaper]);
      } else if (sc.n >= 5) {
        const esc = rows.slice(-5).filter(escalated).length;
        if (esc >= 2 || sc.first_pass < 0.5) {
          const up = adjacent(r, type, current, 1);
          if (up !== current) {
            line.suggest =
              "UP -> " +
              up +
              " (escalated " +
              esc +
              "/5, first_pass " +
              (Number.isInteger(sc.first_pass)
                ? sc.first_pass.toFixed(1)
                : sc.first_pass) +
              ")";
            moves.push([type, up]);
          }
        }
      }
      print(line);
    }
    const groups = new Map<string, Row[]>();
    for (const t of tickets)
      if (typeof t.actual_minutes === "number" && t.est_size) {
        if (!groups.has(t.est_size)) groups.set(t.est_size, []);
        groups.get(t.est_size)!.push(t);
      }
    for (const size of [...groups.keys()].sort()) {
      const rows = groups.get(size)!,
        mins = rows.map((t) => t.actual_minutes).sort((a, b) => a - b);
      const median =
        (mins[Math.floor((mins.length - 1) / 2)] +
          mins[Math.floor(mins.length / 2)]) /
        2;
      for (const t of rows)
        if (
          median &&
          (t.actual_minutes < median * 0.5 || t.actual_minutes > median * 2)
        )
          print({
            estimate_miss: t.ticket ?? null,
            size,
            minutes: t.actual_minutes,
            median,
          });
    }
    const unchecked = tickets
      .filter((t) => t.reverted_7d == null && t.date <= ago(7))
      .map((t) => t.ticket ?? null);
    if (unchecked.length) print({ set_reverted_7d_for: unchecked });
    if (a.apply && moves.length) {
      for (const [type, label] of moves) (r.overrides ??= {})[type] = label;
      r.updated = date;
      writeFileSync(path, JSON.stringify(r, null, 2) + "\n");
      print({ applied: moves });
    }
  });
