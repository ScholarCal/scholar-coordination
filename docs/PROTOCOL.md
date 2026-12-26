# Multi-model protocol

Goal: get the work done on the cheapest account that can do it well, and spend
Claude (Max plan) only on coordination, planning, risky reviews and the hardest
problems. Account names and emails are **not** in this repo; the label → login
map lives in the private ops folder (`codex_accounts.json`).

## Running the coordinator

Use Node.js 22.18+ on the coordinator and any worker running these scripts. Run
`node skills/scholar-coordination/scripts/init.ts <repo>` once, then use
`node skills/scholar-coordination/scripts/state_dir.ts <repo>` to locate the
existing project state. Keep the same config, routing, ledger and queue files
when upgrading. Stop any previous runner before starting the new one.

Claude normally coordinates. If it is out of usage, message another agent, such
as Codex: it takes over with `--as codex` and works from the same queue. See
[one queue, any coordinator](../skills/scholar-coordination/references/runner.md#one-queue-any-coordinator).

## Lanes

A lane is one `(provider, account, machine)`. There is **no fixed number**: add as
many accounts per provider as you have (Anthropic, OpenAI, Google, or any CLI
agent that can run headless), each as one entry in `routing.json` `lanes` plus one
row in your private account table. Nothing in the scripts assumes a count.

Example setup:

| Label | Tool | Role |
| --- | --- | --- |
| `claude` | Hermes (Claude Max) | Coordinator: roadmap, tickets, briefs, decision records, risky reviews, merges, escalations |
| `codex-1` | Codex app (Mac) | Builder |
| `codex-2` | Codex (shared account) | Builder; re-check usage before every job |
| `codex-3` | Codex CLI (PC) | Builder; keeps a reserve for Ethan's own use |
| `gemini-a`, `gemini-b` | Antigravity `agy` | Research, docs, tests, spikes, first-pass review of big diffs |

## Providers, accounts and machines

Example: three providers, several accounts each, spread over machines joined by **Tailscale** (any SSH-reachable machine works the same way):

- **Anthropic:** Claude Max, which runs Hermes, the coordinator.
- **OpenAI:** three Codex accounts (`codex-1`, `codex-2`, `codex-3`).
- **Google:** two Antigravity/Gemini accounts (`gemini-a`, `gemini-b`).
Rules:

- A lane is a `(provider, account, machine)` triple. The private `codex_accounts.json`-style table maps labels to logins and machines. This repo only uses labels.
- Usage checks run **on the lane's machine over Tailscale**. If the machine doesn't answer (Tailscale down, asleep, SSH off), the lane counts as **unavailable**, not idle. Its tickets go to another lane.
- Each account keeps its own login home (for example a separate `HOME`/`CODEX_HOME` per account). A job states which one it uses, and the configured usage command must check that login before reporting available capacity.
- Shared accounts (used by Ethan or others too) get re-checked before every job.

## Who gets a ticket (routing)

Tickets are keyed `size:kind:stack` (scholar-coordination's existing scheme).

1. `kind` is `research`, `docs`, `test`, `spike` or `review-first-pass` → **Gemini**.
2. `stack` is `sec`, `db`, `money` (or touches auth, migrations, payments) → **Codex**, and **Claude reviews the diff** before merge. Never Gemini.
3. Any other `S`/`M`/`L` build → **Codex**, account with the most headroom.
4. Planning, splitting an epic, writing a brief, a decision record → **Claude**, kept short.
5. If no lane has headroom the ticket waits. It is never pushed onto Claude to save time.

## Usage rules

- **Codex:** don't start a job at ≥60% of the 5-hour or weekly window. Workers commit and stop at ~70% with `CONTINUE NEEDED: …`. Unreadable usage counts as 100%.
- **Gemini:** don't start a job with <20% weekly quota left (`agy usage`). Unreadable counts as empty.
- **Claude:** no routine code writing. Reviews read the diff, not the whole repo. Replies to Ethan are short.
- When enabled, the runner requests a ScholarCal event for each dispatch.

## Escalation ladder

A ticket that fails (tests red, review rejects, or the worker gives up) moves up:

`gemini` → `codex` → `codex` (a different account, with the first attempt's notes) → `claude`

Claude only takes a ticket after **two** cheaper failures, or when Ethan asks.
Each step is logged in the ledger, so routing can learn which ticket types
need a higher tier.

## Worker contract (same for every model)

Every worker, whatever the model, follows `AGENTS.md` / `GEMINI.md` in its lane worktree:

1. Claim the ticket (`tracker.ts claim`), work only in the lane's worktree and branch.
2. Write or update tests; run them.
3. Open or update a **draft** PR, then report `#N ready (head <sha>)`.
4. Never merge, force-push, touch secrets or send email/messages.
5. Out of usage or time: commit what is safe, end with `CONTINUE NEEDED: <what remains>`.

Only the coordinator (Claude/Hermes) merges, after CI is green; risky stacks also need the Claude review.

## Reviews

- Normal tickets: a **different Codex account** reviews the PR; Claude checks CI + diff stat and merges.
- Big diffs: Gemini does a first pass (long context), then a Codex review.
- Risky stacks: Claude reviews.

## How the pieces fit

1. `work_queue.ts --emit-jobs jobs.json` exports ready tickets with their routed lanes and briefs.
2. `runner.ts enqueue --from-jobs jobs.json` adds them to the project queue.
3. `runner.ts run` checks usage before dispatching each job through SSH or a ScholarCal device agent.
4. A lane can forward a completed branch through a configured hook. The coordinator retains merge authority.

See [runner configuration](../skills/scholar-coordination/references/runner.md) for the transport, usage and calendar settings.
