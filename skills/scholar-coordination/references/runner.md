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

## Check capacity

Set top-level `usage_commands` in `config.json` to a map from lane label to a
local argument array. A provider key is a fallback. Run the check against the
same remote account, for example via an SSH wrapper that verifies the login.
The command must exit successfully within 30 seconds and write one of these formats.

- Codex returns `{"primary":{"usedPercent":12},"secondary":{"usedPercent":34}}`,
  optionally wrapped in `rateLimits`. The higher window counts.
- Gemini returns an `agy usage` line like `Gemini Models  Weekly Limit Remaining  76%`.
- Claude requires a custom adapter returning `{"usedPercent":24}`.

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

## One queue, any coordinator

Whichever agent gives out work is the coordinator. It passes its name when it
adds jobs, for example `--as claude` or `--as codex`. The name, start time and
last activity are kept in `coordinator.json` in the state directory, with the
earlier holders in `history`.

Before you give out work, whichever agent you are:

1. Run `node "$S/runner.ts" status`. It shows the current coordinator, every
   job and every lane. Don't queue work that is already there.
2. Enqueue with `--as NAME`. This records you as coordinator, or renews you.
3. If it says another agent was coordinating in the last 10 minutes, nothing
   was added. Add `--takeover` only when the user asked you to take over or that
   agent is out of usage.

`runner.ts coordinator` prints the holder. `runner.ts coordinator NAME` takes
over without adding jobs. Jobs already running or queued carry on. `--as` is
optional, so existing scripts keep working, but they leave no record.

This record says who hands out work. It grants no other permission: who may
merge is still set by your project's rules. `roles.coordinator` in routing.json
is separate and names the lane that automatic jobs skip.

State belongs to a checkout, so two folders mean two queues that can't see each
other. To keep one, run `node "$S/runner.ts" --repo SPARE retire --into KEPT`.
It refuses while the spare queue has a runner, or jobs queued or running. It
writes `moved.json` in the spare state directory and deletes nothing. Every
script run from the spare checkout then uses the kept state, including its
routing, config and ledger. Delete `moved.json` to undo it.

## Run and inspect

Review exported prompts before sending them to workers. With `JOBS` set to a
private output path, run these commands from the project.

```sh
node "$S/work_queue.ts" --emit-jobs "$JOBS"
node "$S/runner.ts" enqueue --from-jobs "$JOBS" --as claude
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

Put options before the final prompt argument, for example `["agy", "--model", "m", "-p"]`. Only `-p`, `--prompt` or `exec` may end the command. Init and route check order. Configure all lane hosts or device settings before running. Run `node "$S/runner.ts" check` to validate lanes and probe SSH commands with the final argument replaced by `--version`. Normal startup validates without probing.

A nonzero SSH exit in under 60 seconds blocks that job immediately. A recognized usage-limit reply blocks only the job. Other fast failures also store the error and routing modification time in `queue_state.json` under `broken`. Fix routing.json or run `node "$S/runner.ts" clear LANE` after repairing the host. Queued jobs can then run. Inspect the failed job before explicitly re-enqueuing it.

## Codex logs

First prompts include a unique `Job-ID:` line. To count tokens, add `"token_logs": {"codex_home": "/absolute/path/.codex"}` to a lane. Add `"host": "worker-alias"` inside that object for remote logs. The host needs Node 22.18+ on its noninteractive SSH path. A single SSH invocation scans on the host and returns only totals.

The scanner looks in `sessions/YYYY/MM/DD/*.jsonl` from start through finish on the log host. It uses each matching file's last cumulative token count once, including same-thread continuations. Use a fresh session per job to avoid counting unrelated history. Missing or unreadable data leaves tokens null and does not block completion. See [daily usage](metrics.md#runner-sessions-and-daily-usage).
