#!/usr/bin/env node
import * as fs from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { load_json, state_dir, type Row } from "./common.ts";
import { sample, percent, type Windows } from "./usage.ts";
import { parseCommand } from "./args.ts";
import { workerTokens } from "./token_logs.ts";
import { jsonLine, load_ledger, validateRouting } from "./common.ts";
import { quote, fileHandle } from "./utils.ts";

const ACTIVE = ["queued_cont", "queued", "running"];
const LIMIT =
  /usage limit|rate[ _-]limit|model_not_found|not supported when using Codex/i;
export const RESUME =
  "Continue the same task in the same worktree. Check git status first. Finish the remaining steps and report results. If interrupted, commit safe progress and end with CONTINUE NEEDED: <what remains>.";
export function save(path: string, data: unknown) {
  const tmp = path.replace(/\.json$/, ".tmp");
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, path);
}
// Publish an already populated owner file atomically. Empty lock files may
// remain in state directories initialized by earlier releases.
async function locked<T>(
  root: string,
  name: string,
  action: () => Promise<T>,
): Promise<T> {
  const path = join(root, name),
    owner = process.pid + "-" + randomUUID(),
    tmp = path + "." + owner;
  fs.writeFileSync(tmp, owner, { flag: "wx" });
  try {
    try {
      fs.linkSync(tmp, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const old = fs.readFileSync(path, "utf8");
      if (old) {
        const pid = Number(old.split("-")[0]);
        if (!Number.isSafeInteger(pid) || pid <= 0)
          throw Error("invalid lock owner");
        try {
          process.kill(pid, 0);
          throw Error(name + " is already held");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
        }
      }
      // Serialize stale owner removal so competing restarts cannot unlink a new lock.
      const reclaim = path + ".reclaim";
      fs.mkdirSync(reclaim);
      try {
        if (fs.readFileSync(path, "utf8") !== old)
          throw Error(name + " has changed");
        fs.unlinkSync(path);
        fs.linkSync(tmp, path);
      } finally {
        fs.rmdirSync(reclaim);
      }
    }
    try {
      return await action();
    } finally {
      if (fs.readFileSync(path, "utf8") === owner) fs.unlinkSync(path);
    }
  } finally {
    fs.unlinkSync(tmp);
  }
}
type Post = (
  url: string,
  body: Row,
  key?: string,
  headers?: Record<string, string>,
  method?: string,
) => Promise<[Record<string, string>, string]>;
const post: Post = async (url, body, key, headers, method = "POST") => {
  const h: Record<string, string> = {
    "Content-Type": "application/json",
    ...headers,
  };
  if (key) {
    if (!process.env[key]) throw Error("missing key");
    h.Authorization = "Bearer " + process.env[key];
  }
  const res = await fetch(url, {
    method,
    headers: h,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw Error("HTTP " + res.status);
  return [Object.fromEntries(res.headers.entries()), await res.text()];
};
type Receipt = [string, string | null];
interface Transport {
  send(lane: Row, job: Row, prompt: string): Receipt | Promise<Receipt>;
  poll(job: Row): Row | Promise<Row>;
}
export class ScholarCal implements Transport {
  cfg: Row;
  post: Post;
  sid?: string;
  ready = false;
  constructor(config: Row, request = post) {
    this.cfg = config;
    this.post = request;
  }
  async rpc(method: string, params?: Row, notify = false) {
    const body: Row = { jsonrpc: "2.0", method, params };
    if (!notify) body.id = randomUUID();
    const headers: Record<string, string> = {
      Accept: "application/json, text/event-stream",
    };
    if (this.sid) headers["Mcp-Session-Id"] = this.sid;
    const [meta, raw] = await this.post(
      this.cfg.mcp_url,
      body,
      this.cfg.mcp_key_env,
      headers,
    ).catch((e: unknown) => {
      // MCP returns 404 for an expired session. A missing endpoint at
      // initialization is a configuration error.
      if (this.sid && e instanceof Error && e.message === "HTTP 404")
        throw Error("MCP session lost");
      throw e;
    });
    this.sid = meta["mcp-session-id"] ?? meta["Mcp-Session-Id"] ?? this.sid;
    if (notify) return;
    if (/^(event:|data:|:)/.test(raw.trimStart())) {
      for (const line of raw.split(/\r?\n/))
        if (line.startsWith("data:") && line.slice(5).trim()) {
          const message = JSON.parse(line.slice(5));
          if (message?.id === body.id && message.error)
            throw rpcError(message.error);
          if (message?.id === body.id && message.result) return message.result;
        }
      throw Error("missing MCP response");
    }
    const msg = JSON.parse(raw);
    if (msg?.error) throw rpcError(msg.error);
    if (!msg?.result) throw Error("missing MCP response");
    return msg.result;
  }
  // Serialize initialization, tool calls and session resets. A failed call
  // rejects its own result but must not poison the next call.
  private tail = Promise.resolve();
  call(name: string, args: Row): Promise<Row> {
    const next = this.tail.then(() => this.invoke(name, args));
    this.tail = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  private async invoke(name: string, args: Row): Promise<Row> {
    try {
      if (!this.ready) {
        await this.rpc("initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "scholar-coordination", version: "1" },
        });
        await this.rpc("notifications/initialized", undefined, true);
        this.ready = true;
      }
      const result = await this.rpc("tools/call", { name, arguments: args });
      return deviceResult(result);
    } catch (e) {
      this.ready = false;
      this.sid = undefined;
      throw e;
    }
  }
  async send(lane: Row, job: Row, prompt: string): Promise<Receipt> {
    if (!lane.device_id || !lane.runtime)
      throw Error("configure device and runtime");
    if ([...prompt].length > 8000)
      throw Error("device prompt exceeds 8000 characters");
    const msg = await this.call("send_device_message", {
      to: lane.device_id,
      runtime: lane.runtime,
      message: prompt,
      message_id: job.dispatch_id,
      ...(job.thread ? { thread_id: job.thread } : {}),
    });
    if (!msg.id || !msg.thread_id) throw Error("missing device receipt");
    return [msg.id, msg.thread_id];
  }
  poll(job: Row) {
    return this.call("get_device_message", { id: job.mid });
  }
  // One calendar event per job: created on the first dispatch, then updated
  // on every resume and once more when the job ends.
  async event(job: Row) {
    const start = Math.floor(Date.now() / 60000) * 60000;
    const stamp = (ms: number) =>
      new Date(ms).toISOString().replace(".000Z", "Z");
    const end = stamp(start + this.cfg.minutes * 60000);
    const title = eventTitle(job);
    if (job.calendar_event_id) {
      await this.post(
        this.cfg.events_url + "/" + job.calendar_event_id,
        { title, end_time: end },
        this.cfg.api_key_env,
        undefined,
        "PATCH",
      );
      return;
    }
    const [, raw] = await this.post(
      this.cfg.events_url,
      {
        title,
        calendar_id: this.cfg.calendar_id,
        timezone: this.cfg.timezone,
        start_time: stamp(start),
        end_time: end,
        // Fixed on the first dispatch so a retried create returns the same event.
        idempotency_key: (job.calendar_event_key ??= job.dispatch_id ?? randomUUID()),
      },
      this.cfg.api_key_env,
    );
    const id = eventId(raw);
    if (id) job.calendar_event_id = id;
  }
  async eventDone(job: Row) {
    if (!job.calendar_event_id) return;
    const prs = pullLinks(job);
    await this.post(
      this.cfg.events_url + "/" + job.calendar_event_id,
      {
        title: eventTitle(job, job.status),
        description: [
          "Status: " + job.status,
          ...(job.error ? ["Error: " + String(job.error).slice(0, 300)] : []),
          ...prs,
        ].join("\n"),
      },
      this.cfg.api_key_env,
      undefined,
      "PATCH",
    );
  }
}
function eventTitle(job: Row, status?: string) {
  const resumed = job.conts ? " (resumed " + job.conts + ")" : "";
  const prefix = status ? "[" + status + "] " : "";
  return [...(prefix + job.lane + ": " + job.title + resumed)]
    .slice(0, 120)
    .join("");
}
function eventId(raw: string): string | undefined {
  try {
    const body = JSON.parse(raw);
    const id = body?.data?.id ?? body?.event?.id ?? body?.id;
    return typeof id === "string" && id ? id : undefined;
  } catch {
    return undefined;
  }
}
function pullLinks(job: Row): string[] {
  const links = new Set<string>();
  for (const { reply } of job.replies ?? [])
    for (const m of String(reply).matchAll(
      /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g,
    ))
      links.add(m[0]);
  return [...links];
}
function argv(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    !value.every((a) => typeof a === "string")
  )
    throw Error("expected a command argument list");
  return value;
}
function launch(root: string, mid: string, host: string, command: string) {
  const fd = fs.openSync(join(root, mid + ".log"), "w");
  try {
    const child = spawn(
      process.execPath,
      [import.meta.filename, "_ssh", root, mid, host, command],
      { stdio: ["ignore", fd, fd], detached: true },
    );
    child.unref();
  } finally {
    fs.closeSync(fd);
  }
}
export class SSH implements Transport {
  root: string;
  launch: typeof launch;
  constructor(root: string, start = launch) {
    this.root = root;
    this.launch = start;
  }
  send(lane: Row, job: Row, prompt: string): Receipt {
    if (job.status === "queued_cont")
      prompt +=
        "\nOriginal brief:\n" +
        job.prompt +
        "\nPrevious result:\n" +
        job.replies.at(-1).reply;
    if (!lane.host) throw Error("configure SSH host");
    let command = [...argv(lane.command), prompt].map(quote).join(" ");
    if (lane.cwd) command = "cd " + quote(lane.cwd) + " && " + command;
    this.launch(this.root, job.dispatch_id, lane.host, command);
    return [job.dispatch_id, null];
  }
  poll(job: Row) {
    const receipt = load_json(join(this.root, job.mid + ".json"));
    if (!receipt) return { status: "running" };
    return {
      ...receipt,
      reply: fs.readFileSync(join(this.root, job.mid + ".log"), "utf8"),
    };
  }
}
function ssh(host: string, command: string, fd: number) {
  const p = spawnSync(
    "ssh",
    ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "--", host, command],
    { stdio: ["ignore", "inherit", fd] },
  );
  if (p.error) throw p.error;
  return p.status ?? 255;
}
export function supervise(
  root: string,
  mid: string,
  host: string,
  command: string,
  run = ssh,
) {
  const path = join(root, mid + ".stderr");
  const start = Date.now();
  let code = 255;
  try {
    const fd = fs.openSync(path, "w");
    try {
      code = run(host, command, fd);
    } finally {
      fs.closeSync(fd);
    }
    if (code) fs.writeSync(1, fs.readFileSync(path, "utf8") + "\n");
  } catch (e) {
    fs.writeSync(1, String(e) + "\n");
  }
  save(join(root, mid + ".json"), {
    status: code ? "failed" : "answered",
    code,
    elapsed_s: (Date.now() - start) / 1000,
  });
}
export interface State {
  jobs: Row[];
  broken?: Record<string, Row>;
  limits?: Record<string, Row>;
}
export function enqueue(state: State, rows: Row[], lanes: Row) {
  if (!Array.isArray(rows)) throw Error("expected a jobs array");
  const identity = (j: Row) => JSON.stringify([j.repo, j.key]);
  const seen = new Set(
    state.jobs
      .filter((j) => ACTIVE.includes(j.status) || j.status === "dispatching")
      .map(identity),
  );
  const fields = ["key", "repo", "branch", "title", "prompt"];
  for (const row of rows) {
    if (!row || !fields.every((k) => typeof row[k] === "string" && row[k]))
      throw Error("invalid job");
    const lane = "lane" in row ? row.lane : "auto";
    const known = (name: unknown) =>
      typeof name === "string" && Object.hasOwn(lanes, name);
    if (lane !== "auto" && !known(lane)) throw Error("unknown queue lane");
    for (const key of ["after", "provider"])
      if (key in row && (typeof row[key] !== "string" || !row[key]))
        throw Error("invalid job " + key);
    if (
      "lanes" in row &&
      (!Array.isArray(row.lanes) || !row.lanes.every(known))
    )
      throw Error("invalid job lanes");
    if (
      lane !== "auto" &&
      row.provider &&
      row.provider !== lanes[lane].provider
    )
      throw Error("job provider differs from lane");
    if (!seen.has(identity(row))) {
      state.jobs.push({
        ...Object.fromEntries(fields.map((k) => [k, row[k]])),
        lane,
        ...Object.fromEntries(
          ["lanes", "provider", "after"]
            .filter((k) => k in row)
            .map((k) => [k, row[k]]),
        ),
        status: "queued",
        conts: 0,
      });
      seen.add(identity(row));
    }
  }
}
function counts(state: State, label: string) {
  const jobs = state.jobs.filter((j) => j.lane === label);
  const in_flight = jobs.filter((j) =>
    ["running", "dispatching"].includes(j.status),
  ).length;
  const waiting = jobs.filter((j) =>
    ["queued", "queued_cont"].includes(j.status),
  ).length;
  return { in_flight, waiting, load: in_flight + waiting };
}

function waitReason(state: State, lanes: Row, job: Row) {
  if (job.lane !== "auto" && lanes[job.lane]?.disabled) return "lane disabled";
  if (
    job.after &&
    state.jobs.findLast((j) => j.repo === job.repo && j.key === job.after)
      ?.status !== "done"
  )
    return "waiting for " + job.after;
}

function deviceResult(result: Row): Row {
  let data = result.structuredContent;
  if (data == null && Array.isArray(result.content)) {
    const text = result.content.map((c: Row) => c?.text || "").join("");
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        throw Error(
          result.isError ? "device tool error" : "invalid MCP content",
        );
      }
    }
  }
  // Some proxies return the failure directly without an MCP content envelope.
  const payload = data ?? result;
  if (
    Number.isInteger(payload.status) &&
    payload.status >= 400 &&
    payload.status < 600
  )
    throw Error("HTTP " + payload.status);
  if (result.isError || payload.ok === false || payload.error) {
    if (payload.error === "fetch failed") throw TypeError("fetch failed");
    throw Error("device tool error");
  }
  if (data == null) throw Error("missing MCP content");
  if (typeof data !== "object" || Array.isArray(data))
    throw Error("invalid MCP content");
  return data.message ?? data;
}

function rpcError(error: Row) {
  if (
    /session.*(lost|expired|invalid|not found)|invalid session/i.test(
      error.message,
    )
  )
    return Error("MCP session lost");
  return Error("MCP request failed");
}

const networkCode =
  /^(ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|UND_ERR_(SOCKET|CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT))$/;
function networkCause(e: Error) {
  const cause = e.cause as Row | undefined;
  for (const code of [
    e.cause,
    cause?.code,
    cause?.message,
    (e as NodeJS.ErrnoException).code,
  ])
    if (typeof code === "string" && networkCode.test(code)) return code;
}

function transient(e: unknown) {
  return (
    e instanceof Error &&
    (e.name === "TimeoutError" ||
      networkCause(e) !== undefined ||
      /^(fetch failed|terminated|MCP session lost|HTTP (408|429|5[0-9]{2}))$/.test(
        e.message,
      ))
  );
}

// Only expose known diagnostics. Raw server bodies and subprocess errors can
// include prompts, authorization headers or entire command lines.
function logError(job: Row, action: string, e: unknown, retry = 0) {
  const err = e instanceof Error ? e : Error();
  const safe =
    /^(HTTP [0-9]{3}|fetch failed|terminated|MCP session lost|MCP request failed|missing MCP (response|content)|invalid MCP content|device tool error|missing device receipt|missing key|configure device and runtime|device prompt exceeds 8000 characters|invalid reply)$/;
  const cause = networkCause(err);
  job.error =
    action +
    ": " +
    (retry ? "retry " + retry + " " : "") +
    (err instanceof TypeError
      ? "TypeError"
      : err.name === "TimeoutError"
      ? "TimeoutError"
      : "Error");
  if (safe.test(err.message)) job.error += ": " + err.message;
  else if (err instanceof SyntaxError) job.error += ": invalid JSON response";
  else if (err.message.startsWith("Failed to parse URL"))
    job.error += ": invalid URL";
  if (cause) job.error += " (cause " + cause + ")";
  console.error(job.key, job.error);
}
const now = () => Date.now() / 1000;
function validateWorkers(lanes: Record<string, Row>) {
  validateRouting(lanes);
  for (const [name, lane] of Object.entries(lanes)) {
    if (
      !lane.provider ||
      !Number.isInteger(lane.max_in_flight) ||
      lane.max_in_flight < 1
    )
      throw Error(name + ": invalid provider or max_in_flight");
    if (
      typeof lane.usage_cap !== "number" ||
      !(lane.usage_cap >= 0 && lane.usage_cap <= 100)
    )
      throw Error(name + ": invalid usage_cap");
    if (lane.transport === "ssh") {
      if (!lane.host) console.warn(name + ": skipping unconfigured SSH host");
    } else if (
      lane.transport !== "scholarcal" ||
      !lane.runtime ||
      !lane.device_id
    )
      throw Error(name + ": configure transport, runtime and device");
  }
}
export class Runner {
  root: string;
  path: string;
  config: Row;
  lanes: Record<string, Row>;
  coordinator = "claude";
  max_continues: number;
  transports: Record<string, Transport>;
  calendar?: (job: Row) => Promise<void> | void;
  calendarDone?: (job: Row) => Promise<void> | void;
  sample = sample;
  sleep = async (seconds: number) => {
    await sleep(seconds * 1000);
  };
  hook = (args: string[]) => {
    execFileSync(args[0], args.slice(1), { timeout: 300000, stdio: "inherit" });
  };
  constructor(root: string, config: Row, lanes: Record<string, Row>) {
    this.root = root;
    this.path = join(root, "queue_state.json");
    this.config = config;
    this.lanes = lanes;
    const options = config.runner;
    this.max_continues = options.max_continues;
    if (!Number.isInteger(this.max_continues) || this.max_continues < 0)
      throw Error("invalid max_continues");
    const scholar = new ScholarCal(options.scholarcal ?? {});
    this.transports = { scholarcal: scholar, ssh: new SSH(root) };
    if (options.calendar === "scholarcal") {
      this.calendar = (job) => scholar.event(job);
      this.calendarDone = (job) => scholar.eventDone(job);
    }
    else if (options.calendar != null && options.calendar !== "none")
      throw Error("invalid calendar");
  }
  routingTime() {
    return (
      fs.statSync(join(this.root, "routing.json"), { throwIfNoEntry: false })
        ?.mtimeMs ?? 0
    );
  }
  finish(state: State, job: Row) {
    job.finished = now();
    this.record(job, false);
    save(this.path, state);
    if (this.calendarDone)
      void Promise.resolve()
        .then(() => this.calendarDone?.(job))
        .catch((e) => {
          logError(job, "calendar", e);
          save(this.path, state);
        });
  }
  recordedIds() {
    return new Set(
      load_ledger(this.root)
        .filter((r) => r.kind === "session")
        .map((r) => r.dispatch_id),
    );
  }
  record(job: Row, backfill: boolean, ids = this.recordedIds()) {
    const lane = this.lanes[job.lane] ?? {};
    const id =
      job.dispatch_id ??
      JSON.stringify([
        job.repo,
        job.key,
        job.branch,
        job.started,
        job.finished,
        job.mid,
      ]);
    if (ids.has(id)) return;
    ids.add(id);
    const provider = job.provider ?? lane.provider ?? null;
    let after = null;
    if (!backfill)
      try {
        after = percent(this.sample(this.config, job.lane, provider, NaN));
      } catch {
        /* A missing sample cannot measure a quota delta. */
      }
    const prs = new Set<number>();
    for (const { reply } of job.replies ?? [])
      for (const m of String(reply).matchAll(
        /https?:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/(\d+)\b/g,
      ))
        prs.add(Number(m[1]));
    const {
      key,
      repo,
      branch,
      title,
      started = null,
      finished = null,
      status,
      conts = 0,
    } = job;
    const row = {
      kind: "session",
      dispatch_id: id,
      key,
      repo,
      branch,
      title,
      lane: job.lane,
      provider,
      model: job.model ?? lane.model ?? null,
      transport: job.transport ?? lane.transport ?? null,
      status,
      conts,
      started,
      finished,
      date:
        finished == null
          ? null
          : new Date(finished * 1000).toLocaleDateString("sv-SE"),
      duration_s:
        started == null || finished == null ? null : finished - started,
      quota_before: backfill ? null : (job.quota_before ?? null),
      quota_after: after,
      prs: [...prs],
      first_pass: status === "done" && conts === 0,
      tokens: workerTokens(lane.token_logs, job),
    };
    fileHandle(join(this.root, "ledger.jsonl"), "a").write(
      jsonLine(row) + "\n",
    );
  }
  async tick(state: State) {
    for (const job of state.jobs) {
      if (job.status === "dispatching") {
        Object.assign(job, {
          status: "blocked",
          error: "verify interrupted dispatch",
        });
        this.finish(state, job);
      }
      if (job.status !== "running") continue;
      let status: string, reply: string, msg: Row;
      try {
        msg = await this.transports[job.transport].poll(job);
        status = msg.status;
        if (!["answered", "expired", "failed"].includes(status)) continue;
        reply = msg.reply || "";
        if (typeof reply !== "string") throw TypeError("invalid reply");
      } catch (e) {
        logError(job, "poll", e);
        continue;
      }
      if (job.error?.startsWith("poll:")) delete job.error;
      (job.replies ??= []).push({ status, reply, at: now() });
      if (LIMIT.test(reply)) job.status = "blocked";
      else if (
        job.transport === "ssh" &&
        msg.code &&
        (msg.elapsed_s ?? now() - (job.attempt_started ?? job.started)) < 60
      ) {
        job.status = "blocked";
        job.error = "ssh exit " + msg.code + ": " + reply.trim().slice(-1000);
        (state.broken ??= {})[job.lane] = {
          error: job.error,
          mtime: job.routing_mtime ?? this.routingTime(),
        };
      } else if (reply.includes("CONTINUE NEEDED") || status !== "answered")
        job.status = job.conts < this.max_continues ? "queued_cont" : "failed";
      else job.status = "done";
      if (job.status !== "queued_cont") this.finish(state, job);
      else save(this.path, state);
      const hook = this.lanes[job.lane]?.post_push;
      if (
        hook?.length &&
        job.status === "done" &&
        reply.includes("PUSHED-TO-RELAY")
      ) {
        try {
          this.hook([...argv(hook), job.repo, job.branch]);
          job.relay = { ok: true };
        } catch (e) {
          job.relay = { ok: false };
          logError(job, "post_push", e);
        }
        save(this.path, state);
      }
    }
  }
  stopped() {
    return fs.existsSync(join(this.root, "STOP"));
  }
  async dispatch(state: State, stamp = this.routingTime()) {
    const available = new Map<string, number>();
    const pinned = new Set<string>();
    for (const [label, failure] of Object.entries(state.broken ?? {}))
      if (failure.mtime != null && failure.mtime !== stamp)
        delete state.broken![label];

    // Preserve the pinned queue's continuation priority and one start per cycle.
    const queued = state.jobs.filter((j) => j.status === "queued");
    const pending = [
      ...state.jobs.filter((j) => j.status === "queued_cont"),
      ...queued.filter((j) => j.lane !== "auto"),
      ...queued.filter((j) => j.lane === "auto"),
    ];
    for (const job of pending) {
      if (this.stopped()) return;
      // Keep the retry count in the existing diagnostic across runner restarts.
      const retry = Number(
        /^dispatch: retry ([12]) /.exec(job.error ?? "")?.[1] ?? 0,
      );
      if (retry && now() < job.attempt_started + 60 * retry) continue;
      const reason = waitReason(state, this.lanes, job);
      if (reason) {
        job.wait_reason = reason;
        continue;
      }
      delete job.wait_reason;
      const auto = job.lane === "auto";
      if (!auto && pinned.has(job.lane)) continue;
      if (!auto) pinned.add(job.lane);
      let best: { label: string; load: number; used: number } | undefined;
      for (const [label, lane] of Object.entries(this.lanes)) {
        if (auto) {
          if (
            label === this.coordinator ||
            lane.role === "coordinator" ||
            (job.provider && lane.provider !== job.provider) ||
            (job.lanes && !job.lanes.includes(label))
          )
            continue;
        } else if (label !== job.lane) continue;
        if (
          lane.disabled ||
          state.broken?.[label] ||
          (lane.transport === "ssh" && !lane.host)
        )
          continue;
        const maximum = lane.max_in_flight;
        if (!Number.isInteger(maximum) || maximum < 1)
          throw Error("invalid max_in_flight");
        const { in_flight, load } = counts(state, label);
        if (in_flight >= maximum || (best && load > best.load)) continue;
        let used = available.get(label);
        if (used === undefined) {
          const windows: Windows = {};
          let error;
          try {
            used = percent(
              this.sample(this.config, label, lane.provider, NaN, windows),
            );
          } catch {
            used = 100;
            error = "usage unavailable";
          }
          (state.limits ??= {})[label] = {
            usedPercent: used,
            ...windows,
            error,
            at: now(),
          };
          available.set(label, used);
        }
        if (used >= percent(lane.usage_cap)) continue;
        if (!best || load < best.load || used < best.used)
          best = { label, load, used };
      }
      if (!best) {
        job.wait_reason = "no eligible lane";
        continue;
      }
      if (this.stopped()) return;
      const { label, used, load } = best;
      const lane = this.lanes[label],
        transport = this.transports[lane.transport];
      if (!transport) throw Error("unknown transport");
      available.clear(); // Recheck gates after each send, even for shared accounts.
      job.lane = label;
      job.lane_reason ??= auto
        ? `auto: lowest load (${load}) / ${100 - used}% left`
        : "pinned";
      const previous = job.status,
        continuing = previous === "queued_cont";
      // Deduplication is scoped to the destination device.
      if (
        retry &&
        (lane.transport !== "scholarcal" || job.routing_mtime !== stamp)
      ) {
        job.status = "blocked";
        job.error = "verify dispatch after routing change";
        this.finish(state, job);
        continue;
      }
      const id = retry ? job.dispatch_id : randomUUID();
      if (!retry && !continuing)
        Object.assign(job, {
          started: now(),
          quota_before: used,
          quota_before_at: state.limits![label].at,
        });
      if (!retry && (!continuing || lane.transport === "ssh"))
        (job.attempts ??= []).push(id);
      let prompt = continuing ? RESUME : job.prompt;
      if (!continuing || lane.transport === "ssh")
        prompt =
          "Repository: " +
          job.repo +
          "\nBranch: " +
          job.branch +
          "\nJob-ID: " +
          id +
          "\n" +
          prompt;
      Object.assign(job, {
        dispatch_id: id,
        attempt_started: now(),
        routing_mtime: stamp,
        provider: lane.provider,
        model: lane.model,
        transport: lane.transport,
        status: "dispatching",
      });
      save(this.path, state);
      job.status = previous;
      let receipt: Receipt;
      try {
        receipt = await transport.send(lane, job, prompt);
      } catch (e) {
        const again =
          lane.transport === "scholarcal" && transient(e) && retry < 2;
        logError(job, "dispatch", e, again ? retry + 1 : 0);
        if (again) {
          job.attempt_started = now();
          save(this.path, state);
          continue;
        }
        job.status = "blocked";
        this.finish(state, job);
        continue;
      }
      if (retry) delete job.error;
      Object.assign(job, {
        mid: receipt[0],
        thread: receipt[1],
        status: "running",
        conts: job.conts + Number(continuing),
      });
      save(this.path, state);
      try {
        await this.calendar?.(job);
      } catch (e) {
        logError(job, "calendar", e);
      }
      save(this.path, state);
    }
  }
  async run() {
    validateWorkers(this.lanes);
    let stamp = this.routingTime() === 0 ? 0 : undefined;
    await locked(this.root, "loop.lock", async () => {
      while (!this.stopped()) {
        const active = await locked(this.root, "runner.lock", async () => {
          if (stamp !== this.routingTime()) {
            stamp = this.routingTime();
            const routing = load_json(join(this.root, "routing.json"));
            const updated = routing.lanes;
            this.coordinator = routing.roles?.coordinator ?? "claude";
            validateWorkers(updated);
            this.lanes = updated;
          }
          const state: State = load_json(this.path, { jobs: [] });
          for (const j of state.jobs) {
            if (!ACTIVE.includes(j.status) || j.lane === "auto") continue;
            if (!Object.hasOwn(this.lanes, j.lane))
              throw Error("unknown queue lane");
            const lane = this.lanes[j.lane];
            if (!lane.disabled && lane.transport === "ssh" && !lane.host)
              throw Error(j.lane + ": configure SSH host");
          }
          await this.tick(state);
          await this.dispatch(state, stamp);
          save(this.path, state);
          return state.jobs.some((j) => ACTIVE.includes(j.status));
        });
        if (!active) return;
        await this.sleep(60);
      }
    });
  }
}
// Keep the wire format independent of private routing and queue fields.
function statusJson(root: string, routing: Row, state: State) {
  const lanes: Row = Object.create(null),
    broken: Row = Object.create(null),
    limits: Row = Object.create(null);
  for (const [name, lane] of Object.entries(
    routing.lanes as Record<string, Row>,
  )) {
    const { in_flight, waiting } = counts(state, name);
    if (state.broken?.[name]) broken[name] = true;
    lanes[name] = {
      name,
      provider: lane.provider,
      model: lane.model ?? null,
      host: lane.host ?? null,
      transport: lane.transport,
      device_id: lane.device_id ?? null,
      runtime: lane.runtime ?? null,
      role: lane.role ?? null,
      reachable: lane.reachable ?? null,
      disabled: !!lane.disabled,
      disabled_reason: lane.disabled_reason ?? null,
      broken: !!broken[name],
      max_in_flight: lane.max_in_flight,
      usage_cap: lane.usage_cap,
      in_flight,
      waiting,
    };
    const sample = state.limits?.[name];
    if (sample && Number.isFinite(sample.at)) {
      limits[name] = {
        at: sample.at,
        five_hour_left: sample.five_hour_left ?? null,
        weekly_left: sample.weekly_left ?? null,
        overall_left:
          sample.error || sample.usedPercent == null
            ? null
            : 100 - sample.usedPercent,
        error: sample.error ? "usage unavailable" : null,
      };
    }
  }
  // Worker logs can echo the brief or credentials. Redact before truncation.
  const privateText = new Set(
    [
      ...state.jobs.map((j) => j.prompt),
      ...Object.entries(process.env)
        .filter(([key]) => /key|token|secret|password|credential/i.test(key))
        .map(([, value]) => value),
    ].filter(Boolean),
  );
  function redact(reply: string) {
    for (const text of privateText)
      reply = reply.replaceAll(text, "[redacted]");
    return reply
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*/g, "[redacted]")
      .replace(
        /\bBearer\s+\S+|\b(?:sk-|gh[pousr]_|github_pat_)\S+/gi,
        "[redacted]",
      )
      .replace(
        /\b(?:api[_-]?key|token|password|secret)\s*[:=]\s*[^\n]+/gi,
        "[redacted]",
      )
      .replace(/\b[A-Z_][A-Z0-9_]*\s*=\s*[^\n]+/g, "[redacted]");
  }
  const jobs = state.jobs.map((job) => {
    const replies: Row[] = job.replies ?? [];
    let pr = null,
      last = "";
    for (const { reply } of replies) {
      const clean = redact(String(reply ?? ""));
      last = clean;
      for (const match of clean.matchAll(
        /https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+\b/g,
      ))
        pr = match[0];
    }
    const waiting = ["queued", "queued_cont"].includes(job.status);
    return {
      key: job.key,
      repo: job.repo,
      branch: job.branch,
      title: job.title,
      lane: job.lane,
      status: job.status,
      lane_reason:
        job.lane_reason ?? (job.lane === "auto" ? "unassigned" : "pinned"),
      wait_reason: waiting
        ? (waitReason(state, routing.lanes, job) ??
          (job.wait_reason === "no eligible lane" ? job.wait_reason : null))
        : null,
      started: job.started ?? null,
      finished: job.finished ?? null,
      last_reply: last
        ? Array.from(last.slice(0, 1000)).slice(0, 500).join("")
        : null,
      pr,
    };
  });
  return {
    version: 1,
    stopped: fs.existsSync(join(root, "STOP")),
    roles: { coordinator: routing.roles?.coordinator ?? "claude" },
    lanes,
    broken,
    limits,
    jobs,
  };
}

export async function main(
  args = process.argv.slice(2),
  directory?: string,
  probe: (args: string[]) => void = (args) =>
    execFileSync("ssh", args, { timeout: 30000, stdio: "inherit" }),
) {
  const commands = {
    enqueue: "--from-jobs!",
    run: "",
    check: "",
    clear: "lane",
    status: "--json?",
    lane: "action lane [reason]",
    backfill: "",
  };
  const a = parseCommand(
    commands,
    args.length === 0 ||
      (args.length === 2 && args[0] === "--repo") ||
      (args.length === 1 && args[0].startsWith("--repo="))
      ? [...args, "run"]
      : args,
  );
  const root = directory ?? state_dir(a.repo),
    routing = load_json(join(root, "routing.json"), {}),
    lanes = routing.lanes;
  if (!lanes) throw Error("no routing lanes");
  if (a.cmd === "lane")
    return locked(root, "runner.lock", async () => {
      const file = join(root, "routing.json");
      const routing = load_json(file);
      if (!Object.hasOwn(routing.lanes, a.lane)) throw Error("unknown lane");
      const lane = routing.lanes[a.lane];
      if (a.action === "disable") lane.disabled = true;
      else if (a.action === "enable" && !a.reason) delete lane.disabled;
      else throw Error("expected disable LANE [reason] or enable LANE");
      if (a.reason) lane.disabled_reason = a.reason;
      else delete lane.disabled_reason;
      // An administrative toggle is not a repair of a broken SSH worker.
      const path = join(root, "queue_state.json");
      const state: State = load_json(path, { jobs: [] });
      const previous = fs.statSync(file).mtimeMs;
      save(file, routing);
      for (const failure of Object.values(state.broken ?? {}))
        if (failure.mtime === previous)
          failure.mtime = fs.statSync(file).mtimeMs;
      if (state.broken) save(path, state);
    });
  if (a.cmd === "status") {
    const state: State = load_json(join(root, "queue_state.json"), {
      jobs: [],
    });
    if (a.json) {
      console.log(JSON.stringify(statusJson(root, routing, state)));
      return;
    }
    for (const [label, lane] of Object.entries(lanes as Record<string, Row>)) {
      const { in_flight, waiting } = counts(state, label);
      const used = state.limits?.[label]?.usedPercent;
      console.log(
        label,
        "in_flight=" + in_flight,
        "waiting=" + waiting,
        "usage_left=" + (used == null ? "unknown" : 100 - used + "%"),
        "disabled=" + !!lane.disabled,
        "broken=" + !!state.broken?.[label],
        lane.disabled_reason ?? "",
      );
    }
    for (const job of state.jobs) {
      const waiting = ["queued", "queued_cont"].includes(job.status);
      console.log(
        job.repo,
        job.key,
        job.status,
        job.lane,
        job.lane_reason ?? (job.lane === "auto" ? "unassigned" : "pinned"),
        waiting
          ? (waitReason(state, lanes, job) ??
              (job.wait_reason === "no eligible lane" ? job.wait_reason : ""))
          : "",
      );
    }
    return;
  }
  if (a.cmd === "backfill" || a.cmd === "clear")
    return locked(root, "runner.lock", async () => {
      const path = join(root, "queue_state.json"),
        state: State = load_json(path, { jobs: [] });
      if (a.cmd === "clear") {
        if (!Object.hasOwn(lanes, a.lane)) throw Error("unknown lane");
        if (state.broken) delete state.broken[a.lane];
        save(path, state);
      } else {
        const runner = new Runner(
          root,
          { runner: { max_continues: 0 } },
          lanes,
        );
        const ids = runner.recordedIds();
        for (const job of state.jobs)
          if (["done", "failed", "blocked"].includes(job.status))
            runner.record(job, true, ids);
      }
    });
  validateRouting(lanes);
  if (a.cmd === "check") {
    validateWorkers(lanes);
    const errors: string[] = [];
    for (const [name, lane] of Object.entries(lanes as Record<string, Row>)) {
      try {
        if (lane.transport === "ssh" && lane.host) {
          let cmd = [...argv(lane.command).slice(0, -1), "--version"]
            .map(quote)
            .join(" ");
          if (lane.cwd) cmd = "cd " + quote(lane.cwd) + " && " + cmd;
          probe([
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=10",
            "--",
            lane.host,
            cmd,
          ]);
        }
      } catch (e) {
        errors.push(name + ": " + String(e));
      }
    }
    if (errors.length) throw Error(errors.join("\n"));
    return;
  }
  if (a.cmd === "enqueue")
    await locked(root, "runner.lock", async () => {
      const path = join(root, "queue_state.json"),
        state = load_json(path, { jobs: [] });
      enqueue(state, JSON.parse(fs.readFileSync(a.from_jobs, "utf8")), lanes);
      save(path, state);
    });
  else
    await new Runner(root, load_json(join(root, "config.json")), lanes).run();
}
if (import.meta.main) {
  if (process.argv[2] === "_ssh")
    supervise(
      process.argv[3],
      process.argv[4],
      process.argv[5],
      process.argv[6],
    );
  else
    await main().catch((e) => {
      console.error("error: " + e.message);
      process.exitCode = 1;
    });
}
