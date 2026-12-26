import { existsSync } from "node:fs";
import { join } from "node:path";
import { load_json } from "./common.ts";
import { save } from "./utils.ts";

// Who is giving out work. This is separate from `roles.coordinator` in
// routing.json, which names the lane that never receives automatic jobs.
export type Holder = { agent: string; since: number; last_seen: number };
export type Log = { current: Holder | null; history: Holder[] };

/** Another agent that acted this recently may still be giving out work. */
export const ACTIVE_SECONDS = 600;
const HISTORY = 50;
const file = (root: string) => join(root, "coordinator.json");

export function readCoordinator(root: string): Log {
  return load_json(file(root), { current: null, history: [] });
}

/** Decide the next record without touching the disk. */
export function take(
  log: Log,
  agent: string,
  at: number,
  takeover = false,
): Log {
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(agent))
    throw Error("invalid coordinator name: use lowercase letters, digits, - or _");
  const { current, history } = log;
  if (current?.agent === agent)
    return { current: { ...current, last_seen: at }, history };
  if (current && at - current.last_seen < ACTIVE_SECONDS && !takeover) {
    const minutes = Math.max(0, Math.floor((at - current.last_seen) / 60));
    throw Error(
      `${current.agent} was coordinating ${minutes} min ago. Check runner status, then repeat with --takeover if you are replacing it`,
    );
  }
  return {
    current: { agent, since: at, last_seen: at },
    history: current ? [...history, current].slice(-HISTORY) : history,
  };
}

/** Record `agent` as coordinator. Call while holding the queue lock. */
export function takeCoordinator(
  root: string,
  agent: string,
  takeover = false,
  at = Date.now() / 1000,
) {
  const next = take(readCoordinator(root), agent, at, takeover);
  save(file(root), next);
  return next.current!;
}

/** Point a retired queue at the one that replaces it. Its files stay. */
export function retireInto(old: string, target: string) {
  if (old === target) throw Error("a queue cannot replace itself");
  if (!existsSync(join(target, "routing.json")))
    throw Error("no routing.json in " + target);
  save(join(old, "moved.json"), { state_dir: target });
}
