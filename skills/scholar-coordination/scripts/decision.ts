#!/usr/bin/env node
import * as fs from "node:fs";
import * as paths from "node:path";
import * as dag from "./dag.ts";
import * as tr from "./tracker.ts";
import * as work_queue from "./work_queue.ts";
import * as adr from "./adr.ts";
import {
  hasValue,
  contains,
  valuesOf,
  sizeOf,
  lookup,
  entries,
  compare,
  byKey,
  extreme,
  range,
  iso,
  localDay,
  escapeRegex,
  findAll,
  splitOnce,
  trimChars,
  formatNumber,
  fileHandle,
} from "./utils.ts";
import { state_dir, repo_root, load_json } from "./common.ts";
import { GitHub, detect_repo } from "./ghapi.ts";
import { parseCommand, runCli } from "./args.ts";

export const TEMPLATE = paths.join(
  import.meta.dirname,
  "..",
  "templates",
  "decision-template.md",
);
export const CATEGORIES = {
  BDR: "Business",
  PDR: "Product",
  ADR: "Technical",
  ODR: "Operational",
};
export const EXTENSIONS = {
  BDR: "## Financial impact\n\n- **Revenue and margin:**\n- **Pricing or commission terms:**\n\n## Legal and compliance\n\nContracts, tax, regulatory or partner obligations this creates or changes.\n",
  PDR: "## Users affected\n\nWhich customer segments or roles, and how many.\n\n## Experience changes\n\nWhat users will see or do differently.\n\n## Product metrics\n\nThe metrics that will show whether it worked (activation, retention, conversion …).\n",
  ADR: "## Technical design\n\nComponents, data, interfaces and the files or checks that enforce the decision.\n\n## Security, performance and operability\n\nThreats, limits, monitoring and how it fails.\n",
  ODR: "## Process changes\n\nThe workflow before and after.\n\n## Roles and responsibilities\n\nWho does what, and who is accountable.\n",
};
export const STATES = [
  "proposed",
  "under-review",
  "approved",
  "rejected",
  "implemented",
  "validated",
  "superseded",
];
export const LABELS: Record<string, string> = {
  proposed: "Proposed",
  "under-review": "Under Review",
  approved: "Approved",
  rejected: "Rejected",
  implemented: "Implemented",
  validated: "Validated",
  superseded: "Superseded",
};
export const TRANSITIONS = {
  proposed: new Set(["under-review", "approved", "rejected"]),
  "under-review": new Set(["proposed", "approved", "rejected"]),
  approved: new Set(["implemented", "superseded", "under-review"]),
  rejected: new Set(["proposed"]),
  implemented: new Set(["validated", "superseded", "under-review"]),
  validated: new Set(["superseded", "under-review"]),
  superseded: new Set<any>(),
};
export const SATISFIED = new Set([
  "approved",
  "implemented",
  "validated",
  "accepted",
]);
export const UNDECIDED = new Set(["proposed", "under-review"]);
export const NEEDS_NOTE = new Set(["rejected", "validated", "under-review"]);
export const FILE = new RegExp("^([A-Z]{2,5})-(\\d+)-(.+)\\.md$", "");
export class Fail extends Error {}
export function reg_cfg(cfg: any): any {
  let rc: any;
  rc = {
    dir: "docs/decisions",
    digits: 3,
    categories: { ...CATEGORIES },
    review_after_days: 90,
    ...((cfg.decisions ?? null) || {}),
  };
  return rc;
}
export function field_re(name: any): any {
  return new RegExp(
    `^(-\\s*)?\\*\\*${escapeRegex(name)}:\\*\\*[ \\t]*(.*)$`,
    "m",
  );
}
export function get_field(src: any, name: any): any {
  let m: any;
  m = field_re(name).exec(src);
  return hasValue(m) ? m[2].trim() : null;
}
export function set_field(
  src: any,
  name: any,
  value: any,
  after: any = "Status",
): any {
  let rx: any, anchor: any, line: any;
  rx = field_re(name);
  if (rx.exec(src)) {
    return src.replace(rx, (...match: any[]) =>
      ((m: any) => `${m[1] || ""}**${name}:** ${value}`.trimEnd())(match),
    );
  }
  anchor = field_re(after).exec(src);
  line = `- **${name}:** ${value}`;
  return hasValue(anchor)
    ? src.slice(0, anchor.index + anchor[0].length) +
        "\n" +
        line +
        src.slice(anchor.index + anchor[0].length)
    : src;
}
export function classify(raw: any): any {
  let s: any;
  s = (raw || "").trim().toLowerCase();
  if (s.startsWith("under review")) {
    return "under-review";
  }
  if (s.startsWith("accepted")) {
    return "accepted";
  }
  return valuesOf(STATES).filter((k: any) => s.startsWith(k))[0] ?? "unknown";
}
export function state_of(rec: any): any {
  return rec.state === "accepted" ? "approved" : rec.state;
}
export function scan(root: any, cfg: any): any {
  let rc: any,
    d: any,
    recs: any,
    f: any,
    m: any,
    path: any,
    fh: any,
    src: any,
    rid: any,
    h: any,
    raw: any,
    ld: any,
    _rel: any,
    a: any;

  rc = reg_cfg(cfg);
  d = paths.join(root, rc.dir);
  recs = [];
  if (fs.statSync(d, { throwIfNoEntry: false })?.isDirectory()) {
    for (f of valuesOf([...valuesOf(fs.readdirSync(d))].sort(compare))) {
      m = FILE.exec(f);
      if (!hasValue(m) || !contains(rc.categories, m[1])) {
        continue;
      }
      path = paths.join(d, f);
      fh = fileHandle(path);
      src = fh.read();
      rid = `${m[1]}-${m[2]}`;
      h = new RegExp(`^#\\s*${escapeRegex(rid)}:?\\s*(.*)$`, "").exec(
        splitOnce(src, "\n")[0],
      );
      raw = get_field(src, "Status");
      recs.push({
        id: rid,
        category: m[1],
        category_name: rc.categories[m[1]],
        title: hasValue(h) ? h[1].trim() : m[3].replaceAll("-", () => " "),
        state: classify(raw),
        raw: raw,
        owner: get_field(src, "Decision Owner") || "",
        created: get_field(src, "Date Created") || "",
        approved: get_field(src, "Date Approved") || "",
        review: get_field(src, "Review Date") || "",
        path: path,
        file: f,
        legacy: false,
      });
    }
  }

  [ld, _rel] = adr.adr_dir(cfg, root);
  if (
    fs.statSync(ld, { throwIfNoEntry: false })?.isDirectory() &&
    (!fs.existsSync(d) || fs.realpathSync(ld) !== fs.realpathSync(d))
  ) {
    for (a of valuesOf(adr.scan(ld))) {
      recs.push({
        id: `ADR-${a.num}`,
        category: "ADR",
        category_name: rc.categories.ADR ?? "Technical",
        title: a.title,
        state: a.status,
        raw: a.raw,
        owner: "",
        created: "",
        approved: "",
        review: "",
        path: a.path,
        file: a.file,
        legacy: true,
      });
    }
  }
  return recs;
}
export function find(recs: any, rid: any): any {
  let key: any, exact: any, r: any;
  rid = normalize_id(rid);
  key = (i: any) =>
    new RegExp("^[A-Z]{2,5}-\\d+$", "").exec(i)
      ? [i.split("-")[0], Number(i.split("-")[1])]
      : [i, null];
  exact = valuesOf(recs).filter((x: any) => x.id === rid);
  r = hasValue(exact)
    ? exact[0]
    : (valuesOf(recs).filter(
        (x: any) => compare(key(x.id), key(rid)) === 0,
      )[0] ?? null);
  if (!hasValue(r)) {
    throw new Fail(`no decision ${rid}`);
  }
  return r;
}
export function normalize_id(rid: any): any {
  let m: any;
  m = new RegExp("^([A-Za-z]{2,5})-?(\\d+)$", "").exec(rid.trim());
  return hasValue(m) ? `${m[1].toUpperCase()}-${m[2]}` : rid;
}
export function statuses(recs: any): any {
  return Object.fromEntries(valuesOf(recs).map((r: any) => [r.id, r.state]));
}
export function init(root: any, cfg: any): any {
  let rc: any, d: any, tpl: any, created: any, src: any, dst: any;
  rc = reg_cfg(cfg);
  d = paths.join(root, rc.dir);
  fs.mkdirSync(d, { recursive: true });
  tpl = paths.join(d, "_template.md");
  created = !fs.existsSync(tpl);
  if (hasValue(created)) {
    src = fileHandle(TEMPLATE);
    dst = fileHandle(tpl, "w");
    dst.write(src.read());
  }
  index(root, cfg);
  return { dir: d, template: tpl, created: created };
}
export function slugify(title: any): any {
  return (
    trimChars(
      title
        .toLowerCase()
        .replace(new RegExp("[^a-z0-9]+", "g"), (...match: any[]) => "-"),
      "-",
      "s",
    ).slice(0, 60) || "decision"
  );
}
export function createRecord(
  root: any,
  cfg: any,
  category: any,
  title: any,
  owner: any = "",
  issue: any = null,
  review: any = null,
  supersedes: any = null,
  relates: any = null,
  today: any = null,
): any {
  let rc: any,
    d: any,
    recs: any,
    nums: any,
    rid: any,
    fh: any,
    tpl: any,
    related: any,
    ext: any,
    body: any,
    path: any;
  rc = reg_cfg(cfg);
  category = category.toUpperCase();
  if (!contains(rc.categories, category)) {
    throw new Fail(
      `category must be one of ${Object.keys(rc.categories).join(", ")}`,
    );
  }
  init(root, cfg);
  today = today || iso(localDay());
  d = paths.join(root, rc.dir);
  recs = scan(root, cfg);
  nums = valuesOf(recs)
    .filter((r: any) => r.category === category && !hasValue(r.legacy))
    .map((r: any) => Number(r.id.split("-")[1]));
  rid = `${category}-${String(hasValue(nums) ? extreme(valuesOf(nums), 1, null) + 1 : 1).padStart(rc.digits, "0")}`;
  fh = fileHandle(paths.join(d, "_template.md"));
  tpl = fh.read();
  related = [
    hasValue(supersedes) ? `- Supersedes ${normalize_id(supersedes)}` : "",
    hasValue(issue) ? `- Decision issue: #${issue}` : "",
    ...(relates || "")
      .split(",")
      .filter((x: any) => hasValue(x.trim()))
      .map((x: any) => `- ${x.trim()}`),
  ].filter((x: any) => hasValue(x));
  ext = lookup(EXTENSIONS, category, "");
  body = tpl
    .replaceAll("{{id}}", () => rid)
    .replaceAll("{{title}}", () => title)
    .replaceAll(
      "{{category}}",
      () => `${rc.categories[category]} (${category})`,
    )
    .replaceAll("{{owner}}", () => owner || "")
    .replaceAll("{{today}}", () => today)
    .replaceAll("{{review}}", () => review || "")
    .replaceAll("{{extension}}", () => (hasValue(ext) ? ext + "\n" : ""))
    .replaceAll(
      "{{related}}",
      () =>
        valuesOf(related).join("\n") ||
        "Links to related decisions, PRDs, epics, tickets and PRs.",
    );
  path = paths.join(d, `${rid}-${slugify(title)}.md`);
  fh = fileHandle(path, "w");
  fh.write(
    body.replace(new RegExp("[ \\t]+\\n", "g"), (...match: any[]) => "\n"),
  );
  if (hasValue(supersedes)) {
    find(recs, supersedes);
  }
  index(root, cfg);
  return { id: rid, path: path };
}
export function _log(src: any, today: any, change: any, note: any): any {
  let row: any;
  row = `| ${today} | ${change} | ${(note || "").replaceAll("|", () => "/")} |`;
  if (!contains(src, "## Change log")) {
    src =
      trimChars(src, "\n", "r") +
      "\n\n## Change log\n\n| Date | Change | Note |\n| ---- | ------ | ---- |\n";
  }
  return trimChars(src, "\n", "r") + "\n" + row + "\n";
}
export function set_status(
  root: any,
  cfg: any,
  rid: any,
  new_state: any,
  by: any = null,
  note: any = null,
  today: any = null,
  force: any = false,
): any {
  let rc: any,
    recs: any,
    rec: any,
    legacy: any,
    r: any,
    cur: any,
    fh: any,
    src: any,
    status: any,
    succ: any,
    s2: any,
    due: any;
  if (!contains(STATES, new_state)) {
    throw new Fail(`status must be one of ${valuesOf(STATES).join(", ")}`);
  }
  rc = reg_cfg(cfg);
  today = today || iso(localDay());
  recs = scan(root, cfg);
  rec = find(recs, rid);
  if (hasValue(rec.legacy)) {
    legacy = {
      approved: "accepted",
      rejected: "rejected",
      superseded: "superseded",
      proposed: "proposed",
    };
    if (!contains(legacy, new_state)) {
      throw new Fail(
        `${rec.id} is a legacy ADR: it can be proposed, approved, rejected or superseded`,
      );
    }
    r = adr.set_status(
      paths.dirname(rec.path),
      rec.id.split("-")[1],
      legacy[new_state],
      hasValue(by) ? by.split("-").at(-1) : null,
      note,
      today,
    );
    index(root, cfg);
    return {
      id: rec.id,
      from: state_of(rec),
      to: new_state,
      legacy: true,
      ...{ line: r.line },
    };
  }
  cur = state_of(rec);
  if (new_state === cur) {
    return { id: rec.id, from: cur, to: new_state, changed: false };
  }
  if (
    !contains(lookup(TRANSITIONS, cur, new Set<any>()), new_state) &&
    !hasValue(force)
  ) {
    throw new Fail(
      `${rec.id}: ${cur} → ${new_state} isn't allowed (from ${cur}: ${valuesOf([...lookup(TRANSITIONS, cur, [])].sort(compare)).join(", ") || "nothing"}; --force to override)`,
    );
  }
  if (contains(NEEDS_NOTE, new_state) && !hasValue(note)) {
    throw new Fail(
      `${new_state} needs --note (${new_state === "validated" ? "what the results showed" : "why"})`,
    );
  }
  if (new_state === "superseded" && !hasValue(by)) {
    throw new Fail("superseded needs --by ID (the record that replaces it)");
  }
  fh = fileHandle(rec.path);
  src = fh.read();
  status = LABELS[new_state];
  if (new_state === "superseded") {
    succ = find(recs, by);
    status = `Superseded by ${succ.id}`;
    if (!hasValue(succ.legacy)) {
      fh = fileHandle(succ.path);
      s2 = fh.read();
      if (!contains(s2, `**Supersedes:** ${rec.id}`)) {
        s2 = set_field(s2, "Supersedes", rec.id);
        s2 = _log(s2, today, `supersedes ${rec.id}`, "");
        fh = fileHandle(succ.path, "w");
        fh.write(s2);
      }
    }
  }
  src = set_field(src, "Status", status);
  if (new_state === "approved") {
    src = set_field(src, "Date Approved", today, "Date Created");
    if (!hasValue(get_field(src, "Review Date"))) {
      due = iso(Date.parse(today) + Number(rc.review_after_days) * 86400000);
      src = set_field(src, "Review Date", due, "Date Approved");
    }
  }
  src = _log(src, today, `${LABELS[cur]} → ${status}`, note);
  fh = fileHandle(rec.path, "w");
  fh.write(src);
  index(root, cfg);
  return { id: rec.id, from: cur, to: new_state, changed: true };
}
export function index(root: any, cfg: any): any {
  let rc: any,
    d: any,
    recs: any,
    out: any,
    cat: any,
    name: any,
    rows: any,
    r: any,
    link: any,
    path: any,
    fh: any;

  rc = reg_cfg(cfg);
  d = paths.join(root, rc.dir);
  if (!fs.statSync(d, { throwIfNoEntry: false })?.isDirectory()) {
    return null;
  }
  recs = scan(root, cfg);
  out = [
    "# Decision registry",
    "",
    "<!-- Generated by decision.ts index. Edit the records, not this file. -->",
    "",
    "Every business, product, technical and operational decision, with its status. Records are never deleted: a changed decision supersedes the old record.",
    "",
  ];
  for ([cat, name] of entries(rc.categories)) {
    rows = valuesOf(recs).filter((r: any) => r.category === cat);
    if (!hasValue(rows)) {
      continue;
    }
    out.push(
      ...[
        `## ${name} (${cat})`,
        "",
        "| ID | Title | Status | Owner | Approved | Review |",
        "|---|---|---|---|---|---|",
      ],
    );
    for (r of valuesOf(rows)) {
      link = paths.relative(d, r.path);
      out.push(
        `| [${r.id}](${link}) | ${r.title} | ${r.raw || "—"} | ${r.owner || "—"} | ${r.approved || "—"} | ${r.review || "—"} |`,
      );
    }
    out.push("");
  }
  path = paths.join(d, "README.md");
  fh = fileHandle(path, "w");
  fh.write(valuesOf(out).join("\n").trimEnd() + "\n");
  return path;
}
export function dependents(r: any, ids: any): any {
  let out: any, n: any, dep: any, key: any;

  out = Object.fromEntries(valuesOf(ids).map((i: any) => [i, new Set<any>()]));
  for (n of Object.values<any>(r.nodes)) {
    for (dep of valuesOf(n.deps)) {
      key = (dep.id ?? null) || (dep.kind === "adr" ? `ADR-${dep.adr}` : null);
      if (contains(out, key)) {
        out[key].add(n.id);
      }
    }
  }
  return out;
}
export function waiting(r: any, ids: any): any {
  let res: any, i: any, direct: any, seen: any, stack: any, b: any;

  res = {};
  for (i of valuesOf(ids)) {
    direct = new Set<any>(
      Object.values<any>(r.nodes).flatMap((n: any) =>
        n.unmet.filter((u: any) => u.dep === i).map((u: any) => n.id),
      ),
    );
    if (!hasValue(direct)) {
      continue;
    }
    [seen, stack] = [new Set<any>(valuesOf(direct)), [...valuesOf(direct)]];
    while (hasValue(stack)) {
      for (b of valuesOf(r.nodes[stack.pop()].blocks)) {
        if (!contains(seen, b) && r.nodes[b].status !== "done") {
          seen.add(b);
          stack.push(b);
        }
      }
    }
    res[i] = {
      direct: [...valuesOf(direct)].sort(compare),
      total: sizeOf(seen),
      all: [...valuesOf(seen)].sort(compare),
    };
  }
  return res;
}
export function pending(recs: any, r: any): any {
  let undecided: any, w: any, rows: any;
  undecided = valuesOf(recs).filter((x: any) =>
    contains(UNDECIDED, state_of(x)),
  );
  w = waiting(
    r,
    valuesOf(undecided).map((x: any) => x.id),
  );
  rows = valuesOf(undecided).map((x: any) => ({
    id: x.id,
    category: x.category,
    title: x.title,
    raw: x.raw,
    owner: x.owner,
    blocks_direct: sizeOf(lookup(lookup(w, x.id, {}), "direct", [])),
    blocks_total: lookup(lookup(w, x.id, {}), "total", 0),
    tickets: lookup(lookup(w, x.id, {}), "direct", []),
  }));
  return [...valuesOf(rows)].sort(
    byKey((x: any) => [-x.blocks_total, -x.blocks_direct, x.id]),
  );
}
export function render_pending(rows: any): any {
  let out: any, x: any, owner: any;
  out = ["# Decisions to get made (most blocked work first)", ""];
  for (x of valuesOf(rows)) {
    owner = hasValue(x.owner) ? ` · owner: ${x.owner}` : "";
    out.push(
      `- **${x.id}** ${x.title} · ${x.raw}${owner} · blocks ${x.blocks_direct} directly, ${x.blocks_total} in all` +
        (hasValue(x.tickets)
          ? ` · ${valuesOf(x.tickets.slice(0, 8)).join(", ")}`
          : ""),
    );
  }
  if (!hasValue(rows)) {
    out.push("_Nothing waiting on a decision._");
  }
  return valuesOf(out).join("\n") + "\n";
}
export function review(
  recs: any,
  r: any,
  today: any = null,
  review_after_days: any = 90,
): any {
  let deps: any, out: any, x: any, st: any, tickets: any, done: any;

  today = !(typeof today === "string") ? iso(today || localDay()) : today;
  deps = dependents(
    r,
    valuesOf(recs).map((x: any) => x.id),
  );
  out = [];
  for (x of valuesOf(recs)) {
    st = state_of(x);
    tickets = [...lookup(deps, x.id, new Set<any>())].sort(compare);
    done = valuesOf(tickets).filter((t: any) => r.nodes[t].status === "done");
    if (
      st === "approved" &&
      hasValue(tickets) &&
      sizeOf(done) === sizeOf(tickets) &&
      !hasValue(x.legacy)
    ) {
      out.push({
        id: x.id,
        title: x.title,
        do: "implemented",
        why: `all ${sizeOf(tickets)} dependent tickets are done (${valuesOf(tickets.slice(0, 6)).join(", ")})`,
      });
    } else if (
      st === "implemented" &&
      hasValue(x.review) &&
      x.review <= today
    ) {
      out.push({
        id: x.id,
        title: x.title,
        do: "validate",
        why: `review date ${x.review} has passed: compare results with its Success Criteria`,
      });
    } else if (
      contains(["approved", "validated"], st) &&
      hasValue(x.review) &&
      x.review <= today
    ) {
      out.push({
        id: x.id,
        title: x.title,
        do: "review",
        why: `review date ${x.review} has passed: check its Reversal Conditions`,
      });
    }
  }
  return out;
}
export function render_review(rows: any): any {
  let out: any, verb: any, x: any;
  out = ["# Decision upkeep", ""];
  verb = {
    implemented: "mark implemented",
    validate: "validate",
    review: "review",
  };
  for (x of valuesOf(rows)) {
    out.push(`- **${x.id}** ${x.title} → ${verb[x.do]}: ${x.why}`);
  }
  if (!hasValue(rows)) {
    out.push("_Nothing to do._");
  }
  return valuesOf(out).join("\n") + "\n";
}
export function ref_re(cfg: any): any {
  let cats: any;
  cats = valuesOf([...valuesOf(reg_cfg(cfg).categories)].sort(compare)).join(
    "|",
  );
  return new RegExp(`\\b((?:${cats})-\\d{3,4})\\b`, "");
}
export function for_ticket(gh: any, recs: any, n: any, cfg: any): any {
  let rx: any,
    i: any,
    texts: any,
    chain: any,
    cur: any,
    _: any,
    pm: any,
    by: any,
    found: any,
    rid: any,
    x: any,
    warn: any;
  rx = ref_re(cfg);
  i = gh.issue(n);
  [texts, chain] = [[i.body], [`#${n}`]];
  cur = i;
  for (_ of valuesOf(range(2))) {
    pm = new RegExp("^\\s*parent:\\s*#(\\d+)", "im").exec(cur.body);
    if (!hasValue(pm)) {
      break;
    }
    cur = gh.issue(Number(pm[1]));
    texts.push(cur.body);
    chain.push(`#${cur.number}`);
  }
  by = Object.fromEntries(valuesOf(recs).map((x: any) => [x.id, x]));
  found = [];
  for (rid of valuesOf(
    Object.fromEntries(
      findAll(rx, valuesOf(texts).join("\n")).map((k: any) => [k, null]),
    ),
  )) {
    x = lookup(by, rid);
    found.push({
      id: rid,
      title: hasValue(x) ? x.title : null,
      status: hasValue(x) ? x.raw : "missing",
      file: hasValue(x) ? x.file : null,
    });
  }
  warn = valuesOf(found)
    .filter(
      (f: any) =>
        f.status === "missing" || !contains(SATISFIED, state_of(by[f.id])),
    )
    .map((f: any) => `${f.id} is ${f.status}`);
  return { ticket: n, read_from: chain, decisions: found, warnings: warn };
}
export function check_pr(
  gh: any,
  recs: any,
  n: any,
  cfg: any,
  root: any,
  coordinator: any = false,
): any {
  let rx: any,
    pr: any,
    texts: any,
    by: any,
    dirs: any,
    problems: any,
    notes: any,
    f: any,
    base: any,
    m: any,
    rid: any,
    lines: any,
    changed: any,
    added: any,
    x: any;
  rx = ref_re(cfg);
  pr = gh.pr(n);
  texts = [pr.body].concat(
    valuesOf(dag.referenced_issues(pr.body)).map((k: any) => gh.issue(k).body),
  );
  by = Object.fromEntries(valuesOf(recs).map((x: any) => [x.id, x]));
  dirs = new Set<any>(
    valuesOf(recs).map(
      (x: any) =>
        trimChars(paths.relative(root, paths.dirname(x.path)), "/", "r") + "/",
    ),
  );
  dirs.add(trimChars(reg_cfg(cfg).dir, "/", "r") + "/");
  [problems, notes] = [[], []];
  for (f of gh.pr_files(n)) {
    if (
      !valuesOf(dirs)
        .map((d: any) => f.filename.startsWith(d))
        .some(hasValue) ||
      f.filename.endsWith("README.md")
    ) {
      continue;
    }
    base = paths.basename(f.filename);
    m = FILE.exec(base) || new RegExp("^(\\d{4})-(.+)\\.md$", "").exec(base);
    if (!hasValue(m)) {
      continue;
    }
    rid = FILE.exec(base) ? `${m[1]}-${m[2]}` : `ADR-${m[1]}`;
    lines = f.patch
      .split("\n")
      .filter(
        (l: any) =>
          contains("+-", l.slice(0, 1)) &&
          !contains(["+++", "---"], l.slice(0, 3)),
      );
    changed = valuesOf(lines).filter((l: any) => contains(l, "**Status:**"));
    added = valuesOf(lines)
      .map((l: any) => l.startsWith("+"))
      .every(hasValue);
    if (
      hasValue(added) &&
      valuesOf(changed)
        .map((l: any) => contains(l, "Proposed"))
        .some(hasValue)
    ) {
      notes.push(`proposes ${rid}`);
    } else if (hasValue(changed)) {
      (hasValue(coordinator) ? notes : problems).push(
        `changes the Status of ${rid}` +
          (hasValue(coordinator)
            ? " (coordinator's decision PR)"
            : ": only the coordinator records decisions"),
      );
    }
  }
  for (rid of valuesOf(
    Object.fromEntries(
      findAll(rx, valuesOf(texts).join("\n")).map((k: any) => [k, null]),
    ),
  )) {
    x = lookup(by, rid);
    if (!hasValue(x)) {
      problems.push(`relies on ${rid}, which doesn't exist`);
    } else if (!contains(SATISFIED, state_of(x))) {
      problems.push(
        `relies on ${rid} (${x.title}), which is ${x.raw}, not approved`,
      );
    } else {
      notes.push(
        `follows ${rid} (${x.title}): check the change against its Decision section`,
      );
    }
  }
  return { pr: n, ok: !hasValue(problems), problems: problems, notes: notes };
}
export const commands = {
  init: "",
  new: "category title --owner --issue# --review-date --supersedes --relates",
  status: "id state --note --by --force?",
  list: "--category --status --json?",
  index: "",
  pending: "--lanes --data",
  review: "--today --data",
  "for-ticket": "issue#",
  check: "--pr#! --coordinator?",
};
export function main(
  argv: string[] = process.argv.slice(2),
  client?: any,
): void {
  const a = parseCommand(commands, argv, true);
  let root: any,
    cfg: any,
    out: any,
    t: any,
    session: any,
    rows: any,
    x: any,
    res: any;
  root = repo_root(a.repo);
  cfg = load_json(paths.join(state_dir(a.repo), "config.json"), {}) || {};
  out = (x: any) => console.log(JSON.stringify(x, null, 2));
  function github(): any {
    let t: any;

    t = tr.tracker_cfg(cfg, root);
    return client ?? new GitHub(t.repo || detect_repo(root), root);
  }
  function plan(data: any = null): any {
    return work_queue.compute(a.repo, null, data)[0];
  }
  if (a.cmd === "init") {
    out(init(root, cfg));
  } else if (a.cmd === "new") {
    out(
      createRecord(
        root,
        cfg,
        a.category,
        a.title,
        a.owner,
        a.issue,
        a.review_date,
        a.supersedes,
        a.relates,
      ),
    );
  } else if (a.cmd === "status") {
    t = tr.tracker_cfg(cfg, root);
    session = String(a.session || tr.infer_session(t, a.repo)).padStart(2, "0");
    if (session !== t.coordinator_session && !hasValue(a.force)) {
      throw new Fail(
        `only the coordinator (session ${t.coordinator_session}) records decisions; you are ${session}`,
      );
    }
    out(set_status(root, cfg, a.id, a.state, a.by, a.note, undefined, a.force));
  } else if (a.cmd === "list") {
    rows = valuesOf(scan(root, cfg)).filter(
      (x: any) =>
        (!hasValue(a.category) || x.category === a.category.toUpperCase()) &&
        (!hasValue(a.status) || state_of(x) === a.status),
    );
    if (hasValue(a.json)) {
      out(rows);
    } else {
      for (x of valuesOf(rows)) {
        console.log(
          `${formatNumber(x.id, `<9`)} ${formatNumber(state_of(x), `<13`)} ${x.title}`,
        );
      }
    }
  } else if (a.cmd === "index") {
    console.log(index(root, cfg) || "no registry folder; run init");
  } else if (a.cmd === "pending") {
    process.stdout.write(
      render_pending(pending(scan(root, cfg), plan(a.data))),
    );
  } else if (a.cmd === "review") {
    process.stdout.write(
      render_review(review(scan(root, cfg), plan(a.data), a.today)),
    );
  } else if (a.cmd === "for-ticket") {
    out(for_ticket(github(), scan(root, cfg), a.issue, cfg));
  } else if (a.cmd === "check") {
    res = check_pr(github(), scan(root, cfg), a.pr, cfg, root, a.coordinator);
    out(res);
    if (!hasValue(res.ok)) {
      process.exitCode = 1;
    }
  }
}
if (import.meta.main) runCli(main);
