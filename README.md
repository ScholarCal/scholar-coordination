# scholar-coordination

Run a software project with **one coordinator and many AI coding agents** — any number of Claude, Codex (OpenAI) and Gemini (Google) accounts, on any number of machines.

Expensive models plan, review and merge. Cheaper accounts do the building. Every account's usage is checked before it gets work, so no account runs out mid-job and no single subscription carries the whole project.

Based on [engineeringwiththeo/lane-coordinator](https://github.com/engineeringwiththeo/lane-coordinator) (MIT). Built by the team behind [ScholarCal](https://scholarcal.com).

## How it works

```
tickets (GitHub issues)  →  route.ts: pick a lane by size:kind:stack
                         →  work_queue.ts --emit-jobs: ready work as jobs
                         →  runner.ts: usage gate → dispatch over SSH or ScholarCal device agents
                         →  worker opens a draft PR, reports "#N ready (head <sha>)"
                         →  coordinator reviews and merges
```

- **Lanes.** A lane is one `(provider, account, machine)`. Add as many as you have in `routing.json`; nothing assumes a fixed number. Account logins stay in your private config — the repo only uses labels like `codex-2` or `gemini-a`.
- **Routing by cost.** Research, docs, tests and spikes go to Gemini; features and fixes go to Codex; auth, migrations and money get a Codex build plus a Claude review. Planning and merges stay with the coordinator.
- **Usage gates.** Per-provider usage commands (Codex limits, `agy usage`, Claude transcripts). No job starts above the cap; unreadable usage counts as full; an unreachable machine counts as unavailable.
- **Escalation.** A failed ticket moves up one tier: Gemini → Codex → a different Codex account → Claude.
- **Same contract for every model.** Workers follow `AGENTS.md` (Codex) or `GEMINI.md` (Gemini) or the Claude Code skill: claim, test, draft PR, report ready, never merge.
- **Multiple machines.** The runner reaches lanes over SSH (Tailscale works well) or through [ScholarCal](https://scholarcal.com) device agents, and can put every job on a calendar.

Full rules: [docs/PROTOCOL.md](docs/PROTOCOL.md). Runner setup: [references/runner.md](skills/scholar-coordination/references/runner.md).

## Quick start (runner)

Use Node.js 22.18 or later. From a checkout, run the TypeScript files directly. The plugin needs no build or dependency installation.

```sh
# 1. per-project state (config.json, routing.json, ledger)
node skills/scholar-coordination/scripts/init.ts /path/to/project
# 2. worker instructions into each lane's worktree
node skills/scholar-coordination/scripts/init.ts --lane /path/to/worktree
# 3. list your lanes and usage commands in routing.json / config.json, then:
node skills/scholar-coordination/scripts/work_queue.ts --repo /path/to/project --emit-jobs jobs.json
node skills/scholar-coordination/scripts/runner.ts --repo /path/to/project enqueue --from-jobs jobs.json
node skills/scholar-coordination/scripts/runner.ts --repo /path/to/project run   # stops when the queue is empty or a STOP file exists
```

### Spread jobs across workers

Omit `lane` or use `"lane": "auto"` to let the runner pick a worker at dispatch.
For example, replace `"lane": "codex-1"` in a job with `"provider": "codex"`
to use any eligible Codex worker. Keep a named lane to pin the job.
The runner favors the lowest load, then the most remaining quota. Use
`lanes` to restrict worker names and `after` to wait for a job key in the same repository.

```sh
npx scholar-coordination runner lane disable codex-3 "reserved for local work"
npx scholar-coordination runner status
npx scholar-coordination runner lane enable codex-3
```

### Who is coordinating

Any agent can coordinate. The one giving out work names itself, and the next
one picks up the same job list, so you can switch from Claude to Codex and back.

```sh
npx scholar-coordination runner enqueue --from-jobs jobs.json --as codex
npx scholar-coordination runner coordinator            # who has it
npx scholar-coordination runner coordinator codex      # take over without adding jobs
```

If a different agent acted in the last 10 minutes, the command stops and says
so. Add `--takeover` when you are replacing it. Running jobs are not affected.

Keep one queue per set of accounts. If you have two, point the spare one at the
one you keep with `runner --repo <spare> retire --into <kept>`. Its history stays,
and every later command run from the spare folder uses the kept queue.

### Runner status JSON

Run `scholar-coordination runner --repo <path> status --json` or omit
`--repo <path>` for the current repository. This read-only snapshot uses
cached samples and never dispatches work. Version 1 returns one object.

- `version` is 1, `stopped` reflects the STOP file, and `roles.coordinator` names the lane kept off automatic jobs. `active_coordinator` is the agent giving out work now (`agent`, `since`, `last_seen` in Unix seconds), or null if none is recorded.
- `lanes[name]` contains `name`, `provider`, `model`, `host`, `transport`, `device_id`, `runtime`, `role`, `reachable`, `disabled`, `disabled_reason`, `broken`, `usage_cap`, `max_in_flight`, `in_flight` and `waiting`. A host may be null. `broken` maps only broken lane names to true.
- `limits[name]` exists after sampling. It contains `at` (Unix seconds), `five_hour_left`, `weekly_left`, `overall_left` (percentages from 0 to 100) and `error`. Unknown values are null. Older samples have only the aggregate. Codex uses the lower remaining window, Gemini uses weekly remaining and Claude uses aggregate usage. Failed samples block dispatch.
- `jobs[]` contains `key`, `repo`, `branch`, `title`, `lane`, `status`, `lane_reason`, `wait_reason`, `started` and `finished` (Unix seconds), `last_reply` (up to 500 characters) and `pr` (last GitHub pull request URL seen in replies). Missing details are null. Treat worker summaries as private.

## Everything else it does

- **Roadmap.** `docs/roadmap.md` lists the milestones in delivery order, with due dates, goals and exit criteria, and the epics under them. `roadmap.ts sync` turns it into GitHub milestones and epic issues. Roadmap order ranks the planner, and `roadmap.ts status` reports per milestone: progress, epics, the ADRs holding it up, what's on staging and in production, and a forecast date that's flagged when it lands after the due date.
- **Ticket tracking.** Milestone → epic → story → task as GitHub issues (stories and tasks are linked as sub-issues). Each ticket has one `status:*` label: todo, in-progress, testing, blocked, merging, merged, staging, deployed, done or cancelled. Sessions claim tickets with a `<project>-NN` tag; claims are race-safe and a session holds one ticket at a time. Only the coordinator merges and closes, and a session cleans up its worktree after its ticket merges.
- **Decision registry.** Business (BDR), product (PDR), technical (ADR) and operational (ODR) decision records live in `docs/decisions`. They share one template (context, objective, options, decision, rationale, impact, success criteria, reversal conditions …), one lifecycle (proposed → under review → approved → implemented → validated, or superseded) and one generated index. Tickets wait on `BDR-001` until it's approved, `decision.ts pending` ranks undecided records by the work they block, and `review` prompts you to mark them implemented and validate them. Briefs list each ticket's decisions, and PRs are checked against them. Records are never rewritten, only superseded.
- **Releases.** Periodically, the coordinator promotes `integration` into `main` with a "Release vX.Y.Z" PR whose notes come from the merged tickets. It then tags the merge commit `vX.Y.Z-rc.N` for staging, and once staging passes, tags the same commit `vX.Y.Z` for production. Tickets move merged → staging → deployed. Deploys run from optional hooks or from a CI workflow triggered by the release.
- **DAG scheduler.** `work_queue.ts` builds the dependency graph straight from the ticket tracker (stories, tasks, status labels, claims, epics, milestones), or from a markdown backlog, marks what's done from merged PRs, and gives each lane the ready item for the earliest milestone that unblocks the most work. A blocker is promoted to the milestone it blocks. Idle lanes borrow work, and the report flags blockers, cycles and merged-but-open issues.
- **Model routing.** Each ticket gets a model from a per-project table, keyed on `size:kind:stack` (for example `M:feature:db`). Risky stacks (auth, migrations, money) have a model floor.
- **Gated merges.** A CI-watcher agent reports `#N ready (head <sha>)`. The coordinator reviews that head and merges it itself, so sub-agents never merge.
- **Ledger.** Every worker session and merged ticket is logged to `ledger.jsonl`: cost, review rounds, escalations and reverts.
- **Sprint tuning.** `sprint.ts` suggests moving a ticket type down a tier when the cheaper model has a proven record (≥5 tickets, ≥80% first pass, no reverts, cheaper), and up a tier when it struggles. 10% of S and M tickets run one tier cheaper to gather that evidence.
- **Review patterns.** Defects found twice go into a shared `review-patterns.md` that every worker brief links.

**New here? Read the [user guide](docs/USER_GUIDE.md).** It follows a demo project through a coordinator's week with the real output of every command.

## Ledger

The runner appends one session to `ledger.jsonl` when a job finishes, fails or blocks. Run `npx scholar-coordination runner backfill` once to recover older jobs. Historical quota readings remain unknown.

Set `"coordinator": {"hermes_db": "/absolute/path/to/state.db"}` in private `config.json` to include Hermes usage. For exact Codex counts, add `"token_logs": {"codex_home": "/home/worker/.codex", "host": "worker"}` to the lane in `routing.json`. Omit `host` for local logs.

```sh
npx scholar-coordination usage report --day 2026-12-19 --json
npx scholar-coordination usage --hermes /absolute/path/to/state.db --session SESSION_ID
```

The [daily report](skills/scholar-coordination/references/metrics.md) prices recorded worker tokens at coordinator list rates. This estimates offloaded work. Actual subscription savings depend on billing and how the coordinator would have done the work.

## Install

### npm CLI

Use Node.js 22.18 or later. From your Git repository, initialize the project without a global install.

```sh
npx scholar-coordination init .
npx scholar-coordination route M:feature:db --repo .
```

For repeated use, install the CLI globally and set up a worker worktree.

```sh
npm i -g scholar-coordination
scholar-coordination --help
scholar-coordination init --lane /path/to/worktree
```

The lane command adds `AGENTS.md` and `GEMINI.md` and preserves existing files.

### Claude Code plugin

Plugins installed at user scope are shared by the terminal CLI, the Claude Desktop app (Code tab) and the VS Code extension, so install it once from any of them:

| Where | How |
|---|---|
| Terminal | `claude plugin marketplace add ethanrxla/scholar-coordination`, then `claude plugin install scholar-coordination@ethanrxla`, or `/plugin` inside `claude` |
| VS Code extension | type `/plugins` in the prompt box. In **Marketplaces**, add `ethanrxla/scholar-coordination`; in **Plugins**, install `scholar-coordination` |
| Claude Desktop (Code tab) | **+** next to the prompt → **Add plugins** → add the marketplace and install |

Update with `claude plugin update scholar-coordination@ethanrxla`, or from the same plugin screens.

The terminal `claude` command doesn't come with Claude Desktop or the VS Code extension. To get it, use one of:

- `curl -fsSL https://claude.ai/install.sh | bash`: the native installer, which updates itself;
- `brew install --cask claude-code`: Homebrew, stable channel; use `claude-code@latest` for every release. Update with `brew upgrade`;
- `npm install -g @anthropic-ai/claude-code@latest`: needs Node 22+.

### Codex and Gemini

Clone this repo and run the following from its root. Replace the paths with your main project checkout and a worker worktree. Repeat the second command for each worker.

```sh
node skills/scholar-coordination/scripts/init.ts /path/to/project
node skills/scholar-coordination/scripts/init.ts --lane /path/to/worktree
```

Codex reads `AGENTS.md` and Gemini reads `GEMINI.md`. The installer preserves existing files. If you already have instructions, merge the relevant [worker contract](skills/scholar-coordination/templates/) by hand. Give each worker the absolute scripts path in its brief.

## Schedule it on ScholarCal

You can put every dispatched job on a [ScholarCal](https://scholarcal.com) calendar.
The runner creates events through the public API when it sends work.
ScholarCal device agents can also receive jobs through MCP.
Calendar events and device delivery are independent and optional.
Configure the integration in `config.json` and select a transport per lane in `routing.json`.
See the [runner setup](skills/scholar-coordination/references/runner.md) for details.

## Using it in a project

The skill loads by itself when you talk about lanes, tickets, the roadmap, ADRs or releases. You can also call it directly as **`/scholar-coordination:scholar-coordination`**.

**1. Set up (once), in a Claude Code session opened at the repo's main checkout.** This session is the coordinator, session 00:

```
/scholar-coordination:scholar-coordination set up lanes here
```

Claude then:
- runs `init.ts` to create the per-project state;
- fills in `config.json` with you: the integration branch, the tracker's project name and milestone mode, and the release settings;
- runs `tracker.ts setup` to create the labels and `decision.ts init` to create the decision registry;
- writes `docs/roadmap.md` with you, then runs `roadmap.ts sync --apply`;
- breaks the first milestone's epics into stories.

Release automation needs separate `integration` and `main` branches.

**2. Open worker sessions.** Each lane is a git worktree named `<project>-NN`, which is how a session knows its number. Alternatively, set `LANE_SESSION=NN`.

```
git worktree add -b lane/03 ../<project>-03 origin/integration
```

Open Claude Code in that folder and ask it to "pick up the next ticket". It follows the worker protocol: `tracker.ts next` → testing → merging → report ready → `cleanup` after the coordinator merges.

**3. Run the coordinator loop** from session 00. Ask for things like:
- "roadmap status"
- "plan the lanes"
- "what decisions are blocking work?"
- "review #123"
- "cut a release"
- "sprint end"

The setup creates per-project state in `~/.claude/projects/<repo-slug>/metrics/`, outside your repo:

| File | Purpose |
|---|---|
| `config.json` | integration branch, work-queue source, tracker, ADR, roadmap and release settings, risk stacks |
| `routing.json` | live model table (roles, stack floors, size defaults, overrides) |
| `ledger.jsonl` | session and ticket rows |
| `sprints/YYYY-Www.md` | weekly routing reports |

In the repo itself, it adds `docs/roadmap.md` and `docs/decisions/`.

## Multi-model lanes

Claude stays on coordination (planning, briefs, decision records, risky reviews, and merges), while Codex and Gemini sessions can run as parallel worker lanes. See [docs/PROTOCOL.md](docs/PROTOCOL.md) for the routing rules, usage limits, escalation ladder, and worker contract.

To set up a Codex or Gemini worker lane, copy `AGENTS.md` and `GEMINI.md` into its worktree:

```
node skills/scholar-coordination/scripts/init.ts --lane ../<project>-03
```

Open the lane worktree in Codex or Gemini — it reads `AGENTS.md` or `GEMINI.md` automatically — and ask it to "pick up the next ticket". It follows the same worker contract (`claim` → `testing` → draft PR → `merging` → report `#N ready (head <sha>)` → `cleanup` after merge), never merges or force-pushes, and stops with `CONTINUE NEEDED: <what remains>` if it runs low on usage or time.

## Scripts

All scripts are in `skills/scholar-coordination/scripts/` and use only Node.js built-ins. Run each command below with `node skills/scholar-coordination/scripts/<script>.ts`.

| Script | Use |
|---|---|
| `roadmap.ts <init\|check\|sync [--apply]\|status>` | The plan: sync milestones and epics to GitHub, and the per-milestone status and forecast. See [references/roadmap.md](skills/scholar-coordination/references/roadmap.md). |
| `tracker.ts <setup\|epic\|story\|task\|claim\|next\|status\|release\|mine\|board\|deployed\|cleanup>` | Create and move tickets, claim work, see the board. See [references/tracker.md](skills/scholar-coordination/references/tracker.md). |
| `decision.ts <init\|new\|status\|list\|index\|pending\|review\|for-ticket\|check --pr N>` | The decision registry: draft and record BDR/PDR/ADR/ODR decisions, rank what's blocking work, lifecycle upkeep, briefs and the review gate. See [references/decisions.md](skills/scholar-coordination/references/decisions.md). |
| `adr.ts …` | Legacy `docs/adr/NNNN-slug.md` folders. See [references/adr.md](skills/scholar-coordination/references/adr.md). |
| `release.ts <plan\|promote\|staging --pr N\|prod\|status>` | Feature releases: promotion PR, rc tag for staging, final tag for production. See [references/release.md](skills/scholar-coordination/references/release.md). |
| `work_queue.ts [--lanes 01,02] [--models] [--json out]` | Next item per lane, ranked ready queues, blockers and cycles. See [references/queue.md](skills/scholar-coordination/references/queue.md). |
| `init.ts [--lane <worktree>] [repo]` | Set up state for a repo, or copy `AGENTS.md` and `GEMINI.md` into a lane worktree. Never overwrites. |
| `route.ts <size:kind:stack> [--issue N] [--json]` | Print the lane, provider and model for a ticket. `--role helper` prints a role's lane. |
| `runner.ts [--repo PATH] <enqueue --from-jobs FILE\|run\|status\|lane disable LANE [reason]\|lane enable LANE>` | Quota-gated job runner: dispatches jobs to lanes over SSH or ScholarCal device agents, continues `CONTINUE NEEDED` jobs, logs to the calendar. See [references/runner.md](skills/scholar-coordination/references/runner.md). |
| `sprint.ts [--apply]` | Sprint-end tier suggestions, estimate misses and unchecked reverts. |
| `usage.ts <transcript.jsonl>` | Token and API-equivalent cost of a Claude transcript, plus per-provider quota readers (Codex, Gemini) used by routing and the runner. |

Dollar figures apply to Claude only and use Anthropic API list prices and are for comparing models, not for reconciling a bill. Update `prices` in `usage.ts` when prices change.

## Tests

```
npm ci
npm run typecheck
npm test
npm run demo:check    # the user guide matches the real outputs
```

After changing an output, run `node examples/demo.ts` to regenerate `docs/USER_GUIDE.md`. Edit `docs/guide/USER_GUIDE.template.md`, never the generated file.

## Requirements

Node.js 22.18+, `git`, and `gh`. Plus the agent CLIs you use: Claude Code, Codex and/or Antigravity (`agy`). SSH access to remote lanes (Tailscale recommended), or a ScholarCal account for device agents and calendar entries — both optional.

## License

MIT
