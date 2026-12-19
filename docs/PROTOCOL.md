# Multi-model protocol (ethanrxla fork)

Goal: get the work done on the cheapest account that can do it well, and spend
Claude (Max plan) only on coordination, planning, risky reviews and the hardest
problems. Account names and emails are **not** in this repo; the label → login
map lives in the private ops folder (`codex_accounts.json`).

## Lanes

A lane is one `(provider, account, machine)`. There is **no fixed number**: add as
many accounts per provider as you have (Anthropic, OpenAI, Google, or any CLI
agent that can run headless), each as one entry in `routing.json` `lanes` plus one
row in your private account table. Nothing in the scripts assumes a count.

Example setup (the one this fork was built for):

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
- **Machines:** the PC (coordinator host, `codex-3`, one Gemini login), the Mac (`codex-1`, `codex-2`, Gemini logins), the Legion laptop (spare). Reached over Tailscale SSH by MagicDNS name.

Rules:

- A lane is a `(provider, account, machine)` triple. The private `codex_accounts.json`-style table maps labels to logins and machines. This repo only uses labels.
- Usage checks run **on the lane's machine over Tailscale**. If the machine doesn't answer (Tailscale down, asleep, SSH off), the lane counts as **unavailable**, not idle. Its tickets go to another lane.
- Each account keeps its own login home (for example a separate `HOME`/`CODEX_HOME` per account). A job states which one it uses, and the runner checks it before starting, so work never runs on the wrong account.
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
- Every job is put on the Hermes calendar in ScholarCal when it starts.

## Escalation ladder

A ticket that fails (tests red, review rejects, or the worker gives up) moves up:

`gemini` → `codex` → `codex` (a different account, with the first attempt's notes) → `claude`

Claude only takes a ticket after **two** cheaper failures, or when Ethan asks.
Each step is logged in the ledger, so routing can learn which ticket types
need a higher tier.

## Worker contract (same for every model)

Every worker, whatever the model, follows `AGENTS.md` / `GEMINI.md` in its lane worktree:

1. Claim the ticket (`tracker.py claim`), work only in the lane's worktree and branch.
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

```
scholar-coordination (this fork)  →  tickets, routing, ledger, decision records
        │  work_queue.py --json  +  route.py
        ▼
lc_dispatch (adapter)         →  turns "ticket → lane" into jobs
        ▼
orchestrate.py (private ops)  →  usage checks, start/continue jobs, calendar entries
        ▼
ScholarCal device bridge      →  delivers jobs to PC/Mac runners (codex today; gemini to add)
```

## Changes to make in this fork

| # | Change | Lane |
| --- | --- | --- |
| T1 | `routing.json` v2: lanes with `provider`/`account`/`model`; `route.py` prints the lane; stack floors per provider; tests | Codex |
| T2 | Usage adapters: Codex (`codex_limits.py` JSON), Gemini (`agy usage`), Claude; ledger records quota % used per job, keeps $ only for Claude | Codex |
| T3 | Worker contract as `templates/AGENTS.md` and `templates/GEMINI.md`; `init.sh` copies them into lane worktrees | Gemini |
| T4 | `work_queue.py --emit-jobs`: ready tickets + routing → jobs JSON (key, repo, branch, lane, prompt from the brief) | Codex |
| T5 | Escalation: failed ticket gets `attempt:N`, re-routed one tier up; `sprint.py` uses it | Codex |
| T6 | Docs: README + user guide for the multi-model setup | Gemini |

Outside this repo (private ops, needs no fork change): `orchestrate.py` gets a
`runtime` per job (`codex` or `gemini`) and an `agy` usage check. ScholarCal's
device bridge only accepts `claude-code` and `codex` runtimes today; adding
`gemini` there is a separate ScholarCal PR, to be approved by Ethan.
