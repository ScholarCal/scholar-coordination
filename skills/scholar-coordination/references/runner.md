# Running a queue

From the target checkout, set `S` to the absolute path of the installed skill's
`scripts` directory. Use Node.js 22.18+. Run `node "$S/init.ts"` and locate the project state with
`node "$S/state_dir.ts"`. Existing installs keep their `metrics` directory.
Copy missing options from [config.json](../templates/config.json) and
[routing.json](../templates/routing.json) into that private directory. Keep job
files, logs, addresses and credentials outside version control.

## Configure a lane

In `routing.json`, keep each lane's provider and model. Set `max_in_flight` to a
positive integer and `usage_cap` to the percentage used at which work must wait.
For SSH, set `transport` to `ssh`, `host` to a private SSH alias, and `command`
to an argument array such as `["codex", "exec"]` or `["agy", "-p"]`. Set `cwd`
to the absolute remote worktree path. The remote shell must accept POSIX quoting.
The runner appends the brief as one argument and uses noninteractive SSH,
including over Tailscale. Provision the correct account and worker contract in
advance. Use separate worktrees for concurrent jobs.

For device delivery set `transport` to `scholarcal`, and supply `device_id` and
a supported `runtime` such as `codex`. Set `runner.scholarcal.mcp_url` in
`config.json` to your trusted MCP endpoint. If it requires bearer authentication,
set `mcp_key_env` to the environment variable name. The runner initializes MCP,
calls `send_device_message`, polls `get_device_message` and continues in the same
thread. Briefs over 8,000 characters including the repository and branch are
blocked to avoid truncating instructions.

## Grok Build

Install on the worker with `irm https://x.ai/cli/install.ps1 | iex` in PowerShell or
`curl -fsSL https://x.ai/cli/install.sh | bash` on Unix. Run `grok login` as the worker
or supply `XAI_API_KEY` in its environment. Keep credentials out of routing and briefs.

Init includes this lane disabled. Configure its private SSH alias and worktree,
install the usual `AGENTS.md` worker contract there, and enable it after setting up
the capacity check below. For example, in `routing.json` under `lanes` use

```json
"grok": {
  "provider": "grok", "transport": "ssh", "host": "builder",
  "cwd": "/work/project-grok", "command": ["grok", "--prompt-file"],
  "permission_mode": "default", "disabled": false,
  "max_in_flight": 1, "usage_cap": 60
}
```

Pin a job to `grok` or select it with a routing override. It uses the Gemini
escalation path and respects Codex stack floors. Optional `model` selects a CLI
model, including OpenAI- or Anthropic-compatible endpoints configured under
`[model.<name>]` in `~/.grok/config.toml`. Omit it for the worker default.

SSH sends the brief over stdin to a temporary file in the POSIX worker shell.
Grok uses `--prompt-file` alone to enter headless mode and writes
`--output-format streaming-json` to the private job log. Logs can include tool
inputs and outputs. Only the final text becomes the reply. Terminal usage and
spend are kept in `grok_attempts` on the session ledger row, with aggregate
`tokens` and `cost_usd` null when unavailable or incomplete. The default
permission mode keeps approval checks in place. Pre-allow necessary operations
on the worker because this stream cannot answer prompts. Use `acceptEdits` or
`auto` where appropriate. Only explicitly configured `bypassPermissions`
requests always-approve for that lane.

For ScholarCal delivery use `"transport": "scholarcal"`, `device_id` and a
Grok-capable `runtime` in place of the SSH settings. The device owns its
worktree, model, permissions and CLI invocation. A device can return streaming
JSON as its reply for accounting, or plain text with unknown spend.

## Check capacity

Set top-level `usage_commands` in `config.json` to a map from lane label to a
local argument array. A provider key is a fallback. Run the check against the
same remote account, for example via an SSH wrapper that verifies the login.
The command must exit successfully within 30 seconds and write one of these formats.

- Codex returns `{"primary":{"usedPercent":12},"secondary":{"usedPercent":34}}`,
  optionally wrapped in `rateLimits`. The higher window counts.
- Gemini returns an `agy usage` line like `Gemini Models  Weekly Limit Remaining  76%`.
- Claude and Grok require a custom adapter returning `{"usedPercent":24}`.
  Grok's external OpenTelemetry reports consumption without a reliable remaining
  quota. Configure `"usage_commands": {"grok": ["/path/to/check-grok-budget"]}`
  against your budget. Unknown Grok capacity shows as `usage_left=unknown`
  (JSON `overall_left: null`) and waits for a valid sample.

Missing, failed or unreadable checks count as 100% used. The starter configuration
has no usage commands, so it cannot dispatch until configured.

## Calendar and branch forwarding

Set `runner.calendar` to `"scholarcal"` or leave it at `"none"`. Under
`runner.scholarcal`, configure `events_url`, `calendar_id`, `timezone`, duration
in `minutes`, and `api_key_env` naming the bearer key variable. Keep key values
only in the environment. Each successful dispatch, including a continuation,
requests one event. Calendar errors are recorded without resending the job.

An optional lane `post_push` is a local argument array. On a completed reply
containing `PUSHED-TO-RELAY`, the runner appends the repository and branch as
two arguments. Use a trusted script that validates both, fetches the branch
and pushes without force. Check `relay.ok` for the result.

## Job routing

Enqueue accepts a JSON array. This pair runs in order even if different workers
pick up the two branches.

```json
[
  {"repo":"org/project","key":"A","branch":"work/a","title":"Schema","prompt":"Add the schema.","provider":"codex"},
  {"repo":"org/project","key":"B","branch":"work/b","title":"Client","prompt":"Build on work/a.","lane":"auto","lanes":["codex-1","codex-2"],"after":"A"}
]
```

- A named `lane` pins the job, including existing queue files and named lanes
  from `work_queue.ts --emit-jobs`. Omit it or set it to `"auto"` to distribute.
  Optional `provider` and `lanes` filters on auto jobs apply together.
- At dispatch, the runner skips the coordinator, disabled or broken lanes,
  unconfigured SSH hosts, full lanes and lanes at or above their usage cap.
  It minimizes running plus assigned waiting jobs, then prefers more remaining
  quota, then routing file order. Unassigned jobs stay available to any matching
  worker. Once sent, continuations stay on the selected lane.
- `after` requires the latest job with that key in the same repository to be
  `done`. Missing, blocked and failed prerequisites keep the job waiting.
  Include any required base branch in the prompt.
- `runner.ts lane disable NAME [reason]` sets `disabled: true` and the optional
  `disabled_reason` in routing.json. Quote multiword reasons. Running work
  continues. Pinned jobs wait with `lane disabled` until `runner.ts lane enable NAME`.
- `runner.ts status` shows assignments and reasons, in-flight and assigned
  waiting counts, disabled and broken flags, and remaining quota from the last
  sample (unknown before sampling). Unassigned auto jobs count toward no lane.

## Run and inspect

Review exported prompts before sending them to workers. With `JOBS` set to a
private output path, run these commands from the project.

```sh
node "$S/work_queue.ts" --emit-jobs "$JOBS"
node "$S/runner.ts" enqueue --from-jobs "$JOBS"
node "$S/runner.ts" run
```

Enqueue skips active duplicates by repository and ticket key. Terminal jobs may
be enqueued again. One loop per project polls every 60 seconds and starts up to
one pinned job per lane, prioritizing continuations. Auto jobs can fill the
remaining slots in the same cycle. If the queue lock is
busy, retry enqueue after the current cycle. Inspect `queue_state.json` for
limits, replies and errors. SSH writes per-attempt `.log`, `.stderr` and JSON
receipts in the same directory. SSH continuations include the prior reply and
original brief. Failed or expired attempts and `CONTINUE NEEDED` replies retry
up to `runner.max_continues`, then fail. Limit hits and uncertain sends block
for manual inspection. Verify remote progress before retrying.

Create `STOP` in the state directory to stop polling and dispatch. Already sent
work can finish. Remove the file and rerun to resume. The loop exits when no
queued or running work remains, including when all remaining jobs are blocked.

## SSH checks and recovery

Put options before the final prompt argument, for example `["agy", "--model", "m", "-p"]`. Except for Grok’s `--prompt-file`, only `-p`, `--prompt` or `exec` may end the command. Init and route check order. Configure all lane hosts or device settings before running. Run `node "$S/runner.ts" check` to validate lanes and probe SSH commands with the final argument replaced by `--version`. Normal startup validates without probing.

A nonzero SSH exit in under 60 seconds blocks that job immediately. A recognized usage-limit reply blocks only the job. Other fast failures also store the error and routing modification time in `queue_state.json` under `broken`. Fix routing.json or run `node "$S/runner.ts" clear LANE` after repairing the host. Queued jobs can then run. Inspect the failed job before explicitly re-enqueuing it.

## Codex logs

First prompts include a unique `Job-ID:` line. To count tokens, add `"token_logs": {"codex_home": "/absolute/path/.codex"}` to a lane. Add `"host": "worker-alias"` inside that object for remote logs. The host needs Node 22.18+ on its noninteractive SSH path. A single SSH invocation scans on the host and returns only totals.

The scanner looks in `sessions/YYYY/MM/DD/*.jsonl` from start through finish on the log host. It uses each matching file's last cumulative token count once, including same-thread continuations. Use a fresh session per job to avoid counting unrelated history. Missing or unreadable data leaves tokens null and does not block completion. See [daily usage](metrics.md#runner-sessions-and-daily-usage).
