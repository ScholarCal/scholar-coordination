import type { Row } from "./common.ts";
import { quote } from "./utils.ts";

// The remote shell receives the brief on stdin. Keep it out of process lists.
export function grokCommand(lane: Row) {
  if (!lane.cwd) throw Error("configure the Grok worktree in cwd");
  const args = [
    lane.command[0],
    "--output-format",
    "streaming-json",
    "--permission-mode",
    lane.permission_mode ?? "default",
    ...(lane.model ? ["--model", lane.model] : []),
    "--prompt-file",
  ];
  return [
    "brief=$(mktemp) || exit 1",
    "trap 'rm -f \"$brief\"' EXIT",
    'cat > "$brief" || exit 1',
    args.map(quote).join(" ") + ' "$brief" </dev/null',
  ].join("; ");
}

// A device runtime may already have reduced the stream to a plain reply.
export function isGrokStream(reply: string) {
  try {
    const first = JSON.parse(reply.trimStart().split("\n", 1)[0]);
    return [
      "thought",
      "text",
      "tool_call",
      "tool_call_update",
      "plan",
      "usage",
      "available_commands",
      "end",
      "error",
    ].includes(first?.type);
  } catch {
    return false;
  }
}

export function grokResult(log: string, receipt: Row) {
  let text = "",
    terminal: Row | undefined,
    failure = "";
  for (const line of log.split("\n")) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue; // The supervisor appends SSH diagnostics on failure.
    }
    if (event?.type === "text" && typeof event.data === "string")
      text += event.data;
    if (
      event?.type === "tool_call" ||
      (event?.type === "usage" && event.stopReason === "tool_use")
    )
      text = "";
    if (event?.type === "error") {
      failure = String(event.message || "Grok reported an error");
      terminal = event;
    }
    if (event?.type === "end") {
      terminal = event;
      if (event.stopReason && event.stopReason !== "end_turn")
        failure ||= "Grok stopped: " + event.stopReason;
    }
  }
  if (!terminal)
    failure = receipt.code
      ? log.trim().slice(-1000) || "Grok failed to start"
      : "Grok stream ended without an end event";
  if (receipt.code === 127 && !terminal)
    failure = "Grok executable unavailable on worker: " + failure;
  const {
    usage,
    modelUsage,
    num_turns,
    total_cost_usd,
    total_cost_usd_ticks,
    cost_is_partial,
    usage_is_incomplete,
  } = terminal ?? {};
  return {
    ...receipt,
    status: failure || receipt.code ? "failed" : receipt.status,
    reply: failure || text,
    spend: {
      usage,
      modelUsage,
      num_turns,
      total_cost_usd,
      total_cost_usd_ticks,
      cost_is_partial,
      usage_is_incomplete,
    },
  };
}

// One session row covers all continuations. Never add per-response usage
// to the terminal totals or treat missing spend as zero.
export function grokLedger(attempts: Row[]) {
  const tokens = {
    input: 0,
    cached_input: 0,
    output: 0,
    reasoning: 0,
    total: 0,
  };
  let complete = attempts.length > 0,
    cost: number | null = complete ? 0 : null;
  for (const attempt of attempts) {
    const { usage, total_cost_usd, cost_is_partial, usage_is_incomplete } =
      attempt;
    if (
      cost_is_partial ||
      usage_is_incomplete ||
      !Number.isFinite(total_cost_usd) ||
      total_cost_usd < 0
    )
      cost = null;
    else if (cost !== null) cost += total_cost_usd;
    const {
      input_tokens,
      output_tokens,
      cache_read_input_tokens: read = 0,
      cache_creation_input_tokens: write = 0,
      reasoning_tokens: reasoning = 0,
    } = usage ?? {};
    if (
      usage_is_incomplete ||
      ![input_tokens, output_tokens, read, write, reasoning].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      )
    ) {
      complete = false;
      continue;
    }
    tokens.input += input_tokens + read + write;
    tokens.cached_input += read;
    tokens.output += output_tokens;
    tokens.reasoning += reasoning;
    tokens.total = tokens.input + tokens.output;
  }
  return {
    grok_attempts: attempts,
    tokens: complete ? tokens : null,
    cost_usd: cost,
  };
}
