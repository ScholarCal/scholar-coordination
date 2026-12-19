# The decision registry (`scripts/decision.ts`)

An ADR records why the code works the way it does. A product also needs to record why the **business**, the **product** and the **operation** work the way they do. The registry holds all four kinds in one format, with one lifecycle and one index, so that knowledge survives pivots, team changes and changes of leadership.

| Prefix | Category | Records | Examples |
|---|---|---|---|
| **BDR** | Business | strategy and commercial terms | pricing model, free-tier threshold, commissions, partnerships |
| **PDR** | Product | direction and customer experience | free vs paid features, onboarding, referral mechanics, segments |
| **ADR** | Technical | architecture and engineering | backend language, data model, integrations, security |
| **ODR** | Operational | how the company runs | sales model, support policy, internal workflows |

These link to other documents rather than replacing them. A **PRD** (what to build) and an **RFC** (a proposal up for discussion) are linked from a record's *Related Records*. An RFC that is up for discussion can simply be a record in **Under Review**.

## Files

The registry lives at `decisions.dir`, default `docs/decisions`:

- **`<CAT>-NNN-slug.md`:** one file per record, numbered separately in each category (`BDR-001`, `PDR-001` …; `decisions.digits`, default 3).
- **`_template.md`:** the shared template; edit it to suit the project.
- **`README.md`:** the generated **index**, which is the single source of truth. It lists every record grouped by category, with its status, owner, approval date and review date.

The template header holds ID, Category, Status, Decision Owner, Date Created, Date Approved and Review Date. It has twelve sections:
1. Context
2. Business Objective
3. Problem Statement
4. Options Considered (benefits, disadvantages, costs, risks and long-term implications for each)
5. Decision
6. Rationale
7. Expected Impact
8. Success Criteria
9. Consequences
10. Dependencies
11. Reversal Conditions
12. Related Records

Each category adds its own sections: BDR gets financial impact and legal/compliance; PDR gets users affected, experience changes and product metrics; ADR gets technical design plus security/performance/operability; ODR gets process changes and roles. Every record ends with a **Change log**, and every status change appends a row to it.

## Lifecycle

```
Proposed ⇄ Under Review ──▶ Approved ──▶ Implemented ──▶ Validated
    │            │              │              │               │
    └──▶ Rejected ◀┘            └──────────────┴───────────────┴──▶ Superseded (by a newer record)
```

| State | Meaning | Set by |
|---|---|---|
| Proposed | someone has identified a problem or opportunity | anyone, by drafting it (`new`) |
| Under Review | alternatives, risks and implications are being evaluated | coordinator (`--note` required) |
| Approved / Rejected | the Decision Owner made the call | coordinator, recording it (a rejection needs `--note`) |
| Implemented | the decision has been carried out | coordinator; `review` suggests it once every dependent ticket is done |
| Validated | the results were compared with the Success Criteria | coordinator (`--note` with the results); `review` asks for it once the review date passes |
| Superseded | a newer record replaced it | coordinator, with `--by NEW` |

- **Approval dates:** approving sets *Date Approved*. If there's no *Review Date* yet, it also sets one, `decisions.review_after_days` (default 90) later.
- **Gating:** Approved, Implemented and Validated satisfy a ticket's `Depends on: BDR-001`. Anything else keeps the ticket blocked in the planner. A missing record blocks it as "no such decision".

**Never delete or rewrite a decision.** When requirements change, write a new record with `--supersedes OLD`, approve it, then mark the old one `superseded --by NEW`. The old record keeps its text and gains "Superseded by"; the new one gains "Supersedes". The index shows both.

## Commands

| Command | Use |
|---|---|
| `init` | creates the folder, template and index |
| `new CAT "Title" [--owner] [--issue] [--review-date] [--supersedes] [--relates]` | drafts a Proposed record |
| `status ID STATE [--note] [--by]` | moves a record through the lifecycle (coordinator session only; IDs are forgiving: `bdr-1` finds `BDR-001`) |
| `list [--category] [--status] [--json]` | lists records |
| `index` | regenerates `README.md` (also done after every `new` and `status`) |
| `pending` | undecided records ranked by the work waiting on them, directly and downstream: what to take to the owners next |
| `review [--today]` | upkeep: mark implemented, validate, or re-check reversal conditions |
| `for-ticket N` | the decisions a ticket, its story and its epic rely on, to include in the brief |
| `check --pr N [--coordinator]` | review gate: fails when a PR relies on a missing or unapproved decision, or changes a record's status |

## In the coordinator loop

1. **Roadmap:** an epic that rests on a decision says so with `Depends on: BDR-001`. Its stories and tasks inherit that dependency.
2. **Plan:** blocked tickets name their decision. `DEC pending` and `roadmap.ts status` show which decisions hold up which milestone.
3. **Brief:** include `DEC for-ticket N`. Sessions follow those decisions. When they hit an unmade decision, they block the ticket and draft a record; they never decide it in code.
4. **Review:** run `DEC check --pr P` before reading the diff.
5. **Weekly and at sprint end:** run `DEC review`, and act on what it lists.

## Legacy ADR folders

A project that already has `docs/adr/NNNN-slug.md` (see `adr.md`) keeps it:
- those ADRs (`ADR-0051`) appear in the registry index and gate work in the same way;
- `DEC status ADR-0051 approved` writes them in their own format through `adr.ts`.

New technical decisions can go in the registry as `ADR-001`, `ADR-002` …. Four-digit `ADR-NNNN` IDs stay reserved for the legacy folder.
