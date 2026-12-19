import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
export function temporary() {
  const name = mkdtempSync(join(tmpdir(), "sc-test-"));
  return {
    name,
    cleanup: () => rmSync(name, { recursive: true, force: true }),
  };
}
