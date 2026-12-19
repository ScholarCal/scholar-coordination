#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { join } from "node:path";
const commands =
  "init state-dir route usage tracker dag work-queue decision adr roadmap release sprint runner".split(
    " ",
  );
const [cmd, ...args] = process.argv.slice(2);
if (!commands.includes(cmd?.replace("_", "-"))) {
  console.log(
    "Usage: scholar-coordination <cmd> [args...]\nCommands: " +
      commands.join(", "),
  );
  process.exit(["--help", "-h"].includes(cmd) ? 0 : 2);
}
const result = spawnSync(
  process.execPath,
  [join(import.meta.dirname, cmd.replace("-", "_") + ".ts"), ...args],
  { stdio: "inherit" },
);
process.exitCode = result.status ?? 1;
