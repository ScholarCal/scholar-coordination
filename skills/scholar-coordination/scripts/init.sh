#!/usr/bin/env bash
# Scaffold scholar-coordination state for a repo, or worker contract files for a lane worktree.
# Never overwrites existing files.
# Usage: bash init.sh [repo_path]
#        bash init.sh --lane <worktree-path> [repo_path]
set -euo pipefail
SKILL="$(cd "$(dirname "$0")/.." && pwd)"
copy() { if [ -e "$2" ]; then echo "kept    $2"; else cp "$1" "$2"; echo "created $2"; fi; }

LANE=""
REPO=""
while [ $# -gt 0 ]; do
  case "$1" in
    --lane)
      [ $# -ge 2 ] || { echo "error: --lane requires <worktree-path>" >&2; exit 1; }
      LANE="$2"; shift 2 ;;
    --lane=*)
      LANE="${1#--lane=}"
      [ -n "$LANE" ] || { echo "error: --lane requires <worktree-path>" >&2; exit 1; }
      shift ;;
    -h|--help)
      echo "Usage: bash init.sh [repo_path]"
      echo "       bash init.sh --lane <worktree-path> [repo_path]"
      exit 0 ;;
    -*)
      echo "error: unknown option: $1" >&2; exit 1 ;;
    *)
      [ -z "$REPO" ] || { echo "error: unexpected argument: $1" >&2; exit 1; }
      REPO="$1"; shift ;;
  esac
done

if [ -n "$LANE" ]; then
  mkdir -p "$LANE"
  copy "$SKILL/templates/AGENTS.md" "$LANE/AGENTS.md"
  copy "$SKILL/templates/GEMINI.md" "$LANE/GEMINI.md"
  [ -n "$REPO" ] || exit 0
fi

SD="$(python3 -I "$SKILL/scripts/state_dir.py" "${REPO:-$PWD}")"
SD="${SD#missing }"
PROJ="$(dirname "$SD")"
mkdir -p "$SD/sprints" "$PROJ/memory"

copy "$SKILL/templates/config.json"  "$SD/config.json"
copy "$SKILL/templates/routing.json" "$SD/routing.json"
copy "$SKILL/templates/review-patterns.md" "$PROJ/memory/review-patterns.md"
[ -e "$SD/ledger.jsonl" ] || { : > "$SD/ledger.jsonl"; echo "created $SD/ledger.jsonl"; }
python3 -I - "$SD/routing.json" <<'PY'
import datetime, json, sys
p = sys.argv[1]; d = json.load(open(p))
if d.get("updated") == "YYYY-MM-DD":
    d["updated"] = datetime.date.today().isoformat()
    open(p, "w").write(json.dumps(d, indent=2) + "\n")
PY

if ! grep -qs "review-patterns.md" "$PROJ/memory/MEMORY.md"; then
  echo "- [Review patterns](review-patterns.md) — recurring PR defects; link from every worker brief" >> "$PROJ/memory/MEMORY.md"
  echo "updated $PROJ/memory/MEMORY.md"
fi
echo "Next: edit $SD/config.json (integration_branch, queue_cmd, stacks)."
