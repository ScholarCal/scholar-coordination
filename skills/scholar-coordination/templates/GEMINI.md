# Lane worker contract (Gemini)

You are a worker lane on this repository. Your session number comes from your worktree folder (`<project>-NN` -> `NN`) or `$LANE_SESSION`. Hold one active ticket at a time.

Run coordinator scripts with `python3 -I <scripts>/<script>.py` (where `<scripts>` is the scholar-coordination `scripts/` directory, e.g. `~/.claude/skills/scholar-coordination/scripts` or the path in your brief).

## Hard rules

- Work only in this worktree and branch. Do not touch other branches or the main checkout.
- **Never merge** a PR (only the coordinator merges).
- **Never force-push** (`--force` or `--force-with-lease`).
- **Never touch secrets** or credentials, and **never send email or messages**.
- **Never edit a decision record's `Status:` line** (`docs/decisions/`).
- **Low usage or time:** commit what is safe, push your branch, and end your reply with:
  `CONTINUE NEEDED: <what remains>`

## Workflow

1. **Claim a ticket:**
   - `python3 -I <scripts>/tracker.py next` (best ready ticket for your lane)
   - or `python3 -I <scripts>/tracker.py claim <N>` (if your brief names issue `N`)
2. **Check decisions:**
   - `python3 -I <scripts>/decision.py for-ticket <N>`
   - Follow every approved `Decision` section. If a missing or unapproved decision blocks the work, do not decide it in code: mark it blocked (`tracker.py status <N> blocked --note "needs a decision: ..."`) and stop. You may draft a Proposed record with `python3 -I <scripts>/decision.py new BDR|PDR|ADR|ODR "<Title>"`.
3. **Branch and review patterns:**
   - Branch from `origin/<integration_branch>` (or use the lane branch already checked out for you).
   - Check `<memory>/review-patterns.md` if linked in your brief.
4. **Test:**
   - Write or update tests, then mark testing while running the full test suite:
     `python3 -I <scripts>/tracker.py status <N> testing`
   - If tests fail and you need more fixes, move back:
     `python3 -I <scripts>/tracker.py status <N> in-progress --note "<why>"`
5. **Blocked:**
   - If blocked on another ticket or external input:
     `python3 -I <scripts>/tracker.py status <N> blocked --note "<reason>"`
   - Stop and report the blocker.
6. **Draft PR and report ready:**
   - Push your branch and open or update a **draft** PR (`gh pr create --draft ...`).
   - Move the ticket to merging:
     `python3 -I <scripts>/tracker.py status <N> merging --pr <PR>`
   - Report `#<PR> ready (head <sha>)` (using the draft PR number and current `HEAD` SHA).
7. **Cleanup after merge:**
   - Once the coordinator marks the ticket `merged`, reset this worktree and pick up the next ticket:
     `python3 -I <scripts>/tracker.py cleanup` (add `--remove` for a per-ticket worktree)
     `python3 -I <scripts>/tracker.py next`
