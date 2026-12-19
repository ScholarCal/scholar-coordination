#!/usr/bin/env node
import * as paths from "node:path";
import * as dag from "./dag.ts";
import * as tr from "./tracker.ts";
import { spawnSync } from "node:child_process";
import {
  quote,
  hasValue,
  contains,
  valuesOf,
  sizeOf,
  lookup,
  entries,
  compare,
  byKey,
  escapeRegex,
  interpolate,
} from "./utils.ts";
import { type Row, state_dir, repo_root, load_json } from "./common.ts";
import { type GitHubClient, GitHub, detect_repo } from "./ghapi.ts";
import { fail, parseCommand, runCli } from "./args.ts";

export const DEFAULT_RELEASE = {
  main_branch: "main",
  bump: "minor",
  tag_prefix: "v",
  staging_cmd: null,
  prod_cmd: null,
};
const SEMVER = /^(.*?)(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/;
export class Fail extends Error {}
type Candidates = Record<string, number[]>;
export function parse_tags(
  names: string[],
  prefix = "v",
): [number[][], Candidates] {
  const releases = new Map<string, number[]>(),
    rcs: Candidates = {};
  for (const tag of names) {
    if (!tag.startsWith(prefix)) continue;
    const match = SEMVER.exec(tag.slice(prefix.length));
    if (!match || match[1]) continue;
    const version = match.slice(2, 5).map(Number),
      key = String(version);
    if (match[5] === undefined) releases.set(key, version);
    else (rcs[key] ??= []).push(Number(match[5]));
  }
  for (const list of Object.values(rcs)) list.sort((a, b) => a - b);
  return [[...releases.values()].sort(compare), rcs];
}
function candidatesAfter(rcs: Candidates, latest?: number[]) {
  return Object.keys(rcs)
    .map((k) => k.split(",").map(Number))
    .filter((v) => !latest || compare(v, latest) > 0)
    .sort(compare);
}
export function bump([major, minor, patch]: number[], kind: string) {
  switch (kind) {
    case "major":
      return [major + 1, 0, 0];
    case "minor":
      return [major, minor + 1, 0];
    case "patch":
      return [major, minor, patch + 1];
    default:
      throw new Fail("invalid bump");
  }
}
export function vstr(v: number[], prefix = "v", rc?: number | null) {
  return prefix + v.join(".") + (rc ? "-rc." + rc : "");
}
export function parse_version(s: string, prefix = "v") {
  const match = SEMVER.exec(s.startsWith(prefix) ? s.slice(prefix.length) : s);
  if (!match) throw new Fail(`not a version: ${s}`);
  return match.slice(2, 5).map(Number);
}
export function pending_version(names: string[], kind: string, prefix = "v") {
  const [prod, rcs] = parse_tags(names, prefix),
    latest = prod.at(-1) ?? [0, 0, 0];
  return candidatesAfter(rcs, latest).at(-1) ?? bump(latest, kind);
}
export function next_rc(names: string[], v: number[], prefix = "v") {
  const [, rcs] = parse_tags(names, prefix);
  return (rcs[String(v)]?.at(-1) ?? 0) + 1;
}
export function ticket_rows(t: Row, issues: Row[]) {
  let rows, i: Row, g;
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
  version: string,
  rows: Row[],
  compare: Row | null = null,
) {
  let out, ms, r, feat;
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
  if (compare) {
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
export function refs_block(rows: Row[]) {
  return valuesOf(valuesOf(rows).map((r: any) => `Refs #${r.issue}`)).join(
    "\n",
  );
}
export function plan(
  gh: GitHubClient,
  t: Row,
  rc_cfg: Row,
  integration: string,
  kind: string | null = null,
) {
  let names, v, cmp_, merged, rows;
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
  gh: GitHubClient,
  t: Row,
  rc_cfg: Row,
  integration: string,
  kind: string | null = null,
  draft_only: boolean = false,
) {
  let p, title, body, n;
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
export function run_hook(cmd: string, root: string | null, kw: Row = {}) {
  let line, p;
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
  gh: GitHubClient,
  t: Row,
  rc_cfg: Row,
  pr_number: number,
  root: string | null = null,
) {
  let pr,
    m,
    v,
    names,
    sha,
    warnings,
    rc,
    tag,
    issues,
    rows,
    url,
    label,
    moved: number[],
    i: Row,
    st,
    hook;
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
  if (!m) {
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
  gh: GitHubClient,
  t: Row,
  rc_cfg: Row,
  version: string | null = null,
  done: boolean = false,
  root: string | null = null,
) {
  let names,
    prod_v,
    rcs,
    v,
    final,
    rc_tag,
    sha,
    label,
    issues,
    rows,
    url,
    moved: number[],
    closed: number[],
    i: Row,
    hook;
  names = gh.tags();
  [prod_v, rcs] = parse_tags(names, rc_cfg.tag_prefix);
  v = version
    ? parse_version(version, rc_cfg.tag_prefix)
    : candidatesAfter(rcs, prod_v.at(-1)).at(-1);
  if (v == null || !Object.hasOwn(rcs, String(v))) {
    throw new Fail("no staged release candidate to ship; run staging first");
  }
  final = vstr(v, rc_cfg.tag_prefix);
  if (contains(names, final)) {
    throw new Fail(`${final} is already released`);
  }
  rc_tag = vstr(v, rc_cfg.tag_prefix, rcs[String(v)].at(-1));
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
export function status(gh: GitHubClient, t: Row, rc_cfg: Row) {
  const [prod, rcs] = parse_tags(gh.tags(), rc_cfg.tag_prefix);
  const latest = prod.at(-1),
    pending = candidatesAfter(rcs, latest).at(-1);
  return {
    production: latest ? vstr(latest, rc_cfg.tag_prefix) : null,
    staging: pending
      ? vstr(pending, rc_cfg.tag_prefix, rcs[String(pending)].at(-1))
      : null,
    tickets: Object.fromEntries(
      ["merged", "staging", "deployed"].map((state) => [
        state,
        gh.issues("all", [t.status_prefix + state]).length,
      ]),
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
export function main(
  argv: string[] = process.argv.slice(2),
  client?: GitHubClient,
): void {
  const a = parseCommand(commands, argv, false);
  if (a.bump !== undefined && !["major", "minor", "patch"].includes(a.bump))
    fail("invalid bump: " + a.bump);
  let root, cfg, t, rc_cfg, integration, gh, p, r;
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
