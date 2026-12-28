import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve as absolute } from "node:path";
import { spawnSync } from "node:child_process";

export type Row = Record<string, any>;
export const TIERS = [
  "claude-haiku-5-5",
  "claude-sonnet-5-5",
  "claude-opus-5-5",
];
export function repo_root(path = process.env.LANE_REPO || process.cwd()) {
  const git = spawnSync(
    "git",
    ["-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir"],
    { encoding: "utf8" },
  );
  const out = git.stdout?.trim();
  return !git.status && out?.endsWith("/.git")
    ? out.slice(0, -5)
    : absolute(path);
}
export const project_dir = (path?: string) =>
  join(
    homedir(),
    ".claude/projects",
    repo_root(path).replace(/[^a-z0-9]/giu, "-"),
  );
export const state_dir = (path?: string) => join(project_dir(path), "metrics");
export function load_json(path: string, fallback: any = null): any {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw e;
  }
}
export function* jsonLines(path: string) {
  for (const line of readFileSync(path, "utf8").split("\n")) {
    let row: Row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    yield row;
  }
}
export function load_ledger(sd: string): Row[] {
  try {
    return [...jsonLines(join(sd, "ledger.jsonl"))];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}
export function today() {
  return new Date().toLocaleDateString("sv-SE");
}
export function shift(model: string, step: number) {
  const i = TIERS.indexOf(model);
  return i < 0 ? model : TIERS[Math.max(0, Math.min(2, i + step))];
}
export function resolve(r: Row, key: string): string {
  if (r.lanes) return route_ticket(r, key).lane;
  if (Object.hasOwn(r.overrides ?? {}, key)) return r.overrides[key];
  const [size, , stack = ""] = key.split(":");
  const model = r.size_default[size] ?? TIERS[1],
    floor = r.stack_floor?.[stack];
  return TIERS.includes(model) && TIERS.indexOf(floor) > TIERS.indexOf(model)
    ? floor
    : model;
}
export function describe(r: Row, label: string) {
  if (!r.lanes) return { lane: "claude", provider: "claude", model: label };
  const { provider, model } = r.lanes[label];
  return { lane: label, provider, model };
}
export const attempts = (labels: string[]) =>
  Math.max(
    0,
    ...labels
      .filter((l) => /^attempt:\d+$/.test(l))
      .map((l) => Number(l.slice(8))),
  );
export const provider_lanes = (r: Row, p: string) =>
  Object.keys(r.lanes).filter((k) => r.lanes[k].provider === p);
export function retry_lane(
  r: Row,
  label: string,
  attempt: number,
  previous?: string,
) {
  const p = r.lanes[label].provider;
  if (!attempt || p === "claude") return label;
  const failures = attempt - Number(p === "gemini" || p === "grok");
  const choices = provider_lanes(r, failures >= 2 ? "claude" : "codex");
  const exclude =
    failures === 1
      ? previous || (p === "codex" ? label : choices[0])
      : undefined;
  const choice = choices.find((k) => k !== exclude);
  if (!choice) throw Error("no eligible retry lane");
  return choice;
}
export function route_ticket(
  r: Row,
  key: string,
  explore = false,
  attempt = 0,
  previous?: string,
) {
  if (!r.lanes) {
    const routed = resolve(r, key),
      model = explore ? shift(routed, -1) : routed;
    return { ...describe(r, model), routed, explore: model !== routed };
  }
  const [size, kind = "", stack = ""] = key.split(":");
  let label =
    r.overrides?.[key] ||
    r.kind?.[kind] ||
    r.size_default[size] ||
    r.size_default.M;
  const floor = r.stack_floor?.[stack],
    min = floor?.lane ?? floor;
  const rank = (key: string) => {
    const provider = r.lanes[key].provider;
    return ["gemini", "codex", "claude"].indexOf(
      provider === "grok" ? "gemini" : provider,
    );
  };
  if (min && rank(label) < rank(min)) label = min;
  return {
    ...describe(r, retry_lane(r, label, attempt, previous)),
    review: floor?.review ?? null,
    routed: label,
    explore: false,
  };
}

// Keep the established single-line JSON spacing without changing quoted data.
export function jsonLine(value: unknown) {
  return JSON.stringify(value)
    .replace(/"(?:[^"\\]|\\.)*"|[:,]/g, (token) =>
      token.length === 1 ? token + " " : token,
    )
    .replace(
      /[\u007f-\uffff]/g,
      (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"),
    );
}

export function validateRouting(lanes: Record<string, Row>) {
  for (const [name, lane] of Object.entries(lanes)) {
    if (lane.transport !== "ssh") continue;
    if (lane.provider === "grok") {
      if (
        !Array.isArray(lane.command) ||
        lane.command.length !== 2 ||
        typeof lane.command[0] !== "string" ||
        !lane.command[0] ||
        lane.command[1] !== "--prompt-file"
      )
        throw Error(name + ": expected [grok, --prompt-file]");
      if (
        !["default", "acceptEdits", "auto", "bypassPermissions"].includes(
          lane.permission_mode ?? "default",
        )
      )
        throw Error(name + ": invalid Grok permission_mode");
      continue;
    }
    const flags = ["-p", "--prompt", "exec"],
      cmd = lane.command;
    if (
      !Array.isArray(cmd) ||
      cmd.length < 2 ||
      !cmd.every((x) => typeof x === "string" && x.length) ||
      !flags.includes(cmd.at(-1)) ||
      cmd.slice(1, -1).some((x) => flags.includes(x))
    )
      throw Error(
        name +
          ": put all options before the final -p, --prompt or exec in routing.json",
      );
  }
}
