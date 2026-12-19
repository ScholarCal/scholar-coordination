#!/usr/bin/env node
import * as paths from "node:path";
import * as dag from "./dag.ts";
import * as tr from "./tracker.ts";
import { spawnSync } from "node:child_process";
import {
  quote,
  hasValue,
  firstValue,
  contains,
  valuesOf,
  sizeOf,
  lookup,
  entries,
  compare,
  byKey,
  extreme,
  escapeRegex,
  interpolate,
  runProcess,
} from "./utils.ts";
import { type Row, state_dir, repo_root, load_json } from "./common.ts";
import { GitHub, detect_repo } from "./ghapi.ts";
import { parseCommand, runCli } from "./args.ts";

export const DEFAULT_RELEASE: any = {
  main_branch: "main",
  bump: "minor",
  tag_prefix: "v",
  staging_cmd: null,
  prod_cmd: null,
};
export const SEMVER: any = new RegExp(
  "^(.*?)(\\d+)\\.(\\d+)\\.(\\d+)(?:-rc\\.(\\d+))?$",
  "",
);
export class Fail extends Error {}
export function parse_tags(names: any, prefix: any = "v"): any {
  let prod: any, rcs: any, n: any, m: any, v: any;

  [prod, rcs] = [new Set<any>(), {}];
  for (n of valuesOf(names)) {
    if (!n.startsWith(prefix)) {
      continue;
    }
    m = SEMVER.exec(n.slice(sizeOf(prefix)));
    if (!hasValue(m) || hasValue(m[1] ?? null)) {
      continue;
    }
    v = [Number(m[2] ?? null), Number(m[3] ?? null), Number(m[4] ?? null)];
    if ((m[5] ?? null) == null) {
      prod.add(v);
    } else {
      (rcs[v] ??= []).push(Number(m[5] ?? null));
    }
  }
  return [
    [...valuesOf(prod)].sort(compare),
    Object.fromEntries(
      entries(rcs).map(([v, r]: any) => [v, [...valuesOf(r)].sort(compare)]),
    ),
  ];
}
export function bump(v: any, kind: any): any {
  let major: any, minor: any, patch: any;
  [major, minor, patch] = v;
  const bumps: Record<string, number[]> = {
    major: [major + 1, 0, 0],
    minor: [major, minor + 1, 0],
    patch: [major, minor, patch + 1],
  };
  if (!Object.hasOwn(bumps, kind)) throw new Fail("invalid bump");
  return bumps[kind];
}
export function vstr(v: any, prefix: any = "v", rc: any = null): any {
  return `${prefix}${v[0]}.${v[1]}.${v[2]}` + (hasValue(rc) ? `-rc.${rc}` : "");
}
export function parse_version(s: any, prefix: any = "v"): any {
  let m: any;
  m = SEMVER.exec(s.startsWith(prefix) ? s.slice(sizeOf(prefix)) : s);
  if (!hasValue(m)) {
    throw new Fail(`not a version: ${s}`);
  }
  return [Number(m[2] ?? null), Number(m[3] ?? null), Number(m[4] ?? null)];
}
export function pending_version(names: any, kind: any, prefix: any = "v"): any {
  let prod: any, rcs: any, latest: any, pending: any;

  [prod, rcs] = parse_tags(names, prefix);
  latest = hasValue(prod) ? prod.at(-1) : [0, 0, 0];
  pending = Object.keys(rcs)
    .map((k) => k.split(",").map(Number))
    .filter((v: any) => compare(v, latest) > 0 && !contains(prod, v));
  return hasValue(pending)
    ? extreme(valuesOf(pending), 1, null)
    : bump(latest, kind);
}
export function next_rc(names: any, v: any, prefix: any = "v"): any {
  let _prod: any, rcs: any;
  [_prod, rcs] = parse_tags(names, prefix);
  return firstValue(lookup(rcs, v), [0]).at(-1) + 1;
}
export function ticket_rows(t: any, issues: any): any {
  let rows: any, i: any, g: any;
  rows = [];
  for (i of valuesOf(issues)) {
    g = (p: any) =>
      i.labels
        .filter((l: any) => l.startsWith(p))
        .map((l: any) => l.slice(sizeOf(p)))[0] ?? null;
    rows.push({
      issue: i.number,
      title: i.title,
      milestone: i.milestone || g("milestone:") || "—",
      epic: g("epic:") || "—",
      feature: g("feature:"),
      type: g("type:") || "issue",
    });
  }
  return [...valuesOf(rows)].sort(
    byKey((r: any) => [r.milestone, r.epic, r.issue]),
  );
}
export function render_notes(
  version: any,
  rows: any,
  compare: any = null,
): any {
  let out: any, ms: any, r: any, feat: any;
  out = [`## ${version}`];
  if (!hasValue(rows)) {
    out.push(...["", "_No tracked tickets._"]);
  }
  ms = null;
  for (r of valuesOf(rows)) {
    if (r.milestone !== ms) {
      ms = r.milestone;
      out.push(...["", `### ${ms}`, ""]);
    }
    feat = hasValue(r.feature) ? ` · ${r.feature}` : "";
    out.push(`- #${r.issue} ${r.title} (${r.epic}${feat})`);
  }
  if (hasValue(compare)) {
    out.push(
      ...[
        "",
        `${compare.ahead_by} commits` +
          (hasValue(compare.url ?? null) ? ` · [diff](${compare.url})` : ""),
      ],
    );
  }
  return valuesOf(out).join("\n").trim() + "\n";
}
export function refs_block(rows: any): any {
  return valuesOf(valuesOf(rows).map((r: any) => `Refs #${r.issue}`)).join(
    "\n",
  );
}
export function plan(
  gh: any,
  t: any,
  rc_cfg: any,
  integration: any,
  kind: any = null,
): any {
  let names: any, v: any, cmp_: any, merged: any, rows: any;
  names = gh.tags();
  v = pending_version(names, kind || rc_cfg.bump, rc_cfg.tag_prefix);
  cmp_ = gh.compare(rc_cfg.main_branch, integration);
  merged = gh.issues("all", [t.status_prefix + "merged"]);
  rows = ticket_rows(t, merged);
  return {
    version: vstr(v, rc_cfg.tag_prefix),
    ahead_by: cmp_.ahead_by,
    tickets: rows,
    commits: cmp_.commits,
    compare: cmp_,
  };
}
export function promote(
  gh: any,
  t: any,
  rc_cfg: any,
  integration: any,
  kind: any = null,
  draft_only: any = false,
): any {
  let p: any, title: any, body: any, n: any;
  p = plan(gh, t, rc_cfg, integration, kind);
  if (p.ahead_by === 0) {
    throw new Fail(
      `${integration} has nothing that ${rc_cfg.main_branch} lacks`,
    );
  }
  title = `Release ${p.version}`;
  body =
    `Promotes \`${integration}\` into \`${rc_cfg.main_branch}\`. Merge with a **merge commit** (never squash), then run \`release.ts staging --pr <this PR>\`.

` +
    render_notes(p.version, p.tickets, p.compare) +
    "\n" +
    refs_block(p.tickets) +
    "\n";
  if (hasValue(draft_only)) {
    return { title: title, body: body };
  }
  n = gh.open_pr(integration, rc_cfg.main_branch);
  if (hasValue(n)) {
    gh.update_pr(n, title, body);
    return { pr: n, title: title, updated: true, tickets: sizeOf(p.tickets) };
  }
  return {
    pr: gh.create_pr(title, body, integration, rc_cfg.main_branch),
    title: title,
    created: true,
    tickets: sizeOf(p.tickets),
  };
}
export function run_hook(cmd: any, root: any, kw: Row = {}): any {
  let line: any, p: any;
  if (!hasValue(cmd)) {
    return null;
  }
  line = interpolate(cmd, {
    ...Object.fromEntries(
      entries(kw).map(([k, v]: any) => [k, quote(String(v))]),
    ),
  });
  p = spawnSync(line, {
    shell: true,
    cwd: root ?? undefined,
    encoding: "utf8",
  });
  if (p.status !== 0) {
    throw new Fail(`hook failed (${p.status}): ${line}
${p.stderr.trim().slice(-2000)}`);
  }
  return { cmd: line, ok: true };
}
export function staging(
  gh: any,
  t: any,
  rc_cfg: any,
  pr_number: any,
  root: any = null,
): any {
  let pr: any,
    m: any,
    v: any,
    names: any,
    sha: any,
    warnings: any,
    rc: any,
    tag: any,
    issues: any,
    rows: any,
    url: any,
    label: any,
    moved: any,
    i: any,
    st: any,
    hook: any;
  pr = gh.pr(pr_number);
  if (!hasValue(pr.merged)) {
    throw new Fail(
      `PR #${pr_number} isn't merged yet; review and merge it (merge commit) first`,
    );
  }
  if (pr.base !== rc_cfg.main_branch) {
    throw new Fail(
      `PR #${pr_number} targets ${pr.base}, not ${rc_cfg.main_branch}`,
    );
  }
  m = new RegExp(
    "\\b(" + escapeRegex(rc_cfg.tag_prefix) + "\\d+\\.\\d+\\.\\d+)\\b",
    "",
  ).exec(pr.title);
  if (!hasValue(m)) {
    throw new Fail(
      `PR #${pr_number} title "${pr.title}" names no version; promotion PRs are "Release vX.Y.Z"`,
    );
  }
  v = parse_version(m[1] ?? null, rc_cfg.tag_prefix);
  names = gh.tags();
  if (contains(names, vstr(v, rc_cfg.tag_prefix))) {
    throw new Fail(
      `${vstr(v, rc_cfg.tag_prefix)} is already released; promote again for a new version`,
    );
  }
  sha = pr.merge_commit_sha;
  warnings = [];
  if (gh.commit_parents(sha) < 2) {
    warnings.push(
      "the promotion PR was not merged with a merge commit: integration and main now differ in history, so the next promotion will show these commits again",
    );
  }
  rc = next_rc(names, v, rc_cfg.tag_prefix);
  tag = vstr(v, rc_cfg.tag_prefix, rc);
  issues = valuesOf(dag.referenced_issues(pr.body)).map((n: any) =>
    gh.issue(n),
  );
  rows = ticket_rows(t, issues);
  url = gh.create_release(
    tag,
    sha,
    `${tag} (staging)`,
    render_notes(tag, rows),
    true,
    false,
  );
  label = `release:${vstr(v, rc_cfg.tag_prefix)}`;
  tr.ensure_labels(gh, [label]);
  moved = [];
  for (i of valuesOf(issues)) {
    st = tr.status_of(t, i);
    gh.add_labels(i.number, [label]);
    if (st === "merged") {
      tr.set_status(
        gh,
        t,
        i.number,
        "staging",
        t.coordinator_session,
        `On staging in ${tag}.`,
        pr_number,
      );
      moved.push(i.number);
    }
  }
  hook = run_hook(rc_cfg.staging_cmd, root, {
    tag: tag,
    sha: sha,
    version: vstr(v, rc_cfg.tag_prefix),
  });
  return {
    tag: tag,
    sha: sha,
    release: url,
    staged: moved,
    label: label,
    hook: hook,
    warnings: warnings,
  };
}
export function prod(
  gh: any,
  t: any,
  rc_cfg: any,
  version: any = null,
  done: any = false,
  root: any = null,
): any {
  let names: any,
    prod_v: any,
    rcs: any,
    v: any,
    final: any,
    rc_tag: any,
    sha: any,
    label: any,
    issues: any,
    rows: any,
    url: any,
    moved: any,
    closed: any,
    i: any,
    hook: any;
  names = gh.tags();
  [prod_v, rcs] = parse_tags(names, rc_cfg.tag_prefix);
  v = hasValue(version)
    ? parse_version(version, rc_cfg.tag_prefix)
    : extreme(
        Object.keys(rcs)
          .map((k) => k.split(",").map(Number))
          .filter(
            (x: any) => !hasValue(prod_v) || compare(x, prod_v.at(-1)) > 0,
          ),
        1,
        null,
      );
  if (v == null || !contains(rcs, v)) {
    throw new Fail("no staged release candidate to ship; run staging first");
  }
  final = vstr(v, rc_cfg.tag_prefix);
  if (contains(names, final)) {
    throw new Fail(`${final} is already released`);
  }
  rc_tag = vstr(v, rc_cfg.tag_prefix, rcs[v].at(-1));
  sha = gh.tag_sha(rc_tag);
  label = `release:${final}`;
  issues = gh.issues("all", [label]);
  rows = ticket_rows(t, issues);
  url = gh.create_release(
    final,
    sha,
    final,
    render_notes(final, rows) +
      `
Shipped from ${rc_tag}.
`,
    false,
    true,
  );
  [moved, closed] = [[], []];
  for (i of valuesOf(issues)) {
    if (tr.status_of(t, i) === "staging") {
      tr.set_status(
        gh,
        t,
        i.number,
        "deployed",
        t.coordinator_session,
        `In production in ${final}.`,
      );
      moved.push(i.number);
    }
    if (hasValue(done) && tr.status_of(t, gh.issue(i.number)) === "deployed") {
      tr.set_status(
        gh,
        t,
        i.number,
        "done",
        t.coordinator_session,
        `Released in ${final}.`,
      );
      closed.push(i.number);
    }
  }
  hook = run_hook(rc_cfg.prod_cmd, root, {
    tag: final,
    sha: sha,
    version: final,
  });
  return {
    tag: final,
    from: rc_tag,
    sha: sha,
    release: url,
    deployed: moved,
    done: closed,
    hook: hook,
  };
}
export function status(gh: any, t: any, rc_cfg: any): any {
  let names: any, prod_v: any, rcs: any, latest: any, pending: any, count: any;
  names = gh.tags();
  [prod_v, rcs] = parse_tags(names, rc_cfg.tag_prefix);
  latest = hasValue(prod_v) ? prod_v.at(-1) : null;
  pending = [
    ...Object.keys(rcs)
      .map((k) => k.split(",").map(Number))
      .filter((v: any) => latest == null || compare(v, latest) > 0),
  ].sort(compare);
  count = (s: any) => sizeOf(gh.issues("all", [t.status_prefix + s]));
  return {
    production: hasValue(latest) ? vstr(latest, rc_cfg.tag_prefix) : null,
    staging: hasValue(pending)
      ? vstr(pending.at(-1), rc_cfg.tag_prefix, rcs[pending.at(-1)].at(-1))
      : null,
    tickets: Object.fromEntries(
      ["merged", "staging", "deployed"].map((s: any) => [s, count(s)]),
    ),
  };
}
export const commands = {
  plan: "--bump",
  promote: "--bump --draft-only?",
  staging: "--pr#!",
  prod: "--version --done?",
  status: "",
};
export function main(argv: any = process.argv.slice(2), client?: any): any {
  const a = parseCommand(commands, argv, false);
  let root: any,
    cfg: any,
    t: any,
    rc_cfg: any,
    integration: any,
    gh: any,
    p: any,
    r: any;
  root = repo_root(a.repo);
  cfg = load_json(paths.join(state_dir(a.repo), "config.json"), {}) || {};
  t = tr.tracker_cfg(cfg, root);
  rc_cfg = { ...DEFAULT_RELEASE, ...((cfg.release ?? null) || {}) };
  integration = cfg.integration_branch ?? "integration";
  if (integration === rc_cfg.main_branch) {
    throw new Fail(
      "integration_branch and release.main_branch are the same; releases need a separate integration branch",
    );
  }
  gh = client ?? new GitHub(t.repo || detect_repo(root), root);
  if (a.cmd === "plan") {
    p = plan(gh, t, rc_cfg, integration, a.bump);
    process.stdout.write(render_notes(p.version, p.tickets, p.compare));
    if (p.ahead_by === 0) {
      console.log("\nNothing to release.");
    }
  } else if (a.cmd === "promote") {
    r = promote(gh, t, rc_cfg, integration, a.bump, a.draft_only);
    console.log(hasValue(a.draft_only) ? r.body : JSON.stringify(r, null, 2));
  } else if (a.cmd === "staging") {
    console.log(JSON.stringify(staging(gh, t, rc_cfg, a.pr, root), null, 2));
  } else if (a.cmd === "prod") {
    console.log(
      JSON.stringify(prod(gh, t, rc_cfg, a.version, a.done, root), null, 2),
    );
  } else if (a.cmd === "status") {
    console.log(JSON.stringify(status(gh, t, rc_cfg), null, 2));
  }
}
if (import.meta.main) runCli(main);
