#!/usr/bin/env node
import { jsonLine } from "./common.ts";
import * as fs from "node:fs";
import * as paths from "node:path";
import * as dag from "./dag.ts";
import * as tr from "./tracker.ts";
import * as work_queue from "./work_queue.ts";
import * as dec from "./decision.ts";
import * as rel from "./release.ts";
import {
  round,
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
  iso,
  localDay,
  fileHandle,
} from "./utils.ts";
import { state_dir, repo_root, load_json, load_ledger } from "./common.ts";
import { GitHub, detect_repo } from "./ghapi.ts";
import { parseCommand, runCli } from "./args.ts";
import { isDeepStrictEqual } from "node:util";

export const TEMPLATE: any = paths.join(
  paths.dirname(paths.resolve(import.meta.filename)),
  "..",
  "templates",
  "roadmap.md",
);
export const SHIPPED: any = new Set(["deployed", "done"]);
export class Fail extends Error {}
import { parse } from "./roadmap_file.ts";
export { parse };
export function ms_description(m: any): any {
  return valuesOf(
    [m.goal, hasValue(m.exit) ? `Exit criteria: ${m.exit}` : ""].filter(
      (x: any) => hasValue(x),
    ),
  ).join("\n\n");
}
export function epic_body(e: any): any {
  return valuesOf(
    [e.body, hasValue(e.depends) ? `Depends on: ${e.depends}` : ""].filter(
      (x: any) => hasValue(x),
    ),
  ).join("\n\n");
}
export function _milestone_title(t: any, issue: any): any {
  return dag.milestone_of(issue)[0];
}
export function plan_sync(gh: any, t: any, rm: any): any {
  let actions: any,
    drift: any,
    label_mode: any,
    gh_ms: any,
    issues: any,
    m: any,
    g: any,
    fields: any,
    epics: any,
    i: any,
    l: any,
    planned: any,
    e: any,
    lanes: any,
    k: any,
    titles: any,
    title: any,
    tickets: any;

  [actions, drift] = [[], []];
  label_mode = t.milestone_mode === "label";
  gh_ms = Object.fromEntries(
    valuesOf(hasValue(label_mode) ? [] : gh.milestones_full()).map((m: any) => [
      m.title,
      m,
    ]),
  );
  issues = gh.issues("all");
  for (m of valuesOf(rm)) {
    if (hasValue(label_mode)) {
      actions.push({ do: "ensure_label", label: `milestone:${m.title}` });
    } else if (!contains(gh_ms, m.title)) {
      actions.push({
        do: "create_milestone",
        title: m.title,
        due: m.due,
        description: ms_description(m),
      });
    } else {
      [g, fields] = [gh_ms[m.title], {}];
      if ((m.due || null) !== g.due_on) {
        fields.due_on = m.due;
      }
      if (ms_description(m) !== (g.description || "")) {
        fields.description = ms_description(m);
      }
      if (hasValue(fields)) {
        actions.push({
          do: "update_milestone",
          title: m.title,
          number: g.number,
          ...fields,
        });
      }
    }
  }
  epics = {};
  for (i of valuesOf(issues)) {
    if (contains(i.labels, "type:epic")) {
      for (l of valuesOf(i.labels)) {
        if (l.startsWith("epic:")) {
          epics[l.slice(5)] ??= i;
        }
      }
    }
  }
  planned = new Set<any>();
  for (m of valuesOf(rm)) {
    for (e of valuesOf(m.epics)) {
      planned.add(e.key);
      i = lookup(epics, e.key);
      if (!hasValue(i)) {
        actions.push({
          do: "create_epic",
          key: e.key,
          title: e.title,
          milestone: m.title,
          lane: e.lane,
          body: epic_body(e),
        });
        continue;
      }
      if (_milestone_title(t, i) !== m.title) {
        actions.push({
          do: "move_epic",
          issue: i.number,
          key: e.key,
          from: _milestone_title(t, i),
          to: m.title,
        });
      }
      lanes = i.labels.filter((l: any) => l.startsWith("lane:"));
      if (hasValue(e.lane) && !isDeepStrictEqual(lanes, [`lane:${e.lane}`])) {
        actions.push({
          do: "set_lane",
          issue: i.number,
          key: e.key,
          lane: e.lane,
          remove: lanes,
        });
      }
      if (i.title !== e.title) {
        drift.push(
          `epic ${e.key} (#${i.number}) is titled "${i.title}" on GitHub, "${e.title}" in the roadmap`,
        );
      }
    }
  }
  for ([k, i] of valuesOf([...entries(epics)].sort(compare))) {
    if (!contains(planned, k) && i.state === "open") {
      drift.push(
        `epic ${k} (#${i.number}) is open on GitHub but not on the roadmap`,
      );
    }
  }
  titles = new Set<any>(valuesOf(rm).map((m: any) => m.title));
  for ([title, g] of valuesOf([...entries(gh_ms)].sort(compare))) {
    if (!contains(titles, title) && g.state === "open") {
      drift.push(
        `milestone "${title}" is open on GitHub but not on the roadmap`,
      );
    }
  }
  for (m of valuesOf(rm)) {
    tickets = valuesOf(issues).filter(
      (i: any) =>
        !contains(i.labels, "type:epic") && _milestone_title(t, i) === m.title,
    );
    if (
      hasValue(tickets) &&
      valuesOf(tickets)
        .map(
          (i: any) =>
            i.state === "closed" ||
            contains(
              new Set([...SHIPPED, ...new Set(["cancelled"])]),
              tr.status_of(t, i),
            ),
        )
        .every(hasValue) &&
      !hasValue(label_mode) &&
      contains(gh_ms, m.title) &&
      gh_ms[m.title].state === "open"
    ) {
      actions.push({
        do: "close_milestone",
        title: m.title,
        number: gh_ms[m.title].number,
        tickets: sizeOf(tickets),
      });
    }
  }
  return { actions: actions, drift: drift };
}
export function apply_sync(gh: any, t: any, plan: any): any {
  let done: any, a: any, r: any, l: any;
  done = [];
  for (a of valuesOf(plan.actions)) {
    if (a.do === "create_milestone") {
      gh.create_milestone(a.title, a.due, a.description);
    } else if (a.do === "update_milestone") {
      gh.update_milestone(a.number, {
        ...Object.fromEntries(
          ["due_on", "description"]
            .filter((k: any) => contains(a, k))
            .map((k: any) => [k, a[k]]),
        ),
      });
    } else if (a.do === "ensure_label") {
      tr.ensure_labels(gh, [a.label]);
    } else {
      continue;
    }
    done.push(a);
  }
  for (a of valuesOf(plan.actions)) {
    if (a.do === "create_epic") {
      r = tr.create(gh, t, "epic", a.title, {
        key: a.key,
        milestone: a.milestone,
        body: a.body,
      });
      if (hasValue(a.lane)) {
        tr.ensure_labels(gh, [`lane:${a.lane}`]);
        gh.add_labels(r.issue, [`lane:${a.lane}`]);
      }
      a = { ...a, issue: r.issue };
    } else if (a.do === "move_epic") {
      if (t.milestone_mode === "label") {
        for (l of valuesOf(gh.issue(a.issue).labels)) {
          if (l.startsWith("milestone:")) {
            gh.remove_label(a.issue, l);
          }
        }
        tr.ensure_labels(gh, [`milestone:${a.to}`]);
        gh.add_labels(a.issue, [`milestone:${a.to}`]);
      } else {
        gh.set_issue_milestone(a.issue, gh.milestones()[a.to]);
      }
    } else if (a.do === "set_lane") {
      for (l of valuesOf(a.remove)) {
        gh.remove_label(a.issue, l);
      }
      tr.ensure_labels(gh, [`lane:${a.lane}`]);
      gh.add_labels(a.issue, [`lane:${a.lane}`]);
    } else if (a.do === "close_milestone") {
      gh.update_milestone(a.number, { state: "closed" });
    } else {
      continue;
    }
    done.push(a);
  }
  return done;
}
export function throughput(ledger: any, today: any, days: any = 28): any {
  let since: any, n: any;

  since = iso(today - days * 86400000);
  n = valuesOf(ledger)
    .filter(
      (r: any) => (r.kind ?? null) === "ticket" && (r.date ?? "") >= since,
    )
    .map((r: any) => 1)
    .reduce((sum: number, v: any) => sum + Number(v), 0);
  return n / (days / 7);
}
export function status(
  rm: any,
  r: any,
  data: any,
  decisions: any,
  prod_versions: any,
  ledger: any,
  today: any = null,
  lanes: any = null,
): any {
  let issues: any,
    nodes: any,
    undecided: any,
    waiting: any,
    per_week: any,
    n_lanes: any,
    days_per_ticket_per_lane: any,
    out: any,
    cumulative: any,
    m: any,
    mine: any,
    ids: any,
    nd: any,
    prod_v: any,
    in_prod: any,
    on_staging: any,
    epics: any,
    e: any,
    en: any,
    holding: any,
    num: any,
    w: any,
    hit: any,
    chain: any,
    forecast: any,
    movable: any,
    state: any,
    days: any,
    top: any,
    titles: any,
    planned_epics: any,
    unplanned: any,
    off_roadmap: any;

  today = today || localDay();
  issues = Object.fromEntries(data.issues.map((i: any) => [i.number, i]));
  nodes = Object.values<any>(r.nodes).filter(
    (n: any) => !hasValue(n.container ?? null),
  );
  undecided = Object.fromEntries(
    valuesOf(decisions)
      .filter((x: any) => contains(dec.UNDECIDED, dec.state_of(x)))
      .map((x: any) => [x.id, x]),
  );
  waiting = dec.waiting(r, [...valuesOf(undecided)]);
  per_week = throughput(ledger, today);
  n_lanes = Math.max(1, sizeOf(firstValue(lanes, r.activeLanes, [1])));
  days_per_ticket_per_lane = hasValue(per_week)
    ? (7 * n_lanes) / per_week
    : null;
  function release_of(n: any): any {
    let i: any, rel: any;
    i = lookup(issues, n.issue) || {};
    rel =
      (i.labels ?? [])
        .filter((l: any) => l.startsWith("release:"))
        .map((l: any) => l.slice(sizeOf("release:")))[0] ?? null;
    return rel;
  }
  [out, cumulative] = [[], 0];
  for (m of valuesOf(rm)) {
    mine = valuesOf(nodes).filter((n: any) =>
      dag.milestone_matches(n.milestone ?? null, m.title),
    );
    ids = new Set<any>(valuesOf(mine).map((n: any) => n.id));
    nd = valuesOf(mine).filter((n: any) => n.status !== "done");
    cumulative += sizeOf(nd);
    prod_v = new Set<any>(valuesOf(prod_versions));
    in_prod = valuesOf(mine).filter(
      (n: any) => hasValue(release_of(n)) && contains(prod_v, release_of(n)),
    );
    on_staging = valuesOf(mine).filter(
      (n: any) =>
        hasValue(release_of(n)) &&
        !contains(prod_v, release_of(n)) &&
        n.status === "done",
    );
    epics = [];
    for (e of valuesOf(m.epics)) {
      en = valuesOf(mine).filter(
        (n: any) =>
          (n.epic ?? null) === e.key || String(n.epic ?? null) === e.key,
      );
      epics.push({
        key: e.key,
        title: e.title,
        lane: e.lane,
        total: sizeOf(en),
        done: valuesOf(en)
          .map((n: any) => n.status === "done")
          .reduce((sum: number, v: any) => sum + Number(v), 0),
        in_progress: valuesOf(en)
          .map((n: any) => n.status === "in-progress")
          .reduce((sum: number, v: any) => sum + Number(v), 0),
        ready: valuesOf(en)
          .map((n: any) => n.ready)
          .reduce((sum: number, v: any) => sum + Number(v), 0),
        blocked: valuesOf(en)
          .map((n: any) => n.status === "todo" && !hasValue(n.ready))
          .reduce((sum: number, v: any) => sum + Number(v), 0),
      });
    }
    holding = [];
    for ([num, w] of entries(waiting)) {
      hit = new Set(
        [...ids].filter((k) => new Set<any>(valuesOf(w.all)).has(k)),
      );
      if (hasValue(hit)) {
        holding.push({
          id: num,
          title: undecided[num].title,
          blocks: sizeOf(hit),
        });
      }
    }
    holding.sort(byKey((d: any) => [-d.blocks, d.id]));
    chain = extreme(
      valuesOf(nd).map((n: any) => n.depth),
      1,
      0,
    );
    forecast = null;
    movable = valuesOf(nd)
      .map((n: any) => n.ready || n.status === "in-progress")
      .some(hasValue);
    if (!hasValue(nd)) {
      state = hasValue(mine) ? "complete" : "empty";
    } else if (hasValue(holding) && !hasValue(movable)) {
      state =
        "waiting on " +
        valuesOf(valuesOf(holding).map((d: any) => d.id)).join(", ");
    } else if (hasValue(days_per_ticket_per_lane)) {
      days = Math.max(
        (cumulative / per_week) * 7,
        chain * days_per_ticket_per_lane,
      );
      forecast = iso(today + round(days) * 86400000);
      state = hasValue(m.due) && forecast > m.due ? "at risk" : "on track";
    } else {
      state = "no forecast (no ledger throughput yet)";
    }
    top = valuesOf(
      [...valuesOf(nd).filter((n: any) => n.weight > 0)]
        .sort(dag.score_key)
        .slice(0, 3),
    ).map((n: any) => n.id);
    out.push({
      milestone: m.title,
      due: m.due,
      goal: m.goal,
      exit: m.exit,
      total: sizeOf(mine),
      done: sizeOf(mine) - sizeOf(nd),
      in_progress: valuesOf(mine)
        .map((n: any) => n.status === "in-progress")
        .reduce((sum: number, v: any) => sum + Number(v), 0),
      ready: valuesOf(mine)
        .map((n: any) => n.ready)
        .reduce((sum: number, v: any) => sum + Number(v), 0),
      blocked: valuesOf(mine)
        .map((n: any) => n.status === "todo" && !hasValue(n.ready))
        .reduce((sum: number, v: any) => sum + Number(v), 0),
      chain: chain,
      in_production: sizeOf(in_prod),
      on_staging: sizeOf(on_staging),
      releases: valuesOf(
        [
          ...new Set<any>(
            valuesOf(mine)
              .filter((n: any) => hasValue(release_of(n)))
              .map((n: any) => release_of(n)),
          ),
        ].sort(compare),
      ).map((v: any) => (contains(prod_v, v) ? v : `${v} (staging)`)),
      epics: epics,
      decisions: holding,
      top_blockers: top,
      forecast: forecast,
      state: state,
    });
  }
  titles = valuesOf(rm).map((m: any) => m.title);
  planned_epics = new Set<any>(
    valuesOf(rm).flatMap((m: any) => m.epics.map((e: any) => e.key)),
  );
  unplanned = [
    ...valuesOf(nodes)
      .filter(
        (n: any) =>
          n.status !== "done" &&
          !valuesOf(titles)
            .map((t: any) => dag.milestone_matches(n.milestone ?? null, t))
            .some(hasValue),
      )
      .map((n: any) => n.id),
  ].sort(compare);
  off_roadmap = [
    ...new Set<any>(
      valuesOf(nodes)
        .filter(
          (n: any) =>
            (n.epic ?? null) != null &&
            !contains(planned_epics, String(n.epic)),
        )
        .map((n: any) => String(n.epic)),
    ),
  ].sort(compare);
  return {
    today: iso(today),
    throughput_per_week: round(per_week, 1),
    lanes: n_lanes,
    milestones: out,
    unplanned: unplanned,
    epics_off_roadmap: off_roadmap,
  };
}
export function render_status(s: any): any {
  let icon: any, out: any, m: any, pct: any, shipped: any, e: any;
  icon = {
    complete: "✅",
    "on track": "🟢",
    "at risk": "🔴",
    empty: "⚪",
    waiting: "⛔",
  };
  out = [
    "# Roadmap status",
    "",
    `_${s.today} · throughput ${s.throughput_per_week} tickets/week over the last 4 weeks · ${s.lanes} lanes_`,
    "",
    "| Milestone | Due | Done | In progress | Ready | Blocked | Chain | Shipped | Forecast | |",
    "|---|---|---:|---:|---:|---:|---:|---|---|---|",
  ];
  for (m of valuesOf(s.milestones)) {
    pct =
      `${m.done}/${m.total}` +
      (hasValue(m.total) ? ` (${round((100 * m.done) / m.total)}%)` : "");
    shipped =
      valuesOf(
        [
          hasValue(m.in_production) ? `${m.in_production} prod` : "",
          hasValue(m.on_staging) ? `${m.on_staging} staging` : "",
        ].filter((x: any) => hasValue(x)),
      ).join(" · ") || "—";
    out.push(
      `| ${m.milestone} | ${m.due || "—"} | ${pct} | ${m.in_progress} | ${m.ready} | ${m.blocked} | ${m.chain} | ${shipped} | ${m.forecast || "—"} | ${
        entries(icon)
          .filter(([k, v]: any) => m.state.startsWith(k))
          .map(([k, v]: any) => v)[0] ?? "❔"
      } ${m.state} |`,
    );
  }
  for (m of valuesOf(s.milestones)) {
    out.push(
      ...[
        "",
        `## ${m.milestone}` + (hasValue(m.due) ? ` · due ${m.due}` : ""),
        "",
      ],
    );
    if (hasValue(m.goal)) {
      out.push(`**Goal:** ${m.goal}`);
    }
    if (hasValue(m.exit)) {
      out.push(`**Exit:** ${m.exit}`);
    }
    if (hasValue(m.releases)) {
      out.push(`**Releases:** ${m.releases.join(", ")}`);
    }
    out.push(
      ...[
        "",
        "| Epic | Lane | Done | In progress | Ready | Blocked |",
        "|---|---|---:|---:|---:|---:|",
      ],
    );
    for (e of valuesOf(m.epics)) {
      out.push(
        `| ${e.key} — ${e.title} | ${e.lane || "—"} | ${e.done}/${e.total} | ${e.in_progress} | ${e.ready} | ${e.blocked} |`,
      );
    }
    if (hasValue(m.decisions)) {
      out.push(
        ...[
          "",
          "**Decisions holding it up:** " +
            valuesOf(
              m.decisions.map(
                (d: any) => `${d.id} ${d.title} (blocks ${d.blocks})`,
              ),
            ).join("; "),
        ],
      );
    }
    if (hasValue(m.top_blockers)) {
      out.push(`**Biggest blockers:** ${m.top_blockers.join(", ")}`);
    }
  }
  if (hasValue(s.unplanned)) {
    out.push(
      ...[
        "",
        `## Not on any roadmap milestone (${sizeOf(s.unplanned)} open)`,
        "",
        valuesOf(s.unplanned.slice(0, 40)).join(", "),
      ],
    );
  }
  if (hasValue(s.epics_off_roadmap)) {
    out.push(
      ...[
        "",
        "## Epics with tickets but not on the roadmap",
        "",
        s.epics_off_roadmap.join(", "),
      ],
    );
  }
  return valuesOf(out).join("\n") + "\n";
}
export const commands = {
  init: "",
  check: "",
  sync: "--apply?",
  status: "--json --data --lanes",
};
export function main(argv: any = process.argv.slice(2), client?: any): any {
  const a = parseCommand(commands, argv, false);
  let root: any,
    sd: any,
    cfg: any,
    path: any,
    src: any,
    dst: any,
    fh: any,
    rm: any,
    problems: any,
    t: any,
    gh: any,
    p: any,
    lanes: any,
    r: any,
    data: any,
    adrs: any,
    rc: any,
    prod_v: any,
    s: any;
  root = repo_root(a.repo);
  sd = state_dir(a.repo);
  cfg = load_json(paths.join(sd, "config.json"), {}) || {};
  path = paths.join(
    root,
    lookup((cfg.roadmap ?? null) || {}, "path") || "docs/roadmap.md",
  );
  if (a.cmd === "init") {
    if (fs.existsSync(path)) {
      console.log(jsonLine({ roadmap: path, created: false }));
      return;
    }
    fs.mkdirSync(paths.dirname(path), { recursive: true });
    src = fileHandle(TEMPLATE);
    dst = fileHandle(path, "w");
    dst.write(src.read());
    console.log(jsonLine({ roadmap: path, created: true }));
    return;
  }
  if (!fs.existsSync(path)) {
    throw new Fail(`no roadmap at ${path}; run: roadmap.ts init`);
  }
  fh = fileHandle(path);
  [rm, problems] = parse(fh.read());
  if (a.cmd === "check") {
    console.log(
      JSON.stringify(
        {
          milestones: valuesOf(rm).map((m: any) => ({
            title: m.title,
            due: m.due,
            epics: m.epics.map((e: any) => e.key),
          })),
          problems: problems,
        },
        null,
        2,
      ),
    );
    if (hasValue(problems)) {
      process.exitCode = 1;
    }
    return;
  }
  if (hasValue(problems)) {
    throw new Fail(
      "fix the roadmap first: " +
        valuesOf(
          valuesOf(problems).map((p: any) => `line ${p.line}: ${p.what}`),
        ).join("; "),
    );
  }
  t = tr.tracker_cfg(cfg, root);

  gh = client ?? new GitHub(t.repo || detect_repo(root), root);
  if (a.cmd === "sync") {
    p = plan_sync(gh, t, rm);
    if (hasValue(a.apply)) {
      p.applied = apply_sync(gh, t, p);
    }
    console.log(JSON.stringify(p, null, 2));
  } else if (a.cmd === "status") {
    lanes = firstValue(
      (a.lanes || "")
        .split(",")
        .filter((l: any) => hasValue(l.trim()))
        .map((l: any) => l.trim()),
      null,
    );
    [r, data] = work_queue.compute(a.repo, lanes, a.data);
    adrs = dec.scan(root, cfg);
    rc = { ...rel.DEFAULT_RELEASE, ...((cfg.release ?? null) || {}) };
    prod_v = valuesOf(rel.parse_tags(gh.tags(), rc.tag_prefix)[0]).map(
      (v: any) => rel.vstr(v, rc.tag_prefix),
    );
    s = status(rm, r, data, adrs, prod_v, load_ledger(sd), undefined, lanes);
    process.stdout.write(render_status(s));
    if (hasValue(a.json)) {
      fh = fileHandle(a.json, "w");
      fh.write(JSON.stringify(s, null, 2));
    }
  }
}
if (import.meta.main) runCli(main);
