import * as paths from "node:path";
import * as dag from "../skills/scholar-coordination/scripts/dag.ts";
import * as tr from "../skills/scholar-coordination/scripts/tracker.ts";
import * as wq from "../skills/scholar-coordination/scripts/work_queue.ts";
import * as adr from "../skills/scholar-coordination/scripts/adr.ts";
import {
  hasValue,
  contains,
  valuesOf,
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

class Files {
  [key: string]: any;
  setUp(): void {
    this.tmp = temporary();
    this.d = paths.join(this.tmp.name, "docs", "adr");
  }
  tearDown(): void {
    this.tmp.cleanup();
  }
  read(path: any): any {
    let fh: any;
    fh = fileHandle(path);
    return fh.read();
  }
  test_init_new_and_numbering(): void {
    let a: any, b: any, src: any, rows: any;
    assert.ok(hasValue(adr.init(this.d).created));
    assert.ok(!hasValue(adr.init(this.d).created));
    a = adr.createRecord(
      this.d,
      "Use Postgres row-level security",
      12,
      undefined,
      undefined,
      "the owner",
      "2026-11-26",
    );
    b = adr.createRecord(
      this.d,
      "Money is integer cents",
      undefined,
      undefined,
      "ADR-0001",
      undefined,
      "2026-11-26",
    );
    assert.deepEqual([a.adr, b.adr], ["ADR-0001", "ADR-0002"]);
    assert.ok(a.path.endsWith("0001-use-postgres-row-level-security.md"));
    src = this.read(a.path);
    assert.ok(src.startsWith("# ADR-0001: Use Postgres row-level security\n"));
    assert.ok(
      contains(
        src,
        "- **Status:** Proposed — 2026-11-26\n- **Decision issue:** #12\n- **Decision owner:** the owner",
      ),
    );
    assert.ok(contains(src, "## Decision"));
    rows = adr.scan(this.d);
    assert.deepEqual(
      valuesOf(rows).map((r: any) => [r.num, r.status]),
      [
        ["0001", "proposed"],
        ["0002", "proposed"],
      ],
    );
    assert.deepEqual(dag.adr_status_from_file(src), "Proposed — 2026-11-26");
  }
  test_accept_and_supersede(): void {
    let r: any, rows: any;
    adr.createRecord(
      this.d,
      "Queue on Redis",
      undefined,
      undefined,
      undefined,
      undefined,
      "2026-11-01",
    );
    adr.createRecord(
      this.d,
      "Queue on Postgres",
      undefined,
      undefined,
      undefined,
      undefined,
      "2026-11-20",
    );
    r = adr.set_status(
      this.d,
      "1",
      "accepted",
      undefined,
      "Owner sign-off",
      "2026-11-02",
    );
    assert.deepEqual([r.from, r.to], ["proposed", "accepted"]);
    assert.ok(
      dag.is_accepted(
        dag.adr_status_from_file(this.read(adr.find(adr.scan(this.d), 1).path)),
      ),
    );
    adr.set_status(this.d, "1", "superseded", "2", undefined, "2026-11-26");
    rows = Object.fromEntries(
      valuesOf(adr.scan(this.d)).map((r: any) => [r.num, r]),
    );
    assert.deepEqual(rows["0001"].status, "superseded");
    assert.ok(contains(rows["0001"].raw, "Superseded by ADR-0002"));
    assert.ok(
      contains(this.read(rows["0002"].path), "- **Supersedes:** ADR-0001"),
    );
    assert.throws(() => {
      adr.set_status(this.d, "2", "superseded");
    }, new RegExp("--by"));
  }
  test_classify_existing_styles(): void {
    let raw: any, want: any;
    for ([raw, want] of [
      ["Accepted — 2026-11-22, by the owner", "accepted"],
      ["Accepted in direction", "accepted"],
      ["Proposed — needs decision. Decision issue: [#697]", "proposed"],
      ["Superseded by [ADR-0075](0075-x.md)", "superseded"],
      ["Deprecated", "deprecated"],
    ]) {
      assert.deepEqual(adr.classify(raw), want, raw);
    }
  }
}
test("Files init_new_and_numbering", () => {
  const group = new Files();
  try {
    group.setUp?.();
    group.test_init_new_and_numbering();
  } finally {
    group.tearDown?.();
  }
});
test("Files accept_and_supersede", () => {
  const group = new Files();
  try {
    group.setUp?.();
    group.test_accept_and_supersede();
  } finally {
    group.tearDown?.();
  }
});
test("Files classify_existing_styles", () => {
  const group = new Files();
  try {
    group.setUp?.();
    group.test_classify_existing_styles();
  } finally {
    group.tearDown?.();
  }
});

class Coordinator {
  [key: string]: any;
  setUp(): void {
    let gh: any, createRecord: any;
    this.tmp = temporary();
    this.old_home = process.env.HOME ?? null;
    process.env.HOME = this.tmp.name;
    this.repo = paths.join(this.tmp.name, "acme");
    runProcess(["git", "init", "-q", this.repo], { check: true });
    runProcess([process.execPath, paths.join(SCRIPTS, "init.ts"), this.repo], {
      check: true,
    });
    this.d = paths.join(this.repo, "docs", "adr");
    adr.createRecord(
      this.d,
      "Billing provider",
      undefined,
      undefined,
      undefined,
      undefined,
      "2026-11-01",
    );
    adr.createRecord(
      this.d,
      "Tenancy model",
      undefined,
      undefined,
      undefined,
      undefined,
      "2026-11-01",
    );
    adr.set_status(this.d, "2", "accepted", undefined, undefined, "2026-11-02");
    this.t = tr.tracker_cfg({ tracker: { project: "acme" } }, this.repo);
    gh = this.gh = new FakeGitHub();
    createRecord = (kind: any, title: any, kw: Row = {}) =>
      tr.create(gh, this.t, kind, title, { ...kw }).issue;
    this.epic = createRecord("epic", "Billing", {
      key: "billing",
      body: "Built on ADR-0002.",
    });
    this.S1 = createRecord("story", "Charge cards", {
      epic: "billing",
      depends: "ADR-0001",
    });
    this.S2 = createRecord("story", "Receipts", {
      epic: "billing",
      depends: `#${this.S1}`,
    });
    this.S3 = createRecord("story", "Org settings", {
      epic: "billing",
      depends: "ADR-0002",
    });
    this.T1 = createRecord("task", "Card form", { story: this.S1 });
  }
  tearDown(): void {
    if (this.old_home != null) {
      process.env.HOME = this.old_home;
    }
    this.tmp.cleanup();
  }
  plan(): any {
    return wq.compute(
      this.repo,
      undefined,
      undefined,
      undefined,
      wq.data_from_issues(this.gh.issues("all")),
    )[0];
  }
  test_proposed_adr_blocks_and_ranks(): void {
    let r: any, n: any, p: any;
    r = this.plan();
    n = r.nodes;
    assert.ok(!hasValue(n[`#${this.T1}`].ready));
    assert.deepEqual(n[`#${this.T1}`].unmet[0], {
      dep: "ADR-0001",
      why: "Proposed",
      storyIds: [],
    });
    assert.ok(hasValue(n[`#${this.S3}`].ready));
    p = adr.pending(adr.scan(this.d), r);
    assert.deepEqual(p[0].adr, "ADR-0001");
    assert.deepEqual(p[0].blocks_direct, 2);
    assert.deepEqual(p[0].blocks_total, 3);
    adr.set_status(this.d, "1", "accepted");
    assert.ok(hasValue(this.plan().nodes[`#${this.T1}`].ready));
    assert.deepEqual(adr.pending(adr.scan(this.d), this.plan()), []);
  }
  test_brief_lists_adrs_from_ticket_story_and_epic(): void {
    let b: any;
    b = adr.for_ticket(this.gh, adr.scan(this.d), this.T1);
    assert.deepEqual(b.read_from, [
      `#${this.T1}`,
      `#${this.S1}`,
      `#${this.epic}`,
    ]);
    assert.deepEqual(
      b.adrs.map((x: any) => [x.adr, x.status]),
      [
        ["ADR-0001", "proposed"],
        ["ADR-0002", "accepted"],
      ],
    );
    assert.deepEqual(b.warnings, ["ADR-0001 is proposed"]);
  }
  test_review_gate(): void {
    let ok: any, bad: any, own: any;
    this.gh.prs[50] = {
      number: 50,
      title: "Org settings",
      body: `Refs #${this.S3}`,
      state: "open",
      merged: false,
      base: "integration",
      head: "s3",
      files: [{ filename: "src/settings.ts", patch: "+x" }],
    };
    ok = adr.check_pr(this.gh, adr.scan(this.d), 50, "docs/adr");
    assert.ok(hasValue(ok.ok));
    assert.ok(contains(ok.notes[0], "follows ADR-0002"));
    this.gh.prs[51] = {
      number: 51,
      title: "Cards",
      body: `Refs #${this.S1}`,
      state: "open",
      merged: false,
      base: "integration",
      head: "s1",
      files: [
        {
          filename: "docs/adr/0001-billing-provider.md",
          patch:
            "-- **Status:** Proposed — 2026-11-01\n+- **Status:** Accepted — 2026-11-26",
        },
        {
          filename: "docs/adr/0003-retry-policy.md",
          patch:
            "+# ADR-0003: Retry policy\n+- **Status:** Proposed — 2026-11-26",
        },
      ],
    };
    bad = adr.check_pr(this.gh, adr.scan(this.d), 51, "docs/adr");
    assert.ok(!hasValue(bad.ok));
    assert.ok(
      bad.problems
        .map((p: any) => contains(p, "changes the Status of ADR-0001"))
        .some(hasValue),
    );
    assert.ok(
      bad.problems
        .map((p: any) => contains(p, "ADR-0001") && contains(p, "proposed"))
        .some(hasValue),
    );
    assert.ok(contains(bad.notes, "proposes ADR-0003"));
    own = adr.check_pr(this.gh, adr.scan(this.d), 51, "docs/adr", true);
    assert.ok(
      !own.problems
        .map((p: any) => contains(p, "changes the Status"))
        .some(hasValue),
    );
  }
  test_only_coordinator_decides(): void {
    let cm: any, env: any;
    assert.throws(() => {
      env = process.env.LANE_SESSION ?? null;
      process.env.LANE_SESSION = "03";
      try {
        adr.main(["--repo", this.repo, "status", "0001", "accepted"]);
      } catch (e: any) {
        throw Error(e.message);
      } finally {
        if (env == null) {
          delete process.env.LANE_SESSION;
        } else {
          process.env.LANE_SESSION = env;
        }
      }
    }, /only the coordinator/);
  }
}
test("Coordinator proposed_adr_blocks_and_ranks", () => {
  const group = new Coordinator();
  try {
    group.setUp?.();
    group.test_proposed_adr_blocks_and_ranks();
  } finally {
    group.tearDown?.();
  }
});
test("Coordinator brief_lists_adrs_from_ticket_story_and_epic", () => {
  const group = new Coordinator();
  try {
    group.setUp?.();
    group.test_brief_lists_adrs_from_ticket_story_and_epic();
  } finally {
    group.tearDown?.();
  }
});
test("Coordinator review_gate", () => {
  const group = new Coordinator();
  try {
    group.setUp?.();
    group.test_review_gate();
  } finally {
    group.tearDown?.();
  }
});
test("Coordinator only_coordinator_decides", () => {
  const group = new Coordinator();
  try {
    group.setUp?.();
    group.test_only_coordinator_decides();
  } finally {
    group.tearDown?.();
  }
});
