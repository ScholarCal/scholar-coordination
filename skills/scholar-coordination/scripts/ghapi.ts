import { spawnSync } from "node:child_process";
import type { Row } from "./common.ts";
export class GhError extends Error {}
function issue(i: Row) {
  const { number, id, title, state, updated_at = null } = i;
  return {
    number,
    id,
    title,
    body: i.body || "",
    state,
    labels: (i.labels ?? []).map((l: Row | string) =>
      typeof l === "string" ? l : l.name,
    ) as string[],
    milestone: i.milestone?.title ?? null,
    updated_at,
  };
}
function comment({ id, created_at, body }: Row) {
  return { id, created_at, body: body || "" };
}
const due = (s: string) => (s.length === 10 ? s + "T23:59:59Z" : s);
export class GitHub {
  repo: string;
  cwd?: string;
  constructor(repo: string, cwd?: string) {
    this.repo = repo;
    this.cwd = cwd;
  }
  api(method: string, path: string, body?: Row, paginate = false): any {
    const args = [
      "api",
      "-X",
      method,
      path,
      "-H",
      "Accept: application/vnd.github+json",
    ];
    if (paginate) args.push("--paginate", "--slurp");
    if (body) args.push("--input", "-");
    const p = spawnSync("gh", args, {
      cwd: this.cwd,
      input: JSON.stringify(body),
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
    });
    if (p.status !== 0)
      throw new GhError(
        "gh api " +
          method +
          " " +
          path +
          ": " +
          (p.stderr?.trim() || p.stdout?.trim() || p.error?.message),
      );
    if (!p.stdout.trim()) return null;
    const out = JSON.parse(p.stdout);
    return paginate ? out.flat() : out;
  }
  _r(suffix = "") {
    return "repos/" + this.repo + suffix;
  }
  get(path: string): Row {
    return this.api("GET", this._r(path));
  }
  pages(path: string): Row[] {
    return this.api("GET", this._r(path), undefined, true);
  }
  post(path: string, body: Row): Row {
    return this.api("POST", this._r(path), body);
  }
  patch(path: string, body: Row): Row {
    return this.api("PATCH", this._r(path), body);
  }
  issue(n: number) {
    return issue(this.get("/issues/" + n));
  }
  issues(state = "open", labels: string[] = []) {
    const q = new URLSearchParams({ state, per_page: "100" });
    if (labels.length) q.set("labels", labels.join(","));
    return this.pages("/issues?" + q)
      .filter((i) => !("pull_request" in i))
      .map(issue);
  }
  create_issue(
    title: string,
    body: string,
    labels: string[],
    milestone?: number | null,
  ) {
    return issue(
      this.post("/issues", {
        title,
        body,
        labels,
        milestone: milestone ?? undefined,
      }),
    );
  }
  set_state(n: number, state: string, reason?: string) {
    return issue(
      this.patch("/issues/" + n, { state, state_reason: reason || undefined }),
    );
  }
  add_labels(n: number, labels: string[]) {
    if (labels.length) this.post("/issues/" + n + "/labels", { labels });
  }
  remove_label(n: number, label: string) {
    try {
      this.api(
        "DELETE",
        this._r("/issues/" + n + "/labels/" + encodeURIComponent(label)),
      );
    } catch (e) {
      if (
        !(e instanceof GhError) ||
        !/Label does not exist|404/.test(e.message)
      )
        throw e;
    }
  }
  comments(n: number) {
    return this.pages("/issues/" + n + "/comments?per_page=100").map(comment);
  }
  comment(n: number, body: string) {
    return comment(this.post("/issues/" + n + "/comments", { body }));
  }
  add_sub_issue(parent: number, child_id: number) {
    this.post("/issues/" + parent + "/sub_issues", { sub_issue_id: child_id });
  }
  pr_body(n: number): string {
    return this.get("/pulls/" + n).body || "";
  }
  pr(n: number) {
    const {
      number,
      title,
      body,
      state,
      merged_at,
      merge_commit_sha = null,
      base,
      head,
    } = this.get("/pulls/" + n);
    return {
      number,
      title,
      body: body || "",
      state,
      merged: !!merged_at,
      merge_commit_sha,
      base: base.ref,
      head: head.ref,
    };
  }
  pr_files(n: number) {
    return this.pages("/pulls/" + n + "/files?per_page=100").map((f) => ({
      filename: f.filename,
      patch: f.patch || "",
    }));
  }
  open_pr(head: string, base: string) {
    return (
      this.get(
        "/pulls?state=open&head=" +
          this.repo.split("/")[0] +
          ":" +
          head +
          "&base=" +
          base,
      )[0]?.number ?? null
    );
  }
  create_pr(title: string, body: string, head: string, base: string) {
    return this.post("/pulls", { title, body, head, base }).number;
  }
  update_pr(n: number, title: string, body: string) {
    this.patch("/pulls/" + n, { title, body });
  }
  compare(base: string, head: string) {
    const c = this.get("/compare/" + base + "..." + head);
    return {
      ahead_by: c.ahead_by,
      commits: c.commits.map((x: Row) => x.commit.message.split("\n")[0]),
      url: c.html_url ?? null,
    };
  }
  commit_parents(sha: string) {
    return this.get("/commits/" + sha).parents.length;
  }
  tags() {
    return this.pages("/tags?per_page=100").map((t) => t.name);
  }
  tag_sha(tag: string) {
    let obj = this.get(
      "/git/ref/tags/" + encodeURIComponent(tag).replaceAll("%2F", "/"),
    ).object;
    if (obj.type === "tag") obj = this.get("/git/tags/" + obj.sha).object;
    return obj.sha;
  }
  create_release(
    tag: string,
    sha: string,
    title: string,
    notes: string,
    prerelease: boolean,
    latest: boolean,
  ) {
    return this.post("/releases", {
      tag_name: tag,
      target_commitish: sha,
      name: title,
      body: notes,
      prerelease,
      make_latest: String(latest),
    }).html_url;
  }
  labels() {
    return new Set(this.pages("/labels?per_page=100").map((l) => l.name));
  }
  create_label(name: string, color: string, description = "") {
    this.post("/labels", { name, color, description });
  }
  milestones() {
    return Object.fromEntries(
      this.pages("/milestones?state=all&per_page=100").map((m) => [
        m.title,
        m.number,
      ]),
    );
  }
  milestones_full() {
    return this.pages("/milestones?state=all&per_page=100").map(
      ({ number, title, state, description, due_on }) => ({
        number,
        title,
        state,
        description: description || "",
        due_on: due_on?.slice(0, 10) || null,
      }),
    );
  }
  update_milestone(number: number, fields: Row) {
    this.patch(
      "/milestones/" + number,
      fields.due_on ? { ...fields, due_on: due(fields.due_on) } : fields,
    );
  }
  set_issue_milestone(n: number, milestone: number | null) {
    this.patch("/issues/" + n, { milestone });
  }
  create_milestone(title: string, due_on?: string, description = "") {
    return this.post("/milestones", {
      title,
      description,
      due_on: due_on ? due(due_on) : undefined,
    }).number;
  }
}
export function detect_repo(cwd: string) {
  const p = spawnSync(
    "gh",
    ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"],
    { cwd, encoding: "utf8" },
  );
  if (p.status !== 0)
    throw new GhError(
      "could not detect the GitHub repo; set tracker.repo in config.json",
    );
  return p.stdout.trim();
}

// Production and the in-memory test client share the same public operations.
export type GitHubClient = Omit<
  GitHub,
  "repo" | "cwd" | "api" | "_r" | "get" | "pages" | "post" | "patch"
>;
