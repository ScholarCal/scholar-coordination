#!/usr/bin/env node
import { existsSync } from "node:fs";
import { join } from "node:path";
import { state_dir } from "./common.ts";
if (["-h", "--help"].includes(process.argv[2]))
  console.log("Usage: node state_dir.ts [repo_path]");
else {
  const sd = state_dir(process.argv[2]);
  console.log(existsSync(join(sd, "routing.json")) ? sd : "missing " + sd);
}
