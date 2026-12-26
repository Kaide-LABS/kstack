// The grade inside the real pipeline (fake provider): auto holds the discussion, with its push, on a large full run and on nothing else, and the person is
// told, and in a terminal asked, before it is paid for.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import type { ProcessAssessment } from "../domain/intake.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import type { TextCall } from "../ports/text-provider.ts";
import { MinIntervalLimiter } from "../research/net/http.ts";
import { NoopTrimmer } from "../trim/trimmer.ts";
import { MemoryEventSink } from "./events.ts";
import { fakeModel, researchFetch, samplePrd, tempGitRepo } from "./fixtures.test.ts";
import { runOsaCommand } from "./pipeline.ts";
import type { OsaCommandOptions, OsaDeps } from "./pipeline.ts";
import { processLevelPath } from "./process-level.ts";
import { discussionModel } from "./spec-discussion-fixtures.test.ts";

const RUN_ID = "77777777-7777-4777-8777-777777777777";
const LARGE = { grade: "large", separateParts: 5, unknowns: 4, outsideServices: 1, code: "new", reason: "MODEL WORDS" };
const LIGHT: ProcessAssessment = { level: "light", smallSize: true, easyToReverse: true, riskyAreas: [], declaredPaths: ["src/word-count.ts"], reason: "one small file" };

interface World { readonly discussion?: Record<string, unknown>; readonly pair?: readonly string[]; readonly grade?: unknown; readonly light?: boolean; readonly over?: Partial<OsaCommandOptions>; readonly answer?: string }
async function world(w: World) {
  const repoDir = await tempGitRepo();
  const base = fakeModel({ prd: { ...samplePrd(), ...(w.light === true ? { assumptions: [], processAssessment: LIGHT } : {}), ...(w.grade !== undefined ? { taskGrade: w.grade } : {}) } as never });
  const debate = discussionModel();
  const calls: { purpose: string; prompt: string }[] = [];
  const textCall: TextCall = (provider, req, purpose) => {
    calls.push({ purpose, prompt: req.prompt });
    return purpose.startsWith("spec-debate:") || (purpose === "spec" && req.prompt.includes("=== SETTLED POINTS ===")) ? debate.call(provider, req, purpose) : base.call(provider, req, purpose);
  };
  const events = new MemoryEventSink(RUN_ID);
  const said: string[] = [];
  const asked: string[] = [];
  const deps: OsaDeps = {
    events, textCall, runId: RUN_ID, interactive: w.answer !== undefined,
    io: { show: () => undefined, choose: () => Promise.resolve("cancel" as const), edit: () => Promise.resolve() },
    config: OsaConfig.parse({ providers: { pair: w.pair ?? ["claude-code", "codex-cli"] }, ...(w.discussion === undefined ? {} : { spec: { discussion: w.discussion } }) }),
    say: (line) => void said.push(line),
    ...(w.answer !== undefined ? { nudgeIo: { show: (t: string) => void said.push(t), ask: (q: string) => { asked.push(`${q} after ${calls.map((c) => c.purpose).join(",")}`); return Promise.resolve(w.answer as string); } } } : {}),
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
    drive: { runDispatchFn: () => Promise.reject(new Error("this test must not reach the build stage")) },
  };
  const report = await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: w.answer === undefined, json: false, build: false, ...w.over }, deps);
  assert.equal(report.ok, true, report.problems.join(" | "));
  const record = JSON.parse(await readFile(processLevelPath(repoDir, RUN_ID), "utf8")) as { task_grade?: { grade: string }; discussion_choice?: string };
  return { repoDir, report, said, asked, record, recordText: JSON.stringify(record), events: events.names() as readonly string[], purposes: calls.map((c) => c.purpose), intakePrompt: calls[0]?.prompt ?? "", // One per debater: the fake debaters leave the push's fields out, so each is asked once more.
    debates: [...new Map(calls.filter((c) => c.purpose === "spec-debate:brainstorm").map((c) => [/you are D(\d)/.exec(c.prompt)?.[1], c])).values()], tldr: (report.tldr ?? []).join("\n"), warnings: report.warnings.join("\n") };
}
const pushed = (prompt: string): boolean => prompt.includes('"firstCheck"');

test("auto, large and full: one intake call, the person is told first, the debate is held with its push, and the grade is kept without the model's words", async () => {
  const r = await world({ grade: LARGE });
  assert.equal(r.purposes.filter((p) => p === "intake").length, 1, "no extra call for the grade");
  assert.match(r.intakePrompt, /taskGrade/);
  assert.equal(r.debates.length, 2);
  assert.ok(r.debates.every((d) => pushed(d.prompt)), "the push comes with it");
  assert.equal(r.said.length, 1);
  assert.match(r.said[0] as string, /^\*\*Task size:\*\* large .*2 AIs will debate the plan .*costs more.*\(--discussion off changes that/);
  assert.match(r.tldr, /\*\*Task size:\*\* large .*The AIs debated the plan before the spec was written\./);
  assert.equal(r.record.task_grade?.grade, "large");
  assert.doesNotMatch(r.recordText, /MODEL WORDS|word counter/);
});

test("auto and not large, or with no usable grade: no debate, no debate event, and the run goes on", async () => {
  for (const grade of [{ ...LARGE, grade: "medium" }, { ...LARGE, unknowns: 0, separateParts: 1 }, "nonsense", undefined]) {
    const r = await world(grade === undefined ? {} : { grade });
    assert.equal(r.debates.length, 0, JSON.stringify(grade));
    assert.ok(!r.events.some((e) => e.startsWith("spec_discussion")));
    assert.match(r.tldr, /\*\*Task size:\*\* medium .*only done for large tasks/);
  }
});

test("auto and large on a light run: no debate", async () => {
  const r = await world({ grade: LARGE, light: true });
  assert.equal(r.debates.length, 0);
  assert.match(r.tldr, /this is a light run/);
});

test("push: false is respected with auto; an explicit true without a push setting holds the debate on any size, without the push, as before", async () => {
  const no = await world({ grade: LARGE, discussion: { enabled: "auto", push: false } });
  assert.deepEqual(no.debates.map((d) => pushed(d.prompt)), [false, false]);
  const on = await world({ grade: { ...LARGE, grade: "small" }, discussion: { enabled: true } });
  assert.deepEqual(on.debates.map((d) => pushed(d.prompt)), [false, false]);
});

test("one provider: auto writes the one-agent spec and says why once, with the setting; no warning, no event, no error", async () => {
  const r = await world({ grade: LARGE, pair: ["codex-cli", "codex-cli"] });
  assert.equal(r.debates.length, 0);
  assert.equal(r.said.filter((s) => /one provider/.test(s)).length, 1);
  assert.equal(r.tldr.split("\n").filter((l) => /allowSingleProvider/.test(l)).length, 1);
  assert.doesNotMatch(r.warnings, /discussion|debate/);
  assert.ok(!r.events.some((e) => e.startsWith("spec_discussion")));
  const explicit = await world({ grade: LARGE, pair: ["codex-cli", "codex-cli"], discussion: { enabled: true } });
  assert.ok(explicit.events.includes("spec_discussion_fallback"), "an explicit true reports it as it always did");
});

test("off: no grade is asked for, kept or shown, whatever the model answers; the calls, events and spec hash are those of a run without a grade", async () => {
  const off = await world({ discussion: { enabled: false } });
  const volunteered = await world({ discussion: { enabled: false }, grade: LARGE });
  for (const r of [off, volunteered]) {
    assert.equal(r.debates.length, 0);
    assert.deepEqual(r.said, []);
    assert.doesNotMatch(r.intakePrompt, /taskGrade/);
    assert.doesNotMatch(r.recordText, /task_grade|discussion_choice/);
    assert.doesNotMatch(r.tldr, /Task size|debate/);
  }
  // The research calls run side by side, so only their set is fixed; the others come in a fixed order.
  const inOrder = (p: readonly string[]): string[] => p.filter((x) => !x.startsWith("research:"));
  assert.deepEqual(inOrder(volunteered.purposes), inOrder(off.purposes));
  assert.deepEqual([...volunteered.purposes].sort(), [...off.purposes].sort());
  assert.equal(volunteered.report.spec_gate?.spec_gate_sha256, off.report.spec_gate?.spec_gate_sha256);
});

test("--discussion wins over the grade and the config, and is kept with the run", async () => {
  const off = await world({ grade: LARGE, over: { discussion: "off" } });
  assert.equal(off.debates.length, 0);
  assert.equal(off.record.discussion_choice, "off");
  const on = await world({ discussion: { enabled: false }, over: { discussion: "on" } });
  assert.equal(on.debates.length, 2);
  assert.ok(on.debates.every((d) => pushed(d.prompt)));
});

test("in a terminal the person is asked once, after the plan and before anything else is paid for; no skips the debate, Enter holds it", async () => {
  const no = await world({ grade: LARGE, answer: "n" });
  assert.deepEqual(no.asked, ["Hold this debate? (Y/n) after intake"]);
  assert.equal(no.debates.length, 0);
  assert.equal(no.record.discussion_choice, "off");
  const enter = await world({ grade: LARGE, answer: "" });
  assert.equal(enter.debates.length, 2);
  const medium = await world({ grade: { ...LARGE, grade: "medium" }, answer: "n" });
  assert.deepEqual(medium.asked, [], "nothing to pay for, nothing to ask");
});

test("a run that stops at its plan returns the grade and the line, and pays for nothing more", async () => {
  const plan = await world({ grade: LARGE, over: { stopAfterPlan: true } });
  assert.deepEqual([plan.report.task_size?.grade, plan.report.task_size?.discussion, plan.report.task_size?.change], ["large", true, "off"]);
  assert.deepEqual(plan.said, [], "a plan returns its line in the report");
  await assert.rejects(stat(`${plan.repoDir}/runs/${RUN_ID}/spec-discussion`));
});
