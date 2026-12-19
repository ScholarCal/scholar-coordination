import { parseArgs } from "node:util";
import { basename } from "node:path";
export function fail(msg: string): never {
  console.error(basename(process.argv[1]) + ": error: " + msg);
  process.exit(2);
}
export function options(
  usage: string,
  strings: string[],
  flags: string[] = [],
  args = process.argv.slice(2),
) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(
      "Usage: node " +
        basename(process.argv[1]) +
        " " +
        usage +
        "\nOptions: " +
        [...strings, ...flags].map((k) => "--" + k).join(" "),
    );
    process.exit();
  }
  try {
    const options: Record<string, { type: "string" | "boolean" }> = {};
    for (const key of strings) options[key] = { type: "string" };
    for (const key of flags) options[key] = { type: "boolean" };
    const { values, positionals } = parseArgs({
      args,
      options,
      allowPositionals: true,
    });
    return { values: values as Record<string, any>, positionals };
  } catch (e) {
    fail((e as Error).message);
  }
}
export function integer(value: string) {
  if (!/^[+-]?\d+$/.test(value)) fail("invalid integer: " + value);
  return Number(value);
}
