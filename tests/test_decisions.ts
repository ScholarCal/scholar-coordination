import * as paths from "node:path";
import * as tr from "../skills/scholar-coordination/scripts/tracker.ts";
import * as wq from "../skills/scholar-coordination/scripts/work_queue.ts";
import * as adr from "../skills/scholar-coordination/scripts/adr.ts";
import * as dec from "../skills/scholar-coordination/scripts/decision.ts";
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

class Repo {
  [key: string]: any;
  setUp(): void {
    this.tmp = temporary();
    this.old_home = process.env.HOME ?? null;
    process.env.HOME = this.tmp.name;
    this.root = paths.join(this.tmp.name, "acme");
    runProcess(["git", "init", "-q", this.root], { check: true });
    runProcess([process.execPath, paths.join(SCRIPTS, "init.ts"), this.root], {
      check: true,
    });
    this.cfg = {};
  }
  tearDown(): void {
    if (this.old_home != null) {
      process.env.HOME = this.old_home;
    }
    this.tmp.cleanup();
  }
  read(path: any): any {
    let fh: any;
    fh = fileHandle(path);
    return fh.read();
  }
}

class Records extends Repo {
  [key: string]: any;
  test_new_numbers_each_category_and_uses_the_template(): void {
    let b1: any, b2: any, p1: any, src: any, needle: any;
    b1 = dec.createRecord(
      this.root,
      this.cfg,
      "bdr",
      "Free tier for small providers",
      "the owner",
      undefined,
      "2027-06-01",
      undefined,
      "PDR-001, #12",
      "2027-01-04",
    );
    b2 = dec.createRecord(
      this.root,
      this.cfg,
      "BDR",
      "Affiliate commission",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "2027-01-04",
    );
    p1 = dec.createRecord(
      this.root,
      this.cfg,
      "PDR",
      "Provider onboarding",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "2027-01-04",
    );
    assert.deepEqual([b1.id, b2.id, p1.id], ["BDR-001", "BDR-002", "PDR-001"]);
    src = this.read(b1.path);
    assert.ok(src.startsWith("# BDR-001: Free tier for small providers\n"));
    for (needle of [
      "- **ID:** BDR-001",
      "- **Category:** Business (BDR)",
      "- **Status:** Proposed",
      "- **Decision Owner:** the owner",
      "- **Date Created:** 2027-01-04",
      "- **Review Date:** 2027-06-01",
      "## 2. Business Objective",
      "## 11. Reversal Conditions",
      "## Financial impact",
      "- PDR-001\n- #12",
      "| 2027-01-04 | created as Proposed | |",
    ]) {
      assert.ok(contains(src, needle));
    }
    assert.ok(!contains(src, "## Technical design"));
    assert.ok(contains(this.read(p1.path), "## Users affected"));
    assert.throws(() => {
      dec.createRecord(this.root, this.cfg, "XYZ", "nope");
    }, new RegExp("category"));
  }
  test_lifecycle_change_log_and_index(): void {
    let r: any, src: any, idx: any;
    r = dec.createRecord(
      this.root,
      this.cfg,
      "BDR",
      "Free tier",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "2027-01-04",
    );
    dec.set_status(
      this.root,
      this.cfg,
      "BDR-001",
      "under-review",
      undefined,
      "pricing team evaluating",
      "2027-01-05",
    );
    dec.set_status(
      this.root,
      this.cfg,
      "bdr-1",
      "approved",
      undefined,
      "owner sign-off",
      "2027-01-06",
    );
    src = this.read(r.path);
    assert.ok(contains(src, "- **Status:** Approved"));
    assert.ok(contains(src, "- **Date Approved:** 2027-01-06"));
    assert.ok(contains(src, "- **Review Date:** 2027-04-06"));
    assert.ok(
      contains(
        src,
        "| 2027-01-05 | Proposed → Under Review | pricing team evaluating |",
      ),
    );
    assert.ok(
      contains(
        src,
        "| 2027-01-06 | Under Review → Approved | owner sign-off |",
      ),
    );
    assert.throws(() => {
      dec.set_status(
        this.root,
        this.cfg,
        "BDR-001",
        "validated",
        undefined,
        "x",
      );
    }, new RegExp("isn't allowed"));
    assert.throws(() => {
      dec.set_status(this.root, this.cfg, "BDR-001", "under-review");
    }, new RegExp("--note"));
    dec.set_status(
      this.root,
      this.cfg,
      "BDR-001",
      "implemented",
      undefined,
      undefined,
      "2027-02-01",
    );
    dec.set_status(
      this.root,
      this.cfg,
      "BDR-001",
      "validated",
      undefined,
      "12% conversion vs 10% target",
      "2027-04-07",
    );
    idx = this.read(paths.join(this.root, "docs", "decisions", "README.md"));
    assert.ok(contains(idx, "## Business (BDR)"));
    assert.ok(
      contains(
        idx,
        "| [BDR-001](BDR-001-free-tier.md) | Free tier | Validated | — | 2027-01-06 | 2027-04-06 |",
      ),
    );
  }
  test_supersede_keeps_both_and_links_them(): void {
    let old: any, createRecord: any, newsrc: any;
    old = dec.createRecord(
      this.root,
      this.cfg,
      "BDR",
      "Commission 20%",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "2027-01-04",
    );
    dec.set_status(
      this.root,
      this.cfg,
      "BDR-001",
      "approved",
      undefined,
      undefined,
      "2027-01-05",
    );
    createRecord = dec.createRecord(
      this.root,
      this.cfg,
      "BDR",
      "Commission 25%/30% by term",
      undefined,
      undefined,
      undefined,
      "BDR-001",
      undefined,
      "2027-02-01",
    );
    assert.throws(() => {
      dec.set_status(this.root, this.cfg, "BDR-001", "superseded");
    }, new RegExp("--by"));
    dec.set_status(
      this.root,
      this.cfg,
      "BDR-001",
      "superseded",
      "BDR-002",
      undefined,
      "2027-02-02",
    );
    assert.ok(
      contains(this.read(old.path), "- **Status:** Superseded by BDR-002"),
    );
    assert.ok(contains(this.read(old.path), "## 5. Decision"));
    newsrc = this.read(createRecord.path);
    assert.ok(contains(newsrc, "- **Supersedes:** BDR-001"));
    assert.ok(contains(newsrc, "- Supersedes BDR-001"));
    assert.throws(() => {
      dec.set_status(this.root, this.cfg, "BDR-001", "approved");
    }, new RegExp("isn't allowed"));
  }
  test_legacy_adr_folder_joins_the_registry(): void {
    let d: any, recs: any;
    d = paths.join(this.root, "docs", "adr");
    adr.createRecord(
      d,
      "Postgres",
      undefined,
      undefined,
      undefined,
      undefined,
      "2026-01-01",
    );
    dec.createRecord(
      this.root,
      this.cfg,
      "ADR",
      "Go backend",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "2027-01-01",
    );
    recs = Object.fromEntries(
      valuesOf(dec.scan(this.root, this.cfg)).map((x: any) => [x.id, x]),
    );
    assert.deepEqual(
      [recs["ADR-0001"].legacy, recs["ADR-001"].legacy],
      [true, false],
    );
    dec.set_status(
      this.root,
      this.cfg,
      "ADR-0001",
      "approved",
      undefined,
      undefined,
      "2026-01-02",
    );
    assert.deepEqual(
      Object.fromEntries(
        valuesOf(dec.scan(this.root, this.cfg)).map((x: any) => [
          x.id,
          x.state,
        ]),
      )["ADR-0001"],
      "accepted",
    );
    assert.ok(
      contains(
        this.read(paths.join(this.root, "docs", "decisions", "README.md")),
        "../adr/0001-postgres.md",
      ),
    );
  }
}
test("Records new_numbers_each_category_and_uses_the_template", () => {
  const group = new Records();
  try {
    group.setUp?.();
    group.test_new_numbers_each_category_and_uses_the_template();
  } finally {
    group.tearDown?.();
  }
});
test("Records lifecycle_change_log_and_index", () => {
  const group = new Records();
  try {
    group.setUp?.();
    group.test_lifecycle_change_log_and_index();
  } finally {
    group.tearDown?.();
  }
});
test("Records supersede_keeps_both_and_links_them", () => {
  const group = new Records();
  try {
    group.setUp?.();
    group.test_supersede_keeps_both_and_links_them();
  } finally {
    group.tearDown?.();
  }
});
test("Records legacy_adr_folder_joins_the_registry", () => {
  const group = new Records();
  try {
    group.setUp?.();
    group.test_legacy_adr_folder_joins_the_registry();
  } finally {
    group.tearDown?.();
  }
});

class WithWork extends Repo {
  [key: string]: any;
  setUp(): void {
    let gh: any, createRecord: any;
    super.setUp();
    dec.createRecord(
      this.root,
      this.cfg,
      "BDR",
      "Free tier for small providers",
      "the owner",
      undefined,
      undefined,
      undefined,
      undefined,
      "2027-01-04",
    );
    dec.createRecord(
      this.root,
      this.cfg,
      "PDR",
      "Provider onboarding",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "2027-01-04",
    );
    dec.set_status(
      this.root,
      this.cfg,
      "PDR-001",
      "approved",
      undefined,
      undefined,
      "2027-01-05",
    );
    this.t = tr.tracker_cfg({ tracker: { project: "acme" } }, this.root);
    gh = this.gh = new FakeGitHub();
    createRecord = (kind: any, title: any, kw: Row = {}) =>
      tr.create(gh, this.t, kind, title, { ...kw }).issue;
    this.epic = createRecord("epic", "Providers", {
      key: "providers",
      body: "Depends on: PDR-001",
    });
    this.free = createRecord("story", "Free plan limits", {
      epic: "providers",
      depends: "BDR-001",
    });
    this.meter = createRecord("task", "Customer counter", { story: this.free });
    this.onboard = createRecord("story", "Onboarding wizard", {
      epic: "providers",
    });
    this.after = createRecord("story", "Upgrade prompt", {
      epic: "providers",
      depends: `#${this.free}`,
    });
  }
  plan(): any {
    return wq.compute(
      this.root,
      undefined,
      undefined,
      undefined,
      wq.data_from_issues(this.gh.issues("all")),
    )[0];
  }
  test_tickets_wait_for_approval(): void {
    let n: any, p: any;
    n = this.plan().nodes;
    assert.deepEqual(n[`#${this.meter}`].unmet, [
      { dep: "BDR-001", why: "Proposed", storyIds: [] },
    ]);
    assert.ok(hasValue(n[`#${this.onboard}`].ready));
    p = dec.pending(dec.scan(this.root, this.cfg), this.plan());
    assert.deepEqual(
      [p[0].id, p[0].blocks_direct, p[0].blocks_total],
      ["BDR-001", 2, 3],
    );
    assert.ok(
      contains(
        dec.render_pending(p),
        "**BDR-001** Free tier for small providers · Proposed · owner: the owner · blocks 2 directly, 3 in all",
      ),
    );
    dec.set_status(this.root, this.cfg, "BDR-001", "approved");
    assert.ok(hasValue(this.plan().nodes[`#${this.meter}`].ready));
    assert.deepEqual(
      dec.pending(dec.scan(this.root, this.cfg), this.plan()),
      [],
    );
  }
  test_unknown_decision_blocks(): void {
    let n: any;
    n = tr.create(this.gh, this.t, "story", "Mystery", {
      epic: "providers",
      depends: "ODR-009",
    }).issue;
    assert.deepEqual(this.plan().nodes[`#${n}`].unmet[0], {
      dep: "ODR-009",
      why: "no such decision",
      storyIds: [],
    });
  }
  test_review_suggests_implemented_then_validation(): void {
    let n: any, rows: any, later: any;
    for (n of [this.onboard]) {
      this.gh.remove_label(n, "status:todo");
      this.gh.add_labels(n, ["status:done"]);
      this.gh.set_state(n, "closed");
    }
    rows = dec.review(dec.scan(this.root, this.cfg), this.plan(), "2027-01-10");
    assert.deepEqual(
      valuesOf(rows).map((x: any) => [x.id, x.do]),
      [],
    );
    for (n of [this.free, this.meter, this.after]) {
      this.gh.set_state(n, "closed");
    }
    rows = dec.review(dec.scan(this.root, this.cfg), this.plan(), "2027-01-10");
    assert.deepEqual(
      valuesOf(rows).map((x: any) => [x.id, x.do]),
      [["PDR-001", "implemented"]],
    );
    dec.set_status(
      this.root,
      this.cfg,
      "PDR-001",
      "implemented",
      undefined,
      undefined,
      "2027-01-11",
    );
    later = dec.review(
      dec.scan(this.root, this.cfg),
      this.plan(),
      "2027-04-06",
    );
    assert.deepEqual(
      valuesOf(later).map((x: any) => [x.id, x.do]),
      [["PDR-001", "validate"]],
    );
    assert.ok(contains(dec.render_review(later), "Success Criteria"));
  }
  test_brief_and_review_gate(): void {
    let b: any, res: any, own: any;
    b = dec.for_ticket(
      this.gh,
      dec.scan(this.root, this.cfg),
      this.meter,
      this.cfg,
    );
    assert.deepEqual(b.read_from, [
      `#${this.meter}`,
      `#${this.free}`,
      `#${this.epic}`,
    ]);
    assert.deepEqual(
      b.decisions.map((x: any) => [x.id, x.status]),
      [
        ["BDR-001", "Proposed"],
        ["PDR-001", "Approved"],
      ],
    );
    assert.deepEqual(b.warnings, ["BDR-001 is Proposed"]);
    this.gh.prs[7] = {
      number: 7,
      title: "Free plan",
      body: `Refs #${this.free}`,
      state: "open",
      merged: false,
      base: "integration",
      head: "x",
      files: [
        {
          filename: "docs/decisions/BDR-001-free-tier-for-small-providers.md",
          patch: "-- **Status:** Proposed\n+- **Status:** Approved",
        },
        {
          filename: "docs/decisions/ODR-001-support-hours.md",
          patch: "+# ODR-001: Support hours\n+- **Status:** Proposed",
        },
        { filename: "docs/decisions/README.md", patch: "+| x |" },
      ],
    };
    res = dec.check_pr(
      this.gh,
      dec.scan(this.root, this.cfg),
      7,
      this.cfg,
      this.root,
    );
    assert.ok(!hasValue(res.ok));
    assert.ok(
      contains(
        res.problems,
        "changes the Status of BDR-001: only the coordinator records decisions",
      ),
    );
    assert.ok(
      contains(
        res.problems,
        "relies on BDR-001 (Free tier for small providers), which is Proposed, not approved",
      ),
    );
    assert.ok(contains(res.notes, "proposes ODR-001"));
    own = dec.check_pr(
      this.gh,
      dec.scan(this.root, this.cfg),
      7,
      this.cfg,
      this.root,
      true,
    );
    assert.ok(
      !own.problems
        .map((p: any) => contains(p, "changes the Status"))
        .some(hasValue),
    );
  }
  test_only_the_coordinator_records_decisions(): void {
    let env: any;
    env = process.env.LANE_SESSION ?? null;
    process.env.LANE_SESSION = "03";
    try {
      assert.throws(() => {
        dec.main(["--repo", this.root, "status", "BDR-001", "approved"]);
      }, new RegExp("only the coordinator"));
    } finally {
      if (env == null) {
        delete process.env.LANE_SESSION;
      } else {
        process.env.LANE_SESSION = env;
      }
    }
  }
}
test("WithWork tickets_wait_for_approval", () => {
  const group = new WithWork();
  try {
    group.setUp?.();
    group.test_tickets_wait_for_approval();
  } finally {
    group.tearDown?.();
  }
});
test("WithWork unknown_decision_blocks", () => {
  const group = new WithWork();
  try {
    group.setUp?.();
    group.test_unknown_decision_blocks();
  } finally {
    group.tearDown?.();
  }
});
test("WithWork review_suggests_implemented_then_validation", () => {
  const group = new WithWork();
  try {
    group.setUp?.();
    group.test_review_suggests_implemented_then_validation();
  } finally {
    group.tearDown?.();
  }
});
test("WithWork brief_and_review_gate", () => {
  const group = new WithWork();
  try {
    group.setUp?.();
    group.test_brief_and_review_gate();
  } finally {
    group.tearDown?.();
  }
});
test("WithWork only_the_coordinator_records_decisions", () => {
  const group = new WithWork();
  try {
    group.setUp?.();
    group.test_only_the_coordinator_records_decisions();
  } finally {
    group.tearDown?.();
  }
});
