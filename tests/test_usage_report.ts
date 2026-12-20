import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { temporary } from "./fixture.ts";
import {
  hermes,
  report,
} from "../skills/scholar-coordination/scripts/usage.ts";
test("Hermes aggregates context variants, filters sessions and prices local-day offload", (t) => {
  const tmp = temporary(),
    root = tmp.name,
    path = join(root, "state.db");
  t.after(tmp.cleanup);
  const db = new DatabaseSync(path),
    day = "2026-12-19",
    start = new Date(day + "T00:00:00").getTime() / 1000;
  db.exec(`CREATE TABLE sessions(id TEXT,started_at REAL);
 CREATE TABLE session_model_usage(session_id TEXT,model TEXT,api_call_count INTEGER,input_tokens INTEGER,output_tokens INTEGER,cache_read_tokens INTEGER,cache_write_tokens INTEGER,reasoning_tokens INTEGER);
 INSERT INTO sessions VALUES ('a',${start}),('b',${start + 1}),('c',${start + 86400});
 INSERT INTO session_model_usage VALUES ('a','claude-opus-5-5[1m]',2,1000000,1000000,1000000,1000000,4),
 ('b','claude-opus-5-5',1,1000000,0,0,0,0),('c','other',1,1,0,0,0,0);`);
  db.close();
  const h = hermes(path, new Date(start * 1000).toISOString(), undefined, "a");
  assert.equal(h.summary.total_cost_usd, 29.2);
  assert.equal(h.per.get("claude-opus-5-5")!.turns, 2);
  writeFileSync(
    join(root, "config.json"),
    JSON.stringify({ coordinator: { hermes_db: path } }),
  );
  const row = {
    kind: "session",
    lane: "a",
    finished: start,
    quota_before: 1,
    quota_after: 4,
    tokens: {
      input: 1000000,
      cached_input: 500000,
      output: 100000,
      reasoning: 10,
      total: 1100000,
    },
  };
  writeFileSync(
    join(root, "ledger.jsonl"),
    [
      row,
      { ...row, tokens: null },
      { ...row, kind: "ticket" },
      { ...row, finished: start - 1 },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n"),
  );
  const r = report(root, day);
  assert.equal(r.coordinator?.total_cost_usd, 33.2);
  assert.equal(r.lanes.a.jobs, 2);
  assert.equal(r.lanes.a.quota_used, 6);
  assert.equal(r.lanes.a.token_jobs, 1);
  assert.deepEqual(r.offloaded_estimate, {
    model: "claude-opus-5-5",
    tokens: 1100000,
    cost_usd: 4.1,
  });
  const output = execFileSync(
    process.execPath,
    [
      "skills/scholar-coordination/scripts/usage.ts",
      "report",
      "--day",
      day,
      "--hermes",
      path,
      "--json",
    ],
    { encoding: "utf8", env: { ...process.env, HOME: root } },
  );
  assert.equal(JSON.parse(output).coordinator.total_cost_usd, 33.2);
});
