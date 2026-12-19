import {
  isRecord,
  hasValue,
  contains,
  valuesOf,
  sizeOf,
  lookup,
  entries,
  compare,
  extreme,
} from "../skills/scholar-coordination/scripts/utils.ts";
import { type Row } from "../skills/scholar-coordination/scripts/common.ts";

let _clock = 1;
export function _ts(): any {
  return `2026-11-26T10:${String(_clock++).padStart(5, "0")}Z`;
}
export class FakeGitHub {
  [key: string]: any;
  constructor() {
    [this._issues, this._comments, this._labels, this._milestones, this.subs] =
      [{}, {}, new Set<any>(), {}, []];
    this.prs = {};
    [this._tags, this.releases, this.parents, this.ahead_by] = [{}, [], {}, 0];
    this.ms_meta = {};
    this.now = null;
    this._ids = 1000;
    this.on_comment = null;
  }
  seed(
    number: any,
    title: any,
    labels: any = [],
    state: any = "open",
    body: any = "",
    milestone: any = null,
    updated_at: any = null,
  ): any {
    this._issues[number] = {
      number: number,
      id: this._ids++,
      title: title,
      body: body,
      state: state,
      labels: [...valuesOf(labels)],
      milestone: milestone,
      updated_at: updated_at || "2026-11-26T09:00:00Z",
    };
    for (const label of labels) this._labels.add(label);
    return this._issues[number];
  }
  issue(n: any): any {
    let i: any;
    i = this._issues[n];
    return { ...i, labels: [...valuesOf(i.labels)] };
  }
  issues(state: any = "open", labels: any = []): any {
    return valuesOf(
      [...entries(this._issues).map(([k, v]) => [Number(k), v])].sort(compare),
    )
      .filter(
        ([n, i]: any) =>
          (state === "all" || i.state === state) &&
          valuesOf(labels)
            .map((l: any) => contains(i.labels, l))
            .every(hasValue),
      )
      .map(([n, i]: any) => this.issue(n));
  }
  create_issue(title: any, body: any, labels: any, milestone: any = null): any {
    let n: any, ms: any;
    n = extreme(Object.keys(this._issues).map(Number), 1, 0) + 1;
    ms =
      entries(this._milestones)
        .filter(([t, num]: any) => num === milestone)
        .map(([t, num]: any) => t)[0] ?? null;
    return this.issue(this.seed(n, title, labels, undefined, body, ms).number);
  }
  set_state(n: any, state: any, reason: any = null): any {
    this._issues[n].state = state;
    this._issues[n].state_reason = reason;
    return this.issue(n);
  }
  _touch(n: any): any {
    if (hasValue(this.now)) {
      this._issues[n].updated_at = this.now;
    }
  }
  add_labels(n: any, labels: any): any {
    let l: any;
    this._touch(n);
    for (l of valuesOf(labels)) {
      if (!contains(this._issues[n].labels, l)) {
        this._issues[n].labels.push(l);
      }
      this._labels.add(l);
    }
  }
  remove_label(n: any, label: any): any {
    this._touch(n);
    if (contains(this._issues[n].labels, label)) {
      this._issues[n].labels.splice(this._issues[n].labels.indexOf(label), 1);
    }
  }
  comments(n: any): any {
    return [...lookup(this._comments, n, [])];
  }
  comment(n: any, body: any): any {
    let c: any, hook: any;
    this._touch(n);
    c = { id: this._ids++, created_at: _ts(), body: body };
    (this._comments[n] ??= []).push(c);
    if (hasValue(this.on_comment)) {
      [hook, this.on_comment] = [this.on_comment, null];
      hook(n, c);
    }
    return c;
  }
  add_sub_issue(parent: any, child_id: any): any {
    this.subs.push([parent, child_id]);
  }
  pr_body(n: any): any {
    return isRecord(this.prs[n]) ? this.prs[n].body : this.prs[n];
  }
  pr(n: any): any {
    return { ...this.prs[n] };
  }
  pr_files(n: any): any {
    return [...lookup(this.prs[n], "files", [])];
  }
  open_pr(head: any, base: any): any {
    return (
      entries(this.prs)
        .map(([k, v]) => [Number(k), v])
        .filter(
          ([n, p]: any) =>
            isRecord(p) &&
            p.state === "open" &&
            p.head === head &&
            p.base === base,
        )
        .map(([n, p]: any) => n)[0] ?? null
    );
  }
  create_pr(title: any, body: any, head: any, base: any): any {
    let n: any;
    n =
      extreme(
        [
          ...Object.keys(this.prs).map(Number),
          ...Object.keys(this._issues).map(Number),
          0,
        ],
        1,
        null,
      ) + 1;
    this.prs[n] = {
      number: n,
      title: title,
      body: body,
      state: "open",
      merged: false,
      merge_commit_sha: null,
      base: base,
      head: head,
    };
    return n;
  }
  update_pr(n: any, title: any, body: any): any {
    Object.assign(this.prs[n], { title: title, body: body });
  }
  merge_pr(n: any, sha: any, parents: any = 2): any {
    Object.assign(this.prs[n], {
      state: "closed",
      merged: true,
      merge_commit_sha: sha,
    });
    this.parents[sha] = parents;
  }
  compare(base: any, head: any): any {
    return {
      ahead_by: this.ahead_by,
      commits: Array(this.ahead_by).fill(["feat: x"][0]),
      url: null,
    };
  }
  commit_parents(sha: any): any {
    return lookup(this.parents, sha, 2);
  }
  tags(): any {
    return [...valuesOf(this._tags)];
  }
  tag_sha(tag: any): any {
    return this._tags[tag];
  }
  create_release(
    tag: any,
    sha: any,
    title: any,
    notes: any,
    prerelease: any,
    latest: any,
  ): any {
    this._tags[tag] = sha;
    this.releases.push({
      tag: tag,
      sha: sha,
      title: title,
      notes: notes,
      prerelease: prerelease,
      latest: latest,
    });
    return `https://example.test/releases/${tag}`;
  }
  labels(): any {
    return new Set<any>(valuesOf(this._labels));
  }
  create_label(name: any, color: any, description: any = ""): any {
    this._labels.add(name);
  }
  milestones(): any {
    return { ...this._milestones };
  }
  create_milestone(title: any, due_on: any = null, description: any = ""): any {
    this._milestones[title] = sizeOf(this._milestones) + 1;
    this.ms_meta[title] = {
      state: "open",
      description: description,
      due_on: (due_on || "").slice(0, 10) || null,
    };
    return this._milestones[title];
  }
  milestones_full(): any {
    return entries(this._milestones).map(([t, n]: any) => ({
      number: n,
      title: t,
      ...lookup(this.ms_meta, t, {
        state: "open",
        description: "",
        due_on: null,
      }),
    }));
  }
  update_milestone(number: any, fields: Row = {}): any {
    let t: any, meta: any;
    t =
      entries(this._milestones)
        .filter(([t, n]: any) => n === number)
        .map(([t, n]: any) => t)[0] ?? null;
    meta = this.ms_meta[t] ??= { state: "open", description: "", due_on: null };
    Object.assign(
      meta,
      Object.fromEntries(
        entries(fields).map(([k, v]: any) => [
          k,
          k === "due_on" && hasValue(v) ? v.slice(0, 10) : v,
        ]),
      ),
    );
  }
  set_issue_milestone(n: any, number: any): any {
    this._issues[n].milestone =
      entries(this._milestones)
        .filter(([t, num]: any) => num === number)
        .map(([t, num]: any) => t)[0] ?? null;
  }
}
