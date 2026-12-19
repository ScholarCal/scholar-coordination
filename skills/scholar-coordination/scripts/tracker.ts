#!/usr/bin/env node
import { jsonLine } from "./common.ts";
import * as fs from "node:fs";
import * as paths from "node:path";
import * as dag from "./dag.ts";
import * as work_queue from "./work_queue.ts";
import {
  hasValue,
  firstValue,
  contains,
  valuesOf,
  sizeOf,
  lookup,
  entries,
  compare,
  byKey,
  range,
  iso,
  localDay,
  escapeRegex,
  interpolate,
  findAll,
  splitOnce,
  trimChars,
  fileHandle,
  runProcess,
} from "./utils.ts";
import {
  type Row,
  describe,
  attempts,
  state_dir,
  repo_root,
  load_json,
} from "./common.ts";
import { randomUUID } from "node:crypto";
import { GitHub, detect_repo } from "./ghapi.ts";
import { parseCommand, runCli, fail } from "./args.ts";

export const STATUSES = [
  "todo",
  "in-progress",
  "testing",
  "blocked",
  "merging",
  "merged",
  "staging",
  "deployed",
  "done",
  "cancelled",
];
export const TRANSITIONS: Record<string, Set<string>> = {
  todo: new Set(["in-progress", "blocked", "cancelled"]),
  "in-progress": new Set([
    "todo",
    "testing",
    "blocked",
    "merging",
    "cancelled",
  ]),
  testing: new Set(["in-progress", "blocked", "merging", "todo", "cancelled"]),
  blocked: new Set(["todo", "in-progress", "testing", "cancelled"]),
  merging: new Set([
    "in-progress",
    "testing",
    "blocked",
    "merged",
    "cancelled",
  ]),
  merged: new Set(["staging", "deployed", "done", "in-progress"]),
  staging: new Set(["deployed", "done", "in-progress"]),
  deployed: new Set(["done", "in-progress"]),
  done: new Set(["in-progress"]),
  cancelled: new Set(["todo"]),
};
export const HELD = new Set(["in-progress", "testing", "blocked", "merging"]);
export const COORDINATOR_ONLY = new Set([
  "merged",
  "staging",
  "deployed",
  "done",
  "cancelled",
]);
export const DONE_LIKE = new Set([
  "merged",
  "staging",
  "deployed",
  "done",
  "cancelled",
]);
export const RANK: Record<string, number> = {
  merged: 1,
  staging: 2,
  deployed: 3,
  done: 4,
};
export const COLORS = {
  todo: "d4d4d8",
  "in-progress": "3b82f6",
  testing: "f59e0b",
  blocked: "dc2626",
  merging: "a855f7",
  merged: "16a34a",
  staging: "06b6d4",
  deployed: "0d9488",
  done: "15803d",
  cancelled: "71717a",
};
export const TYPES = {
  "type:milestone": "fbbf24",
  "type:epic": "7c3aed",
  "type:story": "2563eb",
  "type:task": "64748b",
};
export const DEFAULT_TRACKER = {
  project: null,
  repo: null,
  session_label: "{project}-{session}",
  milestone_mode: "github",
  close_on: "done",
  stale_hours: 24,
  sessions: 12,
  status_prefix: "status:",
  coordinator_session: "00",
};
export class Fail extends Error {}
export function tracker_cfg(cfg: any, root: any): any {
  let t: any;
  t = { ...DEFAULT_TRACKER, ...((cfg.tracker ?? null) || {}) };
  t.project = t.project || paths.basename(root);
  if (!contains(RANK, t.close_on)) {
    throw new Fail(
      `tracker.close_on must be one of ${valuesOf(RANK).join(", ")}`,
    );
  }
  return t;
}
export function session_label(t: any, session: any): any {
  return interpolate(t.session_label, {
    project: t.project,
    session: String(session).padStart(2, "0"),
  });
}
export function session_re(t: any): any {
  let pat: any;
  pat = escapeRegex(t.session_label).replaceAll(escapeRegex("{project}"), () =>
    escapeRegex(t.project),
  );
  return new RegExp(
    "^" + pat.replaceAll(escapeRegex("{session}"), () => "(\\d+)") + "$",
    "",
  );
}
export function infer_session(t: any, cwd: any = null): any {
  let top: any, m: any;
  if (hasValue(process.env.LANE_SESSION ?? null)) {
    return String(process.env.LANE_SESSION).padStart(2, "0");
  }
  try {
    top = runProcess(["git", "rev-parse", "--show-toplevel"], {
      cwd: cwd,
      capture_output: true,
      text: true,
      check: true,
    }).stdout.trim();
  } catch (e: any) {
    return "00";
  }
  m = new RegExp(`^${escapeRegex(t.project)}-(\\d+)$`, "").exec(
    paths.basename(top),
  );
  return hasValue(m) ? String(m[1]).padStart(2, "0") : "00";
}
export function status_of(t: any, issue: any): any {
  let p: any, found: any;
  p = t.status_prefix;
  found = issue.labels
    .filter(
      (l: any) => l.startsWith(p) && contains(STATUSES, l.slice(sizeOf(p))),
    )
    .map((l: any) => l.slice(sizeOf(p)));
  if (hasValue(found)) {
    return found[0];
  }
  return issue.state === "open" ? "todo" : "done";
}
export function holders(t: any, issue: any): any {
  let rx: any;
  rx = session_re(t);
  return issue.labels.filter((l: any) => rx.exec(l));
}
export const MARK = new RegExp(
  "<!-- lane:(claim|release|reset) ?([^ >]*)? ?[^>]*-->",
  "",
);
export function claim_winner(comments: any): any {
  let holder: any, c: any, kind: any, who: any;

  holder = null;
  for (c of valuesOf(
    [...valuesOf(comments)].sort(byKey((c: any) => [c.created_at, c.id])),
  )) {
    for ([kind, who] of findAll(MARK, c.body)) {
      if (kind === "claim" && holder == null) {
        holder = who;
      } else if (kind === "release" && who === holder) {
        holder = null;
      } else if (kind === "reset") {
        holder = null;
      }
    }
  }
  return holder;
}
export function claim(
  gh: any,
  t: any,
  n: any,
  session: any,
  force: any = false,
): any {
  let me: any, i: any, st: any, others: any, active: any, s: any, winner: any;
  me = session_label(t, session);
  i = gh.issue(n);
  if (i.state !== "open" && !hasValue(force)) {
    throw new Fail(`#${n} is closed`);
  }
  [st, others] = [
    status_of(t, i),
    valuesOf(holders(t, i)).filter((h: any) => h !== me),
  ];
  if (contains(i.labels, me) && contains(HELD, st)) {
    return { claimed: true, issue: n, session: me, note: "already yours" };
  }
  if (hasValue(others) && !hasValue(force)) {
    throw new Fail(`#${n} is claimed by ${valuesOf(others).join(", ")}`);
  }
  if (st !== "todo" && !hasValue(force)) {
    throw new Fail(
      `#${n} is ${st}; only todo tickets can be claimed (--force to override)`,
    );
  }
  if (
    !hasValue(force) &&
    String(session).padStart(2, "0") !== t.coordinator_session
  ) {
    active = gh
      .issues("open", [me])
      .filter((i2: any) => i2.number !== n && contains(HELD, status_of(t, i2)))
      .map((i2: any) => i2.number);
    if (hasValue(active)) {
      throw new Fail(
        `${me} already holds #${valuesOf(valuesOf(active).map(String)).join(", #")}; finish, block or release it first`,
      );
    }
  }
  gh.comment(
    n,
    `<!-- lane:claim ${me} ${randomUUID().replaceAll("-", "").slice(0, 8)} -->
🔒 Claimed by **${me}**.`,
  );
  gh.add_labels(n, [me, t.status_prefix + "in-progress"]);
  for (s of valuesOf(STATUSES)) {
    if (s !== "in-progress" && contains(i.labels, t.status_prefix + s)) {
      gh.remove_label(n, t.status_prefix + s);
    }
  }
  winner = claim_winner(gh.comments(n));
  if (winner !== me) {
    gh.remove_label(n, me);
    gh.comment(
      n,
      `<!-- lane:release ${me} -->
↩︎ ${me} lost the claim race to **${winner}**.`,
    );
    return { claimed: false, issue: n, session: me, winner: winner };
  }
  return { claimed: true, issue: n, session: me };
}
export function fail_ticket(
  gh: any,
  t: any,
  n: any,
  session: any,
  lane: any,
  note: any,
): any {
  let issue: any, labels: any, count: any, nextStatus: any, old: any;
  issue = gh.issue(n);
  if (issue.state !== "open" || !contains(HELD, status_of(t, issue))) {
    throw new Fail("only active tickets can fail");
  }
  if (
    String(session).padStart(2, "0") !== t.coordinator_session &&
    !contains(holders(t, issue), session_label(t, session))
  ) {
    throw new Fail("only the holder or coordinator can report failure");
  }
  if (!hasValue(note.trim())) {
    throw new Fail("provide failure notes for the next worker");
  }
  labels = [...valuesOf(issue.labels)];
  count = attempts(labels) + 1;
  nextStatus = [`attempt:${count}`, `failed-lane:${lane}`];
  ensure_labels(gh, nextStatus);
  gh.add_labels(n, nextStatus);
  for (old of valuesOf(labels)) {
    if (
      ["attempt:", "failed-lane:"].some((p) => old.startsWith(p)) &&
      !contains(nextStatus, old)
    ) {
      gh.remove_label(n, old);
    }
  }
  set_status(
    gh,
    t,
    n,
    "todo",
    session,
    `Attempt ${count} failed on ${lane}: ${note}`,
    undefined,
    true,
  );
  return { issue: n, attempt: count, lane: lane, status: "todo" };
}
export function set_status(
  gh: any,
  t: any,
  n: any,
  nextStatus: any,
  session: any = null,
  note: any = null,
  pr: any = null,
  force: any = false,
): any {
  let i: any,
    cur: any,
    me: any,
    held: any,
    markers: any,
    lines: any,
    s: any,
    h: any,
    closed: any;
  if (!contains(STATUSES, nextStatus)) {
    throw new Fail(
      `unknown status ${nextStatus}; use one of ${valuesOf(STATUSES).join(", ")}`,
    );
  }
  i = gh.issue(n);
  cur = status_of(t, i);
  if (nextStatus === cur) {
    return { issue: n, status: nextStatus, changed: false };
  }
  if (!contains(TRANSITIONS[cur], nextStatus) && !hasValue(force)) {
    throw new Fail(
      `#${n}: ${cur} → ${nextStatus} isn't allowed (from ${cur}: ${valuesOf([...valuesOf(TRANSITIONS[cur])].sort(compare)).join(", ")}; --force to override)`,
    );
  }
  if (nextStatus === "blocked" && !hasValue(note)) {
    throw new Fail("blocked needs --note saying what it waits on");
  }
  if (
    contains(COORDINATOR_ONLY, nextStatus) &&
    session != null &&
    String(session).padStart(2, "0") !== t.coordinator_session &&
    !hasValue(force)
  ) {
    throw new Fail(
      `only the coordinator (session ${t.coordinator_session}) sets ${nextStatus}; report the PR as ready and let it review`,
    );
  }
  me = session != null ? session_label(t, session) : null;
  held = holders(t, i);
  [markers, lines] = [
    [],
    [
      `**${cur} → ${nextStatus}**` +
        (hasValue(me) ? ` by ${me}` : "") +
        (hasValue(pr) ? ` · PR #${pr}` : ""),
    ],
  ];
  if (hasValue(note)) {
    lines.push(note);
  }
  gh.add_labels(n, [t.status_prefix + nextStatus]);
  for (s of valuesOf(STATUSES)) {
    if (s !== nextStatus && contains(i.labels, t.status_prefix + s)) {
      gh.remove_label(n, t.status_prefix + s);
    }
  }
  if (contains(HELD, nextStatus)) {
    if (!hasValue(held) && hasValue(me)) {
      gh.add_labels(n, [me]);
      markers.push(
        `<!-- lane:claim ${me} ${randomUUID().replaceAll("-", "").slice(0, 8)} -->`,
      );
    }
  } else {
    for (h of valuesOf(held)) {
      gh.remove_label(n, h);
      markers.push(`<!-- lane:release ${h} -->`);
    }
    if (nextStatus === "todo") {
      markers.push("<!-- lane:reset -->");
    }
  }
  gh.comment(n, valuesOf(markers.concat(lines)).join("\n"));
  closed = i.state !== "open";
  if (nextStatus === "cancelled" && !hasValue(closed)) {
    gh.set_state(n, "closed", "not_planned");
  } else if (
    contains(RANK, nextStatus) &&
    RANK[nextStatus] >= RANK[t.close_on] &&
    !hasValue(closed)
  ) {
    gh.set_state(n, "closed", "completed");
  } else if (
    (contains(HELD, nextStatus) || nextStatus === "todo") &&
    hasValue(closed)
  ) {
    gh.set_state(n, "open");
  }
  return { issue: n, status: nextStatus, from: cur, changed: true };
}
export function milestone_ref(gh: any, t: any, name: any): any {
  let ms: any;

  if (!hasValue(name)) {
    return [null, []];
  }
  if (t.milestone_mode === "label") {
    return [null, [`milestone:${name}`]];
  }
  ms = gh.milestones();
  if (!contains(ms, name)) {
    throw new Fail(
      `no milestone "${name}"; create it with: tracker.ts milestone "${name}"`,
    );
  }
  return [ms[name], []];
}
export function ensure_labels(gh: any, names: any, have: any = null): any {
  let name: any, color: any;
  have = have == null ? gh.labels() : have;
  for (name of valuesOf(names)) {
    if (contains(have, name)) {
      continue;
    }
    color = lookup(
      COLORS,
      splitOnce(name, ":").at(-1),
      lookup(TYPES, name, name.startsWith("epic:") ? "c7d2fe" : "e5e7eb"),
    );
    try {
      gh.create_label(name, color);
    } catch (e: any) {
      if (!contains(e.message, "already_exists")) {
        throw e;
      }
    }
    have.add(name);
  }
}
export function find_epic(gh: any, key: any): any {
  let found: any;
  found = gh.issues("all", ["type:epic", `epic:${key}`]);
  if (!hasValue(found)) {
    throw new Fail(
      `no epic issue labelled type:epic + epic:${key}; create it with: tracker.ts epic TITLE --key ${key}`,
    );
  }
  return [...valuesOf(found)].sort(byKey((i: any) => i.number))[0];
}
export function _body(text: any, parent: any = null, depends: any = null): any {
  let parts: any, meta: any;
  parts = hasValue(text) ? [text.trim()] : [];
  meta = (hasValue(parent) ? [`Parent: #${parent}`] : []).concat(
    hasValue(depends) ? [`Depends on: ${depends}`] : [],
  );
  return valuesOf(
    parts.concat(hasValue(meta) ? [valuesOf(meta).join("\n")] : []),
  ).join("\n\n");
}
export function create(
  gh: any,
  t: any,
  kind: any,
  title: any,
  {
    key = null,
    epic = null,
    story = null,
    milestone = null,
    feature = null,
    size = null,
    priority = null,
    depends = null,
    lane = null,
    body = "",
  }: Row = {},
): any {
  let labels: any,
    ms_num: any,
    parent: any,
    extra: any,
    e: any,
    s: any,
    _: any,
    issue: any;
  [labels, ms_num, parent] = [[`type:${kind}`], null, null];
  if (kind === "epic") {
    labels.push(`epic:${key}`);
    [ms_num, extra] = milestone_ref(gh, t, milestone);
    labels.push(...extra);
  } else if (kind === "story") {
    e = find_epic(gh, epic);
    parent = e;
    labels.push(`epic:${epic}`);
    if (hasValue(milestone)) {
      [ms_num, extra] = milestone_ref(gh, t, milestone);
    } else if (t.milestone_mode === "label") {
      extra = e.labels.filter((l: any) => l.startsWith("milestone:"));
    } else {
      [ms_num, extra] = milestone_ref(gh, t, e.milestone);
    }
    labels.push(...extra);
  } else if (kind === "task") {
    s = gh.issue(story);
    parent = s;
    labels.push(
      ...s.labels.filter((l: any) =>
        new RegExp("^(epic|feature|milestone|lane|priority):", "").exec(l),
      ),
    );
    if (t.milestone_mode !== "label" && hasValue(s.milestone)) {
      [ms_num, _] = milestone_ref(gh, t, s.milestone);
    }
  }
  if (hasValue(feature)) {
    labels.push(`feature:${feature}`);
  }
  if (hasValue(size)) {
    labels.push(`size:${size.toUpperCase()}`);
  }
  if (hasValue(priority)) {
    labels.push(
      `priority:${priority.startsWith("p") ? priority : "p" + priority}`,
    );
  }
  if (hasValue(lane)) {
    labels.push(`lane:${String(lane).padStart(2, "0")}`);
  }
  labels.push(t.status_prefix + "todo");
  labels = [
    ...valuesOf(
      Object.fromEntries(valuesOf(labels).map((k: any) => [k, null])),
    ),
  ];
  ensure_labels(gh, labels);
  issue = gh.create_issue(
    title,
    _body(body, hasValue(parent) ? parent.number : null, depends),
    labels,
    ms_num,
  );
  if (hasValue(parent)) {
    gh.add_sub_issue(parent.number, issue.id);
  }
  return {
    issue: issue.number,
    labels: labels,
    parent: hasValue(parent) ? parent.number : null,
  };
}
export function board(
  gh: any,
  t: any,
  milestone: any = null,
  epic: any = null,
  now: any = null,
): any {
  let issues: any,
    rows: any,
    i: any,
    key: any,
    claims: any,
    stale: any,
    odd: any,
    stale_before: any,
    st: any,
    hs: any,
    statuses: any,
    why: any;
  now = now || Date.now();
  issues = gh
    .issues("all")
    .filter(
      (i: any) =>
        !contains(i.labels, "type:epic") &&
        !contains(i.labels, "type:milestone"),
    );
  if (hasValue(milestone)) {
    issues = valuesOf(issues).filter(
      (i: any) =>
        i.milestone === milestone ||
        contains(i.labels, `milestone:${milestone}`),
    );
  }
  if (hasValue(epic)) {
    issues = valuesOf(issues).filter((i: any) =>
      contains(i.labels, `epic:${epic}`),
    );
  }
  function group_of(i: any, prefix: any): any {
    return (
      i.labels
        .filter((l: any) => l.startsWith(prefix))
        .map((l: any) => l.slice(sizeOf(prefix)))[0] ?? "—"
    );
  }
  function ms_of(i: any): any {
    return i.milestone || group_of(i, "milestone:");
  }
  rows = {};
  for (i of valuesOf(issues)) {
    key = [ms_of(i), group_of(i, "epic:")];
    (rows[JSON.stringify(key)] ??= Object.fromEntries(
      valuesOf(STATUSES).map((s: any) => [s, 0]),
    ))[status_of(t, i)] += 1;
  }
  [claims, stale, odd] = [[], [], []];
  stale_before = now - t.stale_hours * 3600000;
  for (i of valuesOf(issues)) {
    [st, hs] = [status_of(t, i), holders(t, i)];
    statuses = i.labels.filter((l: any) => l.startsWith(t.status_prefix));
    if (hasValue(hs) && i.state === "open") {
      claims.push({
        issue: i.number,
        title: i.title,
        session: valuesOf(hs).join(", "),
        status: st,
      });
      if (
        hasValue(i.updated_at) &&
        Date.parse(i.updated_at.replaceAll("Z", () => "+00:00")) < stale_before
      ) {
        stale.push({
          issue: i.number,
          session: valuesOf(hs).join(", "),
          status: st,
          updated: i.updated_at,
        });
      }
    }
    why = [];
    if (sizeOf(statuses) > 1) {
      why.push(`${sizeOf(statuses)} status labels`);
    }
    if (sizeOf(hs) > 1) {
      why.push(`claimed by ${sizeOf(hs)} sessions`);
    }
    if (contains(HELD, st) && st !== "blocked" && !hasValue(hs)) {
      why.push(`${st} with no session`);
    }
    if (contains(HELD, st) && i.state !== "open") {
      why.push(`closed but ${st}`);
    }
    if ((st === "todo" || contains(DONE_LIKE, st)) && hasValue(hs)) {
      why.push(`${st} but still claimed`);
    }
    if (hasValue(why)) {
      odd.push({
        issue: i.number,
        title: i.title,
        why: valuesOf(why).join("; "),
      });
    }
  }
  return {
    rows: valuesOf(
      entries(rows)
        .map(([key, v]) => [JSON.parse(key), v])
        .sort(compare),
    ).map(([k, v]: any) => ({ milestone: k[0], epic: k[1], ...v })),
    claims: [...valuesOf(claims)].sort(byKey((c: any) => [c.session, c.issue])),
    stale: stale,
    odd: odd,
  };
}
export function render_board(b: any): any {
  let cols: any, out: any, totals: any, r: any, s: any;
  cols = STATUSES;
  out = [
    "# Board",
    "",
    "| Milestone | Epic | " + valuesOf(cols).join(" | ") + " |",
    "|---|---|" + "---:|".repeat(sizeOf(cols)),
  ];
  totals = Object.fromEntries(valuesOf(cols).map((s: any) => [s, 0]));
  for (r of valuesOf(b.rows)) {
    out.push(
      `| ${r.milestone} | ${r.epic} | ` +
        valuesOf(valuesOf(cols).map((s: any) => String(r[s] || ""))).join(
          " | ",
        ) +
        " |",
    );
    for (s of valuesOf(cols)) {
      totals[s] += r[s];
    }
  }
  out.push(
    "| **all** | | " +
      valuesOf(valuesOf(cols).map((s: any) => `**${totals[s]}**`)).join(" | ") +
      " |",
  );
  out.push(
    ...["", "## Claims", ""].concat(
      firstValue(
        b.claims.map(
          (c: any) => `- **${c.session}** #${c.issue} ${c.title} · ${c.status}`,
        ),
        ["_none_"],
      ),
    ),
  );
  out.push(
    ...[
      "",
      "## Stale claims (no update within tracker.stale_hours)",
      "",
    ].concat(
      firstValue(
        b.stale.map(
          (s: any) =>
            `- #${s.issue} · ${s.session} · ${s.status} · last update ${s.updated}`,
        ),
        ["_none_"],
      ),
    ),
  );
  out.push(
    ...["", "## Needs fixing", ""].concat(
      firstValue(
        b.odd.map((o: any) => `- #${o.issue} ${o.title}: ${o.why}`),
        ["_none_"],
      ),
    ),
  );
  return valuesOf(out).join("\n") + "\n";
}
export function _git(args: any, cwd: any, check: any = true): any {
  let p: any;
  p = runProcess(["git", ...valuesOf(args)], {
    cwd: cwd,
    capture_output: true,
    text: true,
  });
  if (hasValue(check) && p.status !== 0) {
    throw new Fail(`git ${valuesOf(args).join(" ")}: ${p.stderr.trim()}`);
  }
  return p.stdout.trim();
}
export function pr_merged(branch: any, cwd: any): any {
  let p: any;

  p = runProcess(
    [
      "gh",
      "pr",
      "list",
      "--head",
      branch,
      "--state",
      "merged",
      "--json",
      "number",
    ],
    { cwd: cwd, capture_output: true, text: true },
  );
  return p.status === 0 && hasValue(JSON.parse(p.stdout || "[]"));
}
export function cleanup(
  worktree: any,
  base: any,
  remove: any = false,
  force: any = false,
  merged_check: any = pr_merged,
  remote: any = "origin",
): any {
  let top: any, main: any, branch: any, has_remote: any, target: any, done: any;

  top = _git(["rev-parse", "--show-toplevel"], worktree);
  main = paths.dirname(
    _git(["rev-parse", "--path-format=absolute", "--git-common-dir"], top),
  );
  if (hasValue(_git(["status", "--porcelain"], top))) {
    throw new Fail(
      `${top} has uncommitted changes; commit, stash or discard them first`,
    );
  }
  branch = _git(["branch", "--show-current"], top);
  if (hasValue(remove) && fs.realpathSync(top) === fs.realpathSync(main)) {
    throw new Fail("refusing to remove the main checkout");
  }
  if (
    hasValue(branch) &&
    branch !== base &&
    !hasValue(force) &&
    !hasValue(merged_check(branch, top))
  ) {
    throw new Fail(
      `branch ${branch} has no merged PR; use --force if it really is done`,
    );
  }
  has_remote = hasValue(_git(["remote"], top, false));
  if (hasValue(has_remote)) {
    _git(["fetch", "--prune", remote], top);
  }
  target = hasValue(has_remote) ? `${remote}/${base}` : base;
  done = [];
  if (hasValue(remove)) {
    _git(["worktree", "remove", top], main);
    done.push(`removed worktree ${top}`);
  } else {
    _git(["switch", "--detach", target], top);
    done.push(`worktree now at ${target}`);
  }
  if (hasValue(branch) && branch !== base) {
    _git(["branch", "-D", branch], main);
    done.push(`deleted branch ${branch}`);
  }
  _git(["worktree", "prune"], main);
  return { worktree: top, branch: branch, done: done };
}
export function next_ticket(
  gh: any,
  t: any,
  session: any,
  repo: any,
  lanes: any = null,
  dry_run: any = false,
  tries: any = 5,
  milestone: any = null,
  data: any = null,
): any {
  let me: any,
    held: any,
    r: any,
    _data: any,
    lane: any,
    ready: any,
    active: any,
    cands: any,
    n: any,
    res: any;

  me = session_label(t, session);
  held = gh
    .issues("open", [me])
    .filter((i: any) => contains(HELD, status_of(t, i)))
    .map((i: any) => i.number);
  if (
    hasValue(held) &&
    String(session).padStart(2, "0") !== t.coordinator_session &&
    !hasValue(dry_run)
  ) {
    return {
      claimed: false,
      note: `${me} already holds #${valuesOf(valuesOf(held).map(String)).join(", #")}; finish it first`,
    };
  }
  [r, _data] = work_queue.compute(
    repo,
    lanes,
    undefined,
    undefined,
    data,
    milestone,
  );
  lane = String(session).padStart(2, "0");
  ready = [
    ...Object.values<any>(r.nodes).filter(
      (n: any) => hasValue(n.ready) && hasValue(n.issue),
    ),
  ].sort(dag.score_key);
  if (contains(r, "focus")) {
    ready = valuesOf(ready).filter((n: any) =>
      contains(new Set<any>(valuesOf(r.focus)), n.id),
    );
  }
  active = new Set<any>(valuesOf(r.activeLanes));
  cands = valuesOf(ready)
    .filter((n: any) => n.lane === lane)
    .concat(
      valuesOf(ready).filter(
        (n: any) => n.lane == null || !contains(active, n.lane),
      ),
    );
  if (hasValue(dry_run)) {
    return {
      candidates: valuesOf(cands.slice(0, tries)).map((n: any) => ({
        id: n.id,
        issue: n.issue,
        lane: n.lane,
      })),
    };
  }
  for (n of valuesOf(cands.slice(0, tries))) {
    try {
      res = claim(gh, t, n.issue, session);
    } catch (e: any) {
      if (!(e instanceof Fail)) throw e;
      continue;
    }
    if (hasValue(res.claimed)) {
      return {
        ...res,
        id: n.id,
        title: n.title,
        size: n.size,
        lane: n.lane,
        borrowed: n.lane !== lane,
      };
    }
  }
  return { claimed: false, note: "nothing ready to claim for this lane" };
}
export const commands = {
  setup: "--sessions# --dry-run?",
  milestone: "name --due",
  epic: "title --body --feature --size --priority --depends --key! --milestone",
  story:
    "title --body --feature --size --priority --depends --epic! --milestone --lane",
  task: "title --body --feature --size --priority --depends --story#!",
  claim: "issue# --force?",
  next: "--lanes --dry-run? --milestone",
  status: "issue# state --note --pr# --force?",
  fail: "issue# --lane! --note!",
  release: "issue# --note",
  mine: "",
  board: "--milestone --epic --json",
  deployed: "--from-pr# --issues",
  cleanup: "--worktree --remove? --force?",
};
export function main(
  argv: string[] = process.argv.slice(2),
  client?: any,
): void {
  const a = parseCommand(commands, argv, true);
  let root: any,
    cfg: any,
    t: any,
    out: any,
    session: any,
    gh: any,
    want: any,
    have: any,
    missing: any,
    ms: any,
    lanes: any,
    sd: any,
    routing: any,
    issue: any,
    size: any,
    result: any,
    row: any,
    ledger: any,
    me: any,
    b: any,
    fh: any,
    nums: any,
    res: any,
    n: any,
    i: any;
  root = repo_root(a.repo);
  cfg = load_json(paths.join(state_dir(a.repo), "config.json"), {}) || {};
  t = tracker_cfg(cfg, root);
  if (a.cmd === "cleanup") {
    out = cleanup(
      a.worktree || a.repo || process.cwd(),
      cfg.integration_branch ?? "main",
      a.remove,
      a.force,
    );
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  session = String(a.session || infer_session(t, a.repo)).padStart(2, "0");
  gh =
    client ?? new GitHub(t.repo || detect_repo(a.repo || root), a.repo || root);
  out = (x: any) => console.log(JSON.stringify(x, null, 2));
  if (a.cmd === "setup") {
    want = valuesOf(STATUSES)
      .map((s: any) => t.status_prefix + s)
      .concat([...valuesOf(TYPES)])
      .concat(
        valuesOf(range(0, (a.sessions || t.sessions) + 1)).map((n: any) =>
          session_label(t, n),
        ),
      );
    have = gh.labels();
    missing = valuesOf(want).filter((w: any) => !contains(have, w));
    if (!hasValue(a.dry_run)) {
      ensure_labels(gh, missing, have);
    }
    out({
      [!hasValue(a.dry_run) ? "created" : "would_create"]: missing,
      existing: sizeOf(want) - sizeOf(missing),
    });
  } else if (a.cmd === "milestone") {
    if (t.milestone_mode === "label") {
      ensure_labels(gh, [`milestone:${a.name}`]);
      out({ label: `milestone:${a.name}` });
    } else {
      ms = gh.milestones();
      out({
        milestone: contains(ms, a.name)
          ? ms[a.name]
          : gh.create_milestone(a.name, a.due),
        title: a.name,
      });
    }
  } else if (contains(["epic", "story", "task"], a.cmd)) {
    out(
      create(gh, t, a.cmd, a.title, {
        key: a["key"] ?? null,
        epic: a["epic"] ?? null,
        story: a["story"] ?? null,
        milestone: a["milestone"] ?? null,
        feature: a.feature,
        size: a.size,
        priority: a.priority,
        depends: a.depends,
        lane: a["lane"] ?? null,
        body: a.body,
      }),
    );
  } else if (a.cmd === "claim") {
    out(claim(gh, t, a.issue, session, a.force));
  } else if (a.cmd === "next") {
    lanes = firstValue(
      (a.lanes || "")
        .split(",")
        .filter((l: any) => hasValue(l.trim()))
        .map((l: any) => l.trim()),
      null,
    );
    out(
      next_ticket(
        gh,
        t,
        session,
        a.repo,
        lanes,
        a.dry_run,
        undefined,
        a.milestone,
      ),
    );
  } else if (a.cmd === "status") {
    out(set_status(gh, t, a.issue, a.state, session, a.note, a.pr, a.force));
  } else if (a.cmd === "fail") {
    sd = state_dir(a.repo);
    routing = load_json(paths.join(sd, "routing.json"), {});
    if (!contains(routing.lanes ?? {}, a.lane)) {
      throw new Fail("unknown lane");
    }
    issue = gh.issue(a.issue);
    size =
      issue.labels
        .filter((l: any) => l.startsWith("size:"))
        .map((l: any) => l.slice(5))[0] ?? "M";
    result = fail_ticket(gh, t, a.issue, session, a.lane, a.note);
    row = {
      ...result,
      ...describe(routing, a.lane),
      kind: "ticket",
      ticket: `#${a.issue}`,
      type: work_queue.ticket_type({ size: size }, issue),
      date: iso(localDay()),
      notes: a.note,
      first_pass: false,
      quota_before: null,
      quota_after: null,
    };
    ledger = fileHandle(paths.join(sd, "ledger.jsonl"), "a");
    ledger.write(jsonLine(row) + "\n");
    out(result);
  } else if (a.cmd === "release") {
    out(
      set_status(
        gh,
        t,
        a.issue,
        "todo",
        session,
        a.note || "released",
        undefined,
        true,
      ),
    );
  } else if (a.cmd === "mine") {
    me = session_label(t, session);
    out(
      gh.issues("open", [me]).map((i: any) => ({
        issue: i.number,
        title: i.title,
        status: status_of(t, i),
      })),
    );
  } else if (a.cmd === "board") {
    b = board(gh, t, a.milestone, a.epic);
    process.stdout.write(render_board(b));
    if (hasValue(a.json)) {
      fh = fileHandle(a.json, "w");
      fh.write(JSON.stringify(b, null, 2));
    }
  } else if (a.cmd === "deployed") {
    nums = hasValue(a.from_pr)
      ? dag.referenced_issues(gh.pr_body(a.from_pr))
      : (a.issues || "")
          .split(",")
          .filter((x: any) => hasValue(x.trim()))
          .map((x: any) => Number(trimChars(x.trim(), "#", "l")));
    res = [];
    for (n of valuesOf(nums)) {
      try {
        i = gh.issue(n);
        if (contains(["merged", "staging"], status_of(t, i))) {
          res.push(
            set_status(gh, t, n, "deployed", session, undefined, a.from_pr),
          );
        } else {
          res.push({ issue: n, skipped: status_of(t, i) });
        }
      } catch (e: any) {
        res.push({ issue: n, error: e.message });
      }
    }
    out(res);
  }
}
if (import.meta.main) runCli(main);
