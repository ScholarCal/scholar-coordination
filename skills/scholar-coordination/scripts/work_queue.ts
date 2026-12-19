#!/usr/bin/env node
import * as fs from "node:fs";
import * as paths from "node:path";
import * as dag from "./dag.ts";
import * as tracker from "./tracker.ts";
import {
  hasValue,
  contains,
  valuesOf,
  lookup,
  entries,
  compare,
  splitOnce,
  fileHandle,
} from "./utils.ts";
import { attempts, route_ticket } from "./common.ts";
export function read_adrs(root: any, adr_dir: any): any {
  let adrs: any, d: any, f: any, m: any, fh: any;
  adrs = {};
  if (!hasValue(adr_dir)) {
    return adrs;
  }
  d = paths.join(root, adr_dir);
  for (f of valuesOf([...valuesOf(fs.readdirSync(d))].sort(compare))) {
    m = new RegExp("^(\\d{4})-.*\\.md$", "").exec(f);
    if (hasValue(m)) {
      fh = fileHandle(paths.join(d, f));
      adrs[m[1]] = dag.adr_status_from_file(fh.read());
    }
  }
  return adrs;
}
export function ticket_type(node: any, issue: any): any {
  let labels: any, kind: any, stack: any;
  labels = hasValue(issue) ? issue.labels : [];
  kind =
    valuesOf(labels)
      .filter((l: any) => l.startsWith("kind:"))
      .map((l: any) => splitOnce(l, ":")[1])[0] ?? "feature";
  stack =
    valuesOf(labels)
      .filter((l: any) => l.startsWith("stack:"))
      .map((l: any) => splitOnce(l, ":")[1])[0] ?? null;
  return `${node.size || "M"}:${kind}:${stack || "?"}`;
}
export function route_node(node: any, issue: any, routing: any): any {
  let labels: any, previous: any;
  labels = hasValue(issue) ? issue.labels : [];
  previous =
    valuesOf(labels)
      .filter((l: any) => l.startsWith("failed-lane:"))
      .map((l: any) => splitOnce(l, ":")[1])[0] ?? null;
  return route_ticket(
    routing,
    ticket_type(node, issue),
    false,
    attempts(labels),
    previous,
  );
}
export function model_hint(node: any, issue: any, routing: any): any {
  let t: any, stack: any, result: any, model: any;
  if (!hasValue(node.size)) {
    return "model ? (no size)";
  }
  t = ticket_type(node, issue);
  stack = !t.endsWith(":?");
  result = route_node(node, issue, routing);
  model = contains(routing, "lanes") ? result.lane : result.model;
  return `${t} → ${model}` + (hasValue(stack) ? "" : " (check stack floor)");
}
export function queue_cfg(cfg: any, root: any): any {
  let q: any, labels_cfg: any, t: any;

  q = { ...DEFAULT_QUEUE, ...((cfg.queue ?? null) || {}) };
  labels_cfg = Object.fromEntries(
    entries(q).filter(([k, v]: any) => contains(dag.DEFAULTS, k)),
  );
  labels_cfg["milestones"] ??= q.source === "issues";
  try {
    t = tracker.tracker_cfg(cfg, root);
    labels_cfg["status_prefix"] ??= t.status_prefix;
    labels_cfg["session_label_re"] ??= tracker.session_re(t).source;
  } catch (e: any) {}
  return labels_cfg;
}
export function data_from_issues(issues: any, prs: any = []): any {
  return {
    issues: valuesOf(issues).map((i: any) => ({
      number: i.number,
      state: i.state.toLowerCase() === "closed" ? "CLOSED" : "OPEN",
      title: i.title,
      labels: [...valuesOf(i.labels)],
      assignees: i.assignees ?? [],
      body: i.body ?? "",
      milestone: i.milestone ?? null,
    })),
    prs: [...valuesOf(prs)],
  };
}
export function models_section(r: any, data: any, routing: any): any {
  let issues: any, hints: any, a: any, n: any;
  issues = Object.fromEntries(data.issues.map((i: any) => [i.number, i]));
  hints = ["", "## Routed model per next item", ""];
  for (a of valuesOf(r.assignments)) {
    if (hasValue(a.id)) {
      n = r.nodes[a.id];
      hints.push(
        `- lane ${a.lane}: ${a.id} · ${model_hint(n, lookup(issues, n.issue), routing)}`,
      );
    }
  }
  return valuesOf(hints).join("\n") + "\n";
}
import { execFileSync } from "node:child_process";
import { type Row, repo_root, state_dir, load_json } from "./common.ts";
import { options, runCli } from "./args.ts";
import * as decision from "./decision.ts";
import { parse } from "./roadmap_file.ts";
const DEFAULT_QUEUE = {
  source: "issues",
  backlog: null,
  adr_dir: null,
  issue_limit: 2000,
  pr_limit: 1000,
};
function fetch(root: string, base: string, q: Row) {
  const gh = (args: string[]): Row[] =>
    JSON.parse(
      execFileSync("gh", args, {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 128 * 1024 * 1024,
      }),
    );
  const bodies = q.source === "issues";
  const issues = gh([
    "issue",
    "list",
    "--state",
    "all",
    "--limit",
    String(q.issue_limit),
    "--json",
    "number,state,labels,title,assignees,milestone" + (bodies ? ",body" : ""),
  ]).map((i) => ({
    number: i.number,
    state: i.state === "CLOSED" ? "CLOSED" : "OPEN",
    title: i.title,
    labels: i.labels.map((l: Row) => l.name),
    assignees: i.assignees.map((a: Row) => a.login),
    milestone: i.milestone
      ? { title: i.milestone.title, dueOn: i.milestone.dueOn ?? null }
      : null,
    ...(bodies ? { body: i.body || "" } : {}),
  }));
  const prs = gh([
    "pr",
    "list",
    "--base",
    base,
    "--state",
    "all",
    "--limit",
    String(q.pr_limit),
    "--json",
    "number,title,body,state,mergedAt",
  ]);
  if (issues.length >= q.issue_limit)
    console.error(
      "⚠ gh returned " +
        issues.length +
        " issues, the limit; raise queue.issue_limit",
    );
  if (prs.length >= q.pr_limit)
    console.error(
      "⚠ gh returned " + prs.length + " PRs, the limit; raise queue.pr_limit",
    );
  return { issues, prs };
}
export function compute(
  repo?: string,
  lanes?: string[] | null,
  data_path?: string,
  save_path?: string,
  data?: Row | null,
  focus?: string,
): [Row, Row] {
  const root = repo_root(repo),
    sd = state_dir(repo),
    cfg = load_json(paths.join(sd, "config.json"), {}) || {};
  const q = { ...DEFAULT_QUEUE, ...cfg.queue },
    labels = queue_cfg(cfg, root);
  const roadmap = paths.resolve(root, cfg.roadmap?.path || "docs/roadmap.md");
  if (fs.existsSync(roadmap)) {
    const [planned] = parse(fs.readFileSync(roadmap, "utf8"));
    labels.milestone_order = planned.map((m: Row) => m.title);
    labels.milestone_due = Object.fromEntries(
      planned.filter((m: Row) => m.due).map((m: Row) => [m.title, m.due]),
    );
  }
  if (focus) {
    labels.focus_milestone = focus;
    labels.milestones = true;
  }
  const snapshot =
    data ??
    (data_path
      ? load_json(data_path)
      : fetch(root, cfg.integration_branch ?? "main", q));
  if (save_path) fs.writeFileSync(save_path, JSON.stringify(snapshot));
  labels.categories = Object.keys(decision.reg_cfg(cfg).categories);
  if (q.source === "backlog" && !q.backlog)
    throw Error(
      "queue.source is 'backlog' but queue.backlog (the markdown path) is not set in config.json",
    );
  const [stories, problems] =
    q.source === "backlog"
      ? dag.parse_backlog(
          fs.readFileSync(paths.resolve(root, q.backlog), "utf8"),
          labels.categories,
        )
      : [dag.stories_from_issues(snapshot.issues, labels), []];
  labels.decisions = decision.statuses(
    decision.scan(root, cfg).filter((r: Row) => !r.legacy),
  );
  const adr = q.adr_dir || cfg.adr?.dir || "docs/adr";
  const adrs = fs
    .statSync(paths.resolve(root, adr), { throwIfNoEntry: false })
    ?.isDirectory()
    ? read_adrs(root, adr)
    : {};
  const r = dag.build_queue(
    stories,
    snapshot.issues,
    snapshot.prs,
    adrs,
    lanes,
    labels,
  );
  r.problems.unshift(...problems);
  return [r, snapshot];
}
export function jobs(
  r: Row,
  data: Row,
  routing: Row,
  cfg: Row,
  root: string,
  lanes?: string[],
) {
  const repo = cfg.tracker?.repo || root,
    issues = new Map<number, Row>(data.issues.map((i: Row) => [i.number, i])),
    briefs = new Map<string, string>();
  if (cfg.queue?.source === "backlog") {
    const md = fs.readFileSync(paths.resolve(root, cfg.queue.backlog), "utf8");
    for (const section of md.split(/(?=^#{1,3} )/m)) {
      const [heading, ...body] = section.split("\n"),
        m = dag.HEADING.exec(heading);
      if (m) briefs.set(m[1], body.join("\n").trim());
    }
  }
  const focus = new Set(r.focus ?? Object.keys(r.nodes)),
    active = new Set(lanes?.map((l) => l.padStart(2, "0")));
  return Object.values<Row>(r.nodes)
    .filter(
      (n) => n.ready && focus.has(n.id) && (!active.size || active.has(n.lane)),
    )
    .sort(dag.score_key)
    .map((n) => {
      const key = n.id,
        issue = issues.get(n.issue) ?? {},
        result = route_node(n, issue, routing);
      const contract = result.provider === "gemini" ? "GEMINI.md" : "AGENTS.md";
      let prompt =
        (
          key +
          " " +
          n.title +
          "\n" +
          (issue.body || briefs.get(key) || "")
        ).trimEnd() +
        "\n\nFollow " +
        contract +
        " in your worktree.";
      if (attempts(issue.labels ?? []))
        prompt +=
          " Read the previous failure notes in the ticket comments before retrying.";
      if (result.review)
        prompt += " Review required before merge: " + result.review + ".";
      return {
        key,
        repo,
        branch: "work/" + key.replace(/^#+/, ""),
        lane: result.lane,
        provider: result.provider,
        title: n.title,
        prompt,
      };
    });
}
if (import.meta.main)
  runCli(() => {
    const { values: a } = options(
      "[options]",
      ["repo", "lanes", "milestone", "json", "data", "save-data", "emit-jobs"],
      ["models"],
    );
    const sd = state_dir(a.repo),
      lanes = (a.lanes || "")
        .split(",")
        .map((l: string) => l.trim())
        .filter(Boolean);
    const [r, data] = compute(
      a.repo,
      lanes,
      a.data,
      a["save-data"],
      undefined,
      a.milestone,
    );
    const routing =
      (a.models || a["emit-jobs"]) && load_json(paths.join(sd, "routing.json"));
    if (a["emit-jobs"]) {
      if (!routing) throw Error("no routing.json in " + sd);
      fs.writeFileSync(
        a["emit-jobs"],
        JSON.stringify(
          jobs(
            r,
            data,
            routing,
            load_json(paths.join(sd, "config.json"), {}),
            repo_root(a.repo),
            lanes,
          ),
          null,
          2,
        ) + "\n",
      );
    }
    process.stdout.write(
      dag.render_report(r) +
        (a.models && routing ? models_section(r, data, routing) : ""),
    );
    if (a.json) {
      fs.writeFileSync(a.json, JSON.stringify(dag.to_json(r), null, 2) + "\n");
      console.error("wrote " + a.json);
    }
  });
