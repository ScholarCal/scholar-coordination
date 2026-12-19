import * as fs from "node:fs";
import * as paths from "node:path";
import * as dag from "../skills/scholar-coordination/scripts/dag.ts";
import * as tr from "../skills/scholar-coordination/scripts/tracker.ts";
import {
  hasValue,
  contains,
  valuesOf,
  entries,
  compare,
  enumerate,
  fileHandle,
  runProcess,
} from "../skills/scholar-coordination/scripts/utils.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { FakeGitHub } from "./fake_gh.ts";
import { temporary } from "./fixture.ts";

export const T: any = tr.tracker_cfg(
  { tracker: { project: "acme" } },
  "/x/acme",
);
export function statuses(gh: any, n: any): any {
  return [
    ...valuesOf(gh.issue(n).labels).filter((l: any) => l.startsWith("status:")),
  ].sort(compare);
}
class Config {
  [key: string]: any;
  test_session_label_and_pattern(): void {
    assert.deepEqual(tr.session_label(T, 3), "acme-03");
    assert.ok(tr.session_re(T).exec("acme-12"));
    assert.ok(!tr.session_re(T).exec("lane:03"));
  }
  test_infer_from_worktree_name(): void {
    let d: any, wt: any, env: any;
    d = temporary().name;
    try {
      wt = paths.join(d, "acme-07");
      runProcess(["git", "init", "-q", wt], { check: true });
      env = process.env.LANE_SESSION;
      delete process.env.LANE_SESSION;
      try {
        assert.deepEqual(tr.infer_session(T, wt), "07");
      } finally {
        if (hasValue(env)) {
          process.env.LANE_SESSION = env;
        }
      }
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
}
test("Config session_label_and_pattern", () => {
  const group = new Config();
  try {
    group.setUp?.();
    group.test_session_label_and_pattern();
  } finally {
    group.tearDown?.();
  }
});
test("Config infer_from_worktree_name", () => {
  const group = new Config();
  try {
    group.setUp?.();
    group.test_infer_from_worktree_name();
  } finally {
    group.tearDown?.();
  }
});

class Claims {
  [key: string]: any;
  setUp(): void {
    this.gh = new FakeGitHub();
    this.gh.seed(1, "Story one", ["type:story", "status:todo"]);
  }
  test_failure_requeues_and_replaces_attempt(): void {
    let count: any, lane: any, labels: any;
    for ([count, lane] of valuesOf(enumerate(["gemini-a", "codex-2"], 1))) {
      tr.claim(this.gh, T, 1, "03");
      assert.throws(() => {
        tr.fail_ticket(this.gh, T, 1, "04", lane, "failed");
      }, tr.Fail);
      tr.fail_ticket(this.gh, T, 1, "03", lane, "failed");
      assert.deepEqual(statuses(this.gh, 1), ["status:todo"]);
      labels = this.gh.issue(1).labels;
      assert.deepEqual(
        valuesOf(labels).filter((l: any) => l.startsWith("attempt:")),
        [`attempt:${count}`],
      );
      assert.ok(contains(labels, `failed-lane:${lane}`));
      assert.ok(!contains(labels, "acme-03"));
    }
  }
  test_claim_sets_label_and_status(): void {
    let r: any;
    r = tr.claim(this.gh, T, 1, "03");
    assert.ok(hasValue(r.claimed));
    assert.ok(contains(this.gh.issue(1).labels, "acme-03"));
    assert.deepEqual(statuses(this.gh, 1), ["status:in-progress"]);
  }
  test_cannot_claim_someone_elses(): void {
    tr.claim(this.gh, T, 1, "03");
    assert.throws(() => {
      tr.claim(this.gh, T, 1, "04");
    }, new RegExp("claimed by acme-03"));
  }
  test_race_earliest_claim_comment_wins(): void {
    let r: any;
    this.gh.comment(1, "<!-- lane:claim acme-04 aaaa -->");
    r = tr.claim(this.gh, T, 1, "03");
    assert.deepEqual([r.claimed, r.winner], [false, "acme-04"]);
    assert.ok(!contains(this.gh.issue(1).labels, "acme-03"));
    this.gh.add_labels(1, ["acme-04"]);
    assert.deepEqual(tr.claim_winner(this.gh.comments(1)), "acme-04");
  }
  test_race_later_claimer_loses(): void {
    const other_session = (n: any, _c: any) => {
      this.gh.comment(n, "<!-- lane:claim acme-04 bbbb -->");
    };
    this.gh.on_comment = other_session;
    assert.ok(hasValue(tr.claim(this.gh, T, 1, "03").claimed));
    assert.deepEqual(tr.claim_winner(this.gh.comments(1)), "acme-03");
  }
  test_release_then_reclaim(): void {
    tr.claim(this.gh, T, 1, "03");
    tr.set_status(this.gh, T, 1, "todo", "03", "handing back", undefined, true);
    assert.deepEqual(tr.holders(T, this.gh.issue(1)), []);
    assert.ok(hasValue(tr.claim(this.gh, T, 1, "05").claimed));
    assert.deepEqual(tr.claim_winner(this.gh.comments(1)), "acme-05");
  }
  test_one_active_ticket_per_session(): void {
    this.gh.seed(2, "Story two", ["type:story", "status:todo"]);
    tr.claim(this.gh, T, 1, "03");
    assert.throws(() => {
      tr.claim(this.gh, T, 2, "03");
    }, new RegExp("already holds #1"));
  }
  test_only_todo_is_claimable(): void {
    this.gh.seed(3, "Blocked", ["status:blocked"]);
    assert.throws(() => {
      tr.claim(this.gh, T, 3, "03");
    }, new RegExp("is blocked"));
  }
}
test("Claims failure_requeues_and_replaces_attempt", () => {
  const group = new Claims();
  try {
    group.setUp?.();
    group.test_failure_requeues_and_replaces_attempt();
  } finally {
    group.tearDown?.();
  }
});
test("Claims claim_sets_label_and_status", () => {
  const group = new Claims();
  try {
    group.setUp?.();
    group.test_claim_sets_label_and_status();
  } finally {
    group.tearDown?.();
  }
});
test("Claims cannot_claim_someone_elses", () => {
  const group = new Claims();
  try {
    group.setUp?.();
    group.test_cannot_claim_someone_elses();
  } finally {
    group.tearDown?.();
  }
});
test("Claims race_earliest_claim_comment_wins", () => {
  const group = new Claims();
  try {
    group.setUp?.();
    group.test_race_earliest_claim_comment_wins();
  } finally {
    group.tearDown?.();
  }
});
test("Claims race_later_claimer_loses", () => {
  const group = new Claims();
  try {
    group.setUp?.();
    group.test_race_later_claimer_loses();
  } finally {
    group.tearDown?.();
  }
});
test("Claims release_then_reclaim", () => {
  const group = new Claims();
  try {
    group.setUp?.();
    group.test_release_then_reclaim();
  } finally {
    group.tearDown?.();
  }
});
test("Claims one_active_ticket_per_session", () => {
  const group = new Claims();
  try {
    group.setUp?.();
    group.test_one_active_ticket_per_session();
  } finally {
    group.tearDown?.();
  }
});
test("Claims only_todo_is_claimable", () => {
  const group = new Claims();
  try {
    group.setUp?.();
    group.test_only_todo_is_claimable();
  } finally {
    group.tearDown?.();
  }
});

class Workflow {
  [key: string]: any;
  setUp(): void {
    this.gh = new FakeGitHub();
    this.gh.seed(1, "Story", ["type:story", "status:todo"]);
    tr.claim(this.gh, T, 1, "03");
  }
  test_happy_path(): void {
    let st: any;
    for (st of ["testing", "merging"]) {
      tr.set_status(this.gh, T, 1, st, "03", undefined, 42);
      assert.ok(contains(this.gh.issue(1).labels, "acme-03"));
    }
    tr.set_status(this.gh, T, 1, "merged", "00", undefined, 42);
    assert.deepEqual(tr.holders(T, this.gh.issue(1)), []);
    assert.deepEqual(this.gh.issue(1).state, "open");
    tr.set_status(this.gh, T, 1, "deployed", "00");
    tr.set_status(this.gh, T, 1, "done", "00", "reviewed");
    assert.deepEqual(
      [this.gh.issue(1).state, statuses(this.gh, 1)],
      ["closed", ["status:done"]],
    );
  }
  test_testing_can_send_back(): void {
    tr.set_status(this.gh, T, 1, "testing", "03");
    tr.set_status(this.gh, T, 1, "in-progress", "03", "e2e failed");
    assert.deepEqual(statuses(this.gh, 1), ["status:in-progress"]);
  }
  test_illegal_transition(): void {
    assert.throws(() => {
      tr.set_status(this.gh, T, 1, "deployed", "00");
    }, new RegExp("isn't allowed"));
  }
  test_sessions_cannot_merge_or_close(): void {
    let st: any;
    tr.set_status(this.gh, T, 1, "merging", "03");
    for (st of ["merged", "cancelled"]) {
      assert.throws(() => {
        tr.set_status(this.gh, T, 1, st, "03");
      }, new RegExp("only the coordinator"));
    }
  }
  test_blocked_needs_note(): void {
    assert.throws(() => {
      tr.set_status(this.gh, T, 1, "blocked", "03");
    }, new RegExp("--note"));
    tr.set_status(this.gh, T, 1, "blocked", "03", "waits on #9");
    assert.ok(contains(this.gh.issue(1).labels, "acme-03"));
  }
  test_cancel_closes_not_planned(): void {
    let i: any;
    tr.set_status(this.gh, T, 1, "cancelled", "00");
    i = this.gh._issues[1];
    assert.deepEqual([i.state, i.state_reason], ["closed", "not_planned"]);
  }
  test_close_on_merged(): void {
    let t: any;
    t = { ...T, close_on: "merged" };
    tr.set_status(this.gh, t, 1, "merging", "03");
    tr.set_status(this.gh, t, 1, "merged", "00");
    assert.deepEqual(this.gh.issue(1).state, "closed");
  }
}
test("Workflow happy_path", () => {
  const group = new Workflow();
  try {
    group.setUp?.();
    group.test_happy_path();
  } finally {
    group.tearDown?.();
  }
});
test("Workflow testing_can_send_back", () => {
  const group = new Workflow();
  try {
    group.setUp?.();
    group.test_testing_can_send_back();
  } finally {
    group.tearDown?.();
  }
});
test("Workflow illegal_transition", () => {
  const group = new Workflow();
  try {
    group.setUp?.();
    group.test_illegal_transition();
  } finally {
    group.tearDown?.();
  }
});
test("Workflow sessions_cannot_merge_or_close", () => {
  const group = new Workflow();
  try {
    group.setUp?.();
    group.test_sessions_cannot_merge_or_close();
  } finally {
    group.tearDown?.();
  }
});
test("Workflow blocked_needs_note", () => {
  const group = new Workflow();
  try {
    group.setUp?.();
    group.test_blocked_needs_note();
  } finally {
    group.tearDown?.();
  }
});
test("Workflow cancel_closes_not_planned", () => {
  const group = new Workflow();
  try {
    group.setUp?.();
    group.test_cancel_closes_not_planned();
  } finally {
    group.tearDown?.();
  }
});
test("Workflow close_on_merged", () => {
  const group = new Workflow();
  try {
    group.setUp?.();
    group.test_close_on_merged();
  } finally {
    group.tearDown?.();
  }
});

class Create {
  [key: string]: any;
  test_hierarchy_and_inheritance(): void {
    let gh: any, e: any, s: any, k: any, si: any, ki: any, l: any;
    gh = new FakeGitHub();
    gh.create_milestone("M1");
    e = tr.create(gh, T, "epic", "Billing", {
      key: "billing",
      milestone: "M1",
    });
    s = tr.create(gh, T, "story", "Invoices", {
      epic: "billing",
      feature: "invoicing",
      size: "M",
      priority: "p1",
      depends: "#99",
      lane: "4",
    });
    k = tr.create(gh, T, "task", "PDF export", { story: s.issue });
    [si, ki] = [gh.issue(s.issue), gh.issue(k.issue)];
    assert.deepEqual(si.milestone, "M1");
    for (l of [
      "type:story",
      "epic:billing",
      "feature:invoicing",
      "size:M",
      "priority:p1",
      "lane:04",
      "status:todo",
    ]) {
      assert.ok(contains(si.labels, l));
    }
    for (l of [
      "type:task",
      "epic:billing",
      "feature:invoicing",
      "lane:04",
      "priority:p1",
      "status:todo",
    ]) {
      assert.ok(contains(ki.labels, l));
    }
    assert.deepEqual(ki.milestone, "M1");
    assert.ok(contains(si.body, `Parent: #${e.issue}`));
    assert.ok(contains(si.body, "Depends on: #99"));
    assert.ok(contains(ki.body, `Parent: #${s.issue}`));
    assert.deepEqual(gh.subs, [
      [e.issue, si.id],
      [s.issue, ki.id],
    ]);
  }
  test_label_milestones(): void {
    let gh: any, t: any, s: any;
    gh = new FakeGitHub();
    t = { ...T, milestone_mode: "label" };
    tr.create(gh, t, "epic", "Billing", { key: "billing", milestone: "M6" });
    s = tr.create(gh, t, "story", "Invoices", { epic: "billing" });
    assert.ok(contains(gh.issue(s.issue).labels, "milestone:M6"));
    assert.equal(gh.issue(s.issue).milestone, null);
  }
  test_missing_epic(): void {
    assert.throws(() => {
      tr.create(new FakeGitHub(), T, "story", "x", { epic: "nope" });
    }, new RegExp("no epic issue"));
  }
}
test("Create hierarchy_and_inheritance", () => {
  const group = new Create();
  try {
    group.setUp?.();
    group.test_hierarchy_and_inheritance();
  } finally {
    group.tearDown?.();
  }
});
test("Create label_milestones", () => {
  const group = new Create();
  try {
    group.setUp?.();
    group.test_label_milestones();
  } finally {
    group.tearDown?.();
  }
});
test("Create missing_epic", () => {
  const group = new Create();
  try {
    group.setUp?.();
    group.test_missing_epic();
  } finally {
    group.tearDown?.();
  }
});

class Board {
  [key: string]: any;
  test_counts_claims_stale_and_odd(): void {
    let gh: any, b: any, rows: any, odd: any;
    gh = new FakeGitHub();
    gh.seed(
      1,
      "a",
      ["epic:billing", "status:in-progress", "acme-03"],
      undefined,
      undefined,
      undefined,
      "2026-11-20T00:00:00Z",
    );
    gh.seed(2, "b", ["epic:billing", "status:todo"]);
    gh.seed(3, "c", ["epic:auth", "status:merged", "acme-04"]);
    gh.seed(4, "d", ["epic:auth", "status:todo", "status:testing"]);
    gh.seed(5, "e", ["epic:auth"], "closed");
    b = tr.board(gh, T, undefined, undefined, Date.UTC(2026, 11 - 1, 26));
    rows = Object.fromEntries(b.rows.map((r: any) => [r.epic, r]));
    assert.deepEqual([rows.billing["in-progress"], rows.billing.todo], [1, 1]);
    assert.deepEqual(rows.auth.done, 1);
    assert.deepEqual(
      b.stale.map((s: any) => s.issue),
      [1],
    );
    odd = Object.fromEntries(b.odd.map((o: any) => [o.issue, o.why]));
    assert.ok(contains(odd[3], "still claimed"));
    assert.ok(contains(odd[4], "2 status labels"));
    assert.ok(contains(tr.render_board(b), "| **all** |"));
  }
}
test("Board counts_claims_stale_and_odd", () => {
  const group = new Board();
  try {
    group.setUp?.();
    group.test_counts_claims_stale_and_odd();
  } finally {
    group.tearDown?.();
  }
});

class DagIntegration {
  [key: string]: any;
  CFG = { session_label_re: tr.session_re(T).source };
  issue(n: any, labels: any, body: any = "", state: any = "OPEN"): any {
    return {
      number: n,
      title: `T${n}`,
      labels: labels,
      state: state,
      assignees: [],
      body: body,
    };
  }
  test_status_labels_drive_the_queue(): void {
    let issues: any, r: any, n: any;
    issues = [
      this.issue(1, ["type:story", "status:merged"]),
      this.issue(2, ["type:story", "status:todo"], "Depends on: #1"),
      this.issue(3, ["type:story", "status:testing", "acme-03"]),
      this.issue(4, ["type:story", "status:blocked"]),
      this.issue(5, ["type:story", "status:todo"], "Depends on: #3"),
    ];
    r = dag.build_queue(
      dag.stories_from_issues(issues, this.CFG),
      issues,
      [],
      {},
      undefined,
      this.CFG,
    );
    n = r.nodes;
    assert.deepEqual(n["#1"].status, "done");
    assert.ok(hasValue(n["#2"].ready));
    assert.deepEqual(
      [n["#3"].status, n["#3"].claimedBy],
      ["in-progress", ["acme-03"]],
    );
    assert.ok(!hasValue(n["#4"].ready));
    assert.deepEqual(n["#4"].unmet[0].dep, "status:blocked");
    assert.ok(!hasValue(n["#5"].ready));
    assert.ok(contains(dag.render_report(r), "🔒 acme-03"));
  }
  test_claimed_but_blocked_counts_as_blocked(): void {
    let issues: any, n: any;
    issues = [this.issue(1, ["type:story", "status:blocked", "acme-02"])];
    n = dag.build_queue(
      dag.stories_from_issues(issues, this.CFG),
      issues,
      [],
      {},
      undefined,
      this.CFG,
    ).nodes["#1"];
    assert.deepEqual(
      [n.status, n.ready, n.claimedBy],
      ["todo", false, ["acme-02"]],
    );
    assert.deepEqual(n.unmet[0].dep, "status:blocked");
  }
  test_story_with_tasks_is_a_container(): void {
    let issues: any, r: any, n: any;
    issues = [
      this.issue(1, ["type:story"], "Depends on: #9"),
      this.issue(2, ["type:task"], "Parent: #1"),
      this.issue(3, ["type:task"], "Parent: #1\nDepends on: #2"),
      this.issue(9, ["type:story"]),
      this.issue(4, ["type:story"], "Depends on: #1"),
    ];
    r = dag.build_queue(dag.stories_from_issues(issues), issues, [], {});
    n = r.nodes;
    assert.ok(hasValue(n["#1"].container));
    assert.ok(!hasValue(n["#1"].ready));
    assert.ok(!hasValue(n["#2"].ready));
    assert.deepEqual([...valuesOf(n["#2"].dependsOn)].sort(compare), ["#9"]);
    assert.deepEqual(n["#9"].weight, 4);
    assert.deepEqual(
      entries(n)
        .filter(([i, x]: any) => hasValue(x.ready))
        .map(([i, x]: any) => i),
      ["#9"],
    );
  }
  test_container_done_when_tasks_done(): void {
    let issues: any, r: any;
    issues = [
      this.issue(1, ["type:story"]),
      this.issue(2, ["type:task", "status:done"], "Parent: #1", {
        state: "CLOSED",
      }),
      this.issue(3, ["type:story"], "Depends on: #1"),
    ];
    r = dag.build_queue(dag.stories_from_issues(issues), issues, [], {});
    assert.deepEqual(r.nodes["#1"].status, "done");
    assert.ok(hasValue(r.nodes["#3"].ready));
  }
  test_epic_slug_dependency(): void {
    let issues: any, r: any;
    issues = [
      this.issue(1, ["type:story", "epic:billing"]),
      this.issue(2, ["type:story"], "Depends on: epic:billing"),
    ];
    r = dag.build_queue(dag.stories_from_issues(issues), issues, [], {});
    assert.deepEqual(r.nodes["#2"].dependsOn, ["#1"]);
  }
}
test("DagIntegration status_labels_drive_the_queue", () => {
  const group = new DagIntegration();
  try {
    group.setUp?.();
    group.test_status_labels_drive_the_queue();
  } finally {
    group.tearDown?.();
  }
});
test("DagIntegration claimed_but_blocked_counts_as_blocked", () => {
  const group = new DagIntegration();
  try {
    group.setUp?.();
    group.test_claimed_but_blocked_counts_as_blocked();
  } finally {
    group.tearDown?.();
  }
});
test("DagIntegration story_with_tasks_is_a_container", () => {
  const group = new DagIntegration();
  try {
    group.setUp?.();
    group.test_story_with_tasks_is_a_container();
  } finally {
    group.tearDown?.();
  }
});
test("DagIntegration container_done_when_tasks_done", () => {
  const group = new DagIntegration();
  try {
    group.setUp?.();
    group.test_container_done_when_tasks_done();
  } finally {
    group.tearDown?.();
  }
});
test("DagIntegration epic_slug_dependency", () => {
  const group = new DagIntegration();
  try {
    group.setUp?.();
    group.test_epic_slug_dependency();
  } finally {
    group.tearDown?.();
  }
});

class Cleanup {
  [key: string]: any;
  git(...a: any[]): any {
    const { cwd } = a.pop();
    return runProcess(["git", ...valuesOf(a)], {
      cwd: cwd,
      check: true,
      capture_output: true,
      text: true,
    }).stdout.trim();
  }
  setUp(): void {
    let d: any, k: any, v: any;
    this.tmp = temporary();
    d = this.tmp.name;
    [this.origin, this.main] = [
      paths.join(d, "origin.git"),
      paths.join(d, "acme"),
    ];
    this.git("init", "-q", "--bare", "-b", "integration", this.origin, {
      cwd: d,
    });
    this.git("clone", "-q", this.origin, this.main, { cwd: d });
    for ([k, v] of [
      ["user.email", "t@example.com"],
      ["user.name", "t"],
    ]) {
      this.git("config", k, v, { cwd: this.main });
    }
    this.git("switch", "-q", "-c", "integration", { cwd: this.main });
    this.git("commit", "-q", "--allow-empty", "-m", "init", { cwd: this.main });
    this.git("push", "-q", "origin", "integration", { cwd: this.main });
    this.wt = paths.join(d, "acme-03");
    this.git(
      "worktree",
      "add",
      "-q",
      "-b",
      "e1-s1",
      this.wt,
      "origin/integration",
      { cwd: this.main },
    );
    this.git("commit", "-q", "--allow-empty", "-m", "work", { cwd: this.wt });
  }
  tearDown(): void {
    this.tmp.cleanup();
  }
  test_refuses_dirty_or_unmerged(): void {
    let fh: any;
    fh = fileHandle(paths.join(this.wt, "x.txt"), "w");
    fh.write("wip");
    assert.throws(() => {
      tr.cleanup(
        this.wt,
        "integration",
        undefined,
        undefined,
        (b: any, c: any) => true,
      );
    }, new RegExp("uncommitted"));
    fs.unlinkSync(paths.join(this.wt, "x.txt"));
    assert.throws(() => {
      tr.cleanup(
        this.wt,
        "integration",
        undefined,
        undefined,
        (b: any, c: any) => false,
      );
    }, new RegExp("no merged PR"));
  }
  test_reset_keeps_worktree(): void {
    let r: any;
    r = tr.cleanup(
      this.wt,
      "integration",
      undefined,
      undefined,
      (b: any, c: any) => true,
    );
    assert.deepEqual(r.branch, "e1-s1");
    assert.deepEqual(
      this.git("branch", "--show-current", { cwd: this.wt }),
      "",
    );
    assert.ok(
      !contains(
        this.git("branch", "--list", "e1-s1", { cwd: this.main }),
        "e1-s1",
      ),
    );
  }
  test_remove_worktree(): void {
    tr.cleanup(
      this.wt,
      "integration",
      true,
      undefined,
      (b: any, c: any) => true,
    );
    assert.ok(!fs.existsSync(this.wt));
    assert.throws(() => {
      tr.cleanup(
        this.main,
        "integration",
        true,
        undefined,
        (b: any, c: any) => true,
      );
    }, new RegExp("main checkout"));
  }
}
test("Cleanup refuses_dirty_or_unmerged", () => {
  const group = new Cleanup();
  try {
    group.setUp?.();
    group.test_refuses_dirty_or_unmerged();
  } finally {
    group.tearDown?.();
  }
});
test("Cleanup reset_keeps_worktree", () => {
  const group = new Cleanup();
  try {
    group.setUp?.();
    group.test_reset_keeps_worktree();
  } finally {
    group.tearDown?.();
  }
});
test("Cleanup remove_worktree", () => {
  const group = new Cleanup();
  try {
    group.setUp?.();
    group.test_remove_worktree();
  } finally {
    group.tearDown?.();
  }
});
