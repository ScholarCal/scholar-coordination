import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporary } from "./fixture.ts";
import {
  load_json,
  own_state_dir,
  state_dir,
} from "../skills/scholar-coordination/scripts/common.ts";
import {
  ACTIVE_SECONDS,
  readCoordinator,
  take,
} from "../skills/scholar-coordination/scripts/coordinator.ts";
import { main, save } from "../skills/scholar-coordination/scripts/runner.ts";

const empty = { current: null, history: [] };
const lane = {
  provider: "codex",
  model: "codex",
  max_in_flight: 1,
  usage_cap: 60,
  transport: "ssh",
  command: ["codex", "exec"],
  host: "example",
};
const job = (key: string) => ({
  key,
  lane: "a",
  title: "t",
  repo: "project",
  branch: "work/" + key,
  prompt: "brief",
});

function queue(t: test.TestContext) {
  const tmp = temporary();
  t.after(tmp.cleanup);
  const root = tmp.name;
  save(join(root, "routing.json"), { lanes: { a: lane } });
  save(join(root, "config.json"), { runner: { max_continues: 1 } });
  const add = (key: string, ...args: string[]) => {
    const file = join(root, key + "-jobs.json");
    writeFileSync(file, JSON.stringify([job(key)]));
    return main(["enqueue", "--from-jobs", file, ...args], root);
  };
  const keys = () =>
    load_json(join(root, "queue_state.json"), { jobs: [] }).jobs.map(
      (j: { key: string }) => j.key,
    );
  return { root, add, keys };
}

test("the same agent renews and keeps its start time", () => {
  const first = take(empty, "claude", 100);
  assert.deepEqual(take(first, "claude", 200), {
    current: { agent: "claude", since: 100, last_seen: 200 },
    history: [],
  });
});

test("another agent takes over once the first is quiet, or when told to", () => {
  const first = take(empty, "claude", 100);
  assert.throws(
    () => take(first, "codex", 100 + ACTIVE_SECONDS - 1),
    /claude was coordinating 9 min ago/,
  );
  for (const next of [
    take(first, "codex", 100 + ACTIVE_SECONDS),
    take(first, "codex", 101, true),
  ]) {
    assert.equal(next.current?.agent, "codex");
    assert.deepEqual(next.history, [first.current]);
  }
});

test("names that could confuse the record are refused", () => {
  for (const name of ["", "Claude", "a b", "../x", "-x"])
    assert.throws(() => take(empty, name, 1), /invalid coordinator name/);
});

test("whoever enqueues becomes coordinator and sees the same jobs", async (t) => {
  const { root, add, keys } = queue(t);
  await add("A", "--as", "claude");
  await assert.rejects(add("B", "--as", "codex"), /--takeover/);
  assert.deepEqual(keys(), ["A"], "a refused enqueue adds nothing");
  await add("B", "--as", "codex", "--takeover");
  assert.deepEqual(keys(), ["A", "B"]);
  const record = readCoordinator(root);
  assert.equal(record.current?.agent, "codex");
  assert.equal(record.history[0].agent, "claude");
});

test("a bad job file does not change the coordinator", async (t) => {
  const { root, add } = queue(t);
  await add("A", "--as", "claude");
  const file = join(root, "bad.json");
  writeFileSync(file, "[");
  await assert.rejects(
    main(["enqueue", "--from-jobs", file, "--as", "codex", "--takeover"], root),
  );
  assert.equal(readCoordinator(root).current?.agent, "claude");
});

test("enqueue without --as still works and records nobody", async (t) => {
  const { root, add, keys } = queue(t);
  await add("A");
  assert.deepEqual(keys(), ["A"]);
  assert.equal(readCoordinator(root).current, null);
});

test("status reports the active coordinator beside the configured role", async (t) => {
  const { root, add } = queue(t);
  await add("A", "--as", "codex");
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  await main(["status", "--json"], root);
  const status = JSON.parse(lines[0]);
  assert.equal(status.roles.coordinator, "claude");
  assert.equal(status.active_coordinator.agent, "codex");
});

test("a retired queue sends every later command to its replacement", async (t) => {
  const tmp = temporary(),
    home = process.env.HOME;
  process.env.HOME = tmp.name;
  t.after(() => {
    process.env.HOME = home;
    tmp.cleanup();
  });
  const [old, target] = ["old", "new"].map((name) => join(tmp.name, name));
  for (const repo of [old, target]) {
    mkdirSync(repo);
    mkdirSync(own_state_dir(repo), { recursive: true });
    save(join(own_state_dir(repo), "routing.json"), { lanes: { a: lane } });
  }
  const history = join(own_state_dir(old), "queue_state.json");
  save(history, { jobs: [{ ...job("X"), status: "queued" }] });
  const retire = () => main(["--repo", old, "retire", "--into", target]);
  await assert.rejects(retire(), /queued or running/);
  assert.equal(state_dir(old), own_state_dir(old));

  save(history, { jobs: [{ ...job("X"), status: "done" }] });
  await retire();
  assert.equal(state_dir(old), own_state_dir(target));
  assert.ok(existsSync(history), "the old history is kept");
  await assert.rejects(
    main(["--repo", target, "retire", "--into", old]),
    /cannot replace itself/,
  );

  const file = join(tmp.name, "jobs.json");
  writeFileSync(file, JSON.stringify([job("Y")]));
  await main(["--repo", old, "enqueue", "--from-jobs", file, "--as", "codex"]);
  const jobs = load_json(join(own_state_dir(target), "queue_state.json")).jobs;
  assert.deepEqual(
    jobs.map((j: { key: string }) => j.key),
    ["Y"],
  );
});
