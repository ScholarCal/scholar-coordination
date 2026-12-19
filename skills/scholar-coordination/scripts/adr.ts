#!/usr/bin/env node
import * as fs from "node:fs";
import * as paths from "node:path";
import * as dag from "./dag.ts";
import * as tr from "./tracker.ts";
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
  extreme,
  iso,
  localDay,
  findAll,
  splitOnce,
  partition,
  trimChars,
  capitalize,
  formatNumber,
  fileHandle,
} from "./utils.ts";
import { state_dir, repo_root, load_json } from "./common.ts";
import { GitHub, detect_repo } from "./ghapi.ts";
import { parseCommand, runCli } from "./args.ts";

export const ADR_FILE = new RegExp("^(\\d{4})-(.+)\\.md$", "");
export const STATUS_LINE = new RegExp("^-\\s*\\*\\*Status:\\*\\*.*$", "m");
export const REF = new RegExp("\\bADR-(\\d{4})\\b", "");
export const TEMPLATE = paths.join(
  paths.dirname(paths.resolve(import.meta.filename)),
  "..",
  "templates",
  "adr-template.md",
);
export const STATES = [
  "accepted",
  "proposed",
  "rejected",
  "deprecated",
  "superseded",
];
export class Fail extends Error {}
export function adr_dir(cfg: any, root: any): any {
  let rel: any;
  rel =
    lookup((cfg.adr ?? null) || {}, "dir") ||
    lookup((cfg.queue ?? null) || {}, "adr_dir") ||
    "docs/adr";
  return [paths.join(root, rel), rel];
}
export function classify(raw: any): any {
  let s: any;
  s = (raw || "").trim().toLowerCase();
  return valuesOf(STATES).filter((k: any) => s.startsWith(k))[0] ?? "unknown";
}
export function scan(d: any): any {
  let out: any, f: any, m: any, fh: any, src: any, h: any, raw: any;
  out = [];
  if (!fs.statSync(d, { throwIfNoEntry: false })?.isDirectory()) {
    return out;
  }
  for (f of valuesOf([...valuesOf(fs.readdirSync(d))].sort(compare))) {
    m = ADR_FILE.exec(f);
    if (!hasValue(m) || m[1] === "0000") {
      continue;
    }
    fh = fileHandle(paths.join(d, f));
    src = fh.read();
    h = new RegExp("^#\\s*ADR-\\d{4}:?\\s*(.*)$", "").exec(
      splitOnce(src, "\n")[0],
    );
    raw = dag.adr_status_from_file(src);
    out.push({
      num: m[1],
      slug: m[2],
      file: f,
      path: paths.join(d, f),
      title: hasValue(h) ? h[1].trim() : m[2].replaceAll("-", () => " "),
      status: classify(raw),
      raw: raw,
    });
  }
  return out;
}
export function find(adrs: any, num: any): any {
  let a: any;
  num = String(num).padStart(4, "0");
  a = valuesOf(adrs).filter((x: any) => x.num === num)[0] ?? null;
  if (!hasValue(a)) {
    throw new Fail(`no ADR-${num}`);
  }
  return a;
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
export function init(d: any): any {
  let tpl: any, src: any, dst: any;
  fs.mkdirSync(d, { recursive: true });
  tpl = paths.join(d, "0000-template.md");
  if (fs.existsSync(tpl)) {
    return { dir: d, template: tpl, created: false };
  }
  src = fileHandle(TEMPLATE);
  dst = fileHandle(tpl, "w");
  dst.write(src.read());
  return { dir: d, template: tpl, created: true };
}
export function createRecord(
  d: any,
  title: any,
  issue: any = null,
  supersedes: any = null,
  relates: any = null,
  owner: any = null,
  today: any = null,
): any {
  let adrs: any,
    num: any,
    fh: any,
    tpl: any,
    lines: any,
    meta: any,
    body: any,
    path: any;
  init(d);
  today = today || iso(localDay());
  adrs = scan(d);
  num = `${String(
    extreme(
      valuesOf(
        valuesOf(adrs)
          .map((a: any) => Number(a.num))
          .concat([0]),
      ),
      1,
      null,
    ) + 1,
  ).padStart(4, "0")}`;
  fh = fileHandle(paths.join(d, "0000-template.md"));
  tpl = fh.read();
  lines = tpl.split("\n");
  lines[0] = `# ADR-${num}: ${title}`;
  meta = [`- **Status:** Proposed — ${today}`];
  if (hasValue(issue)) {
    meta.push(`- **Decision issue:** #${issue}`);
  }
  if (hasValue(owner)) {
    meta.push(`- **Decision owner:** ${owner}`);
  }
  if (hasValue(supersedes)) {
    meta.push(`- **Supersedes:** ADR-${String(supersedes).padStart(4, "0")}`);
  }
  if (hasValue(relates)) {
    meta.push(`- **Relates to:** ${relates}`);
  }
  body = valuesOf(lines).join("\n");
  body = STATUS_LINE.exec(body)
    ? body.replace(STATUS_LINE, (...match: any[]) =>
        ((_m: any) => valuesOf(meta).join("\n"))(match),
      )
    : body.replace(
        lines[0],
        () => lines[0] + "\n\n" + valuesOf(meta).join("\n"),
      );
  path = paths.join(d, `${num}-${slugify(title)}.md`);
  fh = fileHandle(path, "w");
  fh.write(body);
  return { adr: `ADR-${num}`, path: path };
}
export function _rewrite_status(path: any, line: any): any {
  let fh: any, src: any, first: any, _: any, rest: any;
  fh = fileHandle(path);
  src = fh.read();
  if (STATUS_LINE.exec(src)) {
    src = src.replace(STATUS_LINE, (...match: any[]) =>
      ((_m: any) => line)(match),
    );
  } else {
    [first, _, rest] = partition(src, "\n");
    src = `${first}

${line}
${rest}`;
  }
  fh = fileHandle(path, "w");
  fh.write(src);
}
export function set_status(
  d: any,
  num: any,
  state: any,
  by: any = null,
  note: any = null,
  today: any = null,
): any {
  let adrs: any, a: any, b: any, line: any, fh: any, src: any;
  if (!contains(STATES, state)) {
    throw new Fail(`status must be one of ${valuesOf(STATES).join(", ")}`);
  }
  today = today || iso(localDay());
  adrs = scan(d);
  a = find(adrs, num);
  if (state === "superseded") {
    if (!hasValue(by)) {
      throw new Fail("superseded needs --by MMMM (the ADR that replaces it)");
    }
    b = find(adrs, by);
    line = `- **Status:** Superseded by ADR-${b.num} — ${today}`;
    fh = fileHandle(b.path);
    src = fh.read();
    if (!contains(src, `Supersedes:** ADR-${a.num}`)) {
      src = src.replace(STATUS_LINE, (...match: any[]) =>
        ((m: any) =>
          m[0] +
          `
- **Supersedes:** ADR-${a.num}`)(match),
      );
      fh = fileHandle(b.path, "w");
      fh.write(src);
    }
  } else {
    line =
      `- **Status:** ${capitalize(state)} — ${today}` +
      (hasValue(note) ? `. ${note}` : "");
  }
  _rewrite_status(a.path, line);
  return { adr: `ADR-${a.num}`, from: a.status, to: state, line: line };
}
export function refs(text: any): any {
  return [
    ...valuesOf(
      Object.fromEntries(findAll(REF, text || "").map((k: any) => [k, null])),
    ),
  ];
}
export function waiting(r: any): any {
  let out: any,
    n: any,
    u: any,
    m: any,
    res: any,
    num: any,
    direct: any,
    seen: any,
    stack: any,
    b: any;

  out = {};
  for (n of Object.values<any>(r.nodes)) {
    for (u of valuesOf(n.unmet)) {
      m = new RegExp("^ADR-(\\d{4})$", "").exec(u.dep);
      if (hasValue(m)) {
        (out[m[1]] ??= new Set<any>()).add(n.id);
      }
    }
  }
  res = {};
  for ([num, direct] of entries(out)) {
    [seen, stack] = [new Set<any>(valuesOf(direct)), [...valuesOf(direct)]];
    while (hasValue(stack)) {
      for (b of valuesOf(r.nodes[stack.pop()].blocks)) {
        if (!contains(seen, b) && r.nodes[b].status !== "done") {
          seen.add(b);
          stack.push(b);
        }
      }
    }
    res[num] = {
      direct: [...valuesOf(direct)].sort(compare),
      total: sizeOf(seen),
      all: [...valuesOf(seen)].sort(compare),
    };
  }
  return res;
}
export function pending(adrs: any, r: any): any {
  let w: any, rows: any;
  w = waiting(r);
  rows = valuesOf(adrs)
    .filter((a: any) => a.status === "proposed")
    .map((a: any) => ({
      adr: `ADR-${a.num}`,
      title: a.title,
      raw: a.raw,
      blocks_direct: sizeOf(lookup(lookup(w, a.num, {}), "direct", [])),
      blocks_total: lookup(lookup(w, a.num, {}), "total", 0),
      tickets: lookup(lookup(w, a.num, {}), "direct", []),
    }));
  return [...valuesOf(rows)].sort(
    byKey((x: any) => [-x.blocks_total, -x.blocks_direct, x.adr]),
  );
}
export function render_pending(rows: any): any {
  let out: any, x: any;
  out = [
    "# Decisions to get made (Proposed ADRs, most blocked work first)",
    "",
  ];
  for (x of valuesOf(rows)) {
    out.push(
      `- **${x.adr}** ${x.title} · blocks ${x.blocks_direct} directly, ${x.blocks_total} in all` +
        (hasValue(x.tickets)
          ? ` · ${valuesOf(x.tickets.slice(0, 8)).join(", ")}`
          : "") +
        `
  ${x.raw}`,
    );
  }
  if (!hasValue(rows)) {
    out.push("_No Proposed ADRs._");
  }
  return valuesOf(out).join("\n") + "\n";
}
export function for_ticket(gh: any, adrs: any, n: any): any {
  let i: any,
    texts: any,
    chain: any,
    pm: any,
    p: any,
    pm2: any,
    e: any,
    by: any,
    out: any,
    num: any,
    a: any;
  i = gh.issue(n);
  [texts, chain] = [[i.body], [`#${n}`]];
  pm = new RegExp("^\\s*parent:\\s*#(\\d+)", "im").exec(i.body);
  if (hasValue(pm)) {
    p = gh.issue(Number(pm[1]));
    texts.push(p.body);
    chain.push(`#${p.number}`);
    pm2 = new RegExp("^\\s*parent:\\s*#(\\d+)", "im").exec(p.body);
    if (hasValue(pm2)) {
      e = gh.issue(Number(pm2[1]));
      texts.push(e.body);
      chain.push(`#${e.number}`);
    }
  }
  by = Object.fromEntries(valuesOf(adrs).map((a: any) => [a.num, a]));
  out = [];
  for (num of valuesOf(refs(valuesOf(texts).join("\n")))) {
    a = lookup(by, num);
    out.push({
      adr: `ADR-${num}`,
      title: hasValue(a) ? a.title : null,
      status: hasValue(a) ? a.status : "missing",
      file: hasValue(a) ? a.file : null,
    });
  }
  return {
    ticket: n,
    read_from: chain,
    adrs: out,
    warnings: valuesOf(out)
      .filter((x: any) => x.status !== "accepted")
      .map((x: any) => `${x.adr} is ${x.status}`),
  };
}
export function check_pr(
  gh: any,
  adrs: any,
  n: any,
  rel_dir: any,
  coordinator: any = false,
): any {
  let pr: any,
    files: any,
    texts: any,
    by: any,
    problems: any,
    notes: any,
    prefix: any,
    f: any,
    m: any,
    changed: any,
    added: any,
    num: any,
    a: any;
  pr = gh.pr(n);
  files = gh.pr_files(n);
  texts = [pr.body].concat(
    valuesOf(dag.referenced_issues(pr.body)).map((k: any) => gh.issue(k).body),
  );
  by = Object.fromEntries(valuesOf(adrs).map((a: any) => [a.num, a]));
  [problems, notes] = [[], []];
  prefix = trimChars(rel_dir, "/", "r") + "/";
  for (f of valuesOf(files)) {
    if (!f.filename.startsWith(prefix)) {
      continue;
    }
    m = ADR_FILE.exec(paths.basename(f.filename));
    if (!hasValue(m)) {
      continue;
    }
    changed = f.patch
      .split("\n")
      .filter(
        (l: any) =>
          contains("+-", l.slice(0, 1)) &&
          contains(l, "**Status:**") &&
          !contains(["+++", "---"], l.slice(0, 3)),
      );
    added = f.patch
      .split("\n")
      .filter(
        (l: any) =>
          contains("+-", l.slice(0, 1)) &&
          !contains(["+++", "---"], l.slice(0, 3)),
      )
      .map((l: any) => l.startsWith("+"))
      .every(hasValue);
    if (
      hasValue(added) &&
      valuesOf(changed)
        .map((l: any) => contains(l, "Proposed"))
        .some(hasValue)
    ) {
      notes.push(`proposes ADR-${m[1]}`);
    } else if (hasValue(changed)) {
      (hasValue(coordinator) ? notes : problems).push(
        `changes the Status of ADR-${m[1]}` +
          (hasValue(coordinator)
            ? " (coordinator's decision PR)"
            : ": only the coordinator decides ADRs"),
      );
    }
  }
  for (num of valuesOf(refs(valuesOf(texts).join("\n")))) {
    a = lookup(by, num);
    if (!hasValue(a)) {
      problems.push(`relies on ADR-${num}, which doesn't exist`);
    } else if (a.status !== "accepted") {
      problems.push(
        `relies on ADR-${num} (${a.title}), which is ${a.status}, not accepted`,
      );
    } else {
      notes.push(
        `follows ADR-${num} (${a.title}): check the change against its Decision section`,
      );
    }
  }
  return { pr: n, ok: !hasValue(problems), problems: problems, notes: notes };
}
export const commands = {
  init: "",
  new: "title --issue# --supersedes --relates --owner",
  status: "num state --by --note --force?",
  list: "--status --json?",
  pending: "--lanes --data",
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
    d: any,
    rel: any,
    out: any,
    t: any,
    session: any,
    rows: any,
    x: any,
    lanes: any,
    r: any,
    _: any,
    res: any;
  root = repo_root(a.repo);
  cfg = load_json(paths.join(state_dir(a.repo), "config.json"), {}) || {};
  [d, rel] = adr_dir(cfg, root);
  out = (x: any) => console.log(JSON.stringify(x, null, 2));
  function github(): any {
    let t: any;

    t = tr.tracker_cfg(cfg, root);
    return client ?? new GitHub(t.repo || detect_repo(root), root);
  }
  if (a.cmd === "init") {
    out(init(d));
  } else if (a.cmd === "new") {
    out(createRecord(d, a.title, a.issue, a.supersedes, a.relates, a.owner));
  } else if (a.cmd === "status") {
    t = tr.tracker_cfg(cfg, root);
    session = String(a.session || tr.infer_session(t, a.repo)).padStart(2, "0");
    if (session !== t.coordinator_session && !hasValue(a.force)) {
      throw new Fail(
        `only the coordinator (session ${t.coordinator_session}) decides ADRs; you are ${session}`,
      );
    }
    out(set_status(d, a.num, a.state, a.by, a.note));
  } else if (a.cmd === "list") {
    rows = valuesOf(scan(d)).filter(
      (x: any) => !hasValue(a.status) || x.status === a.status,
    );
    if (hasValue(a.json)) {
      out(rows);
    } else {
      for (x of valuesOf(rows)) {
        console.log(
          `ADR-${x.num}  ${formatNumber(x.status, `<11`)} ${x.title}`,
        );
      }
    }
  } else if (a.cmd === "pending") {
    lanes = firstValue(
      (a.lanes || "")
        .split(",")
        .filter((l: any) => hasValue(l.trim()))
        .map((l: any) => l.trim()),
      null,
    );
    [r, _] = work_queue.compute(a.repo, lanes, a.data);
    process.stdout.write(render_pending(pending(scan(d), r)));
  } else if (a.cmd === "for-ticket") {
    out(for_ticket(github(), scan(d), a.issue));
  } else if (a.cmd === "check") {
    res = check_pr(github(), scan(d), a.pr, rel, a.coordinator);
    out(res);
    if (!hasValue(res.ok)) {
      process.exitCode = 1;
    }
  }
}
if (import.meta.main) runCli(main);
