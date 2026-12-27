// Two builders for real use, step 1 (docs/osa/TWO_BUILDERS_PLAN.md, sections 5 and 6): whole builds through the real pipeline with fake builders and real git.
// One provider is enough; a test that needs both halves waits for the joining; a red first test run gets one repair, whose changes of tests are listed for the
// reviewer by plain code; still red is reviewed and ends as not passed with all work kept. No model runs. The kills are in two-builders-kill.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BuildSession, DEFAULT_SEATS, git, loadMeetingTask, type BuildOutcome, type BuildSpec, type TaskDef } from "../../evals/sw5/lib.ts";
import { inspectMeeting, meetingProblems } from "../../evals/sw5/gate.ts";

const LONG = { timeout: 300_000 };
/** After the review KStack runs the tests once more, on the finished files: the reviewer added its completion marker, so they are not the ones tested before (src/osa/tests-passed.ts). */
const FINAL = "passed";

interface Built {
  readonly outcome: BuildOutcome;
  readonly session: BuildSession;
  readonly events: readonly string[];
  /** The prompt of the first turn of each kind. */
  readonly prompt: (who: "a" | "b" | "repair" | "review") => string;
}

async function build(t: { after: (fn: () => Promise<void>) => void }, task: TaskDef, more: Partial<BuildSpec> = {}, told?: BuildSpec["onEvent"]): Promise<Built> {
  const events: string[] = [];
  const session = new BuildSession({ task, parts: 2, parallel: true, mode: "fake", seats: DEFAULT_SEATS, oneProvider: true, onEvent: (e, data) => (events.push(e), told?.(e, data)), ...more });
  t.after(() => session.cleanup());
  await session.prepare();
  await session.invoke();
  const world = session.world;
  assert.ok(world !== null);
  const prompt: Built["prompt"] = (who) => {
    const at = world.calls.findIndex((c) => (who === "repair" ? c.repair === true : who === "review" ? c.archetype === "reviewer" : c.part === who));
    return world.prompts[at] ?? "";
  };
  return { outcome: await session.outcome(), session, events, prompt };
}

/** The meeting task with other files in its reference solution or its repair. A test that waits imports both halves directly here, so no entry file is missing. */
async function direct(solution: Record<string, string> = {}, repair?: TaskDef["repair"]): Promise<TaskDef> {
  const task = await loadMeetingTask();
  const waiting = (task.solution["src/round-trip.test.ts"] as string).replace('import { fromLine, toLine } from "./index.ts";', 'import { fromLine } from "./from-line.ts";\nimport { toLine } from "./to-line.ts";');
  return { ...task, solution: { ...task.solution, "src/round-trip.test.ts": waiting, ...solution }, repair: repair ?? {} };
}

const allTrue = (o: BuildOutcome): void => assert.deepEqual(Object.entries(o.checks).filter(([, v]) => !v), [], JSON.stringify(o.problems));
const order = (s: BuildSession): string[] => s.turnCalls().map((c) => (c.repair === true ? "repair" : (c.part ?? c.archetype)));
const overlaps = (o: BuildOutcome): boolean => {
  const [x, y] = o.builderTimes ?? [];
  if (x?.from == null || x.to === null || y?.from == null || y.to === null) return false;
  return x.from < y.to && y.from < x.to;
};

test("one provider and no pool: both builders work at the same time by KStack's clock, the swarms stay off, and a green first test run needs no repair", LONG, async (t) => {
  const { outcome, session, events, prompt } = await build(t, await direct(), { fake: { turnLatencyMs: 400 } });
  allTrue(outcome);
  assert.ok(overlaps(outcome), JSON.stringify(outcome.builderTimes));
  assert.deepEqual([...new Set(session.turnCalls().map((c) => c.provider))], ["claude-code"]);
  assert.deepEqual(outcome.suiteResults, ["passed", FINAL]);
  assert.equal(outcome.repairTurns, 0);
  assert.deepEqual(order(session).sort(), ["a", "b", "reviewer"]);
  assert.deepEqual(events.filter((e) => /swarm/.test(e)), [], "neither the research swarm nor the spec swarm started");
  assert.match(prompt("b"), /do NOT run them: src\/round-trip\.test\.ts\./);
  assert.doesNotMatch(prompt("a"), /do NOT run them/);
  for (const who of ["a", "b"] as const) assert.match(prompt(who), /Do not import, load or start a file that another part creates/);
  assert.doesNotMatch(prompt("review"), /REPAIR AFTER JOINING/);
});

test("a waiting test that is red after joining gets exactly one repair turn, then the suite again, then one review of both halves", LONG, async (t) => {
  const { outcome, session, prompt } = await build(t, await loadMeetingTask());
  allTrue(outcome);
  assert.deepEqual(meetingProblems({ ...outcome, found: await inspectMeeting(session.repo) }), []);
  assert.deepEqual(outcome.suiteResults, ["failed", "passed", FINAL]);
  assert.deepEqual(order(session).slice(2), ["repair", "reviewer"]);
  const repair = prompt("repair");
  assert.match(repair, /RED TEST <name>: <the code \| the test> was wrong; the plan says "<the sentence, quoted word for word>"/);
  assert.match(repair, /Never delete a test, skip it, or loosen what it checks/);
  assert.match(repair, /changing them is expected where they record output or need both parts: src\/round-trip\.test\.ts\./);
  const review = prompt("review");
  assert.match(review, /REPAIR AFTER JOINING[^\n]*\nThe repair changed no test file\.\nOther files the repair changed: src\/index\.ts\./);
  for (const half of ["+++ b/src/to-line.ts", "+++ b/src/from-line.ts"]) assert.ok(review.includes(half), `the one reviewer sees ${half}`);
});

test("still red after the repair: the work is reviewed, the reviewer is told, the phase ends as not passed, and all work is kept", LONG, async (t) => {
  const task = await loadMeetingTask();
  const { outcome, session, prompt } = await build(t, { ...task, repair: { "src/note.ts": "export const NOTE = 1;\n" } });
  assert.equal(outcome.ok, false);
  assert.deepEqual(outcome.suiteResults?.slice(0, 2), ["failed", "failed"]);
  assert.equal(outcome.repairTurns, 1);
  assert.deepEqual(order(session).slice(2), ["repair", "reviewer"]);
  assert.match(prompt("review"), /did NOT pass, even after one fix attempt/);
  assert.match(outcome.problems.join("\n"), /did not pass/);
  for (const file of ["src/to-line.ts", "src/from-line.ts", "src/round-trip.test.ts", "src/note.ts"]) assert.ok(existsSync(join(session.repo, file)), file);
  assert.equal(git(session.repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/osa/*/part-*").split("\n").length, 2, "both halves are kept");
});

// Half B reads a comma where the contract says a semicolon, and its own test holds the same misreading: green alone, red together.
const COMMA_CODE = 'export function fromLine(line: string): { name: string; amount: number } {\n  const at = line.lastIndexOf(",");\n  if (at < 0) throw new RangeError("no comma");\n  return { name: line.slice(0, at), amount: Number(line.slice(at + 1)) };\n}\n';
const COMMA_TEST = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { fromLine } from "./from-line.ts";\n\ntest("fromLine reads the name and the amount", () => {\n  assert.deepEqual(fromLine("tea,3"), { name: "tea", amount: 3 });\n});\n';

test("a fault between the halves, with each half's own tests green, reaches the repair; every test it changed is listed for the reviewer with the difference", LONG, async (t) => {
  const right = (await loadMeetingTask()).solution;
  const task = await direct({ "src/from-line.ts": COMMA_CODE, "src/from-line.test.ts": COMMA_TEST }, { "src/from-line.ts": right["src/from-line.ts"] as string, "src/from-line.test.ts": right["src/from-line.test.ts"] as string });
  const { outcome, prompt } = await build(t, task);
  allTrue(outcome);
  assert.deepEqual(outcome.suiteResults, ["failed", "passed", FINAL]);
  assert.deepEqual(outcome.repairedTests?.map((r) => [r.path, r.change, r.expected, r.skip_marks]), [["src/from-line.test.ts", "changed", false, 0]]);
  const review = prompt("review");
  assert.match(review, /The repair changed this test file\./);
  assert.match(review, /- src\/from-line\.test\.ts: changed, \+\d+ -\d+, \d+ lines? that checks? something removed or replaced\n/);
  assert.match(review, /-\s+assert\.deepEqual\(fromLine\("tea,3"\)/);
  assert.match(review, /Other files the repair changed: src\/from-line\.ts\./);
  assert.ok((outcome.warnings ?? []).some((w) => /the repair after the two builders' work was joined changed test files: src\/from-line\.test\.ts/.test(w)), JSON.stringify(outcome.warnings));
});

// Deleting a file that a half has just written is caught before this already: the continuity check calls it a revert. A test that was there before is not.
test("a repair that deletes an old test and switches the waiting one off is not refused, but plain code says so to the reviewer and to the person", LONG, async (t) => {
  const base = await direct({ "src/from-line.ts": COMMA_CODE, "src/from-line.test.ts": COMMA_TEST });
  const waiting = base.solution["src/round-trip.test.ts"] as string;
  const { outcome, prompt } = await build(t, { ...base, repair: { "src/version.test.ts": null, "src/round-trip.test.ts": waiting.replace('test("a line', 'test.skip("a line') } });
  assert.deepEqual(outcome.problems.filter((p) => !/^(?:suiteGreen|allContinued)/.test(p)), []);
  assert.deepEqual(outcome.repairedTests?.map((r) => [r.path, r.change, r.expected, r.skip_marks]), [["src/version.test.ts", "deleted", false, 0], ["src/round-trip.test.ts", "changed", true, 1]]);
  const review = prompt("review");
  assert.match(review, /- src\/version\.test\.ts: DELETED, \+0 -\d+\n/);
  assert.match(review, /- src\/round-trip\.test\.ts: changed, \+1 -1, 1 added line that switches a test off \(the plan names it in an 'After joining:' line, but the plan does not ask for a test that checks less/);
  assert.match(review, /A test that was deleted, switched off or made weaker without the plan asking for it is a defect of the repair/);
  assert.ok((outcome.warnings ?? []).some((w) => w.includes("src/version.test.ts: DELETED") && /src\/round-trip\.test\.ts: changed, \+1 -1, 1 added line that switches a test off/.test(w)), JSON.stringify(outcome.warnings));
});

const MISSING = /the plan names the test file src\/round-trip\.test\.ts for the time after joining, and nobody has written it, so nothing checked that the two halves fit/;
const withoutWaiting = async (): Promise<TaskDef> => {
  const task = await loadMeetingTask();
  const { "src/round-trip.test.ts": _left, ...solution } = task.solution;
  return { ...task, solution };
};

test("a waiting test that no builder wrote is no pass, though the other tests are green: the one repair writes it, and the person is told", LONG, async (t) => {
  const task = await loadMeetingTask();
  const written = { "src/index.ts": task.solution["src/index.ts"] as string, "src/round-trip.test.ts": task.solution["src/round-trip.test.ts"] as string };
  const { outcome, session, prompt } = await build(t, { ...(await withoutWaiting()), repair: written });
  allTrue(outcome);
  assert.deepEqual(outcome.suiteResults, ["passed", "passed", FINAL]);
  assert.deepEqual(order(session).slice(2), ["repair", "reviewer"]);
  assert.match(prompt("repair"), /they are not there, or are empty: src\/round-trip\.test\.ts\. Write them now from the plan's own words/);
  assert.deepEqual(await inspectMeeting(session.repo), []);
  assert.ok((outcome.warnings ?? []).some((w) => MISSING.test(w)), JSON.stringify(outcome.warnings));
});

test("a waiting test that nobody writes, also not in the repair: the phase ends as not passed, the reviewer is told, and all work is kept", LONG, async (t) => {
  const { outcome, session, prompt } = await build(t, { ...(await withoutWaiting()), repair: { "src/note.ts": "export const NOTE = 1;\n" } });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.repairTurns, 1);
  assert.match(outcome.problems.join("\n"), /Phase 1 is not passed at [0-9a-f]{12}\. The other tests passed, but the plan names the test file/);
  assert.match(prompt("review"), MISSING);
  for (const file of ["src/to-line.ts", "src/from-line.ts", "src/note.ts"]) assert.ok(existsSync(join(session.repo, file)), file);
});

test("a waiting test that its builder wrote switched off: the reviewer and the person are told that green says nothing about it", LONG, async (t) => {
  const task = await direct();
  const off = (task.solution["src/round-trip.test.ts"] as string).replace('test("a line', 'test.skip("a line');
  const { outcome, prompt } = await build(t, { ...task, solution: { ...task.solution, "src/round-trip.test.ts": off } });
  assert.match(prompt("review"), /TESTS THAT WAITED, SWITCHED OFF[^\n]*src\/round-trip\.test\.ts/);
  assert.ok((outcome.warnings ?? []).some((w) => /A builder wrote a test for the time after joining with a line that switches it off/.test(w)), JSON.stringify(outcome.warnings));
});

for (const [words, why] of [
  ["Error: too many concurrent sessions for this account", "did not let two builders work at the same time, so p1-[ab] waited until the other builder had ended and then went on"],
  ["429 Too Many Requests: rate limit", "was limiting requests \\(a usage limit, or it was busy\\), so p1-[ab] waited until the other builder had ended and then tried again"],
] as const) {
  const limited: unknown[] = [];
  const onEvent = (event: string, data: Readonly<Record<string, unknown>>): void => void (event === "part_waits_for_provider" && limited.push(data["limited"]));
  test(`a provider that refuses a second session or is busy ("${words}"): that builder waits for the other, the person is told the real reason, and nothing fails`, LONG, async (t) => {
    const { outcome, session, events } = await build(t, await direct(), { fake: { turnLatencyMs: 500, refuseSecondSession: words } }, onEvent);
    assert.deepEqual(limited, [words.includes("limit")], "what the chat is told");
    allTrue(outcome);
    assert.equal(events.filter((e) => e === "part_waits_for_provider").length, 1);
    assert.equal(events.includes("part_retried"), false, "waiting is no retry of failed work");
    assert.equal(session.turnCalls().filter((c) => c.part !== null).length, 3, "one refused turn, then one turn per half");
    const told = (outcome.warnings ?? []).filter((w) => /waited until the other builder had ended/.test(w));
    assert.equal(told.length, 1, JSON.stringify(outcome.warnings));
    assert.match(told[0] ?? "", new RegExp(`claude-code ${why}`));
  });
}

test("the account's usage limit is not waited out beside the other builder: that half stops and does not fail, the other half ends, and nothing more is asked", LONG, async (t) => {
  const { outcome, session, events } = await build(t, await direct(), { fake: { turnLatencyMs: 500, refuseSecondSession: "You've hit your weekly limit" } });
  assert.equal(outcome.ok, false);
  assert.match(outcome.problems.join("\n"), /The usage limit of your account with claude-code is reached, so KStack stopped/);
  assert.doesNotMatch(outcome.problems.join("\n"), /Part p1-[ab] failed/);
  assert.equal(events.includes("part_waits_for_provider") || events.includes("part_retried"), false);
  assert.deepEqual(session.turnCalls().map((c) => c.archetype), ["executor", "executor"], "no reviewer, no second try");
});

test("no approved test command that really runs: one builder after the other, with the reason in one sentence", LONG, async (t) => {
  for (const [testCommand, why] of [
    [null, "this project has no known test command"],
    [["kstack-no-such-program"], "the project's test command could not be started before the build"],
  ] as const) {
    const { outcome, session } = await build(t, await direct(), { testCommand });
    assert.equal(outcome.partsDecision?.parallel, false);
    assert.equal(session.turnCalls().every((c) => c.part === null), true, "nothing was built in parts");
    const sentence = `Phase 1 is built one part after the other, not two parts at the same time, because ${why}, so nothing would test the joined work.`;
    assert.equal((outcome.warnings ?? []).filter((w) => w === sentence).length, 1, JSON.stringify(outcome.warnings));
  }
});

test("a limit the person set is kept: a pool with one place for the only provider means one builder after the other, and says so", LONG, async (t) => {
  const { outcome, session } = await build(t, await direct(), { poolPlaces: 1 });
  assert.deepEqual(outcome.partsDecision, { parallel: false, reason: "Parallel parts are not used because parts A and B would queue: their first turns all need claude-code, which has 1 slot." });
  assert.equal((outcome.warnings ?? []).filter((w) => w.includes("would queue")).length, 1);
  assert.equal(session.turnCalls().every((c) => c.part === null), true);
});

test("with a reviewer for each part too, a waiting test is not run in its half, and the whole suite runs before the review", LONG, async (t) => {
  const { outcome, session, events } = await build(t, await loadMeetingTask(), { oneProvider: false, parallelSettings: { partReviewers: true } });
  const world = session.world;
  assert.ok(world !== null);
  const partReview = world.prompts.filter((_p, i) => world.calls[i]?.part === "b" && world.calls[i]?.archetype === "reviewer");
  assert.ok(partReview.length > 0, order(session).join());
  for (const p of partReview) assert.match(p, /TESTS THAT WAIT: these test files of the part need the work of both parts[^\n]*src\/round-trip\.test\.ts/);
  assert.ok(events.includes("seam_check_deterministic"), "both part reviews counted, so the seams were checked in code");
  assert.equal(events.includes("tail_overlap_started"), false);
  assert.deepEqual(outcome.suiteResults?.slice(0, 2), ["failed", "passed"]);
});
