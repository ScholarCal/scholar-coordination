# scholar-coordination user guide

This guide follows a fictional project, **acme**, through a coordinator's week. Every output below is real: `examples/demo.ts` builds acme on an in-memory GitHub, runs the plugin's commands, and pastes their output here. CI fails if this page drifts from what the code prints.

In Claude Code you rarely type these commands yourself. You ask the coordinator ("roadmap status", "plan the lanes", "review #120"), and it runs them. They're shown so you know what's happening and can run them yourself. Use Node.js 22.18+. Each command starts with `node ${CLAUDE_SKILL_DIR}/scripts/` followed by the script name. The examples omit that prefix.

A lane pairs an account with a machine. To use Codex or Gemini workers, run `init.ts --lane <worktree>` to install `AGENTS.md` and `GEMINI.md`. Map each lane in `routing.json`. The [optional runner](../skills/scholar-coordination/references/runner.md) can dispatch the jobs exported by `work_queue.ts --emit-jobs jobs.json`.

**Roles:**
- **Coordinator (session 00):** opened at the repo's main checkout. It plans, records decisions with their owners, reviews, merges, releases and closes tickets.
- **Worker sessions (01, 02, …):** each opened in a git worktree named `acme-NN`. Each claims one ticket at a time and carries it to a reviewable PR.

**acme's starting point:**
- three milestones;
- four epics, one lane each;
- four decision records, one of each kind. The pricing decision (BDR-001) is still under review;
- last sprint shipped sign-up in `v0.1.0`;
- the landing page is on staging in `v0.2.0-rc.1`.

---

## 1. The roadmap

`docs/roadmap.md` is the plan. It lists the milestones in delivery order, each with a due date, goal and exit criteria, and the epics under each milestone, with a lane and any decision they depend on.

```markdown
{{roadmap_file}}
```

`roadmap.ts sync` shows what GitHub needs in order to match the file. `roadmap.ts sync --apply` does it.

```text
$ roadmap.ts sync
{{sync_plan}}
```

Run it again after editing the file. It only moves, updates or creates: it never deletes, and it reports anything on GitHub that isn't on the roadmap as **drift**.

## 2. Breaking epics into stories and tasks

```text
{{create_cmds}}
```

Each new ticket copies its parent's epic, feature, milestone and lane tags. A task becomes a GitHub sub-issue of its story, and a story becomes a sub-issue of its epic. Every ticket starts as `status:todo`:

```text
$ tracker.ts task "Avatar crop and resize" --story 9 --size S
{{create_result}}
```

A story that has tasks becomes a **container**: sessions claim its tasks, never the story itself.

## 3. Sessions claim work

On Monday morning, each worker session asks for its next ticket. Its session number comes from its worktree folder name (`acme-01` is session 01).

```text
$ tracker.ts next                       # in ~/code/acme-01
{{next_01}}

$ tracker.ts next                       # in ~/code/acme-02
{{next_02}}

$ tracker.ts next                       # in ~/code/acme-03
{{next_03}}
```

Lane 03 gets nothing because everything in billing waits on **BDR-001**, the pricing decision, which is still under review. It can't borrow from the other lanes either, because they're all active; that rule keeps lanes from editing each other's files. Section 5 is where the coordinator deals with it.

A session moves its own ticket through `in-progress → testing → merging`. `blocked` requires a note:

```text
$ tracker.ts status 10 blocked --note "waits on storage credentials from ops"
{{status_blocked}}
```

The tracker refuses any move a session isn't allowed to make. Only the coordinator merges:

```text
$ tracker.ts status 6 merged            # from session 01
{{status_refused}}
```

Every move leaves a comment on the issue, which serves as both the audit trail and the claim lock. Here is sign-up's history, from claim to production. The HTML comments are the claim markers that make claims race-safe:

```text
{{trail}}
```

## 4. Planning: the dependency graph

`work_queue.ts` builds the dependency graph from the tracker's tickets, decision records and milestones, then ranks what's ready for each lane. With `--models`, it also says which model each lane's next item should use.

```text
$ work_queue.ts --lanes 01,02,03,04 --models
{{queue}}
```

Some things to read off this report:
- **The top blocker** is `#12 Plans table`, and it's blocked by the pricing decision.
- **Lane 02's next item:** with the storage task blocked, lane 02's next item is the new crop task.
- **Milestones:** the table shows how much work is left in each milestone and how long its longest chain is.

## 5. Decisions: the registry

Every decision that shapes the product lives in one registry, `docs/decisions/`, whatever its kind: **business** (BDR), **product** (PDR), **technical** (ADR) or **operational** (ODR). All four use the same template and lifecycle: Proposed → Under Review → Approved/Rejected → Implemented → Validated, or Superseded by a newer record. Anyone can draft a record; only the coordinator records a status change, after the record's Decision Owner has decided.

```text
{{dec_new_cmds}}

$ decision.ts status BDR-001 under-review --note "testing the 25-seat threshold with five customers"
{{dec_status}}
```

The start of the pricing record, from the shared template (it continues with problem statement, options, decision, rationale, expected impact, success criteria, consequences, dependencies, reversal conditions, related records, a business-only *Financial impact* section and the change log):

```markdown
{{dec_record}}
```

The generated index, `docs/decisions/README.md`, is the single source of truth:

```markdown
{{dec_index}}
```

`pending` ranks the undecided records by how much work waits on them, directly and downstream. This is what the coordinator takes to each Decision Owner:

```text
$ decision.ts pending
{{dec_pending}}
```

`review` keeps the lifecycle honest:
- a decision whose work is all done should be marked **implemented**;
- one past its review date gets its **Reversal Conditions** checked, or is **validated** against its Success Criteria.

```text
$ decision.ts review
{{dec_review}}
```

When briefing a session, the coordinator includes the decisions the ticket, its story and its epic rely on:

```text
$ decision.ts for-ticket 13
{{dec_for_ticket}}
```

A warning here means the ticket isn't ready to claim, which is why the planner keeps it blocked. When requirements change, a decision is never edited. A new record supersedes it (`decision.ts new BDR … --supersedes BDR-001`, then `status BDR-001 superseded --by BDR-002`), and both keep their history.

## 6. The board

```text
$ tracker.ts board
{{board}}
```

The storage task has been blocked since Friday with no update. It shows as a **stale claim** for the coordinator to chase or release (`tracker.ts release 10`).

## 7. Review

Before reviewing the diff, the coordinator runs the decision gate:

```text
$ decision.ts check --pr 120
{{dec_check_ok}}

$ decision.ts check --pr 121
{{dec_check_bad}}
```

PR 121 tried to approve the pricing decision itself. Only the coordinator records decisions, once their owner has decided, so the check fails (exit code 1). The coordinator sends the PR back with `tracker.ts status N in-progress --note "…"`.

When a PR is clean, the coordinator merges it and runs `tracker.ts --session 00 status N merged --pr P`. The session then runs `tracker.ts cleanup` and claims its next ticket.

## 8. Releases

Releases go from `integration` to `main`. Then a release-candidate tag goes to staging, and that same commit is tagged for production.

```text
$ release.ts plan
{{release_plan}}
```

`release.ts promote` opens the release PR. Its body links tickets with `Refs`, so GitHub doesn't close them itself:

```markdown
{{promote_body}}
```

The coordinator merges the PR with a merge commit (never squash), then tags it for staging:

```text
$ release.ts staging --pr 19
{{staging}}
```

Once staging has been checked, the same commit is tagged for production:

```text
$ release.ts prod
{{prod}}
```

The landing page has since been promoted as `v0.2.0` and is on staging:

```text
$ release.ts status
{{release_status}}
```

## 9. Roadmap status: everything in one view

```text
$ roadmap.ts status
{{roadmap_status}}
```

How to read it:
- **M1 is 🔴 at risk.** At the current pace of about 2 tickets a week across 4 lanes, it lands two days after its due date. Part of the reason is that the M1 profile badge waits on M2's Plans table, which in turn waits on the billing decision.
- **M2 and M3 are ⛔ waiting on BDR-001.** Nothing left in them can start until the product owner decides pricing. M3's pricing page needs the Plans table too.
- **The coordinator's move:** chase BDR-001 first, since it unblocks all three milestones, or move the badge to M2 in `docs/roadmap.md` and re-sync.

## 10. Models and sprint end

`route.ts` picks the model for a ticket type (`size:kind:stack`). Here, money, database and security work requires at least Codex and a Claude review:

```text
{{route}}
```

At sprint end, `sprint.ts` reads the ledger and suggests routing changes:

```text
$ sprint.ts --today 2027-01-10
{{sprint}}
```

The sample ledger predates lane routing. Its Claude model history does not justify changing the new lane defaults. Review suggestions before using `--apply` to write overrides into `routing.json`.

---

## Command reference

| Script | Commands |
|---|---|
| `roadmap.ts` | `init`, `check`, `sync [--apply]`, `status [--json]` |
| `tracker.ts` | `setup`, `milestone`, `epic`, `story`, `task`, `claim`, `next [--milestone]`, `status`, `release`, `mine`, `board`, `deployed`, `cleanup` |
| `work_queue.ts` | `[--lanes] [--milestone] [--models] [--json]` |
| `decision.ts` | `init`, `new`, `status`, `list`, `index`, `pending`, `review`, `for-ticket`, `check --pr [--coordinator]` |
| `adr.ts` | legacy `docs/adr/NNNN` folders only |
| `release.ts` | `plan`, `promote`, `staging --pr`, `prod [--done]`, `status` |
| `route.ts` / `sprint.ts` / `usage.ts` | model routing, sprint-end tuning, transcript cost |

Details are in `skills/scholar-coordination/references/`: `roadmap.md`, `tracker.md`, `queue.md`, `decisions.md`, `adr.md` (legacy folders), `release.md` and `metrics.md`.
