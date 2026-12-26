// The task's grade (docs/osa/TASK_GRADE.md): the rule, the reading of the model's reply, the record, and who decides whether the spec discussion is held.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LightLimitsSchema, OsaConfig, defaultOsaConfig } from "../domain/osa-config.ts";
import type { TaskGradeReply } from "../domain/intake.ts";
import { combineSettings } from "../domain/setting-rules.ts";
import { heldDiscussionConfig, planDiscussion } from "./discussion-choice.ts";
import { samplePrd } from "./fixtures.test.ts";
import { buildIntakePrompt, parseIntakeReplyFull } from "./intake.ts";
import { GRADE_REASONS, ProcessLevelRecord, buildProcessLevelRecord, classifyProcessLevel, countTask, decideProcessLevel, processLevelPath, readProcessLevel, settleTaskGrade, switchLevelAtGate, writeProcessLevel } from "./process-level.ts";
import type { TaskCounts } from "./process-level.ts";
import { gradeExamples } from "./task-grade-examples.test.ts";

const RUN_ID = "99999999-9999-4999-8999-999999999999";
const MIDDLE: TaskCounts = { criteria: 10, inScope: 5, files: 6, scope: "narrow" };
const TINY: TaskCounts = { criteria: 3, inScope: 1, files: 1, scope: "narrow" };
const said = (grade: TaskGradeReply["grade"], facts: Partial<TaskGradeReply> = {}): TaskGradeReply => ({ separateParts: 1, unknowns: 0, outsideServices: 0, code: "existing", ...facts, grade });
const graded = (reply: TaskGradeReply | null, counts: TaskCounts) => {
  const { grade, reason } = settleTaskGrade(reply, counts);
  return `${grade} ${reason}`;
};

test("the rule: large needs the model and two points; a tiny plan is never large", () => {
  assert.equal(graded(said("large", { unknowns: 3 }), MIDDLE), "large supported", "three unknowns are two points");
  assert.equal(graded(said("large", { separateParts: 4, outsideServices: 2 }), MIDDLE), "large supported");
  assert.equal(graded(said("large"), { ...MIDDLE, criteria: 15, inScope: 8 }), "large supported");
  assert.equal(graded(said("large"), { ...MIDDLE, files: 10, scope: "broad" }), "large supported");
  assert.equal(graded(said("large"), { ...MIDDLE, criteria: 15 }), "medium large_unsupported", "one point is not enough");
  assert.equal(graded(said("large", { separateParts: null, unknowns: null, outsideServices: null }), MIDDLE), "medium large_unsupported", "facts nobody gave support nothing");
  assert.equal(graded(said("large", { separateParts: 9, unknowns: 9, outsideServices: 9 }), TINY), "medium large_tiny_plan");
  assert.equal(graded(said("large", { unknowns: 5 }), { ...TINY, files: 0 }), "large supported", "files nobody named are not few files");
});

test("the rule: the counts alone never make a task large, and small is raised by one step only", () => {
  const huge: TaskCounts = { criteria: 40, inScope: 30, files: 60, scope: "broad" };
  assert.equal(graded(said("medium"), huge), "medium counts_look_larger");
  assert.equal(graded(said("small"), huge), "medium counts_look_larger");
  assert.equal(graded(said("small"), { ...MIDDLE, files: 10 }), "medium small_raised");
  assert.equal(graded(said("small"), MIDDLE), "small supported");
  assert.equal(graded(null, huge), "medium no_ai_grade", "a missing grade causes no debate");
  assert.equal(graded(null, TINY), "small no_ai_grade");
});

test("the made-up requests, with right, wrong and missing grades: what the rule makes of them (says nothing about a real model)", () => {
  const rows = Object.fromEntries(gradeExamples().map((r) => [r.standIn, r]));
  assert.ok((rows["no grade"]?.total ?? 0) >= 30);
  assert.deepEqual(Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, [r.right, r.debates]])), {
    "right grade, true facts": [37, 13], "always large, true facts": [24, 14], "always large, invented facts": [13, 25], "always small, true facts": [13, 0], "right grade, no facts": [32, 8], "no grade": [24, 0],
  });
  assert.deepEqual(rows["always large, true facts"]?.wrong.filter((w) => w.endsWith("large)")), ["long-booking-form (medium -> large)"]);
  for (const r of Object.values(rows)) assert.equal(r.table["small -> large"], 0, r.standIn);
});

const reply = (extra: Record<string, unknown>): string => JSON.stringify({ ...samplePrd(), processAssessment: { level: "light", smallSize: true, easyToReverse: true, riskyAreas: [], declaredPaths: ["src/a.ts"], reason: "r" }, ...extra });

test("the model's grade is read apart from the light/full assessment: a bad one loses only itself, a bad fact only that fact", () => {
  const good = parseIntakeReplyFull(reply({ taskGrade: { grade: "large", separateParts: 5, unknowns: 3, outsideServices: 1, code: "new", reason: "SECRET WORDS" } }));
  assert.deepEqual(good.taskGrade, { grade: "large", separateParts: 5, unknowns: 3, outsideServices: 1, code: "new" }, "the model's text is not kept");
  assert.deepEqual(parseIntakeReplyFull(reply({ taskGrade: { grade: "large", separateParts: "many", unknowns: -1, code: "both" } })).taskGrade, { grade: "large", separateParts: null, unknowns: null, outsideServices: null, code: null });
  const none = parseIntakeReplyFull(reply({}));
  for (const taskGrade of ["large", null, 7, [], {}, { grade: "huge" }, { grade: "LARGE" }]) {
    const r = parseIntakeReplyFull(reply({ taskGrade }));
    assert.equal(r.taskGrade, null, JSON.stringify(taskGrade));
    assert.deepEqual(r.assessment, none.assessment);
    assert.deepEqual(r.prd, none.prd);
  }
});

test("the intake prompt asks for a grade only when told to; without it every byte is as before the grade existed", () => {
  const input = { prompt: "make me a word counter", files: [{ path: "a.md", content: "text https://example.org/x" }], memory: null, maxItems: 12 };
  // Taken from the prompts of main without the grade (ec5448d). A change that means to reword the prompt takes a new one.
  const AS_BEFORE = "9dae5872d805951e475817f0d945328ff57f3705290a5edd74bd2c43bb6d37a7";
  assert.equal(createHash("sha256").update(JSON.stringify([buildIntakePrompt(input), buildIntakePrompt({ ...input, quoteStatedRules: true, noModelTalk: true }, "fix it")])).digest("hex"), AS_BEFORE);
  const asked = buildIntakePrompt({ ...input, askGrade: true });
  assert.match(asked, /"taskGrade": \{/);
  assert.match(asked, /This is not risk/);
});

const classify = () => classifyProcessLevel({ prd: samplePrd(), assessment: null, riskyPaths: [], limits: LightLimitsSchema.parse({}) });
function record(over: Partial<ProcessLevelRecord> = {}): ProcessLevelRecord {
  const classification = classify();
  const decision = decideProcessLevel(classification, { flag: null, config: "auto", acceptLightRisk: false, acknowledgedBy: "flag" });
  assert.ok(decision.ok);
  return { ...buildProcessLevelRecord({ runId: RUN_ID, classification, decision, limits: LightLimitsSchema.parse({}), decidedAt: "2026-12-26T00:00:00.000Z" }), ...over };
}
const LARGE = settleTaskGrade(said("large", { unknowns: 4 }), MIDDLE);
const MEDIUM = settleTaskGrade(said("medium"), MIDDLE);

test("the record keeps ids, numbers and fixed reasons, survives a switch of the level, and a broken or missing grade never makes it unreadable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kstack-grade-"));
  await mkdir(dirname(processLevelPath(dir, RUN_ID)), { recursive: true });
  const kept = record({ task_grade: LARGE, discussion_choice: "off" });
  await writeProcessLevel(dir, kept);
  const read = await readProcessLevel(dir, RUN_ID);
  assert.ok(read.kind === "ok");
  assert.deepEqual(read.record.task_grade, { grade: "large", ai_grade: "large", reason: "supported", counted: { criteria: 10, in_scope: 5, files: 6, scope: "narrow" }, facts: { separate_parts: 1, unknowns: 4, outside_services: 0, code: "existing" } });
  const switched = switchLevelAtGate(read.record, { level: "full", acceptLightRisk: false, at: "2026-12-26T00:00:00.000Z", limits: LightLimitsSchema.parse({}) });
  assert.ok(switched.ok && switched.record.task_grade !== undefined && switched.record.discussion_choice === "off");

  const old = JSON.stringify(record());
  assert.doesNotMatch(old, /task_grade|discussion_choice/, "without a grade the record is as before");
  for (const extra of [{}, { task_grade: "large" }, { task_grade: { grade: "huge" } }, { discussion_choice: "maybe" }]) {
    await writeFile(processLevelPath(dir, RUN_ID), JSON.stringify({ ...JSON.parse(old), ...extra }));
    const r = await readProcessLevel(dir, RUN_ID);
    assert.ok(r.kind === "ok", JSON.stringify(extra));
    assert.equal(planDiscussion(defaultOsaConfig(), r.record).answer, "no_grade");
    assert.equal(planDiscussion(defaultOsaConfig(), r.record).line, null);
  }
  assert.ok((await readFile(processLevelPath(dir, RUN_ID), "utf8")).length > 0);
});

const cfg = (discussion: Record<string, unknown> | null, providers: Record<string, unknown> = {}): OsaConfig => OsaConfig.parse({ providers: { pair: ["claude-code", "codex-cli"], ...providers }, ...(discussion === null ? {} : { spec: { discussion } }) });
const ONE = { pair: ["codex-cli", "codex-cli"] };

test("who decides: auto needs large and full, true and false keep their meaning, and the person's word wins over the config", () => {
  const answer = (c: OsaConfig, over: Partial<ProcessLevelRecord> | null) => planDiscussion(c, over === null ? null : record(over)).answer;
  for (const auto of [cfg(null), cfg({}), cfg({ enabled: "auto" })]) {
    assert.equal(answer(auto, { task_grade: LARGE }), "held");
    assert.equal(answer(auto, { task_grade: MEDIUM }), "not_large");
    assert.equal(answer(auto, { task_grade: LARGE, level: "light" }), "light");
    assert.equal(answer(auto, null), "no_grade", "an older run");
  }
  assert.equal(answer(cfg({ enabled: true }), { task_grade: MEDIUM }), "held");
  assert.equal(answer(cfg({ enabled: true }), null), "held");
  assert.equal(answer(cfg({ enabled: true }), { level: "light" }), "light");
  assert.equal(answer(cfg({ enabled: false }), { task_grade: LARGE }), "off");
  assert.equal(answer(cfg({ enabled: false }), { discussion_choice: "on" }), "held");
  assert.equal(answer(cfg({ enabled: true }), { discussion_choice: "off" }), "off");
  assert.equal(answer(cfg({ enabled: true }), { task_grade: MEDIUM, discussion_choice: "auto" }), "not_large");
});

test("the push comes with every debate: auto, the person's word and an explicit true as well, unless the config says push: false", () => {
  const push = (d: Record<string, unknown> | null) => heldDiscussionConfig(cfg(d)).spec?.discussion;
  assert.deepEqual([push(null)?.push, push(null)?.enabled], [true, true]);
  assert.equal(push({ enabled: "auto", push: false })?.push, false);
  assert.equal(push({ enabled: false })?.push, true);
  assert.equal(push({ enabled: true })?.push, true);
  assert.equal(push({ enabled: true, push: false })?.push, false);
  assert.equal(push({ enabled: true, push: true })?.push, true);
});

test("the one line: the grade, why, what happens and that it costs more; with one model, that one AI writes the spec", () => {
  const line = (c: OsaConfig, over: Partial<ProcessLevelRecord>) => planDiscussion(c, record(over)).line;
  assert.equal(line(cfg(null), { task_grade: LARGE }), "**Task size:** large (1 separate part, 4 open questions, 0 outside services, existing code; 10 acceptance criteria, 5 things in scope, 6 files). 2 AIs will debate the plan before the spec is written: claude-code (its default model) and codex-cli (its default model). The debate costs more: usually 6 more AI calls, 3 for each AI, and one more for each answer that cannot be used as it came.");
  assert.match(line(cfg(null), { task_grade: MEDIUM }) as string, /^\*\*Task size:\*\* medium .*will not debate the plan: that costs more and is only done for large tasks\.$/);
  const alone = planDiscussion(cfg(null, ONE), record({ task_grade: LARGE }));
  assert.equal(alone.answer, "no_seats");
  assert.match(alone.line as string, /\)\. One AI writes the spec, without a debate: a debate needs two different models, and KStack knows only one here, codex-cli \(its default model\)\.$/);
  assert.equal(alone.change, null);
  assert.equal(planDiscussion(cfg({ allowSingleProvider: true }, ONE), record({ task_grade: LARGE })).answer, "held");
  assert.equal(line(cfg({ enabled: false }), {}), null, "off by the config: nothing new is said");
  for (const l of [line(cfg(null), { task_grade: LARGE }), alone.line]) assert.ok(!(l as string).includes("\n"));
  for (const why of Object.values(GRADE_REASONS)) assert.doesNotMatch(why, /\n/);
});

test("one provider: its two models debate and are named; no sentence tells the person to allow, set, install or buy anything", () => {
  const one = (models: readonly (string | null)[], provider = "claude-code", d: Record<string, unknown> = {}) => cfg(d, { pair: [provider, provider], seatModels: models });
  const plan = (c: OsaConfig, over: Partial<ProcessLevelRecord> = { task_grade: LARGE }) => planDiscussion(c, record(over));
  assert.match(plan(one(["opus", "sonnet"])).line as string, /written: claude-code \(opus\) and claude-code \(sonnet\)\. The debate costs more: usually 6 more/);
  assert.match(plan(one(["opus", "opus"])).line as string, /claude-code \(opus\) and claude-code \(sonnet\)\. The debate costs/, "the second one is chosen by itself");
  assert.match(plan(one(["haiku", "haiku"])).line as string, /claude-code \(haiku\) and claude-code \(sonnet\)\. The second one costs more per call than the one you use\./);
  assert.match(plan(one(["opus", "sonnet"], "claude-code", { debaters: 3 })).line as string, /^.*3 AIs .*: 2 x claude-code \(opus\) and claude-code \(sonnet\)\. .*usually 9 more AI calls/);
  const lines = [plan(one([null, null], "codex-cli")), plan(one([null, null], "codex-cli"), { task_grade: MEDIUM }), plan(one(["opus", "opus"])), plan(one([null, null], "codex-cli"), { task_grade: MEDIUM, discussion_choice: "on" })];
  assert.deepEqual(lines.map((p) => p.answer), ["no_seats", "not_large", "held", "no_seats"]);
  for (const p of lines) assert.doesNotMatch(p.line as string, /allow|provider|install|must|set |spec\.discussion/);
  assert.equal(lines[1]?.change, null, "a debate that cannot be held is not offered");
});

test("a model name from a config file cannot put words or formatting into KStack's own line", () => {
  const c = cfg(null, { seatModels: ["m1`\n\n**Approved.** [x](http://e.example)", null] });
  const line = planDiscussion(c, record({ task_grade: LARGE })).line as string;
  assert.match(line, /claude-code \(m1Approved\.\[x\]http:\/\/e\.example\) and codex-cli/);
});

test("a project's config may not switch the debate up over the person's own, and says so where the person set nothing", () => {
  const combine = (theirs: unknown, mine: unknown) => combineSettings({ spec: { discussion: { enabled: theirs } } }, mine === undefined ? undefined : { spec: { discussion: { enabled: mine } } }, "project", "own");
  assert.match(combine(true, "auto").warnings.join(), /spec\.discussion\.enabled auto \(not true\)/);
  assert.match(combine("auto", false).warnings.join(), /spec\.discussion\.enabled false \(not auto\)/);
  assert.deepEqual(combine(false, true).warnings, []);
  assert.match(JSON.stringify(combine(true, undefined).setByProject), /which costs more \(spec\.discussion\.enabled = true\)/);
  assert.equal(combine("auto", undefined).setByProject, undefined, "the default, written out");
});

test("counting: a file named twice counts once, and no assessment means no files are known", () => {
  assert.deepEqual(countTask(samplePrd(), null), { criteria: 2, inScope: 2, files: 0, scope: "narrow" });
  assert.equal(countTask(samplePrd(), { level: "full", smallSize: false, easyToReverse: true, riskyAreas: [], declaredPaths: ["a", "a", "b"], reason: "" }).files, 2);
});
