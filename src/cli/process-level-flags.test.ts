// The --level and --accept-light-risk flags: a light level with its acknowledgement parses, and an acknowledgement without light is a usage error.

import { test } from "node:test";
import assert from "node:assert/strict";
import { UsageError } from "../domain/errors.ts";
import { parseArgs, terminalDeps } from "./main.ts";

test("--level light and --accept-light-risk parse onto the osa command", () => {
  const command = parseArgs(["node", "osa", "make a word counter", "--yes", "--level", "light", "--accept-light-risk"]);
  assert.equal(command.kind, "osa");
  if (command.kind !== "osa") return;
  assert.equal(command.level, "light");
  assert.equal(command.acceptLightRisk, true);
  assert.equal(command.acceptLightRiskBy, "flag");
});

test("--level full parses with no acknowledgement", () => {
  const command = parseArgs(["node", "osa", "make a word counter", "--level", "full"]);
  if (command.kind !== "osa") assert.fail("expected an osa command");
  assert.equal(command.level, "full");
  assert.equal(command.acceptLightRisk, undefined);
});

test("--accept-light-risk without --level light is a usage error", () => {
  assert.throws(() => parseArgs(["node", "osa", "make a word counter", "--accept-light-risk"]), (e: unknown) => e instanceof UsageError && /only valid with --level light/.test(e.message));
  assert.throws(() => parseArgs(["node", "osa", "make a word counter", "--level", "full", "--accept-light-risk"]), UsageError);
});

test("--discussion takes auto, on or off, and is absent when it was not given", () => {
  for (const value of ["auto", "on", "off"] as const) {
    const command = parseArgs(["node", "osa", "make a word counter", "--discussion", value]);
    assert.equal(command.kind === "osa" && command.discussion, value);
  }
  const plain = parseArgs(["node", "osa", "make a word counter"]);
  assert.equal("discussion" in plain, false);
  for (const args of [["--discussion", "yes"], ["--discussion"]]) assert.throws(() => parseArgs(["node", "osa", "make a word counter", ...args]), (e: unknown) => e instanceof UsageError && /auto, on or off/.test(e.message));
});

test("--level takes only light or full", () => {
  assert.throws(() => parseArgs(["node", "osa", "make a word counter", "--level", "medium"]), (e: unknown) => e instanceof UsageError && /light or full/.test(e.message));
  assert.throws(() => parseArgs(["node", "osa", "make a word counter", "--level"]), UsageError);
});

test("the line about the size of the task reaches the terminal as one plain line, and not over stdout", () => {
  const out: string[] = [];
  terminalDeps("r", { write: (t: string) => out.push(t) }).say("**Task size:** large (1 file). 2 AIs will debate the plan.");
  assert.deepEqual(out, ["Task size: large (1 file). 2 AIs will debate the plan.\n"]);
});
