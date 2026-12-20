#!/usr/bin/env node
import { validateRouting } from "./common.ts";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { state_dir, today } from "./common.ts";

function fail(message: string): never {
  console.error("error: " + message);
  process.exit(1);
}
function copy(dir: string, name: string) {
  const path = join(dir, name);
  if (existsSync(path)) {
    console.log("kept    " + path);
    return;
  }
  let data = readFileSync(
    join(import.meta.dirname, "../templates", name),
    "utf8",
  );
  if (name === "routing.json") {
    const routing = JSON.parse(data);
    if (routing.updated === "YYYY-MM-DD")
      data = JSON.stringify({ ...routing, updated: today() }, null, 2) + "\n";
  }
  writeFileSync(path, data, { flag: "wx" });
  console.log("created " + path);
}
let repo = "",
  lane = "";
const args = process.argv.slice(2);
while (args.length) {
  const arg = args.shift()!;
  if (arg === "--lane" || arg.startsWith("--lane=")) {
    lane =
      (arg === "--lane" ? args.shift() : arg.slice(7)) ||
      fail("--lane requires <worktree-path>");
  } else if (["-h", "--help"].includes(arg)) {
    console.log(
      "Usage: node init.ts [repo_path]\n       node init.ts --lane <worktree-path> [repo_path]",
    );
    process.exit();
  } else if (arg.startsWith("-")) fail("unknown option: " + arg);
  else if (repo) fail("unexpected argument: " + arg);
  else repo = arg;
}
if (lane) {
  mkdirSync(lane, { recursive: true });
  for (const name of ["AGENTS.md", "GEMINI.md"]) copy(lane, name);
  if (!repo) process.exit();
}
const sd = state_dir(repo || process.cwd()),
  memory = join(sd, "../memory");
mkdirSync(join(sd, "sprints"), { recursive: true });
mkdirSync(memory, { recursive: true });
copy(sd, "config.json");
copy(sd, "routing.json");
validateRouting(
  JSON.parse(readFileSync(join(sd, "routing.json"), "utf8")).lanes ?? {},
);
copy(memory, "review-patterns.md");
const ledger = join(sd, "ledger.jsonl"),
  index = join(memory, "MEMORY.md");
if (!existsSync(ledger)) {
  writeFileSync(ledger, "", { flag: "wx" });
  console.log("created " + ledger);
}
if (
  !existsSync(index) ||
  !readFileSync(index, "utf8").includes("review-patterns.md")
) {
  appendFileSync(
    index,
    "- [Review patterns](review-patterns.md) — recurring PR defects; link from every worker brief\n",
  );
  console.log("updated " + index);
}
console.log(
  "Next: edit " + sd + "/config.json (integration_branch, queue_cmd, stacks).",
);
