#!/usr/bin/env node
import * as work_queue from "./work_queue.ts";
import {
  hasValue,
  contains,
  valuesOf,
  sizeOf,
  entries,
  enumerate,
} from "./utils.ts";
import { type Row } from "./common.ts";
import { GitHub } from "./ghapi.ts";
export const DEFAULTS = {
  lane_label: "^lane:(\\d+)$",
  epic_issue_label: "type:epic",
  story_label: "type:story",
  epic_label_prefix: "epic:",
  priority_label: "^priority:p(\\d)$",
  task_label: "type:task",
  status_prefix: "status:",
  session_label_re: null,
  milestones: false,
};
export const DONE_STATUSES = new Set<string | null>([
  "merged",
  "staging",
  "deployed",
  "done",
  "cancelled",
]);
export const ACTIVE_STATUSES = new Set<string | null>([
  "in-progress",
  "testing",
  "merging",
]);
export const DECISION_OK = new Set([
  "approved",
  "implemented",
  "validated",
  "accepted",
]);
const natural = (a: string, b: string) =>
  a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const locale = (a: string, b: string) =>
  cmp(a.toLowerCase(), b.toLowerCase()) || cmp(a, b);
export function split_top_level(s: string, seps = ",;") {
  const out: string[] = [];
  let depth = 0,
    cur = "";
  for (const ch of s) {
    if ("([".includes(ch)) depth++;
    else if (")]".includes(ch) && depth) depth--;
    if (!depth && seps.includes(ch)) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  return [...out, cur.trim()].filter(Boolean);
}
export function join_continuations(items: string[]) {
  const out: string[] = [];
  for (const item of items) {
    if (
      out.length &&
      /^(?:§\s*)?\d+(?:\s*[–-]\s*\d+)?(?:\s+and\s+(?:§\s*)?\d+)?$/.test(item)
    )
      out[out.length - 1] += ", " + item;
    else out.push(item);
  }
  return out;
}
const epicKey = (v: string) => (/^\d+$/.test(v) ? Number(v) : v);
const prefixes = ["ADR", "BDR", "PDR", "ODR"];
export function parse_dep(text: string, categories = prefixes): Row | null {
  const raw = text.trim().replace(/\.$/, "").trim();
  if (!raw || /^(none|—|-)$/i.test(raw)) return null;
  let m = /^(E\d+-S\d+)(?![\w-])/.exec(raw);
  if (m) return { raw, kind: "story", story: m[1] };
  m = /^ADR-(\d{4})(?!\d)/.exec(raw);
  if (m) return { raw, kind: "adr", adr: m[1] };
  m = /^([A-Z]+)-(\d{3,4})(?!\d)/.exec(raw);
  if (m && categories.includes(m[1]))
    return { raw, kind: "decision", id: m[0] };
  m = /^(?:EPIC\s+(\d+)|E(\d+))(?![\w-])(.*)$/is.exec(raw);
  if (m && !/^\s*(extension\b|['’]s\b)/i.test(m[3]))
    return { raw, kind: "epic", epic: Number(m[1] || m[2]) };
  if (/^#\d+$/.test(raw))
    return { raw, kind: "issue", issue: Number(raw.slice(1)) };
  if (/^epic:[\w.-]+$/.test(raw))
    return { raw, kind: "epic", epic: epicKey(raw.slice(5)) };
  if (/^milestone:\s*(.+)$/.test(raw))
    return { raw, kind: "milestone", milestone: raw.slice(10).trim() };
  return { raw, kind: "free" };
}
export function milestone_of(
  issue?: Row | null,
): [string | null, string | null] {
  const m = issue?.milestone;
  if (m?.title) return [m.title, m.dueOn ?? null];
  if (typeof m === "string" && m) return [m, null];
  return [
    issue?.labels?.find((l: string) => l.startsWith("milestone:"))?.slice(10) ??
      null,
    null,
  ];
}
export const milestone_matches = (title: string | null, name: string) =>
  !!title && (title === name || title.startsWith(name + " "));
export const parse_deps = (text: string, categories = prefixes) =>
  join_continuations(split_top_level(text))
    .map((x) => parse_dep(x, categories))
    .filter((x): x is Row => !!x);
export const HEADING = /^###\s+(E(\d+)-S\d+)\b(.*)$/;
function problem(line: number, what: string, id?: string) {
  return { line, ...(id ? { id } : {}), what };
}
export function parse_heading(
  text: string,
  line = 0,
  categories = prefixes,
): [Row | null, Row[]] {
  const problems: Row[] = [],
    h = HEADING.exec(text);
  if (!h) return [null, problems];
  const id = h[1],
    warn = (what: string) => problems.push(problem(line, what, id));
  let rest = h[3].trim();
  const im = /^\(\[#(\d+)\]\([^)]*\)\)\s*/.exec(rest);
  if (im) rest = rest.slice(im[0].length);
  else warn("no `([#N](…))` issue link");
  if (/^[—-]/.test(rest)) rest = rest.slice(1).trimStart();
  else warn("no ` — ` before the title");
  const parts = rest.split(/\s+·\s+/),
    titles: string[] = [];
  let size = null,
    priority = null,
    dep = null;
  for (const [i, raw] of parts.entries()) {
    const p = raw.trim(),
      s = /^size:\s*([SML])\b/i.exec(p),
      pr = /^priority:\s*p([0-3])\b/i.exec(p);
    if (s) size = s[1].toUpperCase();
    else if (pr) priority = Number(pr[1]);
    else if (/^depends on:/i.test(p)) {
      dep = [p.replace(/^depends on:\s*/i, ""), ...parts.slice(i + 1)].join(
        " · ",
      );
      break;
    } else if (size === null && priority === null) titles.push(p);
    else warn('unrecognised heading part "' + p + '"');
  }
  if (!size) warn("no size:S|M|L");
  if (priority === null) warn("no priority:pN");
  if (dep === null) warn("no `depends on:`");
  return [
    {
      id,
      epic: Number(h[2]),
      issue: im ? Number(im[1]) : null,
      title: titles.join(" · "),
      size,
      priority,
      deps: parse_deps(dep ?? "", categories),
      line,
    },
    problems,
  ];
}
export function parse_backlog(
  md: string,
  categories = prefixes,
): [Row[], Row[]] {
  const stories: Row[] = [],
    problems: Row[] = [],
    seen = new Map<string, number>();
  for (const [i, text] of md.split("\n").entries()) {
    if (!text.startsWith("### ")) continue;
    const [s, p] = parse_heading(text, i + 1, categories);
    problems.push(...p);
    if (!s) {
      if (/^###\s+E\d+/i.test(text))
        problems.push(
          problem(i + 1, "malformed story heading: " + text.slice(0, 80)),
        );
      continue;
    }
    if (seen.has(s.id)) {
      problems.push(
        problem(
          i + 1,
          "duplicate story id (first at line " + seen.get(s.id) + ")",
          s.id,
        ),
      );
      continue;
    }
    seen.set(s.id, i + 1);
    stories.push(s);
  }
  return [stories, problems];
}
function capture(labels: string[], rx: RegExp) {
  for (const l of labels) {
    const m = rx.exec(l);
    if (m) return m[1];
  }
  return null;
}
export function stories_from_issues(issues: Row[], config: Row = {}): Row[] {
  const c = { ...DEFAULTS, ...config };
  const pool = issues.filter(
    (i) =>
      !i.labels.includes(c.epic_issue_label) &&
      !i.labels.includes("type:milestone"),
  );
  const typed = pool.filter(
    (i) => i.labels.includes(c.story_label) || i.labels.includes(c.task_label),
  );
  function deps(i: Row) {
    return [
      ...String(i.body || "").matchAll(
        /^\s*(?:\*\*)?(?:depends on|blocked by)(?:\*\*)?\s*:?(?:\*\*)?\s*(.+)$/gim,
      ),
    ].flatMap((m) => parse_deps(m[1], config.categories));
  }
  function epic(i: Row) {
    const l = i.labels.find((s: string) => s.startsWith(c.epic_label_prefix));
    return l ? epicKey(l.slice(c.epic_label_prefix.length)) : null;
  }
  const stories: Row[] = (typed.length ? typed : pool)
    .sort((a, b) => a.number - b.number)
    .map((i) => {
      const priority = capture(i.labels, /^priority:p(\d)$/),
        id = "#" + i.number;
      const pm =
        /^\s*(?:\*\*)?parent(?:\*\*)?\s*:?(?:\*\*)?\s*#(\d+)\s*$/im.exec(
          i.body || "",
        );
      return {
        id,
        epic: epic(i),
        issue: i.number,
        title: i.title,
        size: capture(i.labels, /^size:([SML])$/i)?.toUpperCase() ?? null,
        priority: priority === null ? null : Number(priority),
        deps: deps(i).filter((d) => d.raw !== id),
        line: 0,
        ...(pm ? { parent: Number(pm[1]) } : {}),
      };
    });
  const epics = new Map(),
    byNumber = new Map(stories.map((s) => [s.issue, s]));
  for (const i of issues)
    if (i.labels.includes(c.epic_issue_label) && epic(i) !== null)
      epics.set(epic(i), deps(i));
  function inherit(s: Row, extra: Row[] = []) {
    const seen = new Set(s.deps.map((d: Row) => d.raw));
    s.deps.push(...extra.filter((d) => !seen.has(d.raw)));
  }
  for (const s of stories) inherit(s, epics.get(s.epic));
  for (const s of stories) inherit(s, byNumber.get(s.parent)?.deps);
  return stories;
}
export const adr_status_from_file = (src: string) =>
  /^-\s*\*\*Status:\*\*\s*(.+)$/m.exec(src)?.[1].trim() ?? null;
export const is_accepted = (status?: string | null) =>
  !!status && /^accepted\b/i.test(status);
export function referenced_issues(body: string) {
  const out = new Set<number>();
  for (const m of (body || "").matchAll(
    /\b(?:refs?|resolve[sd]?|close[sd]?|fix(?:e[sd])?)\b:?\s+(#\d+(?:\s*(?:,|and|&)\s*#\d+)*)/gi,
  ))
    for (const n of m[1].matchAll(/#(\d+)/g)) out.add(Number(n[1]));
  return [...out];
}
export const is_partial_title = (s: string) =>
  /\bpart\s+(?:[A-Z]|\d+|one|two|three|i{1,3}|iv)\b|\bpart\)|\bpartial(?:ly)?\b|\bslice\s+\d+\b|\bfirst half\b|\bsecond half\b/i.test(
    s,
  ) || /\(\s*[A-Z]\s*\)/.test(s);
export function index_prs(prs: Row[]) {
  const idx: Record<number, Row> = {};
  for (const p of prs)
    for (const n of referenced_issues(p.body)) {
      const e = (idx[n] ??= { open: [], merged: [], partial: [] });
      if (p.state === "OPEN") e.open.push(p);
      else if (p.state === "MERGED")
        e[is_partial_title(p.title) ? "partial" : "merged"].push(p);
    }
  return idx;
}
export function issue_work(number: number, issues: Row, prs: Row) {
  const issue = issues[number],
    numbers = (key: string): number[] =>
      prs[number]?.[key].map((p: Row) => p.number) ?? [];
  const openPrs = numbers("open"),
    mergedPrs = numbers("merged"),
    partialPrs = numbers("partial");
  const closed = issue?.state === "CLOSED";
  return {
    status: closed
      ? "done"
      : openPrs.length
        ? "in-progress"
        : mergedPrs.length
          ? "done"
          : "todo",
    mergedButOpen: !!issue && !closed && !openPrs.length && !!mergedPrs.length,
    openPrs,
    mergedPrs,
    partialPrs,
  };
}
const sizes: Record<string, number> = { S: 0, M: 1, L: 2 };
export const score_key = (a: Row, b: Row) =>
  (a.msRank ?? 0) - (b.msRank ?? 0) ||
  b.weight - a.weight ||
  (a.priority ?? 9) - (b.priority ?? 9) ||
  b.depth - a.depth ||
  (sizes[a.size] ?? 9) - (sizes[b.size] ?? 9) ||
  natural(a.id, b.id);
export function find_cycles(edges: Record<string, string[]>) {
  const idx = new Map<string, number>(),
    low: Record<string, number> = {},
    stack: string[] = [],
    on = new Set<string>(),
    out: string[][] = [];
  function visit(v: string) {
    low[v] = idx.size;
    idx.set(v, idx.size);
    stack.push(v);
    on.add(v);
    for (const w of edges[v] ?? []) {
      if (!idx.has(w)) {
        visit(w);
        low[v] = Math.min(low[v], low[w]);
      } else if (on.has(w)) low[v] = Math.min(low[v], idx.get(w)!);
    }
    if (low[v] === idx.get(v)) {
      const scc: string[] = [];
      do {
        const w = stack.pop()!;
        on.delete(w);
        scc.push(w);
      } while (scc.at(-1) !== v);
      if (scc.length > 1 || edges[v]?.includes(v)) out.push(scc.sort());
    }
  }
  for (const v of Object.keys(edges).sort()) if (!idx.has(v)) visit(v);
  return out;
}
export function thread_lanes(active: string[], ready: Row[]) {
  const taken = new Set<string>();
  const out: Row[] = active.map((lane) => {
    const id =
      ready.find((n) => n.lane === lane && !taken.has(n.id))?.id ?? null;
    if (id) taken.add(id);
    return { lane, id, borrowed: false };
  });
  const pool = ready.filter((n) => !active.includes(n.lane));
  for (const a of out)
    if (!a.id) {
      const b = pool.find((n) => !taken.has(n.id));
      if (b) {
        taken.add(b.id);
        Object.assign(a, { id: b.id, borrowed: true, fromLane: b.lane });
      }
    }
  return out;
}
export function build_queue(
  stories: Row[],
  issues: Row[],
  prs: Row[],
  adrs: Row,
  active_lanes?: string[] | null,
  config: Row = {},
): Row {
  const c: Row = { ...DEFAULTS, ...config },
    laneRx = new RegExp(c.lane_label),
    prioRx = new RegExp(c.priority_label),
    session = c.session_label_re ? new RegExp(c.session_label_re) : null;
  const trackedStatus = (labels: string[]) =>
    labels
      .find((l) => l.startsWith(c.status_prefix))
      ?.slice(c.status_prefix.length) ?? null;
  const problems: Row[] = [],
    issueMap = Object.fromEntries(issues.map((i) => [i.number, i])),
    prIndex = index_prs(prs);
  const byIssue = new Map(
      stories.filter((s) => s.issue != null).map((s) => [s.issue, s.id]),
    ),
    byTitle = new Map(),
    epics = new Map();
  for (const i of issues) {
    const story = /^(E\d+-S\d+)\b/.exec(i.title),
      epic = /^EPIC\s+(\d+)\b/.exec(i.title);
    if (story && !byTitle.has(story[1])) byTitle.set(story[1], i);
    if (epic && i.labels.includes(c.epic_issue_label))
      epics.set(Number(epic[1]), i);
  }
  for (const i of issues)
    if (i.labels.includes(c.epic_issue_label))
      for (const l of i.labels)
        if (l.startsWith(c.epic_label_prefix)) {
          const key = epicKey(l.slice(c.epic_label_prefix.length));
          if (!epics.has(key)) epics.set(key, i);
        }
  const nodes: Record<string, Row> = {},
    due = new Map<string, string | null>();
  for (const s of stories) {
    const issue = issueMap[s.issue];
    if (s.issue != null && !issue)
      problems.push(
        problem(s.line, "issue #" + s.issue + " not on GitHub", s.id),
      );
    if (issue && !s.id.startsWith("#") && !issue.title.startsWith(s.id))
      problems.push(
        problem(
          s.line,
          "issue #" + s.issue + ' is titled "' + issue.title.slice(0, 60) + '"',
          s.id,
        ),
      );
    const work = issue_work(s.issue, issueMap, prIndex),
      labels: string[] = issue?.labels ?? [],
      tracked = trackedStatus(labels),
      claimedBy = labels.filter((l) => session?.test(l));
    if (DONE_STATUSES.has(tracked)) work.status = "done";
    else if (
      work.status !== "done" &&
      tracked !== "blocked" &&
      (ACTIVE_STATUSES.has(tracked) || claimedBy.length)
    )
      work.status = "in-progress";
    const lane = capture(labels, laneRx),
      p = capture(labels, prioRx);
    const n: Row = {
      ...s,
      priority: s.priority ?? (p ? Number(p) : null),
      lane,
      laneSource: lane ? "label" : null,
      status: work.status,
      work,
      assignees: issue?.assignees ?? [],
      dependsOn: [],
      blocks: [],
      unmet: [],
      ready: false,
      weight: 0,
      depth: 0,
    };
    if (claimedBy.length || tracked) Object.assign(n, { claimedBy, tracked });
    if (tracked === "blocked" && work.status === "todo")
      n.unmet.push({
        dep: c.status_prefix + "blocked",
        why: "labelled blocked",
        storyIds: [],
      });
    if (c.milestones) {
      const [title, date] = milestone_of(issue);
      n.milestone = title;
      if (title && (date || !due.has(title)))
        due.set(title, date || c.milestone_due?.[title] || null);
    }
    nodes[s.id] = n;
  }
  const all = Object.values(nodes),
    children = new Map<string, string[]>(),
    members = new Map<string | number, Row[]>();
  for (const n of all) {
    const parent = byIssue.get(n.parent);
    if (parent) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent)!.push(n.id);
    }
    if (n.epic != null) {
      if (!members.has(n.epic)) members.set(n.epic, []);
      members.get(n.epic)!.push(n);
    }
  }
  for (const [pid, kids] of children) {
    const p = nodes[pid];
    p.container = true;
    if (p.status === "done") continue;
    if (kids.every((k) => nodes[k].status === "done")) p.status = "done";
    else if (kids.some((k) => nodes[k].status !== "todo"))
      p.status = "in-progress";
  }
  for (const [key, group] of members) {
    const counts: Record<string, number> = {};
    for (const m of group)
      if (m.laneSource === "label") counts[m.lane] = (counts[m.lane] ?? 0) + 1;
    const common = Object.keys(counts).sort(
      (a, b) => counts[b] - counts[a] || locale(a, b),
    )[0];
    const lane = common || capture(epics.get(key)?.labels ?? [], laneRx);
    if (lane)
      for (const n of group)
        if (!n.lane)
          Object.assign(n, {
            lane,
            laneSource: common ? "epic" : "epic-issue",
          });
  }
  const unparsed = new Map<string, Set<string>>(),
    pending: [Row, Row, string[]][] = [];
  const externalDone = (i: Row) =>
    issue_work(i.number, issueMap, prIndex).status === "done";
  function unmet(n: Row, dep: string, why: string, storyIds: string[] = []) {
    if (!n.unmet.some((u: Row) => u.dep === dep))
      n.unmet.push({ dep, why, storyIds });
  }
  for (const n of all)
    for (const d of n.deps) {
      const unknown = () => {
        if (!unparsed.has(d.raw)) unparsed.set(d.raw, new Set());
        unparsed.get(d.raw)!.add(n.id);
      };
      if (d.kind === "story" || (d.kind === "issue" && byIssue.has(d.issue))) {
        const target = d.story ?? byIssue.get(d.issue);
        if (target === n.id)
          problems.push(problem(n.line, "depends on itself", n.id));
        else if (nodes[target]) pending.push([n, d, [target]]);
        else {
          const ext = byTitle.get(target);
          if (!ext) {
            problems.push(problem(n.line, "dangling story id " + target, n.id));
            unknown();
          } else if (!externalDone(ext))
            unmet(
              n,
              d.raw,
              "#" + ext.number + " (outside the backlog) is open",
            );
        }
      } else if (d.kind === "epic") {
        const ids = (members.get(d.epic) ?? [])
          .map((m) => m.id)
          .filter((id) => id !== n.id);
        if (ids.length) pending.push([n, d, ids]);
        else {
          const label = epics
            .get(d.epic)
            ?.labels.find((l: string) => l.startsWith(c.epic_label_prefix));
          const external = label
            ? issues.filter(
                (i) =>
                  i.labels.includes(label) && i.labels.includes(c.story_label),
              )
            : [];
          const open = external.filter((i) => !externalDone(i)).length;
          if (!external.length) unknown();
          else if (open)
            unmet(
              n,
              d.raw,
              open + " of its " + external.length + " stories open",
            );
        }
      } else if (d.kind === "milestone") {
        const ids = all
          .filter((m) => m !== n && milestone_matches(m.milestone, d.milestone))
          .map((m) => m.id);
        if (ids.length) pending.push([n, d, ids]);
        else unknown();
      } else if (d.kind === "decision") {
        const st = c.decisions?.[d.id];
        if (!DECISION_OK.has(st))
          unmet(
            n,
            d.id,
            st == null
              ? "no such decision"
              : st[0].toUpperCase() +
                  st.slice(1).replaceAll("-", " ").toLowerCase(),
          );
      } else if (d.kind === "adr") {
        const st = adrs[d.adr];
        if (!is_accepted(st))
          unmet(
            n,
            "ADR-" + d.adr,
            st === undefined
              ? "no such ADR"
              : (st || "no Status line").split(/\s+—\s+|\s+\(/)[0],
          );
      } else if (d.kind === "issue") {
        const i = issueMap[d.issue];
        if (!i) unknown();
        else if (!externalDone(i)) unmet(n, d.raw, "#" + i.number + " is open");
      } else unknown();
    }
  for (const [id, kids] of children)
    pending.push([nodes[id], { kind: "tasks" }, kids]);
  for (const [n, , ids] of pending)
    for (const id of ids) {
      if (!n.dependsOn.includes(id)) n.dependsOn.push(id);
      if (!nodes[id].blocks.includes(n.id)) nodes[id].blocks.push(n.id);
    }
  const notDone = (id: string) => nodes[id].status !== "done";
  for (const n of all)
    n.ready =
      n.status === "todo" &&
      !n.unmet.length &&
      !n.container &&
      !n.dependsOn.some(notDone);
  for (const [n, d, ids] of pending) {
    const open = ids.filter(notDone);
    if (!open.length || n.status !== "todo" || d.kind === "tasks") continue;
    if (d.kind === "epic" || d.kind === "milestone") {
      const epic = d.kind === "epic";
      unmet(
        n,
        epic ? "EPIC " + String(d.epic).padStart(2, "0") : d.raw,
        open.length +
          " of its " +
          ids.length +
          (epic ? " stories" : " tickets") +
          " not done",
        open,
      );
    } else {
      const dep = nodes[open[0]],
        prs = dep.work.openPrs;
      let why = dep.ready ? "ready" : "not done";
      if (dep.status === "in-progress")
        why =
          "in progress" +
          (prs.length
            ? " (#" + prs.join(", #") + ")"
            : dep.claimedBy?.length
              ? " (" + dep.claimedBy.join(", ") + ")"
              : "");
      unmet(n, open[0], why, open);
    }
  }
  // Traverse only unfinished dependents, counting each reachable ticket once.
  for (const n of all)
    if (notDone(n.id)) {
      const seen = new Set([n.id]);
      for (const id of seen)
        for (const b of nodes[id].blocks) if (notDone(b)) seen.add(b);
      n.weight = seen.size - 1;
    }
  function propagate(
    initial: (n: Row) => number,
    combine: (a: number, b: number) => number,
    cycle: number,
    increment = 0,
  ) {
    const memo = new Map<string, number>(),
      visiting = new Set<string>();
    function visit(id: string): number {
      if (memo.has(id)) return memo.get(id)!;
      if (visiting.has(id)) return cycle;
      visiting.add(id);
      let best = initial(nodes[id]);
      for (const b of nodes[id].blocks)
        if (notDone(b)) best = combine(best, visit(b));
      visiting.delete(id);
      memo.set(id, best + increment);
      return best + increment;
    }
    return visit;
  }
  const depth = propagate(() => 0, Math.max, 0, 1);
  for (const n of all) if (notDone(n.id)) n.depth = depth(n.id);
  const milestones: Row[] = [];
  if (c.milestones) {
    const planned: string[] = (c.milestone_order ?? []).filter((t: string) =>
      due.has(t),
    );
    const order = planned.concat(
      [...due.keys()]
        .filter((t) => !planned.includes(t))
        .sort(
          (a, b) =>
            cmp(due.get(a) || "9999", due.get(b) || "9999") || natural(a, b),
        ),
    );
    const rank = new Map(order.map((t, i) => [t, i]));
    const effective = propagate(
      (n) => rank.get(n.milestone) ?? order.length,
      Math.min,
      order.length,
    );
    for (const n of all)
      n.msRank = notDone(n.id) ? effective(n.id) : order.length;
    for (const milestone of [
      ...order,
      ...(all.some((n) => !n.milestone) ? [null] : []),
    ]) {
      const mem = all.filter((n) => n.milestone === milestone && !n.container);
      milestones.push({
        milestone,
        due: milestone ? due.get(milestone) : null,
        total: mem.length,
        done: mem.filter((n) => n.status === "done").length,
        inProgress: mem.filter((n) => n.status === "in-progress").length,
        ready: mem.filter((n) => n.ready).length,
        blocked: mem.filter((n) => n.status === "todo" && !n.ready).length,
        chain: Math.max(0, ...mem.map((n) => n.depth)),
      });
    }
  }
  const cycles = find_cycles(
    Object.fromEntries(all.map((n) => [n.id, n.dependsOn])),
  );
  const lanes: string[] = [
    ...new Set(all.map((n) => n.lane).filter(Boolean)),
  ].sort();
  const activeLanes = (active_lanes?.length ? active_lanes : lanes).map((l) =>
    l.padStart(2, "0"),
  );
  const focus = c.focus_milestone
    ? new Set(
        all
          .filter((n) => milestone_matches(n.milestone, c.focus_milestone))
          .map((n) => n.id),
      )
    : null;
  if (focus)
    for (const id of focus) for (const d of nodes[id].dependsOn) focus.add(d);
  const ready = all
    .filter((n) => n.ready && (!focus || focus.has(n.id)))
    .sort(score_key);
  const queues = Object.fromEntries(
    activeLanes.map((l) => [
      l,
      ready.filter((n) => n.lane === l).map((n) => n.id),
    ]),
  );
  const assignments = thread_lanes(activeLanes, ready);
  const blockers = all
    .filter((n) => notDone(n.id) && n.weight > 0)
    .sort(score_key);
  const pausedBlockers: Row[] = [];
  for (const lane of lanes)
    if (!activeLanes.includes(lane)) {
      const n = blockers.find((n) => n.lane === lane);
      if (n)
        pausedBlockers.push({
          lane,
          id: n.id,
          weight: n.weight,
          ready: n.ready,
        });
    }
  const topBlockers = blockers.slice(0, 15).map((n) => n.id),
    groups = new Map<string, Row>();
  for (const n of all
    .filter((n) => n.status === "todo" && !n.ready && !n.container)
    .sort(score_key))
    for (const { dep, why } of n.unmet) {
      const key = dep + " — " + why;
      if (!groups.has(key)) groups.set(key, { dep, why, ids: [] });
      groups.get(key)!.ids.push(n.id);
    }
  const blockedBy = [...groups.values()].sort(
    (a, b) => b.ids.length - a.ids.length || locale(a.dep, b.dep),
  );
  const mergedButOpen: Row[] = [];
  for (const [num, e] of Object.entries(prIndex)) {
    const i = issueMap[num];
    if (
      i?.state === "OPEN" &&
      e.merged.length &&
      !e.open.length &&
      !i.labels.includes(c.epic_issue_label) &&
      !DONE_STATUSES.has(trackedStatus(i.labels))
    )
      mergedButOpen.push({
        issue: Number(num),
        title: i.title,
        prs: e.merged.map((p: Row) => p.number),
        story: byIssue.get(Number(num)) ?? null,
      });
  }
  return {
    nodes,
    lanes,
    activeLanes,
    queues,
    assignments,
    pausedBlockers,
    topBlockers,
    blockedBy,
    mergedButOpen,
    unparsed: [...unparsed]
      .map(([dep, ids]) => ({ dep, ids: [...ids].sort() }))
      .sort((a, b) => locale(a.dep, b.dep)),
    cycles,
    problems,
    ...(c.milestones ? { milestones } : {}),
    ...(focus ? { focus: [...focus].sort() } : {}),
  };
}
export function to_json(r: Row) {
  return { ...r, nodes: Object.values(r.nodes) };
}
export function _item_line(n: any, model: any = null): any {
  let extra: any, issue: any, p: any, tail: any;
  extra = [
    hasValue(n.work.partialPrs)
      ? `partly merged #${valuesOf(n.work.partialPrs.map(String)).join(", #")}`
      : "",
    hasValue(n.assignees) ? `@ ${n.assignees.join(", ")}` : "",
    hasValue(n.claimedBy ?? null) ? `🔒 ${n.claimedBy.join(", ")}` : "",
    hasValue(n.tracked ?? null) &&
    !contains(["todo"], n.tracked) &&
    !hasValue(n.claimedBy ?? null)
      ? `${n.tracked}`
      : "",
  ].filter((x: any) => hasValue(x));
  issue = hasValue(n.issue) && !n.id.startsWith("#") ? ` #${n.issue}` : "";
  p = n.priority == null ? "p?" : `p${n.priority}`;
  tail = hasValue(extra) ? ` · ${valuesOf(extra).join(" · ")}` : "";
  return `**${n.id}**${issue} ${n.title} · ${n.size || "?"} · ${p} · unblocks ${n.weight}, chain ${n.depth}${tail}`;
}
export function render_report(
  r: any,
  queue_length: any = 10,
  blocker_count: any = 15,
): any {
  let all_: any,
    out: any,
    a: any,
    n: any,
    frm: any,
    busy: any,
    b: any,
    lane: any,
    ids: any,
    i: any,
    id_: any,
    state: any,
    m: any,
    g: any,
    story: any,
    u: any,
    c: any,
    p: any;
  all_ = [...Object.values<any>(r.nodes)];
  function count(f: any): any {
    return valuesOf(all_)
      .filter((n: any) => hasValue(f(n)))
      .map((n: any) => 1)
      .reduce((sum: number, v: any) => sum + Number(v), 0);
  }
  out = ["# Work queue", ""];
  out.push(
    `- Stories: ${sizeOf(all_)} · done ${count((n: any) => n.status === "done")} · in progress ${count((n: any) => n.status === "in-progress")} · ready ${count((n: any) => n.ready)} · blocked ${count((n: any) => n.status === "todo" && !hasValue(n.ready))}`,
  );
  out.push(
    `- Lanes: ${r.lanes.join(", ") || "none"} · active ${r.activeLanes.join(", ") || "none"} · unassigned stories ${count((n: any) => !hasValue(n.lane) && n.status !== "done")}`,
  );
  out.push(
    `- Merged but open: ${sizeOf(r.mergedButOpen)} · unparsed dependencies: ${sizeOf(r.unparsed)} · cycles: ${sizeOf(r.cycles)} · parse problems: ${sizeOf(r.problems)}`,
  );
  out.push(...["", "## Next per lane", ""]);
  for (a of valuesOf(r.assignments)) {
    n = hasValue(a.id) ? r.nodes[a.id] : null;
    frm = "";
    if (hasValue(a.borrowed)) {
      frm = ` _(borrowed from ${hasValue(a.fromLane ?? null) ? "lane " + a.fromLane : "unassigned"})_`;
    }
    busy = count((x: any) => x.lane === a.lane && x.status === "in-progress");
    out.push(
      `- **lane ${a.lane}** (${busy} in progress): ${hasValue(n) ? _item_line(n) + frm : "_nothing ready_"}`,
    );
  }
  for (b of valuesOf(r.pausedBlockers)) {
    out.push(
      `- ⚠ lane ${b.lane} is paused but owns ${b.id}, which blocks ${b.weight}${hasValue(b.ready) ? " (ready)" : ""}`,
    );
  }
  out.push(...["", `## Lane queues (top ${queue_length})`]);
  for ([lane, ids] of entries(r.queues)) {
    out.push(...["", `### Lane ${lane} — ${sizeOf(ids)} ready`, ""]);
    if (!hasValue(ids)) {
      out.push("_nothing ready_");
    }
    for ([i, id_] of valuesOf(enumerate(ids.slice(0, queue_length)))) {
      out.push(`${i + 1}. ${_item_line(r.nodes[id_])}`);
    }
  }
  out.push(...["", `## Top ${blocker_count} blockers`, ""]);
  for ([i, id_] of valuesOf(enumerate(r.topBlockers.slice(0, blocker_count)))) {
    n = r.nodes[id_];
    state = hasValue(n.ready)
      ? "ready"
      : n.status === "in-progress"
        ? "in progress"
        : `blocked on ${valuesOf(n.unmet.map((u: any) => u.dep)).join(", ")}`;
    out.push(`${i + 1}. ${_item_line(n)} · lane ${n.lane || "—"} · ${state}`);
  }
  if (hasValue(r.milestones ?? null)) {
    out.push(
      ...[
        "",
        "## Milestones (earliest first; blockers of an earlier milestone rank with it)",
        "",
        "| Milestone | Due | Done | In progress | Ready | Blocked | Longest chain left |",
        "|---|---|---:|---:|---:|---:|---:|",
      ],
    );
    for (m of valuesOf(r.milestones)) {
      out.push(
        `| ${m.milestone || "(none)"} | ${(m.due || "—").slice(0, 10)} | ${m.done}/${m.total} | ${m.inProgress} | ${m.ready} | ${m.blocked} | ${m.chain} |`,
      );
    }
  }
  out.push(...["", "## Blocked, by what blocks them", ""]);
  if (!hasValue(r.blockedBy)) {
    out.push("_none_");
  }
  for (g of valuesOf(r.blockedBy)) {
    out.push(`- **${g.dep}** (${g.why}) → ${g.ids.join(", ")}`);
  }
  out.push(...["", "## Merged but issue still open", ""]);
  if (!hasValue(r.mergedButOpen)) {
    out.push("_none_");
  }
  for (m of valuesOf(r.mergedButOpen)) {
    story = hasValue(m.story) && m.story !== `#${m.issue}` ? ` ${m.story}` : "";
    out.push(
      `- #${m.issue}${story}: ${m.title} — merged in #${valuesOf(m.prs.map(String)).join(", #")}`,
    );
  }
  out.push(
    ...[
      "",
      "## Unparsed dependencies (treated as satisfied — check by hand)",
      "",
    ],
  );
  if (!hasValue(r.unparsed)) {
    out.push("_none_");
  }
  for (u of valuesOf(r.unparsed)) {
    out.push(`- "${u.dep}" ← ${u.ids.join(", ")}`);
  }
  out.push(...["", "## Cycles", ""]);
  if (!hasValue(r.cycles)) {
    out.push("_none_");
  }
  for (c of valuesOf(r.cycles)) {
    out.push(`- ${valuesOf(c).join(" ⇄ ")}`);
  }
  if (hasValue(r.problems)) {
    out.push(...["", "## Backlog parse problems", ""]);
    for (p of valuesOf(r.problems)) {
      out.push(
        `- ${hasValue(p.line ?? null) ? "line " + String(p.line) : ""}${hasValue(p.id ?? null) ? " " + p.id : ""}: ${p.what}`,
      );
    }
  }
  return valuesOf(out).join("\n") + "\n";
}

if (import.meta.main)
  console.log("Use node work_queue.ts --help to plan a queue.");
