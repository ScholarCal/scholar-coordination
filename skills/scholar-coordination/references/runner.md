# Running a queue

From the target checkout, set `S` to the absolute path of the installed skill's
`scripts` directory. Run `bash "$S/init.sh"` and locate the project state with
`python3 -I "$S/state_dir.py"`. Existing installs keep their `metrics` directory.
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

## Run and inspect

Review exported prompts before sending them to workers. With `JOBS` set to a
private output path, run these commands from the project.

```sh
python3 -I "$S/work_queue.py" --emit-jobs "$JOBS"
python3 -I "$S/runner.py" enqueue --from-jobs "$JOBS"
python3 -I "$S/runner.py" run
```

Enqueue skips active duplicates by repository and ticket key. Terminal jobs may
be enqueued again. One loop per project polls every 60 seconds and starts up to
one job per lane per cycle, prioritizing continuations. If the queue lock is
busy, retry enqueue after the current cycle. Inspect `queue_state.json` for
limits, replies and errors. SSH writes per-attempt `.log`, `.stderr` and JSON
receipts in the same directory. SSH continuations include the prior reply and
original brief. Failed or expired attempts and `CONTINUE NEEDED` replies retry
up to `runner.max_continues`, then fail. Limit hits and uncertain sends block
for manual inspection. Verify remote progress before retrying.

Create `STOP` in the state directory to stop polling and dispatch. Already sent
work can finish. Remove the file and rerun to resume. The loop exits when no
queued or running work remains, including when all remaining jobs are blocked.
