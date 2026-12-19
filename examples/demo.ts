#!/usr/bin/env node
import * as path from "node:path";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as release from "../skills/scholar-coordination/scripts/release.ts";
import * as roadmap from "../skills/scholar-coordination/scripts/roadmap.ts";
import * as tr from "../skills/scholar-coordination/scripts/tracker.ts";
import * as wq from "../skills/scholar-coordination/scripts/work_queue.ts";
import * as dag from "../skills/scholar-coordination/scripts/dag.ts";
import * as dec from "../skills/scholar-coordination/scripts/decision.ts";
import {
  type Row,
  state_dir,
  load_json,
  load_ledger,
} from "../skills/scholar-coordination/scripts/common.ts";
import {
  hasValue,
  valuesOf,
  entries,
  formatNumber,
  fileHandle,
  iso,
  range,
  runProcess,
} from "../skills/scholar-coordination/scripts/utils.ts";
import { FakeGitHub } from "../tests/fake_gh.ts";
const ROOT = path.resolve(import.meta.dirname, ".."),
  SCRIPTS = path.join(ROOT, "skills/scholar-coordination/scripts");

export const TEMPLATE: any = path.join(
  ROOT,
  "docs",
  "guide",
  "USER_GUIDE.template.md",
);
export const GUIDE: any = path.join(ROOT, "docs", "USER_GUIDE.md");
export const TODAY: any = Date.UTC(2027, 1 - 1, 11);
export const ROADMAP: any =
  "# Roadmap\n\n## M1 — Foundation\nDue: 2027-02-15\nGoal: People can create an account, sign in and keep a profile.\nExit: Sign-up to profile works end to end in staging.\n\n### auth — Accounts and sign-in\nLane: 01\nDepends on: ADR-001\nEmail sign-up, sign-in, sessions and password reset.\n\n### profiles — Member profiles\nLane: 02\n\n## M2 — Billing\nDue: 2027-03-31\nGoal: Members can choose a plan and pay.\nExit: A real card payment succeeds in staging.\n\n### billing — Plans, checkout and receipts\nLane: 03\nDepends on: BDR-001\n\n## M3 — Launch\nDue: 2027-05-01\nGoal: A public site that explains the product and its prices.\n\n### site — Public site\nLane: 04\n";
export function build(): any {
  let out: any,
    tmp: any,
    repo: any,
    sd: any,
    cfg_path: any,
    fh: any,
    cfg: any,
    D: any,
    S: any,
    gh: any,
    t: any,
    rm: any,
    _: any,
    plan: any,
    signup: any,
    signin: any,
    reset: any,
    profile: any,
    avatar: any,
    bucket: any,
    upload_ui: any,
    plans: any,
    checkout: any,
    receipts: any,
    badge: any,
    landing: any,
    pricing: any,
    snap: any,
    st: any,
    who: any,
    pr: any,
    rc: any,
    pr1: any,
    pr2: any,
    lanes: any,
    r: any,
    data: any,
    recs: any,
    ledger: any,
    rows: any,
    k: any,
    env: any,
    run: any,
    s: any;

  out = {};
  tmp = fs.mkdtempSync(path.join(tmpdir(), "acme-demo-"));
  const saved = { ...process.env };
  try {
    process.env.HOME = tmp;
    delete process.env.LANE_SESSION;
    repo = path.join(tmp, "acme");
    runProcess(["git", "init", "-q", repo], { check: true });
    runProcess([process.execPath, path.join(SCRIPTS, "init.ts"), repo], {
      check: true,
    });
    sd = state_dir(repo);
    cfg_path = path.join(sd, "config.json");
    fh = fileHandle(cfg_path);
    cfg = JSON.parse(fh.read());
    cfg.integration_branch = "integration";
    cfg.tracker.project = "acme";
    cfg.tracker.repo = "acme/acme";
    fh = fileHandle(cfg_path, "w");
    fh.write(JSON.stringify(cfg, null, 2));
    D = (category: string, title: string, k: Row) =>
      dec.createRecord(
        repo,
        cfg,
        category,
        title,
        k.owner,
        null,
        null,
        null,
        null,
        k.today,
      );
    S = (id: string, state: string, k: Row) =>
      dec.set_status(repo, cfg, id, state, null, k.note, k.today);
    D("ADR", "Auth: email links and passkeys", {
      owner: "the tech lead",
      today: "2026-12-01",
    });
    S("ADR-001", "approved", {
      note: "security review passed",
      today: "2026-12-03",
    });
    D("BDR", "Pricing: a free tier for small teams, paid plans above it", {
      owner: "the product owner",
      today: "2026-12-10",
    });
    out.dec_status = JSON.stringify(
      S("BDR-001", "under-review", {
        note: "testing the 25-seat threshold with five customers",
        today: "2027-01-06",
      }),
      null,
      2,
    );
    D("PDR", "Sign-up asks for an email only; profile details come later", {
      owner: "the product owner",
      today: "2026-11-20",
    });
    S("PDR-001", "approved", {
      note: "fewer fields, higher completion",
      today: "2026-11-22",
    });
    D("ODR", "Support: business-hours chat, 1-day email reply", {
      owner: "the operations lead",
      today: "2026-10-01",
    });
    S("ODR-001", "approved", { today: "2026-10-02" });
    fh = fileHandle(
      path.join(
        repo,
        "docs",
        "decisions",
        "BDR-001-pricing-a-free-tier-for-small-teams-paid-plans-above-it.md",
      ),
    );
    out.dec_record =
      fh.read().split("## 3. Problem Statement")[0].trim() + "\n\n…";
    out.dec_new_cmds = valuesOf([
      'decision.ts new ADR "Auth: email links and passkeys" --owner "the tech lead"',
      'decision.ts new BDR "Pricing: a free tier for small teams, paid plans above it" --owner "the product owner"',
      'decision.ts new PDR "Sign-up asks for an email only; profile details come later" --owner "the product owner"',
      'decision.ts new ODR "Support: business-hours chat, 1-day email reply" --owner "the operations lead"',
    ]).join("\n");
    fh = fileHandle(path.join(repo, "docs", "roadmap.md"), "w");
    fh.write(ROADMAP);
    out.roadmap_file = ROADMAP.trim();
    gh = new FakeGitHub();
    gh.now = "2027-01-11T08:30:00Z";
    t = tr.tracker_cfg(cfg, repo);
    [rm, _] = roadmap.parse(ROADMAP);
    plan = roadmap.plan_sync(gh, t, rm);
    out.sync_plan =
      valuesOf(valuesOf(plan.actions).map((a: any) => _action(a))).join("\n") +
      (hasValue(plan.drift)
        ? "\n\ndrift:\n" +
          valuesOf(valuesOf(plan.drift).map((x: any) => `  ${x}`)).join("\n")
        : "");
    roadmap.apply_sync(gh, t, plan);
    function story(title: any, epic: any, labels: any = [], kw: Row = {}): any {
      let n: any;
      n = tr.create(gh, t, "story", title, { epic: epic, ...kw }).issue;
      if (hasValue(labels)) {
        gh.add_labels(n, [...valuesOf(labels)]);
      }
      return n;
    }
    signup = story(
      "Sign-up with email",
      "auth",
      ["kind:feature", "stack:sec"],
      { size: "M", priority: "p0", depends: "PDR-001" },
    );
    signin = story("Sign-in and sessions", "auth", ["stack:sec"], {
      size: "M",
      priority: "p0",
      depends: `#${signup}`,
      body: "Follows ADR-001.",
    });
    reset = story("Password reset", "auth", ["stack:sec"], {
      size: "S",
      priority: "p1",
      depends: `#${signin}`,
    });
    profile = story("Profile page", "profiles", ["stack:ui"], {
      size: "M",
      priority: "p1",
      depends: `#${signin}`,
    });
    avatar = story("Avatar upload", "profiles", [], {
      size: "M",
      priority: "p2",
    });
    bucket = tr.create(gh, t, "task", "Storage bucket and signed URLs", {
      story: avatar,
      size: "S",
    }).issue;
    upload_ui = tr.create(gh, t, "task", "Upload UI", {
      story: avatar,
      size: "S",
      depends: `#${bucket}`,
    }).issue;
    plans = story("Plans table", "billing", ["stack:money"], {
      size: "M",
      priority: "p0",
    });
    checkout = story("Checkout", "billing", ["stack:money"], {
      size: "L",
      priority: "p0",
      depends: `#${plans}`,
    });
    receipts = story("Receipts", "billing", ["stack:money"], {
      size: "S",
      priority: "p1",
      depends: `#${checkout}`,
    });
    badge = story("Plan badge on the profile", "profiles", ["stack:ui"], {
      size: "S",
      priority: "p2",
      depends: `#${profile}, #${plans}`,
    });
    landing = story("Landing page", "site", ["stack:ui"], {
      size: "M",
      priority: "p1",
    });
    pricing = story("Pricing page", "site", ["stack:ui"], {
      size: "S",
      priority: "p1",
      depends: `#${plans}`,
    });
    out.create_cmds = valuesOf([
      'tracker.ts story "Sign-up with email" --epic auth --size M --priority p0',
      `tracker.ts story "Sign-in and sessions" --epic auth --size M --priority p0 --depends "#${signup}"`,
      'tracker.ts story "Avatar upload" --epic profiles --size M --priority p2',
      `tracker.ts task "Storage bucket and signed URLs" --story ${avatar} --size S`,
      `tracker.ts task "Upload UI" --story ${avatar} --size S --depends "#${bucket}"`,
      `tracker.ts story "Plan badge on the profile" --epic profiles --size S --depends "#${profile}, #${plans}"`,
    ]).join("\n");
    out.create_result = JSON.stringify(
      tr.create(gh, t, "task", "Avatar crop and resize", {
        story: avatar,
        size: "S",
      }),
      null,
      2,
    );
    snap = () => wq.data_from_issues(gh.issues("all"));
    tr.claim(gh, t, signup, "01");
    for ([st, who, pr] of [
      ["testing", "01", null],
      ["merging", "01", 101],
      ["merged", "00", 101],
    ]) {
      tr.set_status(gh, t, signup, st, who, undefined, pr);
    }
    rc = { ...release.DEFAULT_RELEASE };
    gh.ahead_by = 7;
    out.release_plan = release.render_notes(
      ...(_plan(release, gh, t, rc) as [string, Row[], Row]),
    );
    pr1 = release.promote(gh, t, rc, "integration").pr;
    out.promote_body = gh.pr(pr1).body.trim();
    gh.merge_pr(pr1, "4f1c2ab");
    out.staging = JSON.stringify(release.staging(gh, t, rc, pr1), null, 2);
    out.prod = JSON.stringify(release.prod(gh, t, rc), null, 2);
    tr.claim(gh, t, landing, "04");
    for ([st, who, pr] of [
      ["testing", "04", null],
      ["merging", "04", 102],
      ["merged", "00", 102],
    ]) {
      tr.set_status(gh, t, landing, st, who, undefined, pr);
    }
    pr2 = release.promote(gh, t, rc, "integration").pr;
    gh.merge_pr(pr2, "9e07d41");
    release.staging(gh, t, rc, pr2);
    out.release_status = JSON.stringify(release.status(gh, t, rc), null, 2);
    lanes = ["01", "02", "03", "04"];
    out.next_01 = JSON.stringify(
      tr.next_ticket(
        gh,
        t,
        "01",
        repo,
        lanes,
        undefined,
        undefined,
        undefined,
        snap(),
      ),
      null,
      2,
    );
    out.next_02 = JSON.stringify(
      tr.next_ticket(
        gh,
        t,
        "02",
        repo,
        lanes,
        undefined,
        undefined,
        undefined,
        snap(),
      ),
      null,
      2,
    );
    out.next_03 = JSON.stringify(
      tr.next_ticket(
        gh,
        t,
        "03",
        repo,
        lanes,
        undefined,
        undefined,
        undefined,
        snap(),
      ),
      null,
      2,
    );
    tr.set_status(gh, t, signin, "testing", "01");
    out.status_blocked = JSON.stringify(
      tr.set_status(
        gh,
        t,
        bucket,
        "blocked",
        "02",
        "waits on storage credentials from ops",
      ),
      null,
      2,
    );
    gh._issues[bucket].updated_at = "2027-01-08T16:05:00Z";
    try {
      tr.set_status(gh, t, signin, "merged", "01");
    } catch (e: any) {
      out.status_refused = `error: ${e.message}`;
    }
    out.trail = valuesOf(gh.comments(signup).map((c: any) => c.body)).join(
      "\n\n",
    );
    [r, data] = wq.compute(repo, lanes, undefined, undefined, snap());

    out.queue = _trim_queue(
      dag.render_report(r) +
        wq.models_section(r, data, load_json(path.join(sd, "routing.json"))),
    );
    recs = dec.scan(repo, cfg);
    out.dec_list = valuesOf(
      valuesOf(recs).map(
        (x: any) =>
          `${formatNumber(x.id, `<9`)} ${formatNumber(dec.state_of(x), `<13`)} ${x.title}`,
      ),
    ).join("\n");
    fh = fileHandle(path.join(repo, "docs", "decisions", "README.md"));
    out.dec_index = fh.read().trim();
    out.dec_pending = dec.render_pending(dec.pending(recs, r)).trim();
    out.dec_review = dec.render_review(dec.review(recs, r, iso(TODAY))).trim();
    out.dec_for_ticket = JSON.stringify(
      dec.for_ticket(gh, recs, checkout, cfg),
      null,
      2,
    );
    gh.prs[120] = {
      number: 120,
      title: "Sign-in and sessions",
      body: `Refs #${signin}`,
      state: "open",
      merged: false,
      base: "integration",
      head: "e1-signin",
      files: [
        {
          filename: "src/auth/session.ts",
          patch: "+export const SESSION_DAYS = 30",
        },
      ],
    };
    gh.prs[121] = {
      number: 121,
      title: "Plans table",
      body: `Refs #${plans}`,
      state: "open",
      merged: false,
      base: "integration",
      head: "e3-plans",
      files: [
        {
          filename:
            "docs/decisions/BDR-001-pricing-a-free-tier-for-small-teams-paid-plans-above-it.md",
          patch: "-- **Status:** Under Review\n+- **Status:** Approved",
        },
      ],
    };
    out.dec_check_ok = JSON.stringify(
      dec.check_pr(gh, recs, 120, cfg, repo),
      null,
      2,
    );
    out.dec_check_bad = JSON.stringify(
      dec.check_pr(gh, recs, 121, cfg, repo),
      null,
      2,
    );
    out.board = tr
      .render_board(
        tr.board(gh, t, undefined, undefined, Date.UTC(2027, 1 - 1, 11, 9)),
      )
      .trim();
    ledger = path.join(sd, "ledger.jsonl");
    rows = [];
    for (k of valuesOf(range(5))) {
      rows.push({
        kind: "ticket",
        date: `2026-12-${20 + k}`,
        ticket: `#${900 + k}`,
        type: "L:feature:ui",
        model: "claude-haiku-5-5",
        explore: true,
        review_rounds: 0,
        first_pass: true,
        escalations: 0,
        reverted_7d: false,
        est_size: "L",
        actual_minutes: 40 + k,
        cost_usd: 0.8,
      });
    }
    for (k of valuesOf(range(3))) {
      rows.push({
        kind: "ticket",
        date: `2026-12-${27 + k}`,
        ticket: `#${910 + k}`,
        type: "L:feature:ui",
        model: "claude-sonnet-5-5",
        explore: false,
        review_rounds: k % 2,
        first_pass: k % 2 === 0,
        escalations: 0,
        reverted_7d: false,
        est_size: "L",
        actual_minutes: 45,
        cost_usd: 4.1,
      });
    }
    rows.push({
      kind: "ticket",
      date: "2027-01-04",
      ticket: "#920",
      type: "M:feature:sec",
      model: "claude-sonnet-5-5",
      explore: false,
      review_rounds: 1,
      first_pass: false,
      escalations: 0,
      reverted_7d: false,
      est_size: "M",
      actual_minutes: 190,
      cost_usd: 3.3,
    });
    fh = fileHandle(ledger, "w");
    fh.write(
      valuesOf(valuesOf(rows).map((x: any) => JSON.stringify(x) + "\n")).join(
        "",
      ),
    );
    env = { ...process.env, HOME: tmp };
    run = (...a: any[]) =>
      runProcess([process.execPath, ...valuesOf(a)], {
        env: env,
        capture_output: true,
        text: true,
        check: true,
      }).stdout.trim();
    out.route = valuesOf(
      [
        ["M:feature:money", 131],
        ["S:bug:ui", null],
        ["M:feature:api", 140],
        ["L:feature:ui", null],
      ].map(
        ([ty, n]: any) =>
          `$ route.ts ${ty}` +
          (hasValue(n) ? ` --issue ${n}` : "") +
          "\n" +
          run(
            path.join(SCRIPTS, "route.ts"),
            ty,
            ...valuesOf(hasValue(n) ? ["--issue", String(n)] : []),
            "--repo",
            repo,
          ),
      ),
    ).join("\n");
    out.sprint = run(
      path.join(SCRIPTS, "sprint.ts"),
      "--repo",
      repo,
      "--today",
      "2027-01-10",
    );

    s = roadmap.status(
      rm,
      r,
      data,
      recs,
      ["v0.1.0"],
      load_ledger(sd),
      TODAY,
      lanes,
    );
    out.roadmap_status = roadmap.render_status(s).trim();

    return Object.fromEntries(
      entries(out).map(([k, v]: any) => [k, _scrub(v, tmp)]),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    process.env = saved;
  }
}
export function _plan(release: any, gh: any, t: any, rc: any): any {
  let p: any;
  p = release.plan(gh, t, rc, "integration");
  return [p.version, p.tickets, p.compare];
}
export function _action(a: any): any {
  let what: any;
  const actions: Record<string, () => string> = {
    create_milestone: () => `${a.title} (due ${a.due})`,
    update_milestone: () => a.title,
    create_epic: () => `${a.key} — ${a.title} → ${a.milestone}, lane ${a.lane}`,
    move_epic: () => `#${a.issue} ${a.key}: ${a.from} → ${a.to}`,
    set_lane: () => `#${a.issue} ${a.key} → lane ${a.lane}`,
    close_milestone: () => a.title,
    ensure_label: () => a.label,
  };
  what = actions[a.do]();
  return `${formatNumber(a.do, `<17`)} ${what}`;
}
export function _trim_queue(report: any): any {
  let out: any, skip: any, line: any;

  [out, skip] = [[], false];
  for (line of report.split("\n")) {
    if (line.startsWith("## Lane queues")) {
      skip = true;
      out.push("## Lane queues (top 10)\n\n… one ranked list per lane …\n");
      continue;
    }
    if (
      hasValue(skip) &&
      line.startsWith("## ") &&
      !line.startsWith("## Lane queues")
    ) {
      skip = false;
    }
    if (!hasValue(skip)) {
      out.push(line);
    }
  }
  return valuesOf(out).join("\n");
}
export function _scrub(text: any, tmp: any): any {
  text = text.replaceAll(tmp, () => "~");
  return text.replace(/(lane:claim \S+) [0-9a-f]{8}/g, "$1 1a2b3c4d");
}
export function render(outputs: Row) {
  const tpl = fs.readFileSync(TEMPLATE, "utf8");
  return (
    "<!-- Generated by examples/demo.ts from docs/guide/USER_GUIDE.template.md: edit those, not this. -->\n" +
    tpl.replace(/\{\{(\w+)\}\}/g, (_, key) => {
      if (!Object.hasOwn(outputs, key))
        throw Error("template names outputs the demo does not produce: " + key);
      return outputs[key];
    })
  );
}
if (import.meta.main) {
  if (process.argv.includes("--help"))
    console.log("Usage: node examples/demo.ts [--check]");
  else {
    const guide = render(build());
    if (process.argv.includes("--check")) {
      if (fs.readFileSync(GUIDE, "utf8") !== guide) {
        console.error(
          "docs/USER_GUIDE.md is out of date: run node examples/demo.ts",
        );
        process.exitCode = 1;
      } else console.log("docs/USER_GUIDE.md is up to date");
    } else {
      fs.writeFileSync(GUIDE, guide);
      console.log("wrote " + path.relative(ROOT, GUIDE));
    }
  }
}
