import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  existsSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync, execFileSync } from "node:child_process";
import {
  TIERS,
  route_ticket,
  load_json,
} from "../skills/scholar-coordination/scripts/common.ts";
import {
  sample,
  parse_usage,
} from "../skills/scholar-coordination/scripts/usage.ts";
const skill = join(import.meta.dirname, "../skills/scholar-coordination");
const template = (name: string) => join(skill, "templates", name);
const read = (p: string) => readFileSync(p, "utf8");
function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), "sc-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const run = (name: string, ...args: string[]) =>
    spawnSync(
      process.execPath,
      [join(skill, "scripts", name + ".ts"), ...args],
      { env: { ...process.env, HOME: home }, cwd: home, encoding: "utf8" },
    );
  function cli(name: string, ...args: string[]) {
    const p = run(name, ...args);
    assert.equal(p.status, 0, p.stderr);
    return p.stdout;
  }
  return { home, run, cli, wt: join(home, "acme-01") };
}
test("runner accepts default init routing with an empty queue", (t) => {
  const { home, cli } = fixture(t);
  cli("init", home);
  cli("runner", "--repo", home, "run");
});
test("templates differ only in title line", () => {
  const [a, b] = ["AGENTS.md", "GEMINI.md"].map((n) =>
    read(template(n)).trimEnd().split("\n"),
  );
  assert.notEqual(a[0], b[0]);
  assert.deepEqual(a.slice(1), b.slice(1));
  assert.ok(a.length <= 80);
});
test("lane copies contracts and never overwrites", (t) => {
  const { wt, cli } = fixture(t);
  assert.match(cli("init", "--lane", wt), /created/);
  for (const n of ["AGENTS.md", "GEMINI.md"]) {
    assert.equal(read(join(wt, n)), read(template(n)));
    writeFileSync(join(wt, n), "custom " + n);
  }
  assert.match(cli("init", "--lane=" + wt), /kept/);
  for (const n of ["AGENTS.md", "GEMINI.md"])
    assert.equal(read(join(wt, n)), "custom " + n);
});
test("lane alone does not create state dir", (t) => {
  const { home, wt, cli } = fixture(t);
  cli("init", "--lane", wt);
  assert.ok(!existsSync(join(home, ".claude")));
});
test("lane missing arg fails", (t) =>
  assert.notEqual(fixture(t).run("init", "--lane").status, 0));
test("existing repo init unchanged and combines with lane", (t) => {
  const { home, wt, cli } = fixture(t),
    repo = join(home, "acme");
  execFileSync("git", ["init", "-q", repo]);
  cli("init", repo);
  assert.ok(existsSync(join(home, ".claude")));
  cli("init", "--lane", wt, repo);
  for (const n of ["AGENTS.md", "GEMINI.md"]) {
    assert.ok(!existsSync(join(repo, n)));
    assert.ok(existsSync(join(wt, n)));
  }
});
test("kind and floor", () => {
  const r = load_json(template("routing.json"));
  for (const kind of ["research", "docs", "test", "spike", "review-first-pass"])
    assert.equal(route_ticket(r, "S:" + kind + ":api").provider, "gemini");
  for (const stack of ["sec", "db", "money"]) {
    const key = "M:test:" + stack;
    r.overrides[key] = "gemini-a";
    const result = route_ticket(r, key, true);
    assert.deepEqual(
      [result.provider, "review" in result && result.review],
      ["codex", "claude"],
    );
  }
});
test("ladder", () => {
  const r = load_json(template("routing.json"));
  for (const [key, expected] of Object.entries({
    "S:docs:ui": ["gemini-a", "codex-1", "codex-2", "claude"],
    "S:docs:sec": ["codex-1", "codex-2", "claude"],
  })) {
    expected.forEach((lane, i) =>
      assert.equal(route_ticket(r, key, false, i).lane, lane),
    );
  }
});
test("legacy", () =>
  assert.equal(
    route_ticket({ size_default: { S: TIERS[1] } }, "S:test:ui", true).model,
    TIERS[0],
  ));
test("windows", () => {
  const text = '{"primary":{"usedPercent":27},"secondary":{"usedPercent":61}}';
  const config = {
    usage_commands: {
      "codex-2": [
        process.execPath,
        "-e",
        "console.log(" + JSON.stringify(text) + ")",
      ],
    },
  };
  assert.equal(sample(config, "codex-2", "codex"), 61);
  assert.equal(sample(config, "codex-1", "codex"), 100);
  const line =
    "Gemini Models\tWeekly Limit Remaining\t63%\t2026-12-24T17:32:06Z";
  assert.equal(parse_usage("gemini", line), 37);
  for (const bad of [
    "",
    "{}",
    "[]",
    text.replace("27", "-1"),
    line.replace("63", "101"),
  ])
    for (const p of ["codex", "gemini"]) assert.equal(parse_usage(p, bad), 100);
});
test("record", (t) => {
  const { home, cli } = fixture(t);
  cli("init", home);
  const sd = cli("state_dir", home).trim(),
    path = join(home, "log");
  writeFileSync(
    path,
    JSON.stringify({
      type: "assistant",
      message: { id: "1", model: TIERS[1], usage: { input_tokens: 1000 } },
    }),
  );
  for (const lane of ["claude", "gemini-a"])
    cli(
      "usage",
      path,
      "--repo",
      home,
      "--lane",
      lane,
      "--record",
      '{"cost_usd":9}',
      "--quota-before",
      "10",
    );
  const [a, b] = read(join(sd, "ledger.jsonl"))
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.equal(a.cost_usd, 0.002);
  assert.ok(!("cost_usd" in b));
  assert.deepEqual(
    [b.provider, b.quota_before, b.quota_after],
    ["gemini", 10, 100],
  );
});
import { route_node } from "../skills/scholar-coordination/scripts/work_queue.ts";
test("retry excludes the previous failed lane", () => {
  assert.equal(
    route_node(
      { size: "S" },
      { labels: ["kind:docs", "attempt:2", "failed-lane:codex-2"] },
      load_json(template("routing.json")),
    ).lane,
    "codex-1",
  );
});
test("sprint counts attempts", (t) => {
  const { cli, home } = fixture(t);
  cli("init", home);
  const root = cli("state_dir", home).trim();
  writeFileSync(
    join(root, "ledger.jsonl"),
    Array.from(
      { length: 5 },
      (_, i) =>
        JSON.stringify({
          kind: "ticket",
          date: "2026-12-18",
          type: "M:docs:ui",
          lane: "gemini-a",
          first_pass: true,
          attempt: Number(i > 2),
        }) + "\n",
    ).join(""),
  );
  cli("sprint", "--repo", home, "--today", "2026-12-18", "--apply");
  assert.equal(
    load_json(join(root, "routing.json")).overrides["M:docs:ui"],
    "codex-1",
  );
});
test("dispatcher and direct CLI preserve project state across init", (t) => {
  const { cli, home } = fixture(t);
  cli("cli", "init", home);
  const sd = cli("cli", "state-dir", home).trim();
  const originals = {
    "config.json": '{"integration_branch":"custom"}\n',
    "routing.json": '{"updated":"YYYY-MM-DD","size_default":{"M":"custom"}}\n',
    "ledger.jsonl": '{"ticket":"#1"}\n',
  };
  for (const [file, text] of Object.entries(originals))
    writeFileSync(join(sd, file), text);
  cli("init", home);
  for (const [file, text] of Object.entries(originals))
    assert.equal(read(join(sd, file)), text);
  assert.equal(
    cli("cli", "route", "M:feature:ui", "--repo", home),
    "model=custom routed=custom explore=false\n",
  );
});
test("reject invalid CLI choices before reading project or calling a transport", (t) => {
  const { run } = fixture(t);
  for (const [name, ...args] of [
    ["adr", "list", "--status", "bogus"],
    ["decision", "status", "ADR-001", "bogus"],
    ["release", "promote", "--bump", "bogus"],
  ]) {
    const result = run(name, ...args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /invalid (status|bump)/);
  }
});
test("init and route reject misplaced SSH prompt options", (t) => {
  const { home, cli, run } = fixture(t);
  cli("init", home);
  const path = join(cli("state_dir", home).trim(), "routing.json"),
    r = load_json(path);
  r.lanes["gemini-a"].command = ["agy", "-p", "--model", "m"];
  writeFileSync(path, JSON.stringify(r));
  for (const p of [
    run("init", home),
    run("route", "M:feature:db", "--repo", home),
  ]) {
    assert.notEqual(p.status, 0);
    assert.match(p.stderr, /gemini-a: .*final -p/);
  }
});
test("sprint ignores session rows", (t) => {
  const { home, cli } = fixture(t);
  cli("init", home);
  const root = cli("state_dir", home).trim();
  writeFileSync(
    join(root, "ledger.jsonl"),
    JSON.stringify({
      kind: "session",
      type: "M:docs:ui",
      date: "2026-12-18",
      lane: "gemini-a",
    }),
  );
  assert.doesNotMatch(
    cli("sprint", "--repo", home, "--today", "2026-12-18"),
    /M:docs:ui/,
  );
});

test("runner starts with a host-less coordinator and ScholarCal worker", (t) => {
  const { home, cli } = fixture(t);
  cli("init", home);
  const path = join(cli("state_dir", home).trim(), "routing.json");
  const routing = load_json(template("routing.json"));
  delete routing.lanes.claude.host;
  Object.assign(routing.lanes["codex-1"], {
    transport: "scholarcal",
    device_id: "device",
    runtime: "codex",
    max_in_flight: 2,
  });
  writeFileSync(path, JSON.stringify(routing));
  cli("runner", "--repo", home, "run");
});

test("runner status v1 selects --repo and only publishes display fields", (t) => {
  const { home, cli } = fixture(t);
  const repo = join(home, "selected");
  cli("init", repo);
  const root = cli("state_dir", repo).trim();
  const lane = {
    provider: "claude",
    transport: "ssh",
    max_in_flight: 1,
    usage_cap: 60,
    disabled: true,
    disabled_reason: "reserved",
  };
  const job = {
    key: "#1",
    repo: "project",
    branch: "work/1",
    title: "issue",
    lane: "claude",
    status: "queued_cont",
    started: 100,
  };
  writeFileSync(
    join(root, "routing.json"),
    JSON.stringify({
      lanes: {
        claude: {
          ...lane,
          command: ["private-command"],
          env: { DATA: "private-env" },
        },
      },
    }),
  );
  writeFileSync(join(root, "STOP"), "");
  writeFileSync(
    join(root, "queue_state.json"),
    JSON.stringify({
      jobs: [
        {
          ...job,
          prompt: "private-brief",
          error: "private-error",
          replies: [
            {
              reply: "https://github.com/example/project/pull/42?private-query",
            },
            {
              reply:
                "Updated private-brief\nTOKEN=private-value\n" +
                "x".repeat(600),
            },
          ],
        },
      ],
      broken: { claude: { error: "private-diagnostic" } },
      limits: { claude: { usedPercent: 35, at: 123.5 } },
    }),
  );
  const status = (...args: string[]) =>
    cli("cli", "runner", "--repo", repo, "status", ...args);
  const raw = status("--json");
  assert.doesNotMatch(raw, /private-|prompt|command/);
  assert.deepEqual(JSON.parse(raw), {
    version: 1,
    stopped: true,
    roles: { coordinator: "claude" },
    active_coordinator: null,
    lanes: {
      claude: {
        ...lane,
        name: "claude",
        model: null,
        host: null,
        device_id: null,
        runtime: null,
        role: null,
        reachable: null,
        broken: true,
        in_flight: 0,
        waiting: 1,
      },
    },
    broken: { claude: true },
    limits: {
      claude: {
        at: 123.5,
        five_hour_left: null,
        weekly_left: null,
        overall_left: 65,
        error: null,
      },
    },
    jobs: [
      {
        ...job,
        lane_reason: "pinned",
        wait_reason: "lane disabled",
        finished: null,
        last_reply: "Updated [redacted]\n[redacted]\n".padEnd(500, "x"),
        pr: "https://github.com/example/project/pull/42",
      },
    ],
  });
  assert.equal(
    status(),
    "claude in_flight=0 waiting=1 usage_left=65% disabled=true broken=true reserved\nproject #1 queued_cont claude pinned lane disabled\n",
  );
});
