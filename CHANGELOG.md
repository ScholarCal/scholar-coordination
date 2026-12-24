# Changelog

## Unreleased

- Add read-only `runner status --json` v1 with lane and job details and separate cached usage windows.
- Serialize ScholarCal calls, report safe dispatch diagnostics and retry transient sends with the same message ID.
- Distribute jobs with omitted or `auto` lanes at dispatch by load and remaining quota. Support `provider`, `lanes` and `after` while preserving named pins and usage gates.
- Add `runner status` and `runner lane disable NAME [reason]` / `runner lane enable NAME`.

- Record terminal runner jobs once, including quota samples, PRs and optional Codex token counts. Recover missing sessions with `runner backfill`.
- Read Hermes usage from SQLite and report daily coordinator costs, worker totals and estimated offload in text or JSON.
- Validate SSH prompt order, probe lanes with `runner check` and suspend fast failures until routing changes or `runner clear <lane>`.

## 0.1.0

- Introduced the `scholar-coordination` npm CLI for routing, tracking, planning, decisions, releases and worker dispatch.
- Bundled project and worktree templates for `init` and `init --lane`.
- Added compiled JavaScript for npm installs while keeping direct TypeScript execution for the Claude Code plugin.
