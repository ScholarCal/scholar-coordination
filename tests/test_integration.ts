import * as paths from "node:path";
import * as dag from "../skills/scholar-coordination/scripts/dag.ts";
import * as tr from "../skills/scholar-coordination/scripts/tracker.ts";
import * as wq from "../skills/scholar-coordination/scripts/work_queue.ts";
import {
  hasValue,
  contains,
  valuesOf,
  compare,
  fileHandle,
  runProcess,
} from "../skills/scholar-coordination/scripts/utils.ts";
import {
  type Row,
  state_dir,
  load_json,
} from "../skills/scholar-coordination/scripts/common.ts";
import { fail } from "../skills/scholar-coordination/scripts/args.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { FakeGitHub } from "./fake_gh.ts";
import { temporary } from "./fixture.ts";
const SCRIPTS = paths.resolve(
  import.meta.dirname,
  "../skills/scholar-coordination/scripts",
);

class TrackerDrivesThePlanner {
  [key: string]: any;
  setUp(): void {
    let gh: any, createRecord: any;
    this.tmp = temporary();
    [this.home, this.old_home] = [this.tmp.name, process.env.HOME ?? null];
    process.env.HOME = this.home;
    this.repo = paths.join(this.tmp.name, "acme");
    runProcess(["git", "init", "-q", this.repo], { check: true });
    runProcess([process.execPath, paths.join(SCRIPTS, "init.ts"), this.repo], {
      check: true,
    });
    this.t = tr.tracker_cfg({ tracker: { project: "acme" } }, this.repo);
    gh = this.gh = new FakeGitHub();
    gh.create_milestone("M1 — Foundation");
    gh.create_milestone("M2 — Billing");
    createRecord = (kind: any, title: any, kw: Row = {}) =>
      tr.create(gh, this.t, kind, title, { ...kw }).issue;
    this.auth = createRecord("epic", "Accounts and sign-in", {
      key: "auth",
      milestone: "M1 — Foundation",
    });
    this.billing = createRecord("epic", "Billing", {
      key: "billing",
      milestone: "M2 — Billing",
    });
    gh.add_labels(this.billing, ["lane:02"]);
    this.A = createRecord("story", "Sign-up", {
      epic: "auth",
      lane: "01",
      size: "M",
      priority: "p1",
    });
    this.B = createRecord("story", "Plans table", {
      epic: "billing",
      size: "S",
      priority: "p2",
    });
    this.C = createRecord("story", "Invoices", {
      epic: "billing",
      size: "L",
      priority: "p1",
    });
    this.C1 = createRecord("task", "Invoice model", {
      story: this.C,
      size: "S",
    });
    this.C2 = createRecord("task", "Invoice PDF", {
      story: this.C,
      size: "M",
      depends: `#${this.C1}`,
    });
    this.D = createRecord("story", "Plan picker at sign-up", {
      epic: "auth",
      lane: "01",
      depends: `#${this.B}`,
    });
    this.E = createRecord("story", "Launch checklist", {
      epic: "billing",
      depends: "milestone:M1",
    });
  }
  tearDown(): void {
    if (this.old_home != null) {
      process.env.HOME = this.old_home;
    }
    this.tmp.cleanup();
  }
  plan(kw: Row = {}): any {
    return wq.compute(
      this.repo,
      kw.lanes,
      undefined,
      undefined,
      wq.data_from_issues(this.gh.issues("all")),
      kw.focus,
    )[0];
  }
  test_failure_to_dispatch(): void {
    let routing: any, lane: any, data: any, job: any, fh: any;

    routing = load_json(paths.join(state_dir(this.repo), "routing.json"));
    this.gh.add_labels(this.A, ["kind:docs"]);
    for (lane of ["gemini-a", "codex-1", "codex-2", "claude"]) {
      data = wq.data_from_issues(this.gh.issues("all"));
      [job] = wq.jobs(this.plan(), data, routing, {}, this.repo, ["01"]);
      assert.deepEqual(job.lane, lane);
      assert.ok(
        contains(job.prompt, lane === "gemini-a" ? "GEMINI.md" : "AGENTS.md"),
      );
      if (lane === "claude") {
        break;
      }
      tr.claim(this.gh, this.t, this.A, "01");
      tr.main(
        [
          "--repo",
          this.repo,
          "--session",
          "01",
          "fail",
          String(this.A),
          "--lane",
          lane,
          "--note",
          "red tests",
        ],
        this.gh,
      );
    }
    fh = fileHandle(paths.join(state_dir(this.repo), "ledger.jsonl"));
    assert.deepEqual(
      valuesOf(fh).map((line: any) => JSON.parse(line).attempt),
      [1, 2, 3],
    );
  }
  test_hierarchy_milestones_and_lanes(): void {
    let r: any, n: any, ready: any, report: any;
    r = this.plan();
    n = (i: any) => r.nodes[`#${i}`];
    assert.ok(!contains(r.nodes, `#${this.auth}`));
    assert.ok(hasValue(n(this.C).container));
    assert.ok(hasValue(n(this.C1).ready));
    assert.ok(!hasValue(n(this.C2).ready));
    assert.deepEqual(
      [n(this.B).lane, n(this.B).laneSource],
      ["02", "epic-issue"],
    );
    assert.deepEqual(n(this.C1).lane, "02");
    assert.deepEqual(n(this.B).milestone, "M2 — Billing");
    assert.deepEqual(n(this.B).msRank, 0);
    assert.deepEqual(n(this.C1).msRank, 1);
    assert.ok(!hasValue(n(this.E).ready));
    assert.deepEqual(n(this.E).unmet[0].dep, "milestone:M1");
    assert.deepEqual(
      [...valuesOf(n(this.E).dependsOn)].sort(compare),
      [...[`#${this.A}`, `#${this.D}`]].sort(compare),
    );
    ready = valuesOf(
      [
        ...Object.values<any>(r.nodes).filter((x: any) => hasValue(x.ready)),
      ].sort(dag.score_key),
    ).map((x: any) => x.id);
    assert.deepEqual(ready.slice(0, 2), [`#${this.B}`, `#${this.A}`]);
    report = dag.render_report(r);
    assert.ok(contains(report, "## Milestones"));
    assert.ok(contains(report, "| M1 — Foundation |"));
  }
  test_claims_and_statuses_flow_back_into_the_plan(): void {
    let data: any, got: any, r: any, st: any, who: any;
    data = () => wq.data_from_issues(this.gh.issues("all"));
    got = tr.next_ticket(
      this.gh,
      this.t,
      "02",
      this.repo,
      undefined,
      undefined,
      undefined,
      undefined,
      data(),
    );
    assert.deepEqual([got.claimed, got.issue], [true, this.B]);
    r = this.plan();
    assert.deepEqual(
      [r.nodes[`#${this.B}`].status, r.nodes[`#${this.B}`].claimedBy],
      ["in-progress", ["acme-02"]],
    );
    assert.ok(
      !hasValue(
        tr.next_ticket(
          this.gh,
          this.t,
          "02",
          this.repo,
          undefined,
          undefined,
          undefined,
          undefined,
          data(),
        ).claimed,
      ),
    );
    assert.ok(
      !hasValue(
        tr.next_ticket(
          this.gh,
          this.t,
          "03",
          this.repo,
          undefined,
          undefined,
          undefined,
          "M2",
          data(),
        ).claimed,
      ),
    );
    got = tr.next_ticket(
      this.gh,
      this.t,
      "03",
      this.repo,
      ["01", "03"],
      undefined,
      undefined,
      "M2",
      data(),
    );
    assert.deepEqual(got.issue, this.C1);
    for ([st, who] of [
      ["testing", "02"],
      ["merging", "02"],
      ["merged", "00"],
    ]) {
      tr.set_status(this.gh, this.t, this.B, st, who);
    }
    r = this.plan();
    assert.deepEqual(r.nodes[`#${this.B}`].status, "done");
    assert.ok(hasValue(r.nodes[`#${this.D}`].ready));
    tr.set_status(
      this.gh,
      this.t,
      this.D,
      "blocked",
      "00",
      "waits on legal copy",
    );
    assert.ok(!hasValue(this.plan().nodes[`#${this.D}`].ready));
  }
  test_focus_limits_assignments(): void {
    let r: any, assigned: any;
    r = this.plan({ focus: "M1" });
    assert.deepEqual(
      [...new Set([`#${this.A}`, `#${this.B}`, `#${this.D}`])].every((x) =>
        new Set<any>(valuesOf(r.focus)).has(x),
      ),
      true,
    );
    assert.ok(!contains(r.focus, `#${this.C1}`));
    assigned = new Set<any>(
      r.assignments.filter((a: any) => hasValue(a.id)).map((a: any) => a.id),
    );
    assert.ok(!contains(assigned, `#${this.C1}`));
  }
}
test("TrackerDrivesThePlanner failure_to_dispatch", () => {
  const group = new TrackerDrivesThePlanner();
  try {
    group.setUp?.();
    group.test_failure_to_dispatch();
  } finally {
    group.tearDown?.();
  }
});
test("TrackerDrivesThePlanner hierarchy_milestones_and_lanes", () => {
  const group = new TrackerDrivesThePlanner();
  try {
    group.setUp?.();
    group.test_hierarchy_milestones_and_lanes();
  } finally {
    group.tearDown?.();
  }
});
test("TrackerDrivesThePlanner claims_and_statuses_flow_back_into_the_plan", () => {
  const group = new TrackerDrivesThePlanner();
  try {
    group.setUp?.();
    group.test_claims_and_statuses_flow_back_into_the_plan();
  } finally {
    group.tearDown?.();
  }
});
test("TrackerDrivesThePlanner focus_limits_assignments", () => {
  const group = new TrackerDrivesThePlanner();
  try {
    group.setUp?.();
    group.test_focus_limits_assignments();
  } finally {
    group.tearDown?.();
  }
});
