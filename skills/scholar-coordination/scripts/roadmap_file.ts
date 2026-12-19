import { hasValue, contains, valuesOf, enumerate, countOf } from "./utils.ts";
export function parse(md: any): any {
  let milestones: any,
    problems: any,
    cur: any,
    epic: any,
    keys: any,
    i: any,
    line: any,
    m: any,
    kv: any,
    k: any,
    v: any,
    titles: any,
    t: any,
    e: any;

  md = md.replace(new RegExp("<!--.*?-->", "sg"), (...match: any[]) =>
    ((m: any) => "\n".repeat(countOf(m[0], "\n")))(match),
  );
  [milestones, problems, cur, epic, keys] = [[], [], null, null, {}];
  for ([i, line] of valuesOf(enumerate(md.split("\n"), 1))) {
    if (line.startsWith("## ")) {
      cur = {
        title: line.slice(3).trim(),
        due: null,
        goal: "",
        exit: "",
        epics: [],
        line: i,
      };
      milestones.push(cur);
      epic = null;
      continue;
    }
    if (line.startsWith("### ")) {
      m = new RegExp(
        "^###\\s+([A-Za-z0-9][\\w.-]*)\\s+[—–-]\\s+(.+)$",
        "",
      ).exec(line);
      if (!hasValue(cur)) {
        problems.push({ line: i, what: "epic before any milestone" });
      } else if (!hasValue(m)) {
        problems.push({
          line: i,
          what: `epic heading must be "### key — Title": ${line.slice(0, 60)}`,
        });
      } else {
        epic = {
          key: m[1],
          title: m[2].trim(),
          lane: null,
          depends: null,
          body: [],
          line: i,
        };
        if (contains(keys, epic.key)) {
          problems.push({
            line: i,
            what: `epic key ${epic.key} also at line ${keys[epic.key]}`,
          });
        }
        keys[epic.key] = i;
        cur.epics.push(epic);
      }
      continue;
    }
    kv = new RegExp("^(Due|Goal|Exit|Lane|Depends on):\\s*(.*)$", "i").exec(
      line,
    );
    if (hasValue(kv) && (hasValue(cur) || hasValue(epic))) {
      [k, v] = [kv[1].toLowerCase(), kv[2].trim()];
      if (epic != null && contains(["lane", "depends on"], k)) {
        epic[k === "lane" ? "lane" : "depends"] =
          k === "lane" ? String(v).padStart(2, "0") : v;
      } else if (epic == null && contains(["due", "goal", "exit"], k)) {
        if (
          k === "due" &&
          hasValue(v) &&
          !new RegExp("^\\d{4}-\\d{2}-\\d{2}$", "").exec(v)
        ) {
          problems.push({ line: i, what: `Due must be YYYY-MM-DD, got ${v}` });
        }
        cur[k] = k === "due" ? v || null : v;
      } else {
        (epic != null ? epic.body : []).push(line);
      }
      continue;
    }
    if (epic != null) {
      epic.body.push(line);
    }
  }
  titles = valuesOf(milestones).map((m: any) => m.title);
  for (t of new Set<any>(
    valuesOf(titles).filter((t: any) => countOf(titles, t) > 1),
  )) {
    problems.push({ line: null, what: `milestone "${t}" appears twice` });
  }
  for (m of valuesOf(milestones)) {
    for (e of valuesOf(m.epics)) {
      e.body = e.body.join("\n").trim();
    }
  }
  return [milestones, problems];
}
