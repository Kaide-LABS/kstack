import assert from "node:assert/strict";
import { test } from "node:test";
import { endOfRun } from "./chat-text.ts";

test("a plan's reason that names a command is shown whole in the end report, and KStack's own command advice is still left out", () => {
  const quoted = 'Phase 1 is built one part after the other, not two parts at the same time, because the plan found no sound way to cut the work in two: "both parts change what osa_build does. src/a.ts holds it".';
  const out = endOfRun(["harnessify run -- FINISHED OK", "Warnings:", `  - ${quoted}`, "  - The files are kept. Call osa_status to see them."].join("\n"));
  assert.ok(out.includes(`  - ${quoted}`), out);
  assert.ok(out.includes("  - The files are kept.") && !out.includes("osa_status"), out);
});
