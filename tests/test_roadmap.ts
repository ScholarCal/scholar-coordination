import * as fs from "node:fs";
import * as paths from "node:path";
import * as tr from "../skills/scholar-coordination/scripts/tracker.ts";
import * as wq from "../skills/scholar-coordination/scripts/work_queue.ts";
import * as adr from "../skills/scholar-coordination/scripts/adr.ts";
import * as decision from "../skills/scholar-coordination/scripts/decision.ts";
import * as rmod from "../skills/scholar-coordination/scripts/roadmap.ts";
import {
  hasValue,
  contains,
  valuesOf,
  sizeOf,
  iso,
  splitOnce,
  countOf,
  fileHandle,
  runProcess,
} from "../skills/scholar-coordination/scripts/utils.ts";
import { type Row } from "../skills/scholar-coordination/scripts/common.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { FakeGitHub } from "./fake_gh.ts";
import { temporary } from "./fixture.ts";
const SCRIPTS = paths.resolve(
  import.meta.dirname,
  "../skills/scholar-coordination/scripts",
);

export const ROADMAP: any =
  "# Roadmap\n\n<!-- comments are ignored\n## Not a milestone\n-->\n\n## M1 — Foundation\nDue: 2027-01-31\nGoal: Members can sign up.\nExit: Sign-up works in staging.\n\n### auth — Accounts and sign-in\nLane: 1\nDepends on: ADR-0001\nEmail sign-up and sessions.\n\n## M2 — Billing\nDue: 2027-03-15\nGoal: Members can pay.\n\n### billing — Payments\nLane: 02\n";
class File {
  [key: string]: any;
  test_parse(): any {
    let rm: any, problems: any, m1: any, e: any;
    [rm, problems] = rmod.parse(ROADMAP);
    assert.deepEqual(problems, []);
    assert.deepEqual(
      valuesOf(rm).map((m: any) => m.title),
      ["M1 — Foundation", "M2 — Billing"],
    );
    m1 = rm[0];
    assert.deepEqual(
      [m1.due, m1.goal, m1.exit],
      ["2027-01-31", "Members can sign up.", "Sign-up works in staging."],
    );
    e = m1.epics[0];
    assert.deepEqual(
      [e.key, e.title, e.lane, e.depends, e.body],
      [
        "auth",
        "Accounts and sign-in",
        "01",
        "ADR-0001",
        "Email sign-up and sessions.",
      ],
    );
    assert.deepEqual(
      rmod.epic_body(e),
      "Email sign-up and sessions.\n\nDepends on: ADR-0001",
    );
  }
  test_problems(): any {
    let _: any, problems: any, whats: any, needle: any;
    [_, problems] = rmod.parse(
      "### early — x\n## M1\nDue: soon\n### Bad heading\n### a — A\n## M2\n### a — again\n## M1\n",
    );
    whats = valuesOf(valuesOf(problems).map((p: any) => p.what)).join(" | ");
    for (needle of [
      "before any milestone",
      "YYYY-MM-DD",
      "### key — Title",
      "epic key a",
      "appears twice",
    ]) {
      assert.ok(contains(whats, needle));
    }
  }
  test_template_parses(): any {
    let fh: any, rm: any, problems: any;
    fh = fileHandle(rmod.TEMPLATE);
    [rm, problems] = rmod.parse(fh.read());
    assert.deepEqual(problems, []);
    assert.deepEqual(sizeOf(rm), 2);
  }
}
test("File parse", () => {
  const group = new File();
  try {
    group.setUp?.();
    group.test_parse();
  } finally {
    group.tearDown?.();
  }
});
test("File problems", () => {
  const group = new File();
  try {
    group.setUp?.();
    group.test_problems();
  } finally {
    group.tearDown?.();
  }
});
test("File template_parses", () => {
  const group = new File();
  try {
    group.setUp?.();
    group.test_template_parses();
  } finally {
    group.tearDown?.();
  }
});

class Sync {
  [key: string]: any;
  T = tr.tracker_cfg({ tracker: { project: "acme" } }, "/x/acme");
  test_plan_apply_and_rerun_is_clean(): any {
    let gh: any,
      old: any,
      rm: any,
      _: any,
      p: any,
      kinds: any,
      ms: any,
      auth: any;
    gh = new FakeGitHub();
    gh.create_milestone("M1 — Foundation", "2026-12-01", "old goal");
    gh.create_milestone("Sprint 7");
    old = tr.create(gh, this.T, "epic", "Old billing", {
      key: "billing",
      milestone: "M1 — Foundation",
    }).issue;
    tr.create(gh, this.T, "epic", "Legacy", { key: "legacy" });
    [rm, _] = rmod.parse(ROADMAP);
    p = rmod.plan_sync(gh, this.T, rm);
    kinds = p.actions.map((a: any) => a.do);
    assert.deepEqual(countOf(kinds, "create_milestone"), 1);
    assert.ok(contains(kinds, "update_milestone"));
    assert.ok(contains(kinds, "create_epic"));
    assert.ok(
      contains(p.actions, {
        do: "move_epic",
        issue: old,
        key: "billing",
        from: "M1 — Foundation",
        to: "M2 — Billing",
      }),
    );
    assert.ok(
      p.drift
        .map((d: any) => contains(d, "Legacy") || contains(d, "legacy"))
        .some(hasValue),
    );
    assert.ok(p.drift.map((d: any) => contains(d, "Sprint 7")).some(hasValue));
    assert.ok(
      p.drift.map((d: any) => contains(d, "Old billing")).some(hasValue),
    );
    rmod.apply_sync(gh, this.T, p);
    ms = Object.fromEntries(
      valuesOf(gh.milestones_full()).map((m: any) => [m.title, m]),
    );
    assert.deepEqual(ms["M1 — Foundation"].due_on, "2027-01-31");
    assert.deepEqual(
      ms["M1 — Foundation"].description,
      "Members can sign up.\n\nExit criteria: Sign-up works in staging.",
    );
    assert.deepEqual(gh.issue(old).milestone, "M2 — Billing");
    assert.ok(contains(gh.issue(old).labels, "lane:02"));
    auth = gh.issues("all", ["type:epic", "epic:auth"])[0];
    assert.deepEqual(
      [auth.milestone, contains(auth.labels, "lane:01")],
      ["M1 — Foundation", true],
    );
    assert.ok(contains(auth.body, "Depends on: ADR-0001"));
    assert.deepEqual(rmod.plan_sync(gh, this.T, rm).actions, []);
  }
  test_closes_shipped_milestone(): any {
    let gh: any, rm: any, _: any, s: any, closing: any;
    gh = new FakeGitHub();
    [rm, _] = rmod.parse(ROADMAP);
    rmod.apply_sync(gh, this.T, rmod.plan_sync(gh, this.T, rm));
    s = tr.create(gh, this.T, "story", "Sign-up", { epic: "auth" }).issue;
    assert.ok(
      !valuesOf(rmod.plan_sync(gh, this.T, rm).actions)
        .map((a: any) => a.do === "close_milestone")
        .some(hasValue),
    );
    gh.add_labels(s, ["status:deployed"]);
    gh.remove_label(s, "status:todo");
    closing = valuesOf(rmod.plan_sync(gh, this.T, rm).actions).filter(
      (a: any) => a.do === "close_milestone",
    );
    assert.deepEqual(
      valuesOf(closing).map((a: any) => a.title),
      ["M1 — Foundation"],
    );
  }
}
test("Sync plan_apply_and_rerun_is_clean", () => {
  const group = new Sync();
  try {
    group.setUp?.();
    group.test_plan_apply_and_rerun_is_clean();
  } finally {
    group.tearDown?.();
  }
});
test("Sync closes_shipped_milestone", () => {
  const group = new Sync();
  try {
    group.setUp?.();
    group.test_closes_shipped_milestone();
  } finally {
    group.tearDown?.();
  }
});

class Status {
  [key: string]: any;
  setUp(): any {
    let fh: any,
      m1: any,
      m2: any,
      gh: any,
      rm: any,
      _: any,
      story: any,
      n: any,
      st: any,
      rel: any;
    this.tmp = temporary();
    this.old_home = process.env.HOME ?? null;
    process.env.HOME = this.tmp.name;
    this.repo = paths.join(this.tmp.name, "acme");
    runProcess(["git", "init", "-q", this.repo], { check: true });
    runProcess([process.execPath, paths.join(SCRIPTS, "init.ts"), this.repo], {
      check: true,
    });
    fs.mkdirSync(paths.join(this.repo, "docs"), { recursive: true });
    fh = fileHandle(paths.join(this.repo, "docs", "roadmap.md"), "w");
    [m1, m2] = ROADMAP.split("## M2 — Billing");
    fh.write(
      "# Roadmap\n\n## M2 — Billing" +
        m2 +
        "\n" +
        splitOnce(m1, "# Roadmap")[1],
    );
    this.d = paths.join(this.repo, "docs", "adr");
    adr.createRecord(this.d, "Auth provider");
    this.t = tr.tracker_cfg({ tracker: { project: "acme" } }, this.repo);
    gh = this.gh = new FakeGitHub();
    [rm, _] = rmod.parse(ROADMAP);
    rmod.apply_sync(gh, this.t, rmod.plan_sync(gh, this.t, rm));
    story = (title: any, epic: any, kw: Row = {}) =>
      tr.create(gh, this.t, "story", title, { epic: epic, ...kw }).issue;
    this.a1 = story("Sign-up", "auth", { depends: "ADR-0001" });
    this.a2 = story("Sessions", "auth", { depends: `#${this.a1}` });
    this.b1 = story("Plans", "billing");
    this.b2 = story("Checkout", "billing");
    for ([n, st, rel] of [
      [this.b1, "deployed", "v1.0.0"],
      [this.b2, "staging", "v1.1.0"],
    ]) {
      gh.remove_label(n, "status:todo");
      gh.add_labels(n, [`status:${st}`, `release:${rel}`]);
    }
    this.stray = gh.seed(99, "Unplanned bug", [
      "type:story",
      "epic:misc",
    ]).number;
  }
  tearDown(): any {
    if (this.old_home != null) {
      process.env.HOME = this.old_home;
    }
    this.tmp.cleanup();
  }
  run_status(
    ledger_rows: any = 0,
    today: any = Date.UTC(2026, 11 - 1, 26),
  ): any {
    let data: any, r: any, ledger: any, rm: any, _: any;
    data = wq.data_from_issues(this.gh.issues("all"));
    [r, data] = wq.compute(this.repo, undefined, undefined, undefined, data);
    ledger = Array(ledger_rows).fill(
      [{ kind: "ticket", date: iso(today - 6 * 86400000) }][0],
    );
    [rm, _] = rmod.parse(ROADMAP);
    return [
      r,
      rmod.status(
        rm,
        r,
        data,
        decision.scan(this.repo, {}),
        ["v1.0.0"],
        ledger,
        today,
        ["01", "02"],
      ),
    ];
  }
  test_roadmap_order_ranks_the_planner(): any {
    let b3: any, r: any, _: any;
    b3 = tr.create(this.gh, this.t, "story", "Refunds", {
      epic: "billing",
    }).issue;
    [r, _] = this.run_status();
    assert.deepEqual(r.nodes[`#${b3}`].msRank, 0);
    assert.deepEqual(r.nodes[`#${this.a1}`].msRank, 1);
    assert.deepEqual(r.milestones.map((m: any) => m.milestone).slice(0, 2), [
      "M2 — Billing",
      "M1 — Foundation",
    ]);
  }
  test_view(): any {
    let _: any, s: any, m1: any, m2: any, s2: any, page: any, needle: any;
    [_, s] = this.run_status(8);
    [m1, m2] = s.milestones;
    assert.deepEqual([m1.total, m1.done, m1.blocked], [2, 0, 2]);
    assert.deepEqual(m1.decisions, [
      { id: "ADR-0001", title: "Auth provider", blocks: 2 },
    ]);
    assert.deepEqual(m1.epics[0].key, "auth");
    assert.deepEqual([m2.done, m2.in_production, m2.on_staging], [2, 1, 1]);
    assert.deepEqual(m2.releases, ["v1.0.0", "v1.1.0 (staging)"]);
    assert.deepEqual(m2.state, "complete");
    assert.deepEqual(m1.state, "waiting on ADR-0001");
    adr.set_status(this.d, "1", "accepted");
    [_, s2] = this.run_status(8);
    assert.deepEqual(s2.milestones[0].state, "on track");
    assert.deepEqual(s.unplanned, ["#99"]);
    assert.deepEqual(s.epics_off_roadmap, ["misc"]);
    page = rmod.render_status(s);
    for (needle of [
      "| M1 — Foundation | 2027-01-31 | 0/2 (0%)",
      "ADR-0001 Auth provider (blocks 2)",
      "1 prod · 1 staging",
      "✅ complete",
      "## Not on any roadmap milestone",
    ]) {
      assert.ok(contains(page, needle));
    }
  }
  test_at_risk_and_no_data(): any {
    let _: any, s: any;
    adr.set_status(this.d, "1", "accepted");
    [_, s] = this.run_status(1, Date.UTC(2027, 1 - 1, 20));
    assert.deepEqual(s.milestones[0].state, "at risk");
    [_, s] = this.run_status(0);
    assert.ok(contains(s.milestones[0].state, "no forecast"));
  }
}
test("Status roadmap_order_ranks_the_planner", () => {
  const group = new Status();
  try {
    group.setUp?.();
    group.test_roadmap_order_ranks_the_planner();
  } finally {
    group.tearDown?.();
  }
});
test("Status view", () => {
  const group = new Status();
  try {
    group.setUp?.();
    group.test_view();
  } finally {
    group.tearDown?.();
  }
});
test("Status at_risk_and_no_data", () => {
  const group = new Status();
  try {
    group.setUp?.();
    group.test_at_risk_and_no_data();
  } finally {
    group.tearDown?.();
  }
});
test("throughput ignores runner sessions", () => {
  const date = "2026-12-18";
  assert.equal(
    rmod.throughput(
      [
        { kind: "session", date },
        { kind: "ticket", date },
      ],
      Date.parse(date),
    ),
    0.25,
  );
});
