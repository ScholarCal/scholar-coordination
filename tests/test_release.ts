import * as fs from "node:fs";
import * as paths from "node:path";
import * as tr from "../skills/scholar-coordination/scripts/tracker.ts";
import * as rel from "../skills/scholar-coordination/scripts/release.ts";
import {
  valuesOf,
  hasValue,
  contains,
  compare,
  fileHandle,
} from "../skills/scholar-coordination/scripts/utils.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { FakeGitHub } from "./fake_gh.ts";
import { temporary } from "./fixture.ts";

export const T: any = tr.tracker_cfg(
  { tracker: { project: "acme" } },
  "/x/acme",
);
export const R: any = { ...rel.DEFAULT_RELEASE };
class Versions {
  [key: string]: any;
  test_parse_and_pending(): any {
    let names: any, prod: any, rcs: any;
    names = [
      "v1.2.0",
      "v1.3.0-rc.1",
      "v1.3.0-rc.2",
      "v1.10.0",
      "x1.0.0",
      "v2.0.0-beta",
    ];
    [prod, rcs] = rel.parse_tags(names);
    assert.deepEqual(prod, [
      [1, 2, 0],
      [1, 10, 0],
    ]);
    assert.deepEqual(rcs, { "1,3,0": [1, 2] });
    assert.deepEqual(rel.pending_version(names, "minor"), [1, 11, 0]);
  }
  test_first_release_and_bumps(): any {
    assert.deepEqual(rel.pending_version([], "minor"), [0, 1, 0]);
    assert.deepEqual(rel.pending_version(["v1.4.2"], "patch"), [1, 4, 3]);
    assert.deepEqual(rel.pending_version(["v1.4.2"], "major"), [2, 0, 0]);
  }
  test_rejected_candidate_reuses_version(): any {
    let names: any;
    names = ["v1.4.0", "v1.5.0-rc.1"];
    assert.deepEqual(rel.pending_version(names, "minor"), [1, 5, 0]);
    assert.deepEqual(rel.next_rc(names, [1, 5, 0]), 2);
    assert.deepEqual(rel.next_rc(names, [1, 6, 0]), 1);
  }
}
test("Versions parse_and_pending", () => {
  const group = new Versions();
  try {
    group.setUp?.();
    group.test_parse_and_pending();
  } finally {
    group.tearDown?.();
  }
});
test("Versions first_release_and_bumps", () => {
  const group = new Versions();
  try {
    group.setUp?.();
    group.test_first_release_and_bumps();
  } finally {
    group.tearDown?.();
  }
});
test("Versions rejected_candidate_reuses_version", () => {
  const group = new Versions();
  try {
    group.setUp?.();
    group.test_rejected_candidate_reuses_version();
  } finally {
    group.tearDown?.();
  }
});

class Flow {
  [key: string]: any;
  setUp(): any {
    let gh: any;
    this.gh = gh = new FakeGitHub();
    gh._tags = { "v1.4.0": "sha-old" };
    gh.ahead_by = 3;
    gh.seed(
      10,
      "Invoices",
      ["type:story", "epic:billing", "feature:invoicing", "status:merged"],
      undefined,
      undefined,
      "M2",
    );
    gh.seed(
      11,
      "Login",
      ["type:story", "epic:auth", "status:merged"],
      undefined,
      undefined,
      "M1",
    );
    gh.seed(12, "Still in review", [
      "type:story",
      "epic:auth",
      "status:merging",
      "acme-03",
    ]);
  }
  test_plan_and_promote(): any {
    let p: any, r: any, pr: any, again: any;
    p = rel.plan(this.gh, T, R, "integration");
    assert.deepEqual(p.version, "v1.5.0");
    assert.deepEqual(
      p.tickets.map((r: any) => r.issue),
      [11, 10],
    );
    r = rel.promote(this.gh, T, R, "integration");
    pr = this.gh.pr(r.pr);
    assert.deepEqual(
      [pr.title, pr.base, pr.head],
      ["Release v1.5.0", "main", "integration"],
    );
    assert.ok(contains(pr.body, "### M2"));
    assert.ok(contains(pr.body, "- #10 Invoices (billing · invoicing)"));
    assert.ok(contains(pr.body, "Refs #10"));
    assert.ok(!contains(pr.body, "Closes"));
    assert.ok(!contains(pr.body, "#12"));
    again = rel.promote(this.gh, T, R, "integration");
    assert.deepEqual([again.pr, again.updated ?? null], [r.pr, true]);
  }
  test_nothing_to_promote(): any {
    this.gh.ahead_by = 0;
    assert.throws(() => {
      rel.promote(this.gh, T, R, "integration");
    }, new RegExp("nothing"));
  }
  test_staging_then_prod(): any {
    let n: any, s: any, i: any, labels: any, n2: any, p: any;
    n = rel.promote(this.gh, T, R, "integration").pr;
    assert.throws(() => {
      rel.staging(this.gh, T, R, n);
    }, new RegExp("isn't merged"));
    this.gh.merge_pr(n, "sha-rc1");
    s = rel.staging(this.gh, T, R, n);
    assert.deepEqual(
      [s.tag, s.sha, [...valuesOf(s.staged)].sort(compare), s.warnings],
      ["v1.5.0-rc.1", "sha-rc1", [10, 11], []],
    );
    assert.ok(hasValue(this.gh.releases.at(-1).prerelease));
    for (i of [10, 11]) {
      labels = this.gh.issue(i).labels;
      assert.ok(contains(labels, "status:staging"));
      assert.ok(contains(labels, "release:v1.5.0"));
    }
    assert.deepEqual(rel.status(this.gh, T, R).staging, "v1.5.0-rc.1");
    this.gh.seed(
      13,
      "Fix invoice rounding",
      ["type:task", "epic:billing", "status:merged"],
      undefined,
      undefined,
      "M2",
    );
    n2 = rel.promote(this.gh, T, R, "integration").pr;
    assert.deepEqual(this.gh.pr(n2).title, "Release v1.5.0");
    this.gh.merge_pr(n2, "sha-rc2");
    assert.deepEqual(rel.staging(this.gh, T, R, n2).tag, "v1.5.0-rc.2");
    p = rel.prod(this.gh, T, R);
    assert.deepEqual(
      [p.tag, p.from, p.sha],
      ["v1.5.0", "v1.5.0-rc.2", "sha-rc2"],
    );
    assert.deepEqual([...valuesOf(p.deployed)].sort(compare), [10, 11, 13]);
    assert.deepEqual(p.done, []);
    assert.ok(hasValue(this.gh.releases.at(-1).latest));
    assert.ok(!hasValue(this.gh.releases.at(-1).prerelease));
    assert.deepEqual(this.gh.issue(10).state, "open");
    assert.deepEqual(rel.status(this.gh, T, R).production, "v1.5.0");
    assert.throws(() => {
      rel.prod(this.gh, T, R);
    }, new RegExp("no staged release candidate"));
  }
  test_prod_done_closes(): any {
    let n: any, p: any;
    n = rel.promote(this.gh, T, R, "integration").pr;
    this.gh.merge_pr(n, "sha1");
    rel.staging(this.gh, T, R, n);
    p = rel.prod(this.gh, T, R, undefined, true);
    assert.deepEqual([...valuesOf(p.done)].sort(compare), [10, 11]);
    assert.deepEqual(this.gh.issue(10).state, "closed");
  }
  test_squash_merge_warns(): any {
    let n: any;
    n = rel.promote(this.gh, T, R, "integration").pr;
    this.gh.merge_pr(n, "sha-squash", 1);
    assert.ok(
      contains(rel.staging(this.gh, T, R, n).warnings[0], "merge commit"),
    );
  }
  test_hooks_run_with_tag(): any {
    let d: any, out: any, cfg: any, n: any, fh: any, bad: any;
    d = temporary().name;
    try {
      out = paths.join(d, "deployed.txt");
      cfg = { ...R, staging_cmd: `echo {tag} {sha} > ${out}` };
      n = rel.promote(this.gh, T, cfg, "integration").pr;
      this.gh.merge_pr(n, "sha9");
      rel.staging(this.gh, T, cfg, n, d);
      fh = fileHandle(out);
      assert.deepEqual(fh.read().trim(), "v1.5.0-rc.1 sha9");
      bad = { ...R, prod_cmd: "exit 3" };
      assert.throws(() => {
        rel.prod(this.gh, T, bad, undefined, undefined, d);
      }, new RegExp("hook failed"));
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
}
test("Flow plan_and_promote", () => {
  const group = new Flow();
  try {
    group.setUp?.();
    group.test_plan_and_promote();
  } finally {
    group.tearDown?.();
  }
});
test("Flow nothing_to_promote", () => {
  const group = new Flow();
  try {
    group.setUp?.();
    group.test_nothing_to_promote();
  } finally {
    group.tearDown?.();
  }
});
test("Flow staging_then_prod", () => {
  const group = new Flow();
  try {
    group.setUp?.();
    group.test_staging_then_prod();
  } finally {
    group.tearDown?.();
  }
});
test("Flow prod_done_closes", () => {
  const group = new Flow();
  try {
    group.setUp?.();
    group.test_prod_done_closes();
  } finally {
    group.tearDown?.();
  }
});
test("Flow squash_merge_warns", () => {
  const group = new Flow();
  try {
    group.setUp?.();
    group.test_squash_merge_warns();
  } finally {
    group.tearDown?.();
  }
});
test("Flow hooks_run_with_tag", () => {
  const group = new Flow();
  try {
    group.setUp?.();
    group.test_hooks_run_with_tag();
  } finally {
    group.tearDown?.();
  }
});

class Workflow {
  [key: string]: any;
  test_staging_status_rules(): any {
    let gh: any;
    gh = new FakeGitHub();
    gh.seed(1, "x", ["status:merged"]);
    assert.throws(() => {
      tr.set_status(gh, T, 1, "staging", "03");
    }, new RegExp("only the coordinator"));
    tr.set_status(gh, T, 1, "staging", "00");
    tr.set_status(gh, T, 1, "deployed", "00");
    assert.deepEqual(gh.issue(1).state, "open");
  }
}
test("Workflow staging_status_rules", () => {
  const group = new Workflow();
  try {
    group.setUp?.();
    group.test_staging_status_rules();
  } finally {
    group.tearDown?.();
  }
});
test("release candidates compare numeric version components and deduplicate tags", () => {
  const tags = [
    "v2.9.9",
    "v2.9.9",
    "v2.10.0-rc.2",
    "v2.10.0-rc.11",
    "v2.8.0-rc.15",
  ];
  assert.deepEqual(rel.parse_tags(tags)[0], [[2, 9, 9]]);
  assert.deepEqual(rel.pending_version(tags, "major"), [2, 10, 0]);
  assert.equal(rel.next_rc(tags, [2, 10, 0]), 12);
});
