#!/usr/bin/env node
import { validateRouting } from "./common.ts";
import { jsonLine } from "./common.ts";
import { join } from "node:path";
import {
  describe,
  load_json,
  route_ticket,
  state_dir,
  type Row,
} from "./common.ts";
import { options, fail, integer } from "./args.ts";
const { values: a, positionals } = options(
  "(ticket | --role ROLE) [options]",
  ["role", "issue", "attempt", "previous-lane", "repo"],
  ["json"],
);
if (positionals.length + Number(a.role !== undefined) !== 1)
  fail("provide a ticket or --role");
const attempt = integer(a.attempt ?? "0");
if (attempt < 0) fail("--attempt cannot be negative");
const sd = state_dir(a.repo),
  routing = load_json(join(sd, "routing.json"));
if (!routing) fail("no routing.json in " + sd + "; run init.ts first");
validateRouting(routing.lanes ?? {});
let result: Row;
if (a.role) {
  if (!Object.hasOwn(routing.roles, a.role)) fail("unknown role " + a.role);
  result = describe(routing, routing.roles[a.role]);
} else {
  const modulo = Number(
    load_json(join(sd, "config.json"), {}).exploration_modulo ?? 10,
  );
  const ticket = positionals[0];
  const explore =
    a.issue !== undefined &&
    integer(a.issue) % modulo === 0 &&
    modulo > 0 &&
    ["S", "M"].includes(ticket.split(":")[0]);
  result = route_ticket(routing, ticket, explore, attempt, a["previous-lane"]);
}
if (a.json) console.log(jsonLine(result));
else
  console.log(
    Object.entries(result)
      .filter(
        ([k, v]) =>
          v != null && (routing.lanes || !["provider", "lane"].includes(k)),
      )
      .map(([k, v]) => k + "=" + v)
      .join(" "),
  );
