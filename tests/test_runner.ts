import { sample } from "../skills/scholar-coordination/scripts/usage.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { temporary } from "./fixture.ts";
import {
  load_json,
  type Row,
} from "../skills/scholar-coordination/scripts/common.ts";
import {
  Runner,
  SSH,
  ScholarCal,
  RESUME,
  save,
  enqueue,
  main,
  supervise,
  type State,
} from "../skills/scholar-coordination/scripts/runner.ts";
function fixture(t: test.TestContext) {
  const tmp = temporary(),
    root = tmp.name;
  t.after(tmp.cleanup);
  const lane: Row = {
      provider: "codex",
      max_in_flight: 1,
      usage_cap: 60,
      transport: "ssh",
      command: ["codex", "exec"],
      host: "example",
      model: "codex",
    },
    lanes = { a: lane };
  const loop = new Runner(root, { runner: { max_continues: 1 } }, lanes);
  const prompts: string[] = [],
    events: Row[] = [];
  let message: Row = { status: "answered" };
  loop.transports.ssh = {
    send: (_l, _j, p) => {
      prompts.push(p);
      return ["receipt", "thread"];
    },
    poll: () => message,
  };
  loop.calendar = (j) => {
    events.push(j);
  };
  loop.sample = () => 10;
  const row = {
    key: "#1",
    lane: "a",
    title: "issue",
    repo: "project",
    branch: "work/1",
    provider: "codex",
    prompt: "brief",
  };
  const state: State = { jobs: [] };
  enqueue(state, [row], lanes);
  async function answer(reply = "", status = "answered") {
    message = { reply, status };
    await loop.tick(state);
  }
  return {
    root,
    lane,
    lanes,
    loop,
    prompts,
    events,
    row,
    state,
    job: state.jobs[0],
    answer,
    dispatch: () => loop.dispatch(state),
  };
}
test("fail closed and max flight", async (t) => {
  const { state, lanes, lane, loop, row, dispatch, prompts } = fixture(t);
  enqueue(state, [row, { ...row, key: "#2" }], lanes);
  assert.equal(state.jobs.length, 2);
  const samples = [NaN, Error(), 100, 60, 59, 15];
  loop.sample = () => {
    const x = samples.shift()!;
    if (x instanceof Error) throw x;
    return x;
  };
  for (let i = 0; i < 4; i++) {
    await dispatch();
    assert.equal(prompts.length, 0);
  }
  await dispatch();
  await dispatch();
  assert.equal(prompts.length, 1);
  lane.max_in_flight = 2;
  await dispatch();
  assert.equal(prompts.length, 2);
  assert.equal(samples.length, 0);
});
test("continue first and bound", async (t) => {
  const { loop, job, dispatch, answer, prompts, events } = fixture(t);
  await dispatch();
  await answer("CONTINUE NEEDED: finish");
  loop.sample = () => 100;
  await dispatch();
  assert.equal(job.status, "queued_cont");
  assert.equal(job.conts, 0);
  loop.sample = () => 20;
  await dispatch();
  assert.equal(job.conts, 1);
  assert.equal(events.length, 2);
  assert.ok(prompts.at(-1)!.includes(RESUME));
  await answer("CONTINUE NEEDED");
  assert.equal(job.status, "failed");
});
test("limit takes priority", async (t) => {
  const { dispatch, answer, job } = fixture(t);
  await dispatch();
  await answer("Rate limit CONTINUE NEEDED", "failed");
  assert.equal(job.status, "blocked");
});
test("expired and hook", async (t) => {
  const { loop, lane, dispatch, answer, job } = fixture(t);
  lane.post_push = ["forward"];
  await dispatch();
  await answer("", "expired");
  await dispatch();
  const calls: string[][] = [];
  loop.hook = (args) => {
    calls.push(args);
  };
  await answer("PUSHED-TO-RELAY");
  await answer();
  assert.deepEqual(calls, [["forward", "project", "work/1"]]);
  assert.equal(job.status, "done");
});
test("stop restart and exit", async (t) => {
  const { loop, state, root, prompts } = fixture(t);
  save(loop.path, state);
  const stop = join(root, "STOP");
  writeFileSync(stop, "");
  await loop.run();
  assert.equal(prompts.length, 0);
  unlinkSync(stop);
  const sleeps: number[] = [];
  loop.sleep = async (n) => {
    sleeps.push(n);
  };
  await loop.run();
  assert.deepEqual(sleeps, [60]);
  assert.equal(load_json(loop.path).jobs[0].status, "done");
});
test("interrupted send", async (t) => {
  const { job, loop, state } = fixture(t);
  job.status = "dispatching";
  await loop.tick(state);
  assert.equal(job.status, "blocked");
});
test("cli enqueue", async (t) => {
  const { root, loop, lanes, row, state } = fixture(t);
  save(join(root, "routing.json"), { lanes });
  const path = join(root, "jobs.json");
  save(path, [{ ...row, status: "running", mid: "ignore" }]);
  await main(["enqueue", "--from-jobs", path], root);
  assert.deepEqual(load_json(loop.path), state);
});
test("ssh quoting and durable reply", (t) => {
  const { root, job } = fixture(t);
  let command = "";
  const ssh = new SSH(root, (_r, _id, _host, cmd) => {
    command = cmd;
  });
  const prompt = "a 'quoted' $(false)\nsecond line";
  job.dispatch_id = "attempt";
  [job.mid] = ssh.send(
    { command: ["codex", "exec"], host: "alias" },
    job,
    prompt,
  );
  assert.equal(
    execFileSync("sh", ["-c", "set -- " + command + '; printf "%s\\n" "$@"'], {
      encoding: "utf8",
    }),
    "codex\nexec\n" + prompt + "\n",
  );
  assert.equal(ssh.poll(job).status, "running");
  writeFileSync(join(root, "attempt.log"), "finished");
  supervise(root, job.mid, "alias", command, () => 0);
  assert.equal(new SSH(root).poll(job).reply, "finished");
});
test("device session thread and calendar", async (t) => {
  const { job } = fixture(t);
  const calls: Row[] = [];
  const client = new ScholarCal(
    {
      mcp_url: "mcp",
      events_url: "events",
      api_key_env: "KEY",
      timezone: "UTC",
      calendar_id: "",
      minutes: 30,
    },
    async (
      url,
      body,
      key,
      headers,
    ): Promise<[Record<string, string>, string]> => {
      calls.push({ url, body, key, headers });
      if (url === "events" || !body.id) return [{}, ""];
      const result =
        body.method !== "tools/call"
          ? {}
          : body.params.name === "send_device_message"
            ? {
                structuredContent: {
                  message: { id: "receipt", thread_id: "thread" },
                },
              }
            : { content: [{ text: '{"status":"answered"}' }] };
      return [
        { "Mcp-Session-Id": "session" },
        "data: " + JSON.stringify({ id: body.id, result }),
      ];
    },
  );
  Object.assign(job, { dispatch_id: "attempt", thread: "thread" });
  [job.mid] = await client.send(
    { device_id: "device", runtime: "codex" },
    job,
    "resume",
  );
  assert.equal((await client.poll(job)).status, "answered");
  await client.event(job);
  assert.equal(calls[2].body.params.arguments.thread_id, "thread");
  assert.equal(calls[3].headers["Mcp-Session-Id"], "session");
  assert.equal(calls[4].body.idempotency_key, "attempt");
  assert.equal(calls[4].key, "KEY");
});
test("one calendar event per job across resumes", async () => {
  const calls: Row[] = [];
  const client = new ScholarCal(
    { events_url: "events", api_key_env: "KEY", timezone: "UTC", calendar_id: "cal", minutes: 30 },
    async (url, body, key, _headers, method = "POST") => {
      calls.push({ url, body, key, method });
      if (method === "POST") return [{}, JSON.stringify({ success: true, data: { id: "ev1" } })];
      return [{}, "{}"];
    },
  );
  const job: Row = { key: "#1", repo: "r", lane: "codex-2", title: "Build", conts: 0, dispatch_id: "d1" };
  await client.event(job);
  for (const [n, id] of [[1, "d2"], [2, "d3"], [3, "d4"]] as const) {
    Object.assign(job, { conts: n, dispatch_id: id });
    await client.event(job);
  }
  assert.equal(calls.filter((c) => c.method === "POST").length, 1);
  assert.equal(calls[0].body.idempotency_key, "d1");
  assert.equal(job.calendar_event_id, "ev1");
  const patches = calls.filter((c) => c.method === "PATCH");
  assert.equal(patches.length, 3);
  assert.ok(patches.every((c) => c.url === "events/ev1"));
  assert.equal(patches[2].body.title, "codex-2: Build (resumed 3)");
  Object.assign(job, {
    status: "done",
    replies: [{ reply: "#7 ready https://github.com/o/r/pull/7 and https://github.com/o/r/pull/7" }],
  });
  await client.eventDone(job);
  const last = calls.at(-1)!;
  assert.equal(last.method, "PATCH");
  assert.equal(last.body.title, "[done] codex-2: Build (resumed 3)");
  assert.equal(last.body.description, "Status: done\nhttps://github.com/o/r/pull/7");
});
test("unparseable create response retries with the same key", async () => {
  const calls: Row[] = [];
  const client = new ScholarCal(
    { events_url: "events", minutes: 30 },
    async (url, body, _key, _headers, method = "POST") => {
      calls.push({ url, body, method });
      return [{}, "not json"];
    },
  );
  const job: Row = { key: "#2", repo: "r", lane: "a", title: "t", conts: 0, dispatch_id: "first" };
  await client.event(job);
  Object.assign(job, { conts: 1, dispatch_id: "second" });
  await client.event(job);
  assert.deepEqual(calls.map((c) => [c.method, c.body.idempotency_key]), [["POST", "first"], ["POST", "first"]]);
  await client.eventDone(job);
  assert.equal(calls.length, 2);
});
test("finish patches the event only when a calendar is configured", async (t) => {
  const { loop, state, job } = fixture(t);
  const done: Row[] = [];
  loop.calendarDone = (j) => {
    done.push(j);
  };
  loop.finish(state, job);
  await new Promise((r) => setImmediate(r));
  assert.equal(done.length, 1);
  const quiet = new Runner(loop.root, { runner: { max_continues: 1, calendar: "none" } }, loop.lanes);
  assert.equal(quiet.calendar, undefined);
  assert.equal(quiet.calendarDone, undefined);
});

import { mkdirSync, utimesSync } from "node:fs";
import { load_ledger } from "../skills/scholar-coordination/scripts/common.ts";
import { workerTokens } from "../skills/scholar-coordination/scripts/token_logs.ts";
test("terminal sessions and historical backfill are idempotent", async (t) => {
  const { root, job, loop, state, lanes, dispatch, answer } = fixture(t);
  save(join(root, "routing.json"), { lanes });
  await dispatch();
  assert.ok(job.quota_before_at);
  loop.sample = () => 17;
  await answer(
    "https://github.com/o/r/pull/42 and https://github.com/o/r/pull/42/files",
  );
  const [r] = load_ledger(root);
  assert.deepEqual(
    [
      r.kind,
      r.dispatch_id,
      r.key,
      r.status,
      r.first_pass,
      r.quota_before,
      r.quota_after,
      r.prs,
      r.tokens,
    ],
    ["session", job.dispatch_id, job.key, "done", true, 10, 17, [42], null],
  );
  assert.equal(r.duration_s, r.finished - r.started);
  state.jobs.push(
    { ...job, status: "blocked", dispatch_id: "old" },
    { ...job, status: "queued_cont", dispatch_id: "waiting" },
  );
  save(loop.path, state);
  await main(["backfill"], root);
  await main(["backfill"], root);
  assert.deepEqual(
    load_ledger(root).map((x) => [x.dispatch_id, x.quota_before]),
    [
      [job.dispatch_id, 10],
      ["old", null],
    ],
  );
});
test("device continuation counts only last cumulative usage in each matching log", async (t) => {
  const { lane, root, loop, job, prompts, dispatch, answer } = fixture(t);
  lane.transport = "scholarcal";
  loop.transports.scholarcal = loop.transports.ssh;
  lane.token_logs = { codex_home: root };
  await dispatch();
  const id = job.dispatch_id;
  assert.ok(prompts[0].includes("\nJob-ID: " + id + "\n"));
  const dir = join(
    root,
    "sessions",
    ...new Date(job.started * 1000).toISOString().slice(0, 10).split("-"),
  );
  mkdirSync(dir, { recursive: true });
  const count = (n: number) => ({
    payload: {
      type: "token_count",
      info: {
        total_token_usage: {
          input_tokens: n,
          cached_input_tokens: 2,
          output_tokens: 4,
          reasoning_output_tokens: 1,
          total_tokens: n + 4,
        },
      },
    },
  });
  for (const [name, marker] of [
    ["same", id],
    ["another", id],
    ["other", id + "-other"],
  ]) {
    writeFileSync(
      join(dir, name + ".jsonl"),
      [
        {
          payload: {
            type: "user_message",
            message: "Job-ID: " + marker + "\r\n",
          },
        },
        count(3),
        { payload: { message: "resume" } },
        count(10),
      ]
        .map((x) => JSON.stringify(x))
        .join("\r\n"),
    );
  }
  await answer("CONTINUE NEEDED");
  assert.equal(load_ledger(root).length, 0);
  loop.sample = () => 24;
  await dispatch();
  await answer("done");
  const [r] = load_ledger(root);
  assert.deepEqual(
    [r.first_pass, r.conts, r.quota_before, r.quota_after],
    [false, 1, 10, 24],
  );
  assert.deepEqual(r.tokens, {
    input: 20,
    cached_input: 4,
    output: 8,
    reasoning: 2,
    total: 28,
  });
  const hosts: string[] = [];
  const remote = workerTokens(
    { ...lane.token_logs, host: "worker" },
    job,
    (host, input) => {
      hosts.push(host);
      return {
        status: 0,
        stdout: execFileSync(process.execPath, ["-"], {
          input,
          encoding: "utf8",
        }),
      };
    },
  );
  assert.deepEqual(hosts, ["worker"]);
  assert.deepEqual(remote, r.tokens);
});
test("runner rejects queued work on an unconfigured SSH host", async (t) => {
  const { lane, loop, state, prompts } = fixture(t);
  lane.host = "";
  save(loop.path, state);
  await assert.rejects(loop.run(), /a: configure SSH host/);
  assert.deepEqual(prompts, []);
});
test("routing rejects misplaced prompt and check probes only version", async (t) => {
  const { lane, lanes, root, loop } = fixture(t);
  lane.command = ["agy", "-p", "--model", "m"];
  await assert.rejects(loop.run(), /a: .*final -p/);
  lane.command = ["agy", "--model", "m", "--prompt"];
  save(join(root, "routing.json"), { lanes });
  const probes: string[][] = [];
  await main(["check"], root, (args) => probes.push(args));
  assert.equal(probes.length, 1);
  assert.equal(probes[0].at(-2), "example");
  assert.match(probes[0].at(-1)!, /agy.*--model.*m.*--version/);
  assert.doesNotMatch(probes[0].at(-1)!, /--prompt/);
});
test("fast exit 2 trips once even after delayed poll, edit or clear unlocks only queued work", async (t) => {
  const { lanes, loop, root, state, row, job, dispatch, prompts } = fixture(t);
  const path = join(root, "routing.json");
  save(path, { lanes });
  enqueue(state, [{ ...row, key: "#2" }], lanes);
  await dispatch();
  job.attempt_started -= 90;
  loop.transports.ssh.poll = () => ({
    status: "failed",
    code: 2,
    elapsed_s: 1,
    reply: "bad option",
  });
  await loop.tick(state);
  await dispatch();
  await loop.tick(state);
  await dispatch();
  assert.equal(job.status, "blocked");
  assert.match(state.broken!.a.error, /exit 2.*bad option/);
  assert.equal(prompts.length, 1);
  assert.equal(load_ledger(root).length, 1);
  utimesSync(path, 1, 1);
  await dispatch();
  assert.equal(prompts.length, 2);
  assert.equal(state.broken!.a, undefined);
  await loop.tick(state);
  assert.ok(load_json(loop.path).broken.a);
  await main(["clear", "a"], root);
  assert.equal(load_json(loop.path).broken.a, undefined);
  assert.equal(job.status, "blocked");
});
test("quota errors never trip SSH circuit", async (t) => {
  const { loop, state, dispatch } = fixture(t);
  await dispatch();
  loop.transports.ssh.poll = () => ({
    status: "failed",
    code: 2,
    reply: "usage limit",
  });
  await loop.tick(state);
  assert.equal(state.broken, undefined);
  assert.equal(state.jobs[0].status, "blocked");
});
test("missing logs and unavailable closing sample leave the job done", async (t) => {
  const { dispatch, loop, lane, root, answer, job } = fixture(t);
  lane.token_logs = { codex_home: root };
  await dispatch();
  loop.sample = () => {
    throw Error("unavailable");
  };
  await answer();
  assert.equal(job.status, "done");
  const [row] = load_ledger(root);
  assert.deepEqual([row.tokens, row.quota_after], [null, null]);
});

test("auto spreads six jobs by load, remaining usage and routing order", async (t) => {
  const { loop, lane, state, row, dispatch, events } = fixture(t);
  state.jobs = [];
  const { lane: _, ...auto } = row;
  loop.lanes = { a: lane, b: lane, c: lane };
  lane.usage_cap = 80;
  lane.max_in_flight = 2;
  loop.sample = (_, name) => (name === "a" ? 70 : 10);
  enqueue(
    state,
    Array.from({ length: 6 }, (_, i) => ({
      ...auto,
      key: String(i),
      ...(i % 2 ? { lane: "auto" } : {}),
    })),
    loop.lanes,
  );
  await dispatch();
  assert.deepEqual(
    events.map((j) => j.lane),
    ["b", "c", "a", "b", "c", "a"],
  );
  assert.equal(
    load_json(loop.path).jobs[2].lane_reason,
    "auto: lowest load (0) / 30% left",
  );
});

test("auto excludes coordinator, disabled, broken, capped and mismatched lanes", async (t) => {
  const { loop, lane, state, row, dispatch } = fixture(t);
  loop.lanes = {
    lead: lane,
    off: { ...lane, disabled: true },
    bad: lane,
    capped: lane,
    other: { ...lane, provider: "gemini" },
    c: lane,
    b: lane,
  };
  loop.coordinator = "lead";
  state.broken = { bad: { mtime: 0 } };
  state.jobs = [];
  loop.sample = (_, name) => (name === "capped" ? 60 : 10);
  enqueue(
    state,
    [
      {
        ...row,
        lane: "auto",
        lanes: ["lead", "off", "bad", "capped", "other", "b"],
      },
    ],
    loop.lanes,
  );
  await dispatch();
  assert.equal(state.jobs[0].lane, "b");
});

test("legacy pin waits while disabled and same-repo after waits for done", async (t) => {
  const { root, loop, lane, row, state, job, dispatch, answer } = fixture(t);
  const path = join(root, "routing.json");
  save(path, { lanes: { a: lane, b: lane }, roles: { coordinator: "lead" } });
  await main(["lane", "disable", "a", "maintenance"], root);
  loop.lanes = load_json(path).lanes;
  assert.equal(loop.lanes.a.disabled_reason, "maintenance");
  delete job.provider;
  state.jobs.push({ repo: "other", key: row.key, status: "done" });
  enqueue(
    state,
    [{ ...row, key: "#2", lane: "auto", after: row.key }],
    loop.lanes,
  );
  await dispatch();
  assert.equal(job.wait_reason, "lane disabled");
  assert.equal(state.jobs[2].status, "queued");
  await main(["lane", "enable", "a"], root);
  loop.lanes = load_json(path).lanes;
  await dispatch();
  assert.equal(job.lane, "a");
  assert.equal(job.status, "running");
  assert.equal(state.jobs[2].status, "queued");
  await answer();
  await dispatch();
  assert.equal(state.jobs[2].status, "running");
});

test("recheck usage after a send and leave waiting auto jobs unassigned", async (t) => {
  const { loop, lane, state, row, dispatch, prompts } = fixture(t);
  state.jobs = [];
  loop.lanes.b = { ...lane };
  loop.sample = () => (prompts.length ? 60 : 10);
  enqueue(
    state,
    [1, 2].map((key) => ({ ...row, key: String(key), lane: "auto" })),
    loop.lanes,
  );
  await dispatch();
  assert.equal(prompts.length, 1);
  assert.equal(state.jobs[1].lane, "auto");
  loop.sample = () => 10;
  await dispatch();
  assert.equal(state.jobs[1].lane, "b");
});

test("run reads coordinator role and reports assignment and lane counts", async (t) => {
  const { loop, root, state, lane, row } = fixture(t);
  save(join(root, "routing.json"), {
    roles: { coordinator: "a" },
    lanes: { a: lane, b: lane },
  });
  state.jobs = [];
  enqueue(state, [{ ...row, lane: "auto" }], loop.lanes);
  save(loop.path, state);
  loop.sleep = async () => writeFileSync(join(root, "STOP"), "");
  await loop.run();
  const lines: string[] = [];
  t.mock.method(console, "log", (...args: unknown[]) =>
    lines.push(args.join(" ")),
  );
  await main(["status"], root);
  assert.match(
    lines.join("\n"),
    /b in_flight=1 waiting=0 usage_left=90% disabled=false broken=false/,
  );
  assert.match(lines.join("\n"), /#1 running b auto: lowest load/);
});

test("assigned waiting jobs count toward load even when waiting on after", async (t) => {
  const { loop, lane, state, job, row, dispatch } = fixture(t);
  loop.lanes.b = { ...lane };
  job.after = "#previous";
  loop.sample = (_, name) => (name === "a" ? 1 : 55);
  enqueue(state, [{ ...row, key: "#2", lane: "auto" }], loop.lanes);
  await dispatch();
  assert.equal(state.jobs[1].lane, "b");
});

test("lane toggles preserve broken workers until repair", async (t) => {
  const { loop, root, state, lane, prompts } = fixture(t);
  save(join(root, "routing.json"), { lanes: { a: lane, b: lane } });
  state.broken = { a: { mtime: loop.routingTime() } };
  save(loop.path, state);
  await main(["lane", "disable", "b"], root);
  await main(["lane", "enable", "b"], root);
  const saved = load_json(loop.path);
  await loop.dispatch(saved);
  assert.equal(prompts.length, 0);
  assert.ok(saved.broken.a);
});

function deviceFixture(t: test.TestContext, tool: (params: Row) => Row) {
  const setup = fixture(t);
  Object.assign(setup.lane, {
    transport: "scholarcal",
    device_id: "device",
    runtime: "codex",
    max_in_flight: 2,
  });
  const client = new ScholarCal({}, async (_, body) => {
    const result = body.method === "tools/call" ? tool(body.params) : {};
    return [{}, JSON.stringify({ result })];
  });
  setup.loop.transports.scholarcal = client;
  return { ...setup, client };
}

const receipt = {
  structuredContent: { message: { id: "mid", thread_id: "tid" } },
};

test("device poll and dispatch share one initialized session", async (t) => {
  const { loop, state, client, row, lanes, job } = deviceFixture(t, (params) =>
    params.name === "get_device_message"
      ? { structuredContent: { status: "delivered" } }
      : receipt,
  );
  Object.assign(job, {
    status: "running",
    mid: "first",
    transport: "scholarcal",
  });
  enqueue(state, [{ ...row, key: "#2", branch: "work/2" }], lanes);
  let starts = 0;
  const post = client.post;
  client.post = (...args) => {
    if (args[1].method === "initialize") starts++;
    return post(...args);
  };
  await Promise.all([loop.tick(state), loop.dispatch(state)]);
  assert.equal(starts, 1);
  assert.deepEqual(
    state.jobs.map((j) => j.status),
    ["running", "running"],
  );
});

test("device result without content reports a protocol error", async (t) => {
  const { client, job } = deviceFixture(t, () => ({}));
  await assert.rejects(client.poll(job), /missing MCP content/);
});

test("device fetch failure backs off and replays the same send after reload", async (t) => {
  const calls: Row[] = [];
  const { loop, state, job } = deviceFixture(t, ({ arguments: args }) => {
    calls.push(args);
    if (calls.length === 1)
      throw new TypeError("fetch failed", {
        cause: Object.assign(Error("private brief"), { code: "ECONNRESET" }),
      });
    return receipt;
  });
  await loop.dispatch(state);
  assert.equal(job.status, "queued");
  assert.match(job.error, /fetch failed.*ECONNRESET/);
  assert.doesNotMatch(job.error, /private|brief/);
  await loop.dispatch(state);
  assert.equal(calls.length, 1);
  const restored = load_json(loop.path);
  restored.jobs[0].attempt_started -= 300;
  await loop.dispatch(restored);
  assert.equal(restored.jobs[0].status, "running");
  assert.equal(restored.jobs[0].error, undefined);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0]);
});

test("device retries stop after three sends including a hosted tool error", async (t) => {
  const ids: string[] = [];
  const { loop, state, job } = deviceFixture(t, ({ arguments: args }) => {
    ids.push(args.message_id);
    if (ids.length === 1) throw Error("HTTP 503");
    if (ids.length === 2)
      return { isError: true, structuredContent: { ok: false, status: 429 } };
    return { status: 502, error: "private brief" };
  });
  for (const status of ["queued", "queued", "blocked"]) {
    await loop.dispatch(state);
    assert.equal(job.status, status);
    job.attempt_started -= 300;
  }
  await loop.dispatch(state);
  assert.deepEqual(ids, Array(3).fill(job.dispatch_id));
  assert.deepEqual(job.attempts, [job.dispatch_id]);
  assert.match(job.error, /HTTP 502$/);
  assert.doesNotMatch(job.error, /private/);
});

test("session loss resets the session and preserves continuation identity", async (t) => {
  const calls: Row[] = [];
  const { loop, state, job, client } = deviceFixture(t, () => receipt);
  Object.assign(job, {
    status: "queued_cont",
    thread: "original",
    dispatch_id: "previous",
  });
  let sessions = 0;
  client.post = async (_, body, _key, headers) => {
    if (body.method === "initialize") {
      assert.equal(headers?.["Mcp-Session-Id"], undefined);
      return [{ "mcp-session-id": String(++sessions) }, '{"result":{}}'];
    }
    assert.equal(headers?.["Mcp-Session-Id"], String(sessions));
    if (!body.id) return [{}, ""];
    calls.push(body.params.arguments);
    if (sessions === 1) throw Error("HTTP 404");
    if (sessions === 2)
      return [
        {},
        "data: " +
          JSON.stringify({
            id: body.id,
            error: { message: "Session expired" },
          }),
      ];
    return [{}, JSON.stringify({ result: receipt })];
  };
  for (const status of ["queued_cont", "queued_cont", "running"]) {
    await loop.dispatch(state);
    assert.equal(job.status, status);
    job.attempt_started -= 300;
  }
  assert.equal(job.conts, 1);
  assert.notEqual(job.dispatch_id, "previous");
  assert.equal(calls[0].thread_id, "original");
  assert.equal(calls[0].message, RESUME);
  assert.deepEqual(calls, Array(3).fill(calls[0]));
});

test("permanent device errors block immediately without exposing the request", async (t) => {
  for (const problem of ["prompt", "endpoint", "denied", "malformed"]) {
    const { loop, job, state, client } = deviceFixture(t, () =>
      problem === "denied"
        ? {
            isError: true,
            structuredContent: { status: 403, error: "private brief" },
          }
        : { content: [{ text: "private brief" }] },
    );
    if (problem === "prompt") job.prompt = "brief".repeat(1601);
    if (problem === "endpoint")
      client.post = async () => {
        throw Error("HTTP 404");
      };
    await loop.dispatch(state);
    assert.equal(job.status, "blocked", problem);
    assert.match(job.error, /8000 characters|HTTP 40[34]|invalid MCP content/);
    assert.doesNotMatch(job.error, /private|brief/);
  }
});

test("a routing edit prevents replay to another device", async (t) => {
  let sends = 0;
  const { root, loop, job, state, lane } = deviceFixture(t, () => {
    sends++;
    throw TypeError("fetch failed");
  });
  await loop.dispatch(state);
  job.attempt_started -= 300;
  lane.device_id = "replacement";
  save(join(root, "routing.json"), { lanes: loop.lanes });
  await loop.dispatch(state);
  assert.equal(job.status, "blocked");
  assert.equal(sends, 1);
});

test("dispatch retains provider windows without changing eligibility", async (t) => {
  const { loop, state, lane, job, dispatch } = fixture(t);
  loop.sample = sample;
  function usage(output: string) {
    loop.config.usage_commands = {
      a: [
        process.execPath,
        "-e",
        "console.log(" + JSON.stringify(output) + ")",
      ],
    };
  }
  usage(
    '{"rateLimits":{"primary":{"usedPercent":27},"secondary":{"usedPercent":61}}}',
  );
  await dispatch();
  assert.equal(job.status, "queued");
  const first = state.limits!.a;
  assert.ok(first.at > 1e9 && first.at <= Date.now() / 1000);
  assert.deepEqual(JSON.parse(JSON.stringify(first)), {
    at: first.at,
    usedPercent: 61,
    five_hour_left: 73,
    weekly_left: 39,
  });
  usage("invalid");
  await dispatch();
  assert.equal(state.limits!.a.usedPercent, 100);
  assert.equal(state.limits!.a.weekly_left, undefined);
  assert.equal(job.status, "queued");
  lane.provider = job.provider = "gemini";
  usage(
    "Gemini Models  5 Hour Limit Remaining  12%\nGemini Models  Weekly Limit Remaining  63%",
  );
  await dispatch();
  assert.equal(job.status, "running");
  assert.equal(state.limits!.a.weekly_left, 63);
  assert.equal(state.limits!.a.five_hour_left, 12);
  assert.equal(state.limits!.a.usedPercent, 37);
});
