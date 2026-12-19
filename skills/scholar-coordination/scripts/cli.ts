#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { extname, join } from "node:path";
const commands =
  "init state-dir route usage tracker dag work-queue decision adr roadmap release sprint runner".split(
    " ",
  );
const [cmd, ...args] = process.argv.slice(2);
const extension = extname(import.meta.filename);
if (cmd === "--version" || cmd === "-v") {
  const root = extension === ".ts" ? "../../.." : "../..";
  const manifest = join(import.meta.dirname, root, "package.json");
  console.log(JSON.parse(readFileSync(manifest, "utf8")).version);
  process.exit(0);
}
if (!commands.includes(cmd?.replace("_", "-"))) {
  console.log(
    "Usage: scholar-coordination <cmd> [args...]\nCommands: " +
      commands.join(", ") + "\nOptions: --help, --version",
  );
  process.exit(["--help", "-h"].includes(cmd) ? 0 : 2);
}
const result = spawnSync(
  process.execPath,
  [join(import.meta.dirname, cmd.replace("-", "_") + extension), ...args],
  { stdio: "inherit" },
);
process.exitCode = result.status ?? 1;
