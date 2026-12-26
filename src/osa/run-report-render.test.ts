// The terminal text for each end state of a run: finished, unverified, stopped at the approval gate, cancelled, failed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { ExitCode } from "../domain/errors.ts";
import { endStateOf, renderOsaRunReport } from "./pipeline.ts";
import type { OsaRunReport } from "./pipeline.ts";

const ID = "11111111-1111-4111-8111-111111111111";

function report(over: Partial<OsaRunReport> = {}): OsaRunReport {
  return {
    schema_version: 1, generated_at: "2026-01-01T00:00:00.000Z", run_id: ID, ok: true, exit_code: 0, stage: "done", lock: "locked", prd_path: null, prd_sha256: null,
    assumptions: { risky: 0, safe: 1, defaulted: 0 }, research: null, spec: null, spec_gate: null, tldr: ["## Ready to build?", "**What you're asking for:**"],
    build: { ok: true, exit_code: 0, phases_run: 2, final_state: "D3_BUILD_COMPLETE_PRESENT" }, agents: null, summary_path: `runs/${ID}/summary.md`, warnings: [], problems: [], ...over,
  };
}

test("finished OK: says so, with no stop wording and no approval question", () => {
  const text = renderOsaRunReport(report({ tests: { state: "passed", reason: null } }));
  assert.match(text, /^harnessify run -- FINISHED OK \(run 1111/);
  assert.doesNotMatch(text, /STOPPED|FAILED|Ready to build|Next:/);
});

test("failed build: names the stage, the first problem line, the exit code and the next command; never 'locked' or 'Ready to build?'", () => {
  const text = renderOsaRunReport(report({ ok: false, exit_code: ExitCode.RUN_HALTED, stage: "build", build: { ok: false, exit_code: 11, phases_run: 1, final_state: "D1_RUN_ERRORED" }, problems: ["phase 2 dispatch failed\nsecond line", "later problem"] }));
  const lines = text.split("\n");
  assert.equal(lines[0], `harnessify run -- FAILED while building (exit 11, run ${ID})`);
  assert.equal(lines[1], "First problem: phase 2 dispatch failed");
  assert.equal(lines[2], `Next: harnessify resume ${ID}`);
  assert.doesNotMatch(text, /locked|Ready to build|STOPPED \(/);
  assert.doesNotMatch(text, /later problem[\s\S]*later problem/);
});

test("stopped at the approval gate (risky items, unattended): says nothing was built and how to go on", () => {
  const text = renderOsaRunReport(report({ ok: false, exit_code: ExitCode.PRD_LOCK_REFUSED, stage: "spec", build: null, problems: ["Risky assumptions need a person."] }));
  assert.match(text, /^harnessify run -- STOPPED AT THE APPROVAL GATE, nothing was built \(exit 19, run /);
  assert.match(text, /First problem: Risky assumptions need a person\./);
  assert.match(text, /Next: run again in a terminal .* --yes --accept-risky/);
});

test("cancelled: says cancelled, that nothing further was started, and the carry-on for a build", () => {
  const atGate = renderOsaRunReport(report({ ok: false, exit_code: ExitCode.LOCK_CANCELLED, stage: "spec", build: null, lock: "cancelled", problems: ["Cancelled at the lock; nothing was run."] }));
  assert.match(atGate, /^harnessify run -- CANCELLED \(exit 22/);
  assert.doesNotMatch(atGate, /FAILED|STOPPED/);
  const midBuild = renderOsaRunReport(report({ ok: false, exit_code: ExitCode.RUN_CANCELLED, stage: "build", build: { ok: false, exit_code: 25, phases_run: 1, final_state: "D1_RUN_ERRORED" } }));
  assert.match(midBuild, /CANCELLED \(exit 25/);
  assert.match(midBuild, /Nothing further was started; work done so far is kept\./);
  assert.match(midBuild, new RegExp(`Next: harnessify resume ${ID}`));
});

test("unverified: a finished build whose tests were not run or were inconclusive says so plainly and never reads as a pass", () => {
  for (const view of ["unverified", "flaky", "not recorded"] as const) {
    const ended = report({ tests: { state: view, reason: "why" } });
    const text = renderOsaRunReport(ended);
    assert.match(text, /^harnessify run -- FINISHED, TESTS NOT VERIFIED/, view);
    assert.match(text, /Tests: NOT verified \(/, view);
    assert.doesNotMatch(text, /FINISHED OK|tests: passed|Tests: passed/i, view);
    assert.equal(endStateOf(ended), "unverified");
  }
  assert.equal(endStateOf(report()), "unverified", "a report that says nothing about tests is not a pass");
  assert.equal(endStateOf(report({ build: null })), "finished", "a run with no build has no tests to verify");
});

test("a failed final check is reported as failed at the final check, with the summary to read", () => {
  const text = renderOsaRunReport(report({ ok: false, exit_code: ExitCode.APPLICATION_CHECK_FAILED, stage: "verify", problems: ["1 requirement not met"] }));
  assert.match(text, /FAILED at the final check \(exit 24/);
  assert.match(text, /Next: read runs\/.*summary\.md/);
  assert.doesNotMatch(text, /harnessify resume/);
});
