import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { temporary } from "./fixture.ts";
import {
  enqueue,
  main,
  Runner,
  save,
  type State,
} from "../skills/scholar-coordination/scripts/runner.ts";
import {
  load_ledger,
  retry_lane,
  validateRouting,
  type Row,
} from "../skills/scholar-coordination/scripts/common.ts";
import {
  grokLedger,
  grokResult,
} from "../skills/scholar-coordination/scripts/grok.ts";

function fixture(t: test.TestContext) {
  const tmp = temporary(),
    root = tmp.name,
    path = process.env.PATH;
  t.after(() => {
    process.env.PATH = path;
    tmp.cleanup();
  });
  process.env.PATH = root + ":" + path;
  writeFileSync(
    join(root, "ssh"),
    `#!/bin/sh
for command do :; done
exec sh -c "$command"
`,
    { mode: 0o755 },
  );
  const lane: Row = {
    provider: "grok",
    transport: "ssh",
    host: "fake",
    cwd: root,
    command: [join(root, "grok"), "--prompt-file"],
    usage_cap: 60,
    max_in_flight: 1,
  };
  const lanes = { x: lane };
  save(join(root, "routing.json"), { lanes });
  validateRouting(lanes);
  const loop = new Runner(
    root,
    {
      runner: { max_continues: 1 },
      usage_commands: {
        grok: [
          process.execPath,
          "-e",
          "console.log(JSON.stringify({usedPercent: 21}))",
        ],
      },
    },
    lanes,
  );
  const state: State = { jobs: [] };
  enqueue(
    state,
    [
      {
        key: "1",
        lane: "x",
        title: "test",
        branch: "work",
        repo: "project",
        prompt: "don't $(touch unsafe)",
      },
    ],
    lanes,
  );
  const job = state.jobs[0];
  function fake(events: Row[], code = 0) {
    writeFileSync(
      lane.command[0],
      `#!/bin/sh
set -eu
printf '%s\\n' "$@" > args
for brief do :; done
cat "$brief" > received
cat <<'EVENTS'
${events.map((e) => JSON.stringify(e)).join("\n")}
EVENTS
exit ${code}
`,
      { mode: 0o755 },
    );
  }
  async function run() {
    await loop.dispatch(state);
    assert.equal(job.status, "running");
    for (let i = 0; i < 500 && job.status === "running"; i++) {
      await sleep(10);
      await loop.tick(state);
    }
    assert.notEqual(job.status, "running");
  }
  const read = (file: string) => readFileSync(join(root, file), "utf8");
  return { root, lane, loop, state, job, fake, run, read };
}

const end = {
  type: "end",
  stopReason: "end_turn",
  usage: {
    input_tokens: 10,
    cache_read_input_tokens: 4,
    cache_creation_input_tokens: 1,
    output_tokens: 5,
    reasoning_tokens: 2,
    total_tokens: 20,
  },
  total_cost_usd: 0.01,
  total_cost_usd_ticks: 100000000,
  num_turns: 2,
};

test("Grok SSH streams progress, resumes with the final reply and counts terminal spend once", async (t) => {
  const { root, lane, job, fake, run, read } = fixture(t);
  lane.model = "custom";
  fake([
    { type: "text", data: "checking" },
    { type: "tool_call", toolName: "read_file" },
    { type: "tool_call_update", status: "completed" },
    { type: "usage", stopReason: "tool_use", usage: { input_tokens: 99 } },
    { type: "text", data: "CONTINUE " },
    { type: "text", data: "NEEDED: tests" },
    end,
  ]);
  await run();
  assert.equal(job.status, "queued_cont");
  assert.match(read(job.mid + ".log"), /read_file/);
  assert.equal(job.replies[0].reply, "CONTINUE NEEDED: tests");
  const args = read("args").trim().split("\n");
  assert.deepEqual(args.slice(0, -1), [
    "--output-format",
    "streaming-json",
    "--permission-mode",
    "default",
    "--model",
    "custom",
    "--prompt-file",
  ]);
  assert.ok(!existsSync(args.at(-1)!));
  assert.ok(!existsSync(join(root, "unsafe")));
  fake([{ type: "text", data: "finished" }, end]);
  await run();
  assert.ok(read("received").includes(job.prompt));
  assert.match(read("received"), /Previous result:\nCONTINUE NEEDED: tests/);
  assert.equal(job.status, "done");
  assert.equal(job.replies[1].reply, "finished");
  const rows = load_ledger(root);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cost_usd, 0.02);
  assert.equal(rows[0].grok_attempts[0].total_cost_usd_ticks, 100000000);
  assert.deepEqual(rows[0].tokens, {
    input: 30,
    cached_input: 8,
    output: 10,
    reasoning: 4,
    total: 40,
  });
});

test("Grok rate errors retain spend and block only the job", async (t) => {
  const { root, state, job, fake, run } = fixture(t);
  fake([{ ...end, type: "error", message: "rate limit reached" }], 1);
  await run();
  assert.equal(job.status, "blocked");
  assert.equal(job.replies[0].reply, "rate limit reached");
  assert.ok(!state.broken?.x);
  assert.equal(load_ledger(root)[0].cost_usd, 0.01);
});

test("Missing Grok marks the worker broken", async (t) => {
  const { state, job, run } = fixture(t);
  await run();
  assert.equal(job.status, "blocked");
  assert.match(state.broken!.x.error, /Grok executable unavailable/);
});

test("Unknown Grok quota waits and status exposes null capacity", async (t) => {
  const { root, state, loop, job } = fixture(t);
  delete loop.config.usage_commands;
  await loop.dispatch(state);
  assert.equal(job.status, "queued");
  save(loop.path, state);
  const log = t.mock.method(console, "log", () => {});
  await main(["status", "--json"], root);
  const status = JSON.parse(log.mock.calls[0].arguments[0]);
  assert.equal(status.lanes.x.provider, "grok");
  assert.equal(status.limits.x.overall_left, null);
});

test("Grok rejects truncated streams, preserves unknown costs and escalates to Codex", () => {
  assert.equal(
    grokResult('{"type":"text","data":"partial"}', { status: "answered" })
      .status,
    "failed",
  );
  assert.equal(grokLedger([end, { usage: end.usage }]).cost_usd, null);
  assert.equal(
    grokLedger([{ ...end, usage_is_incomplete: true }]).tokens,
    null,
  );
  assert.equal(
    retry_lane(
      { lanes: { x: { provider: "grok" }, y: { provider: "codex" } } },
      "x",
      1,
    ),
    "y",
  );
});

test("Grok device runtime accepts streamed or plain replies", async (t) => {
  const { root, loop, lane, job, run, read } = fixture(t);
  Object.assign(lane, {
    transport: "scholarcal",
    device_id: "worker",
    runtime: "grok",
  });
  const stream = [
    JSON.stringify({ type: "text", data: "CONTINUE NEEDED: test" }),
    JSON.stringify(end),
  ].join("\n");
  loop.transports.scholarcal = {
    send: (worker) => {
      assert.equal(worker.runtime, "grok");
      return ["receipt", "thread"];
    },
    poll: () => ({ status: "answered", reply: job.conts ? "done" : stream }),
  };
  await run();
  assert.equal(read(job.dispatch_id + ".log"), stream);
  assert.equal(job.status, "queued_cont");
  await run();
  assert.equal(job.status, "done");
  assert.equal(load_ledger(root)[0].cost_usd, null);
});
