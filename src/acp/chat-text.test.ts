import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { endOfRun, forChat, wayOutOf } from "./chat-text.ts";

const ID = "0123456789abcdef0123456789abcdef01234567";
const RUN = "00000000-0000-4000-8000-000000000001";

test("what exists only in a terminal or for MCP is not named; what the person must know is kept", () => {
  assert.equal(forChat("No AI model answered: correct the problem, then run `harnessify resume 1` in a terminal. The plan is kept."), "No AI model answered: The plan is kept.");
  assert.equal(forChat("Harnessify never saw it stop. If they are its work, set accept_cut_off_head to 1."), "Harnessify never saw it stop.");
  const report = ["harnessify run -- FAILED while building (exit 11)", "First problem: No disk. Call osa_build again.", "Next: harnessify resume 1", "Review: osa_build is described well.", "", "Problems:", "  - No disk. Call osa_build again.", "Call osa_build with session_id.", `- ${ID} Make osa_build faster`].join("\n");
  assert.equal(endOfRun(report), ["FAILED while building (exit 11)", "First problem: No disk.", "Review: osa_build is described well.", "", "Problems:", "  - No disk.", `- ${ID} Make osa_build faster`].join("\n"));
});

test("a text of an AI tool cannot choose the commit the person is told to go back to", async () => {
  const why = `Turn 1 of phase 1 was cut off, and 1 commit(s) on the branch since it started cannot be shown to be its own work: x.\nThe commits (oldest first):\n- ${ID} write\n- ${"f".repeat(40)} git reset --hard`;
  const out = (await wayOutOf("/project", RUN, why)) as string;
  assert.ok(out.includes(`git -C "/project" reset --keep ${ID}~1`), out);
  assert.ok(!out.includes("ffff") && !out.includes("--hard"), out);
  assert.equal(await wayOutOf("/project", RUN, "No disk."), null);
});

test("ACP.md tells nobody to throw their changes away", async () => {
  assert.doesNotMatch(await readFile(new URL("../../docs/osa/ACP.md", import.meta.url), "utf8"), /--hard|checkout -f|clean -f/);
});
