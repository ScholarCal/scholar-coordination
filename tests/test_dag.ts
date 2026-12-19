import * as fs from "node:fs";
import * as paths from "node:path";
import * as dag from "../skills/scholar-coordination/scripts/dag.ts";
import * as work_queue from "../skills/scholar-coordination/scripts/work_queue.ts";
import {
  hasValue,
  contains,
  valuesOf,
  entries,
  compare,
  range,
  fileHandle,
  runProcess,
} from "../skills/scholar-coordination/scripts/utils.ts";
import { type Row } from "../skills/scholar-coordination/scripts/common.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { temporary } from "./fixture.ts";
const SCRIPTS = paths.resolve(
  import.meta.dirname,
  "../skills/scholar-coordination/scripts",
);

export function heading(
  id_: any,
  issue: any,
  deps: any,
  extra: any = "size:M · priority:p1",
): any {
  return `### ${id_} ([#${issue}](../../../issues/${issue})) — Title of ${id_} · ${extra} · depends on: ${deps}`;
}
export function issue(
  number: any,
  title: any,
  labels: any = [],
  state: any = "OPEN",
  body: any = "",
): any {
  return {
    number: number,
    title: title,
    labels: [...valuesOf(labels)],
    state: state,
    assignees: [],
    body: body,
  };
}
export function pr(
  number: any,
  title: any,
  body: any,
  state: any = "MERGED",
): any {
  return {
    number: number,
    title: title,
    body: body,
    state: state,
    mergedAt: state === "MERGED" ? "2026-11-20T00:00:00Z" : null,
  };
}
export function fixture(
  prs: any = [],
  closed: any = [],
  lanes: any = null,
): any {
  let md: any, stories: any, _: any, issues: any;

  md = valuesOf([
    heading("E01-S01", 1, "none", "size:L · priority:p2"),
    heading("E01-S02", 2, "E01-S01"),
    heading("E01-S03", 3, "E01-S01"),
    heading("E01-S04", 4, "E01-S02, E01-S03"),
    heading("E01-S05", 5, "E01-S04"),
    heading("E02-S01", 6, "none", "size:S · priority:p0"),
  ]).join("\n");
  [stories, _] = dag.parse_backlog(md);
  lanes = lanes || {};
  issues = valuesOf(stories).map((s: any) =>
    issue(
      s.issue,
      `${s.id}: x`,
      contains(lanes, s.issue) ? [`lane:${lanes[s.issue]}`] : [],
      contains(closed, s.issue) ? "CLOSED" : "OPEN",
    ),
  );
  return {
    stories: stories,
    issues: issues,
    prs: [...valuesOf(prs)],
    adrs: {},
  };
}
class Parsing {
  [key: string]: any;
  test_heading(): void {
    let s: any, problems: any;
    [s, problems] = dag.parse_heading(
      "### E16-S58 ([#598](../../../issues/598)) — The vendor portal · size:L · priority:p1 · depends on: E16-S50, E16-S52",
    );
    assert.deepEqual(problems, []);
    assert.deepEqual(
      [s.id, s.epic, s.issue, s.title, s.size, s.priority],
      ["E16-S58", 16, 598, "The vendor portal", "L", 1],
    );
    assert.deepEqual(
      s.deps.map((d: any) => d.story),
      ["E16-S50", "E16-S52"],
    );
  }
  test_brackets_and_semicolons(): void {
    let s: any, _: any;
    assert.deepEqual(
      dag.split_top_level("E26 (BudgetBar, Tile), ADR-0051; EPIC 29 (a, b)"),
      ["E26 (BudgetBar, Tile)", "ADR-0051", "EPIC 29 (a, b)"],
    );
    [s, _] = dag.parse_heading(
      heading(
        "E09-S50",
        1,
        "E26 (BudgetBar, Tile), ADR-0048 (decided: decision 5, 2026-11-21)",
      ),
    );
    assert.deepEqual(
      s.deps.map((d: any) => d.kind),
      ["epic", "adr"],
    );
  }
  test_continuations(): void {
    let s: any, _: any;
    [s, _] = dag.parse_heading(
      heading("E03-S51", 1, "E03-S50, ADR-0055, Conflicts 2, 3, 5 and 6"),
    );
    assert.deepEqual(
      s.deps.map((d: any) => d.raw),
      ["E03-S50", "ADR-0055", "Conflicts 2, 3, 5 and 6"],
    );
  }
  test_problems(): void {
    let md: any, stories: any, problems: any, whats: any, needle: any;
    md = valuesOf([
      "### E01-S01 Title with no link · size:S",
      "### Not a story",
      heading("E01-S02", 2, "none"),
      heading("E01-S02", 3, "none"),
    ]).join("\n");
    [stories, problems] = dag.parse_backlog(md);
    assert.deepEqual(
      valuesOf(stories).map((s: any) => s.id),
      ["E01-S01", "E01-S02"],
    );
    whats = valuesOf(valuesOf(problems).map((p: any) => p.what)).join("\n");
    for (needle of ["issue link", "no priority", "duplicate story id"]) {
      assert.ok(contains(whats, needle));
    }
  }
}
test("Parsing heading", () => {
  const group = new Parsing();
  try {
    group.setUp?.();
    group.test_heading();
  } finally {
    group.tearDown?.();
  }
});
test("Parsing brackets_and_semicolons", () => {
  const group = new Parsing();
  try {
    group.setUp?.();
    group.test_brackets_and_semicolons();
  } finally {
    group.tearDown?.();
  }
});
test("Parsing continuations", () => {
  const group = new Parsing();
  try {
    group.setUp?.();
    group.test_continuations();
  } finally {
    group.tearDown?.();
  }
});
test("Parsing problems", () => {
  const group = new Parsing();
  try {
    group.setUp?.();
    group.test_problems();
  } finally {
    group.tearDown?.();
  }
});

class Deps {
  [key: string]: any;
  test_kinds(): void {
    let cases: any, raw: any, kind: any, key: any, val: any, d: any;
    cases = {
      "E11-S52 (notice periods)": ["story", "story", "E11-S52"],
      "ADR-0086 §5": ["adr", "adr", "0086"],
      "EPIC 33 (new plan keys)": ["epic", "epic", 33],
      "EPIC 2": ["epic", "epic", 2],
      "E26 (TemplateCard port)": ["epic", "epic", 26],
      "#211": ["issue", "issue", 211],
    };
    for ([raw, [kind, key, val]] of entries(cases)) {
      d = dag.parse_dep(raw);
      assert.deepEqual([d.kind, d[key]], [kind, val], raw);
    }
    for (raw of [
      "the motions module",
      "Conflict 2",
      "EPIC 16 extension (approvals)",
      "EPIC 22's AI-provider ADR",
    ]) {
      assert.deepEqual(dag.parse_dep(raw)!.kind, "free", raw);
    }
    assert.equal(dag.parse_dep("none"), null);
  }
  test_adr_status(): void {
    assert.ok(
      dag
        .adr_status_from_file("# ADR\n\n- **Status:** Accepted — 2026-11-22\n")!
        .startsWith("Accepted"),
    );
  }
  test_satisfaction(): void {
    let md: any, r: any, n: any;
    md = valuesOf([
      heading("E01-S01", 1, "none"),
      heading("E02-S01", 2, "ADR-0001"),
      heading("E02-S02", 3, "ADR-0002 §4"),
      heading("E02-S03", 4, "EPIC 01"),
      heading("E02-S04", 5, "the motions module"),
    ]).join("\n");
    r = dag.build_queue(
      dag.parse_backlog(md)[0],
      valuesOf(range(1, 6)).map((n: any) => issue(n, `E0x-S0${n}: x`)),
      [],
      { "0001": "Accepted — 2026-11-22", "0002": "Proposed — needs decision" },
    );
    n = r.nodes;
    assert.ok(hasValue(n["E02-S01"].ready));
    assert.deepEqual(n["E02-S02"].unmet, [
      { dep: "ADR-0002", why: "Proposed", storyIds: [] },
    ]);
    assert.ok(!hasValue(n["E02-S03"].ready));
    assert.deepEqual(
      [n["E02-S03"].unmet[0].dep, n["E02-S03"].unmet[0].storyIds],
      ["EPIC 01", ["E01-S01"]],
    );
    assert.ok(hasValue(n["E02-S04"].ready));
    assert.deepEqual(r.unparsed, [
      { dep: "the motions module", ids: ["E02-S04"] },
    ]);
  }
}
test("Deps kinds", () => {
  const group = new Deps();
  try {
    group.setUp?.();
    group.test_kinds();
  } finally {
    group.tearDown?.();
  }
});
test("Deps adr_status", () => {
  const group = new Deps();
  try {
    group.setUp?.();
    group.test_adr_status();
  } finally {
    group.tearDown?.();
  }
});
test("Deps satisfaction", () => {
  const group = new Deps();
  try {
    group.setUp?.();
    group.test_satisfaction();
  } finally {
    group.tearDown?.();
  }
});

class Done {
  [key: string]: any;
  test_refs(): void {
    assert.deepEqual(
      dag.referenced_issues("Refs #598\n\nresolves #1027. Closes #3, #4"),
      [598, 1027, 3, 4],
    );
    assert.deepEqual(dag.referenced_issues("after #12 lands"), []);
  }
  test_partial_titles(): void {
    let t: any;
    for (t of [
      "feat(vendors): portal invites (E16-S58, part A)",
      "feat: the thing, part 1",
      "#865 (B): The org envelope",
      "E33-S16: The founding programme (the decided, pure part)",
    ]) {
      assert.ok(dag.is_partial_title(t), t);
    }
    assert.ok(
      !dag.is_partial_title(
        "feat(ledger): a statement of account for a sale (E09-S61)",
      ),
    );
  }
  test_issue_work(): void {
    let issues: any, prs: any, w: any;
    issues = Object.fromEntries(
      [
        issue(1, "a", undefined, "CLOSED"),
        issue(2, "b"),
        issue(3, "c"),
        issue(4, "d"),
        issue(5, "e"),
      ].map((i: any) => [i.number, i]),
    );
    prs = dag.index_prs([
      pr(10, "feat: b", "Refs #2"),
      pr(11, "feat: c (part A)", "Refs #3"),
      pr(12, "feat: d", "Refs #4"),
      pr(13, "feat: d, follow-up", "Refs #4", "OPEN"),
      pr(14, "feat: e", "Refs #5", "CLOSED"),
    ]);
    w = (n: any) => dag.issue_work(n, issues, prs);
    assert.deepEqual([w(1).status, w(1).mergedButOpen], ["done", false]);
    assert.deepEqual(
      [w(2).status, w(2).mergedButOpen, w(2).mergedPrs],
      ["done", true, [10]],
    );
    assert.deepEqual([w(3).status, w(3).partialPrs], ["todo", [11]]);
    assert.deepEqual([w(4).status, w(4).openPrs], ["in-progress", [13]]);
    assert.deepEqual(w(5).status, "todo");
  }
}
test("Done refs", () => {
  const group = new Done();
  try {
    group.setUp?.();
    group.test_refs();
  } finally {
    group.tearDown?.();
  }
});
test("Done partial_titles", () => {
  const group = new Done();
  try {
    group.setUp?.();
    group.test_partial_titles();
  } finally {
    group.tearDown?.();
  }
});
test("Done issue_work", () => {
  const group = new Done();
  try {
    group.setUp?.();
    group.test_issue_work();
  } finally {
    group.tearDown?.();
  }
});

class Graph {
  [key: string]: any;
  test_weight_and_depth(): void {
    let r: any, w: any;
    r = buildFixture(fixture(), { ...fixture() });
    w = (i: any) => [r.nodes[i].weight, r.nodes[i].depth];
    assert.deepEqual(w("E01-S01"), [4, 4]);
    assert.deepEqual(w("E01-S02"), [2, 3]);
    assert.deepEqual(w("E01-S04"), [1, 2]);
    assert.deepEqual(w("E01-S05"), [0, 1]);
    assert.deepEqual(w("E02-S01"), [0, 1]);
    assert.deepEqual(r.topBlockers[0], "E01-S01");
    assert.deepEqual(
      [
        ...entries(r.nodes)
          .filter(([i, n]: any) => hasValue(n.ready))
          .map(([i, n]: any) => i),
      ].sort(compare),
      ["E01-S01", "E02-S01"],
    );
  }
  test_unmet_grouped(): void {
    let r: any, g: any;
    r = buildFixture(fixture([pr(20, "feat: C", "Refs #3", "OPEN")], [1]), {
      ...fixture([pr(20, "feat: C", "Refs #3", "OPEN")], [1]),
    });
    assert.ok(hasValue(r.nodes["E01-S02"].ready));
    assert.deepEqual(r.nodes["E01-S03"].status, "in-progress");
    assert.deepEqual(
      valuesOf(r.nodes["E01-S04"].unmet).map((u: any) => u.dep),
      ["E01-S02", "E01-S03"],
    );
    g = r.blockedBy.filter((g: any) => g.dep === "E01-S03")[0] ?? null;
    assert.deepEqual([g.ids, g.why], [["E01-S04"], "in progress (#20)"]);
    assert.deepEqual(r.nodes["E01-S01"].weight, 0);
  }
  test_merged_but_open_and_partial(): void {
    let r: any;
    r = buildFixture(
      fixture([
        pr(30, "feat: A", "Refs #1"),
        pr(31, "feat: F (part A)", "Refs #6"),
      ]),
      {
        ...fixture([
          pr(30, "feat: A", "Refs #1"),
          pr(31, "feat: F (part A)", "Refs #6"),
        ]),
      },
    );
    assert.deepEqual(r.nodes["E01-S01"].status, "done");
    assert.ok(hasValue(r.nodes["E01-S02"].ready));
    assert.ok(hasValue(r.nodes["E02-S01"].ready));
    assert.deepEqual(r.mergedButOpen, [
      { issue: 1, title: "E01-S01: x", prs: [30], story: "E01-S01" },
    ]);
  }
  test_dangling(): void {
    let stories: any, _: any, r: any;
    [stories, _] = dag.parse_backlog(heading("E01-S01", 1, "E99-S99"));
    r = dag.build_queue(stories, [issue(1, "E01-S01: x")], [], {});
    assert.ok(
      contains(
        r.problems.map((p: any) => p.what),
        "dangling story id E99-S99",
      ),
    );
  }
  test_cycles(): void {
    let md: any, r: any;
    assert.deepEqual(
      dag.find_cycles({ a: ["b"], b: ["c"], c: ["a"], d: ["d"], e: ["a"] }),
      [["a", "b", "c"], ["d"]],
    );
    md = valuesOf([
      heading("E01-S01", 1, "E01-S02"),
      heading("E01-S02", 2, "E01-S01"),
    ]).join("\n");
    r = dag.build_queue(
      dag.parse_backlog(md)[0],
      [issue(1, "E01-S01: x"), issue(2, "E01-S02: y")],
      [],
      {},
    );
    assert.deepEqual(r.cycles, [["E01-S01", "E01-S02"]]);
    assert.ok(
      !Object.values<any>(r.nodes)
        .map((n: any) => n.ready)
        .some(hasValue),
    );
    assert.ok(contains(dag.render_report(r), "E01-S01 ⇄ E01-S02"));
  }
}
test("Graph weight_and_depth", () => {
  const group = new Graph();
  try {
    group.setUp?.();
    group.test_weight_and_depth();
  } finally {
    group.tearDown?.();
  }
});
test("Graph unmet_grouped", () => {
  const group = new Graph();
  try {
    group.setUp?.();
    group.test_unmet_grouped();
  } finally {
    group.tearDown?.();
  }
});
test("Graph merged_but_open_and_partial", () => {
  const group = new Graph();
  try {
    group.setUp?.();
    group.test_merged_but_open_and_partial();
  } finally {
    group.tearDown?.();
  }
});
test("Graph dangling", () => {
  const group = new Graph();
  try {
    group.setUp?.();
    group.test_dangling();
  } finally {
    group.tearDown?.();
  }
});
test("Graph cycles", () => {
  const group = new Graph();
  try {
    group.setUp?.();
    group.test_cycles();
  } finally {
    group.tearDown?.();
  }
});

class Lanes {
  [key: string]: any;
  test_threading(): void {
    let ready: any;
    ready = [
      { id: "X1", lane: null },
      { id: "P1", lane: "06" },
      { id: "A1", lane: "04" },
      { id: "A2", lane: "04" },
      { id: "X2", lane: null },
    ];
    assert.deepEqual(dag.thread_lanes(["04", "05", "08", "09"], ready), [
      { lane: "04", id: "A1", borrowed: false },
      { lane: "05", id: "X1", borrowed: true, fromLane: null },
      { lane: "08", id: "P1", borrowed: true, fromLane: "06" },
      { lane: "09", id: "X2", borrowed: true, fromLane: null },
    ]);
    assert.deepEqual(
      dag.thread_lanes(["04", "05"], [{ id: "A1", lane: "04" }]),
      [
        { lane: "04", id: "A1", borrowed: false },
        { lane: "05", id: null, borrowed: false },
      ],
    );
  }
  test_inherit_and_paused(): void {
    let r: any;
    r = buildFixture(
      fixture(undefined, undefined, { 2: "06", 3: "06", 6: "04" }),
      {
        ...fixture(undefined, undefined, { 2: "06", 3: "06", 6: "04" }),
        active_lanes: ["04", "05"],
      },
    );
    assert.deepEqual(
      [r.nodes["E01-S01"].lane, r.nodes["E01-S01"].laneSource],
      ["06", "epic"],
    );
    assert.deepEqual(r.pausedBlockers[0], {
      lane: "06",
      id: "E01-S01",
      weight: 4,
      ready: true,
    });
    assert.deepEqual(r.assignments, [
      { lane: "04", id: "E02-S01", borrowed: false },
      { lane: "05", id: "E01-S01", borrowed: true, fromLane: "06" },
    ]);
    assert.ok(
      contains(
        dag.render_report(r),
        "lane 06 is paused but owns E01-S01, which blocks 4",
      ),
    );
  }
}
test("Lanes threading", () => {
  const group = new Lanes();
  try {
    group.setUp?.();
    group.test_threading();
  } finally {
    group.tearDown?.();
  }
});
test("Lanes inherit_and_paused", () => {
  const group = new Lanes();
  try {
    group.setUp?.();
    group.test_inherit_and_paused();
  } finally {
    group.tearDown?.();
  }
});

class IssuesSource {
  [key: string]: any;
  data(): any {
    return [
      issue(1, "Auth schema", ["size:M", "priority:p0", "lane:01"]),
      issue(
        2,
        "Login page",
        ["size:S", "lane:02"],
        undefined,
        "Some text.\n\nDepends on: #1",
      ),
      issue(
        3,
        "Billing",
        ["size:L"],
        undefined,
        "**Blocked by:** #1, #2, ADR-0007",
      ),
      issue(4, "Epic: auth", ["type:epic"]),
      issue(5, "Done thing", [], "CLOSED"),
    ];
  }
  test_stories_and_edges(): void {
    let issues: any, stories: any, r: any, n: any, report: any;
    issues = this.data();
    stories = dag.stories_from_issues(issues);
    assert.deepEqual(
      valuesOf(stories).map((s: any) => s.id),
      ["#1", "#2", "#3", "#5"],
    );
    r = dag.build_queue(stories, issues, [], { "0007": "Accepted" });
    n = r.nodes;
    assert.deepEqual(n["#2"].dependsOn, ["#1"]);
    assert.deepEqual(n["#3"].dependsOn, ["#1", "#2"]);
    assert.deepEqual([n["#1"].weight, n["#1"].depth], [2, 3]);
    assert.deepEqual(
      entries(n)
        .filter(([i, x]: any) => hasValue(x.ready))
        .map(([i, x]: any) => i),
      ["#1"],
    );
    assert.deepEqual(r.assignments[0], {
      lane: "01",
      id: "#1",
      borrowed: false,
    });
    assert.deepEqual(r.problems, []);
    report = dag.render_report(r);
    assert.ok(contains(report, "**#1** Auth schema · M · p0"));
  }
  test_epic_dependencies_reach_stories_and_tasks(): void {
    let issues: any, r: any, i: any;
    issues = [
      issue(
        10,
        "Epic: billing",
        ["type:epic", "epic:billing"],
        undefined,
        "Depends on: ADR-0002",
      ),
      issue(11, "Plans", ["type:story", "epic:billing"]),
      issue(
        12,
        "Plan UI",
        ["type:task", "epic:billing"],
        undefined,
        "Parent: #11",
      ),
    ];
    r = dag.build_queue(dag.stories_from_issues(issues), issues, [], {
      "0002": "Proposed",
    });
    for (i of ["#11", "#12"]) {
      assert.deepEqual(
        valuesOf(r.nodes[i].unmet).map((u: any) => u.dep),
        ["ADR-0002"],
        i,
      );
    }
    r = dag.build_queue(dag.stories_from_issues(issues), issues, [], {
      "0002": "Accepted",
    });
    assert.ok(hasValue(r.nodes["#12"].ready));
  }
  test_merged_pr_unblocks(): void {
    let issues: any, r: any;
    issues = this.data();
    r = dag.build_queue(
      dag.stories_from_issues(issues),
      issues,
      [pr(9, "feat: auth schema", "Closes #1")],
      {},
    );
    assert.deepEqual(r.nodes["#1"].status, "done");
    assert.ok(hasValue(r.nodes["#2"].ready));
    assert.deepEqual(r.mergedButOpen[0].issue, 1);
    assert.ok(
      contains(dag.render_report(r), "- #1: Auth schema — merged in #9"),
    );
  }
}
test("IssuesSource stories_and_edges", () => {
  const group = new IssuesSource();
  try {
    group.setUp?.();
    group.test_stories_and_edges();
  } finally {
    group.tearDown?.();
  }
});
test("IssuesSource epic_dependencies_reach_stories_and_tasks", () => {
  const group = new IssuesSource();
  try {
    group.setUp?.();
    group.test_epic_dependencies_reach_stories_and_tasks();
  } finally {
    group.tearDown?.();
  }
});
test("IssuesSource merged_pr_unblocks", () => {
  const group = new IssuesSource();
  try {
    group.setUp?.();
    group.test_merged_pr_unblocks();
  } finally {
    group.tearDown?.();
  }
});

class Cli {
  [key: string]: any;
  test_issues_mode_end_to_end(): void {
    let repo: any,
      env: any,
      snap: any,
      jobs: any,
      issues: any,
      fh: any,
      out: any,
      job: any;
    repo = temporary().name;
    try {
      runProcess(["git", "init", "-q", repo], { check: true });
      env = { ...process.env, HOME: repo };
      runProcess([process.execPath, paths.join(SCRIPTS, "init.ts"), repo], {
        check: true,
        env: env,
      });
      snap = paths.join(repo, "snap.json");
      jobs = paths.join(repo, "jobs.json");
      issues = new IssuesSource().data();
      issues[0].body = "Build the schema.";
      fh = fileHandle(snap, "w");
      fh.write(JSON.stringify({ issues: issues, prs: [] }));
      out = runProcess(
        [
          process.execPath,
          paths.join(SCRIPTS, "work_queue.ts"),
          "--repo",
          repo,
          "--data",
          snap,
          "--models",
          "--emit-jobs",
          jobs,
        ],
        { check: true, env: env, capture_output: true, text: true },
      );
      fh = fileHandle(jobs);
      [job] = JSON.parse(fh.read());
      assert.deepEqual(
        [job.key, job.branch, job.provider],
        ["#1", "work/1", "codex"],
      );
      assert.ok(contains(job.prompt, "Build the schema."));
      assert.ok(contains(job.prompt, "AGENTS.md"));
      assert.ok(
        contains(out.stdout, "**lane 01** (0 in progress): **#1** Auth schema"),
      );
      assert.ok(
        contains(
          out.stdout,
          "lane 01: #1 · M:feature:? → codex-1 (check stack floor)",
        ),
      );
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }
}
test("Cli issues_mode_end_to_end", () => {
  const group = new Cli();
  try {
    group.setUp?.();
    group.test_issues_mode_end_to_end();
  } finally {
    group.tearDown?.();
  }
});

function buildFixture(_: any, f: Row) {
  return dag.build_queue(
    f.stories,
    f.issues,
    f.prs,
    f.adrs,
    f.active_lanes,
    f.cfg,
  );
}
