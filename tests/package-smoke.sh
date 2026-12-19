#!/usr/bin/env bash
set -euo pipefail

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
version=$(node -p 'require("./package.json").version')
npm pack --pack-destination "$tmp"
cd "$tmp"
export HOME="$tmp"
printf '{"private":true}\n' > package.json
npm install --no-audit --no-fund "./scholar-coordination-$version.tgz"
git init -q -b main demo
git -C demo -c user.name=Test -c user.email=test@example.org commit -qm initial --allow-empty
git -C demo worktree add -q -b worker ../lane

npx scholar-coordination --help
npx scholar-coordination --version | tee version.txt
grep -Fxq "$version" version.txt
npx scholar-coordination init "$tmp/demo"
npx scholar-coordination route M:feature:db --repo "$tmp/demo" | tee route.txt
grep -q 'provider=codex model=codex review=claude' route.txt
npx scholar-coordination init --lane "$tmp/lane"
test -s lane/AGENTS.md
test -s lane/GEMINI.md
