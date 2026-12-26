// SS4: the plain-language summary is built from recorded facts. A carried-on run fixture: stage 1 finished in an earlier session, stage 2 ran its full suite, had one
// NEW failing test, and its reviewer never ran; the model's stage note claims the opposite on every count.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultOsaConfig } from "../domain/osa-config.ts";
import type { RunResult } from "../dispatch/run-loop.ts";
import { NoopTrimmer } from "../trim/trimmer.ts";
import { MemoryEventSink } from "./events.ts";
import { samplePrd, scriptedTextCall, tempGitRepo } from "./fixtures.test.ts";
import { contradictsRecordedFacts, recordedFactsFor, reviewLine, runStep14, testsLine, type RecordedFacts } from "./step14.ts";
import { renderRunSummary, type RunSummaryInput } from "./summary.ts";
import { recordSessionTokens, tokenTotalsPath } from "./token-totals.ts";
import { emptyTally } from "./tokens.ts";

const RUN = "12121212-1212-4212-8212-121212121212";
const PHASE_RUN = "34343434-3434-4434-8434-343434343434";

const executorOnly: RunResult = {
  ok: false,
  exitCode: 26,
  turns: [{ turnIndex: 0, archetype: "executor", provider: "claude-code", status: "completed", continuityVerdict: null, retried: false }],
  halt: null,
  problems: [],
  warnings: [],
  tests: { state: "not_passed", commit: "b".repeat(40), reason: "failed (new; new: counts words)" },
};
const withReviewer: RunResult = {
  ...executorOnly,
  turns: [...executorOnly.turns, { turnIndex: 1, archetype: "reviewer", provider: "codex-cli", status: "completed", continuityVerdict: "CONTINUED", retried: false }],
};

const FACTS: RecordedFacts = recordedFactsFor(executorOnly, testsLine(executorOnly.tests, "gate"), 2_000_000);

test("the Review line comes from the turn ledger: a reviewer that never ran is said so, one that ran with a failing suite says it was told", () => {
  assert.match(reviewLine(executorOnly), /did not run/);
  assert.match(reviewLine(withReviewer), /was told the tests did not pass/);
  assert.equal(reviewLine({ ...withReviewer, tests: { state: "passed", commit: "a".repeat(40), reason: null } }), "Review: a different AI reviewed this stage.");
});

test("recorded facts: full suite ran, not failing before the build for a new failure, no reviewer, configured cap", () => {
  assert.equal(FACTS.fullSuiteRan, true);
  assert.equal(FACTS.failingBeforeBuild, false, "a new failure is not 'already failing'");
  assert.equal(FACTS.reviewRan, false);
  assert.equal(FACTS.tokenCap, 2_000_000);
  const pre = recordedFactsFor({ ...executorOnly, tests: { state: "not_passed", commit: "b".repeat(40), reason: "failed (pre-existing)" } }, null, null);
  assert.equal(pre.failingBeforeBuild, true);
  assert.equal(recordedFactsFor({ ...executorOnly, tests: { state: "unverified", commit: null, reason: "x" } }, null, null).fullSuiteRan, false);
});

test("each claim the facts contradict is found; the true versions are not flagged", () => {
  assert.match(contradictsRecordedFacts("The full set of tests was not run, only some of it.", FACTS) ?? "", /full set of tests was not run/);
  assert.match(contradictsRecordedFacts("The full test suite was never run in one go.", FACTS) ?? "", /full set/);
  assert.match(contradictsRecordedFacts("Two tests were already failing before this stage.", FACTS) ?? "", /already failing/);
  assert.match(contradictsRecordedFacts("The agents' review found no serious problems.", FACTS) ?? "", /reviewer did not run/);
  assert.match(contradictsRecordedFacts("The run stays under the token ceiling of 115%.", FACTS) ?? "", /token/);
  assert.match(contradictsRecordedFacts("The token limit is 1,500,000 tokens.", FACTS) ?? "", /not the configured one/);
  assert.equal(contradictsRecordedFacts("The token limit is 2,000,000 tokens.", FACTS), null);
  assert.equal(contradictsRecordedFacts("The token limit is 2m tokens.", FACTS), null);
  const noCap = recordedFactsFor(executorOnly, null, null);
  assert.match(contradictsRecordedFacts("The token cap is 2,000,000.", noCap) ?? "", /not the configured one/);
  // True statements pass.
  const reviewed = recordedFactsFor(withReviewer, null, null);
  assert.equal(contradictsRecordedFacts("A reviewer looked at the work and found no serious problems.", reviewed), null);
  const pre = recordedFactsFor({ ...executorOnly, tests: { state: "not_passed", commit: "b".repeat(40), reason: "failed (pre-existing)" } }, null, null);
  assert.equal(contradictsRecordedFacts("The tests were already failing before the build.", pre), null);
  const unverified = recordedFactsFor({ ...executorOnly, tests: { state: "unverified", commit: null, reason: "no command" } }, null, null);
  assert.equal(contradictsRecordedFacts("The full set of tests was not run.", unverified), null);
});

const BAD_NOTE = [
  "## What was built",
  "The word counter.",
  "",
  "## What was decided",
  "The full set of tests was never run in one go.",
  "",
  "## What is uncertain",
  "Some tests were already failing. The agents' review found no serious problems. The token ceiling is 115%.",
  "",
].join("\n");

test("a model note that contradicts the recorded facts is replaced by the deterministic note, and the stage note carries the Tests and Review lines", async () => {
  const repoDir = await tempGitRepo();
  try {
    const events = new MemoryEventSink(RUN);
    const seen: string[] = [];
    const textCall = scriptedTextCall([BAD_NOTE]);
    const r = await runStep14({
      repoDir,
      runId: RUN,
      phaseRunId: PHASE_RUN,
      phase: 2,
      isFinalPhase: false,
      result: executorOnly,
      prd: samplePrd(),
      config: { ...defaultOsaConfig(), providers: { ...defaultOsaConfig().providers, maxRunTokens: 2_000_000 } },
      textCall: (provider, req, purpose) => {
        seen.push(req.prompt);
        return textCall.call(provider, req, purpose);
      },
      events,
      trim: { trimmer: new NoopTrimmer("noop"), events, defaultBudgetTokens: 1000, engineNote: null },
      testsMode: "gate",
    });
    assert.equal(r.summarySource, "deterministic", "the contradicting note was not used");
    assert.doesNotMatch(r.summary, /never run in one go|already failing|found no serious problems|115%/);
    assert.match(r.summary, /reviewer did not run/);
    assert.match(seen[0] ?? "", /RECORDED BY OSA/);
    assert.match(seen[0] ?? "", /configured token limit for this run is 2000000 tokens/);
    assert.match(seen[0] ?? "", /did not run for this stage/);
    const note = await readFile(join(repoDir, "runs", RUN, "step14", "phase-2-summary.md"), "utf8");
    assert.match(note, /^Tests: did not pass at bbbbbbbbbbbb \(failed \(new/m);
    assert.match(note, /^Review: the reviewer did not run for this stage/m);
    assert.equal(r.reviewLine?.startsWith("Review:"), true);
  } finally {
    await rm(repoDir, { recursive: true, force: true });
  }
});

test("a model note that agrees with the facts is kept", async () => {
  const repoDir = await tempGitRepo();
  try {
    const events = new MemoryEventSink(RUN);
    const good = "## What was built\nThe counter.\n\n## What was decided\nWords split on spaces.\n\n## What is uncertain\nOne test fails and was not failing before the build.\n";
    const r = await runStep14({
      repoDir,
      runId: RUN,
      phaseRunId: PHASE_RUN,
      phase: 2,
      isFinalPhase: false,
      result: withReviewer,
      prd: samplePrd(),
      config: defaultOsaConfig(),
      textCall: scriptedTextCall([good]).call,
      events,
      trim: { trimmer: new NoopTrimmer("noop"), events, defaultBudgetTokens: 1000, engineNote: null },
      testsMode: "gate",
    });
    assert.equal(r.summarySource, "model");
  } finally {
    await rm(repoDir, { recursive: true, force: true });
  }
});

test("token totals add across sessions of one run, count a session once, and show in the summary with the configured cap", async () => {
  const dir = await mkdtemp(join(tmpdir(), "osa-token-totals-"));
  try {
    const first = { ...emptyTally(), model_output: 900_000, handoffs: 100_000 };
    const second = { ...emptyTally(), model_output: 200_000, handoffs: 50_000 };
    const a = await recordSessionTokens(dir, RUN, "session-a", first);
    assert.equal(a.total, 1_000_000);
    assert.equal(a.sessions, 1);
    const b = await recordSessionTokens(dir, RUN, "session-b", second);
    assert.equal(b.total, 1_250_000, "the carried-on session adds to the earlier total instead of replacing it");
    assert.equal(b.sessions, 2);
    assert.equal(b.thisSession, 250_000);
    const again = await recordSessionTokens(dir, RUN, "session-b", second);
    assert.equal(again.total, 1_250_000, "the same session is not counted twice");
    assert.ok((await readFile(tokenTotalsPath(dir, RUN), "utf8")).includes("session-a"));
    assert.ok(Math.abs(b.shares.model_output - 1_100_000 / 1_250_000) < 1e-9);

    const base = summaryInput();
    const withCap = renderRunSummary({ ...base, tokens: { total: b.total, sessions: b.sessions, thisSession: b.thisSession, cap: 2_000_000 } });
    assert.match(withCap, /About 1250000 tokens were used in total .* added up over 2 sessions of this run; this session alone used about 250000/);
    assert.match(withCap, /The token limit set for this run is 2000000 tokens \(providers\.maxRunTokens\)/);
    const noCap = renderRunSummary({ ...base, tokens: { total: 5, sessions: 1, thisSession: 5, cap: null } });
    assert.match(noCap, /No token limit is set for this run/);
    assert.doesNotMatch(noCap, /added up over/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function summaryInput(over: Partial<RunSummaryInput> = {}): RunSummaryInput {
  return {
    prd: samplePrd(),
    outcome: "stopped",
    stoppedBecause: "The project's tests did not pass for a finished stage.",
    stages: [
      { phase: 1, ok: true, summary: "## What was built\nStage one." },
      { phase: 2, ok: false, summary: "## What was built\nStage two." },
    ],
    lockedRiskyAssumptions: [],
    specDecisions: [],
    research: { skipped: false, docSources: 1, papers: 0, repos: 0, crossChecked: true, degradedCheck: false },
    warnings: [],
    ...over,
  };
}

test("the run summary of a carried-on run reports each stage's tests and review from the record, and never says every stage was reviewed when one was not", () => {
  const text = renderRunSummary(
    summaryInput({
      testLines: [
        { phase: 1, line: "Tests: passed at aaaaaaaaaaaa." },
        { phase: 2, line: testsLine(executorOnly.tests, "gate") },
      ],
      reviewLines: [
        { phase: 1, line: "Review: a different AI reviewed this stage." },
        { phase: 2, line: reviewLine(executorOnly) },
      ],
    }),
  );
  assert.match(text, /- Stage 1: passed\./);
  assert.match(text, /- Stage 2: did not pass \(failed \(new/);
  assert.match(text, /## Review\n- Stage 1: a different AI reviewed this stage\.\n- Stage 2: the reviewer did not run for this stage/);
  assert.match(text, /A different AI reviewed 1 of 2 build stage\(s\); the others were not reviewed/);
  assert.doesNotMatch(text, /Every build stage was written by one AI and reviewed by a different one/);
  const all = renderRunSummary(summaryInput({ reviewLines: [{ phase: 1, line: "Review: a different AI reviewed this stage." }, { phase: 2, line: "Review: a different AI reviewed this stage." }] }));
  assert.match(all, /Every build stage was written by one AI and reviewed by a different one/);
});
