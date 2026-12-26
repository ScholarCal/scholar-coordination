import { isDeepStrictEqual } from "node:util";
import * as fs from "node:fs";
import { spawnSync } from "node:child_process";
import type { Row } from "./common.ts";
export function isRecord(v: any) {
  return v != null && Object.getPrototypeOf(v) === Object.prototype;
}
export function hasValue(v: any): boolean {
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Set || v instanceof Map) return v.size > 0;
  if (isRecord(v)) return Object.keys(v).length > 0;
  return !!v;
}
export const firstValue = (...values: any[]) =>
  values.find(hasValue) ?? values.at(-1);
export function contains(v: any, k: any): boolean {
  if (Array.isArray(v) && k && typeof k === "object")
    return v.some((x) => isDeepStrictEqual(x, k));
  if (v instanceof Map || v instanceof Set) return v.has(k);
  if (Array.isArray(v) || typeof v === "string") return v.includes(k);
  return Object.hasOwn(v, k);
}
export function valuesOf(v: any): any[] {
  if (Array.isArray(v)) return v;
  if (v?.[Symbol.iterator]) return [...v];
  return Object.keys(v);
}
export const sizeOf = (v: any) =>
  Array.isArray(v) || typeof v === "string"
    ? v.length
    : v instanceof Set || v instanceof Map
      ? v.size
      : Object.keys(v).length;
export const lookup = (v: any, k: any, fallback: any = null) =>
  Object.hasOwn(v, k) ? v[k] : fallback;
export const entries = (v: Row): [any, any][] => Object.entries(v);
export function compare(a: any, b: any): number {
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const c = compare(a[i], b[i]);
      if (c) return c;
    }
    return a.length - b.length;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}
export const byKey = (key: (v: any) => any) => (a: any, b: any) =>
  compare(key(a), key(b));
export function extreme(values: any[], direction: number, fallback: any) {
  return values.length
    ? values.reduce((a, b) => (direction * compare(a, b) > 0 ? a : b))
    : fallback;
}
export const enumerate = (arr: any[], start = 0) =>
  arr.map((x, i) => [i + start, x]);
export const range = (start: number, end?: number) =>
  Array.from(
    { length: end === undefined ? start : end - start },
    (_, i) => i + (end === undefined ? 0 : start),
  );
export const iso = (date: number) => new Date(date).toISOString().slice(0, 10);
export const localDay = () =>
  Date.parse(new Date().toLocaleDateString("sv-SE"));
export const escapeRegex = (s: string) =>
  s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const interpolate = (s: string, fields: Row) =>
  s.replace(/\{(\w+)\}/g, (_, key) => fields[key]);
export function findAll(rx: RegExp, s: string): any[] {
  return Array.from(
    s.matchAll(
      new RegExp(rx.source, rx.flags.includes("g") ? rx.flags : rx.flags + "g"),
    ),
    (m) => (m.length > 2 ? m.slice(1) : m.at(-1)),
  );
}
export function splitOnce(s: string, sep: string) {
  const i = s.indexOf(sep);
  return i < 0 ? [s] : [s.slice(0, i), s.slice(i + sep.length)];
}
export function partition(s: string, sep: string) {
  const [first, rest] = splitOnce(s, sep);
  return [first, rest === undefined ? "" : sep, rest ?? ""];
}
export function trimChars(s: string, chars: string, side: string) {
  let a = 0,
    b = s.length;
  if (side !== "r") while (a < b && chars.includes(s[a])) a++;
  if (side !== "l") while (b > a && chars.includes(s[b - 1])) b--;
  return s.slice(a, b);
}
export const capitalize = (s: string) =>
  s.slice(0, 1).toUpperCase() + s.slice(1).toLowerCase();
export const countOf = (v: any, s: string) =>
  typeof v === "string"
    ? v.split(s).length - 1
    : v.filter((x: any) => x === s).length;
export function formatNumber(v: any, s: string) {
  return s.startsWith("<") ? String(v).padEnd(Number(s.slice(1))) : String(v);
}
export function fileHandle(path: string, mode = "r") {
  if (mode === "w") fs.writeFileSync(path, "");
  return {
    read: () => fs.readFileSync(path, "utf8"),
    write: (text: string) => fs.appendFileSync(path, text),
    *[Symbol.iterator]() {
      yield* this.read().trimEnd().split("\n");
    },
  };
}
export function runProcess(argv: string[], opts: Row) {
  const p = spawnSync(argv[0], argv.slice(1), {
    encoding: "utf8",
    cwd: opts.cwd ?? undefined,
    env: opts.env,
    maxBuffer: 128 * 1024 * 1024,
  });
  if (p.error) throw p.error;
  if (opts.check && p.status !== 0) throw Error(p.stderr || p.stdout);
  return p;
}
/** Replace a JSON file in one step, so a reader never sees half of it. */
export function save(path: string, data: unknown) {
  const tmp = path.replace(/\.json$/, ".tmp");
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, path);
}
export function quote(s: string) {
  return /^[a-zA-Z0-9_@%+=:,./-]+$/.test(s)
    ? s
    : "'" + s.replaceAll("'", "'\"'\"'") + "'";
}
export function round(value: number, digits = 0) {
  const scale = 10 ** digits,
    x = value * scale,
    lo = Math.floor(x);
  return (x - lo === 0.5 ? lo + (lo % 2) : Math.round(x)) / scale;
}
