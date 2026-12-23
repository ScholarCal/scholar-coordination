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

// Each command declares its positional arguments and options. # marks an
// integer, ? a switch, and ! an option that must be supplied.
export function parseCommand(
  commands: Record<string, string>,
  argv: string[],
  session = false,
) {
  const args = [...argv],
    result: Record<string, any> = {};
  while (args[0]?.match(session ? /^--(repo|session)(=|$)/ : /^--repo(=|$)/)) {
    const opt = args.shift()!,
      key = opt.slice(2).split("=")[0];
    result[key] = opt.includes("=")
      ? opt.slice(opt.indexOf("=") + 1)
      : (args.shift() ?? fail("missing " + opt));
  }
  const cmd = args.shift();
  if (!cmd || !Object.hasOwn(commands, cmd)) {
    if (cmd === "--help" || cmd === "-h") {
      console.log(
        "Usage: node " +
          basename(process.argv[1]) +
          " [--repo PATH] " +
          (session ? "[--session SESSION] " : "") +
          "<command>\n" +
          Object.entries(commands)
            .map(([k, v]) => "  " + k + " " + v.replaceAll(/[#!?]/g, ""))
            .join("\n"),
      );
      process.exit();
    }
    fail("expected one of " + Object.keys(commands).join(", "));
  }
  result.cmd = cmd;
  const spec = commands[cmd].split(" ").filter(Boolean),
    flags: string[] = [],
    strings: string[] = [];
  const clean = (s: string) => s.replace(/^--/, "").replaceAll(/[#!?]/g, "");
  for (const s of spec)
    if (s.startsWith("--")) (s.includes("?") ? flags : strings).push(clean(s));
  const { values, positionals } = options(
    cmd + " " + commands[cmd].replaceAll(/[#!?]/g, ""),
    strings,
    flags,
    args,
  );
  for (const s of spec) {
    const optional = s.startsWith("[") && s.endsWith("]");
    const key = optional ? s.slice(1, -1) : clean(s),
      v = s.startsWith("--") ? values[key] : positionals.shift();
    if (
      !optional &&
      v === undefined &&
      (!s.startsWith("--") || s.endsWith("!"))
    )
      fail("missing " + key);
    result[key.replaceAll("-", "_")] =
      v === undefined
        ? s.endsWith("?")
          ? false
          : undefined
        : s.includes("#")
          ? integer(v)
          : v;
  }
  if (positionals.length) fail("unexpected argument: " + positionals[0]);
  return result;
}
export function runCli(main: () => unknown) {
  try {
    main();
  } catch (error) {
    console.error(
      "error: " + (error instanceof Error ? error.message : String(error)),
    );
    process.exitCode = 1;
  }
}
