import { spawnSync } from "node:child_process";
import type { Row } from "./common.ts";

// Self-contained so the identical scanner can run on the log host over stdin.
function scan(home: string, start: number, end: number, ids: string[]) {
  const fs = process.getBuiltinModule("fs") as typeof import("node:fs");
  const path = process.getBuiltinModule("path") as typeof import("node:path");
  const markers = new Set(ids.map((id) => "Job-ID: " + id));
  const totals = {
    input: 0,
    cached_input: 0,
    output: 0,
    reasoning: 0,
    total: 0,
  };
  const missing = new Set(markers);
  // Logs can be partitioned by UTC or by the worker's local day.
  const days = new Set<string>();
  function addDays(first: number, last: number) {
    for (let day = first; day <= last; day += 86400000)
      days.add(new Date(day).toISOString().slice(0, 10));
  }
  const first = new Date(start * 1000);
  const last = new Date(end * 1000);
  const localDay = (d: Date) =>
    Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  addDays(localDay(first), localDay(last));
  addDays(first.setUTCHours(0, 0, 0, 0), last.getTime());
  for (const day of days) {
    const dir = path.join(home, "sessions", ...day.split("-"));
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith(".jsonl")) continue;
      const lines = fs
        .readFileSync(path.join(dir, name), "utf8")
        .split(/\r?\n/);
      if (!lines.some((line) => line.includes("Job-ID:"))) continue;
      let match = false,
        last;
      for (const line of lines) {
        if (!line.trim()) continue;
        const row = JSON.parse(line),
          p = row.payload ?? row;
        if (line.includes("Job-ID:")) {
          const content = p.message ?? p.content ?? p.text;
          const parts = Array.isArray(content) ? content : [content];
          for (const part of parts) {
            for (const text of String(part?.text ?? part).split(/\r?\n/)) {
              if (!markers.has(text)) continue;
              missing.delete(text);
              match = true;
            }
          }
        }
        if (p.type === "token_count" && p.info?.total_token_usage)
          last = p.info.total_token_usage;
      }
      if (!match) continue;
      if (!last) return null;

      for (const k of Object.keys(totals) as (keyof typeof totals)[]) {
        const n =
          last[k === "reasoning" ? "reasoning_output_tokens" : k + "_tokens"] ??
          (k === "reasoning" || k === "cached_input" ? 0 : null);
        if (!Number.isSafeInteger(n) || n < 0) return null;
        totals[k] += n;
      }
    }
  }
  return missing.size === 0 && markers.size ? totals : null;
}
export function workerTokens(
  logs: Row | undefined,
  job: Row,
  run: (
    host: string,
    input: string,
  ) => { status: number | null; stdout: string } = (host, input) =>
    spawnSync(
      "ssh",
      ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "--", host, "node -"],
      { input, encoding: "utf8", timeout: 30000, maxBuffer: 4096 },
    ),
) {
  if (!logs?.codex_home || !job.started || !job.finished) return null;
  try {
    const args: [string, number, number, string[]] = [
      logs.codex_home,
      job.started,
      job.finished,
      job.attempts ?? [job.dispatch_id],
    ];
    if (!logs.host) return scan(...args);
    const result = run(
      logs.host,
      "console.log(JSON.stringify((" +
        scan.toString() +
        ")(..." +
        JSON.stringify(args) +
        ")));",
    );
    if (result.status !== 0) return null;
    const totals = JSON.parse(result.stdout);
    const keys = ["input", "cached_input", "output", "reasoning", "total"];
    return totals &&
      keys.every((k) => Number.isSafeInteger(totals[k]) && totals[k] >= 0)
      ? Object.fromEntries(keys.map((k) => [k, totals[k]]))
      : null;
  } catch {
    return null;
  }
}
