// Two builders on ONE provider, killed for real (SIGKILL of the whole process) at each point of a phase, then carried on by another process: in each half,
// after the joining, during the repair, between the repair and the review, and in the review. Fake builders, real git, no model
// (docs/osa/TWO_BUILDERS_PLAN.md, section 6). Commits of the cut-off repair are kept on a side branch; anything a person did meanwhile is never moved.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { inspectMeeting } from "../../evals/sw5/gate.ts";
import { BuildSession, DEFAULT_SEATS, git, loadMeetingTask, SW5_DIR, type BuildOutcome, type BuildPlace } from "../../evals/sw5/lib.ts";

const LONG = { timeout: 300_000 };
/** The last test run of every finished build, on the finished files (src/osa/tests-passed.ts). */
const FINAL = "passed";
const made: BuildPlace[] = [];
after(async () => {
  for (const p of made) for (const dir of [p.repo, dirname(p.worktreeRoot)]) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
});

/** Runs a build in a process of its own until it kills itself at `point`. */
async function killedAt(point: string): Promise<BuildPlace> {
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const child = spawn(process.execPath, [join(SW5_DIR, "kill-child.ts"), point], { env, stdio: ["ignore", "pipe", "pipe"] });
  let text = "";
  child.stdout.on("data", (d) => (text += String(d)));
  child.stderr.on("data", () => undefined);
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  const line = text.split("\n").find((l) => l.startsWith('{"runId"'));
  assert.ok(line !== undefined, `the child never said where its build is: ${text.slice(0, 500)}`);
  assert.notEqual(code, 9, `the build never reached ${point}`);
  const place = JSON.parse(line) as BuildPlace;
  made.push(place);
  return place;
}

async function carryOn(place: BuildPlace): Promise<{ readonly outcome: BuildOutcome; readonly session: BuildSession }> {
  const session = new BuildSession({ task: await loadMeetingTask(), parts: 2, parallel: true, mode: "fake", seats: DEFAULT_SEATS, oneProvider: true }, place);
  await session.prepare();
  await session.invoke();
  return { outcome: await session.outcome(), session };
}

const sideBranches = (repo: string): string[] => git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/osa/*/repair-*").split("\n").filter((b) => b !== "");

async function finished(place: BuildPlace, outcome: BuildOutcome): Promise<void> {
  assert.equal(outcome.ok, true, JSON.stringify(outcome.problems));
  assert.deepEqual(Object.entries(outcome.checks).filter(([, v]) => !v).map(([k]) => k), [], JSON.stringify(outcome.problems));
  assert.deepEqual(await inspectMeeting(place.repo), []);
}

for (const [point, half] of [["part-a", "a"], ["part-b", "b"]] as const) {
  test(`killed in half ${half}: only what was not finished runs again, then joining, repair and review`, LONG, async () => {
    const place = await killedAt(point);
    const { outcome, session } = await carryOn(place);
    await finished(place, outcome);
    assert.ok(session.turnCalls().some((c) => c.part === half), "the killed half went on");
    assert.deepEqual(outcome.suiteResults, ["failed", "passed", FINAL]);
    assert.deepEqual(sideBranches(place.repo), [], "nothing lay on the join");
  });
}

test("killed right after the joining: no builder runs again, the test run, the repair and the review do", LONG, async () => {
  const place = await killedAt("combine_done");
  const { outcome, session } = await carryOn(place);
  await finished(place, outcome);
  assert.deepEqual(session.turnCalls().map((c) => [c.part, c.archetype, c.repair === true]), [[null, "executor", true], [null, "reviewer", false]]);
  assert.deepEqual(sideBranches(place.repo), []);
});

for (const [point, when] of [["repair", "during the repair, after its commit"], ["repair_changed_tests", "between the repair and the test run after it"], ["review", "in the review, before it committed"]] as const) {
  test(`killed ${when}: the repair's commits are kept on a side branch, and test run, repair and review are repeated from the join`, LONG, async () => {
    const place = await killedAt(point);
    const cutOff = git(place.repo, "rev-parse", "HEAD");
    assert.equal(git(place.repo, "log", "-1", "--format=%s", cutOff), "repair after joining");
    const join_ = git(place.repo, "rev-parse", "HEAD^");
    const { outcome, session } = await carryOn(place);
    // Killed in the review: the pass of the same repaired code from before the kill counts for the phase, but never for the finished files.
    const reused = point === "review";
    await finished(place, outcome);
    assert.deepEqual(session.turnCalls().map((c) => [c.part, c.archetype, c.repair === true]), [[null, "executor", true], [null, "reviewer", false]], "no builder ran again; one repair and one review");
    assert.deepEqual(outcome.suiteResults, reused ? ["failed", FINAL] : ["failed", "passed", FINAL], "the test run on the join was repeated");
    const branches = sideBranches(place.repo);
    assert.equal(branches.length, 1);
    assert.equal(git(place.repo, "rev-parse", branches[0] as string), cutOff, "the cut-off repair is on the side branch");
    assert.equal(git(place.repo, "merge-base", "HEAD", cutOff), join_, "the project went on from the join");
    assert.ok((outcome.warnings ?? []).some((w) => w.includes(branches[0] as string) && /went back to the joined work/.test(w)), JSON.stringify(outcome.warnings));
  });
}

test("killed after the reviewer had committed and before its result was noted: its commits are kept on a side branch, and the joined work is reviewed again", LONG, async () => {
  const place = await killedAt("reviewed");
  const head = git(place.repo, "rev-parse", "HEAD");
  const { outcome, session } = await carryOn(place);
  await finished(place, outcome);
  assert.deepEqual(session.turnCalls().map((c) => [c.part, c.archetype, c.repair === true]), [[null, "executor", true], [null, "reviewer", false]]);
  assert.deepEqual(sideBranches(place.repo).map((b) => git(place.repo, "rev-parse", b)), [head], "nothing the reviewer had done is lost");
});

test("the same with a commit of a person on top: it stops with the reason, and nothing moves, not even the completion file", LONG, async () => {
  const place = await killedAt("reviewed");
  await writeFile(join(place.repo, "mine.md"), "by a person\n");
  git(place.repo, "add", "mine.md");
  git(place.repo, "commit", "-q", "-m", "a person's commit");
  const head = git(place.repo, "rev-parse", "HEAD");
  const { outcome, session } = await carryOn(place);
  assert.equal(outcome.ok, false);
  assert.match(outcome.problems.join("\n"), /1 commit\(s\) on it were not made by this build: [0-9a-f]+ a person's commit/);
  assert.equal(git(place.repo, "rev-parse", "HEAD"), head);
  assert.deepEqual(sideBranches(place.repo), []);
  assert.equal(session.turnCalls().length, 0, "nothing was run");
});

test("a person's commit, a person's edit and another branch on the join are never moved: it stops with the reason; without them the build goes on", LONG, async () => {
  const place = await killedAt("repair_changed_tests");
  const repaired = git(place.repo, "rev-parse", "HEAD");
  const main = git(place.repo, "rev-parse", "--abbrev-ref", "HEAD");
  const refused = async (why: RegExp): Promise<void> => {
    const head = git(place.repo, "rev-parse", "HEAD");
    const { outcome, session } = await carryOn(place);
    assert.equal(outcome.ok, false);
    assert.match(outcome.problems.join("\n"), why);
    assert.equal(git(place.repo, "rev-parse", "HEAD"), head, "HEAD did not move");
    assert.deepEqual(sideBranches(place.repo), []);
    assert.equal(session.turnCalls().length, 0);
  };

  await mkdir(join(place.repo, "notes"), { recursive: true });
  await writeFile(join(place.repo, "notes", "mine.md"), "by a person\n");
  git(place.repo, "add", "notes/mine.md");
  git(place.repo, "commit", "-q", "-m", "a person's commit");
  await refused(/1 commit\(s\) on it were not made by this build: [0-9a-f]+ a person's commit/);
  assert.equal(await readFile(join(place.repo, "notes", "mine.md"), "utf8"), "by a person\n");
  git(place.repo, "reset", "-q", "--hard", repaired);

  await writeFile(join(place.repo, "README.md"), "edited by a person\n");
  await refused(/changes that are not committed and that this build did not leave: README\.md/);
  assert.equal(await readFile(join(place.repo, "README.md"), "utf8"), "edited by a person\n");
  git(place.repo, "checkout", "-q", "--", "README.md");

  git(place.repo, "switch", "-q", "-c", "mine");
  await refused(new RegExp(`the project is on branch mine now, not on ${main}`));
  git(place.repo, "switch", "-q", main);

  const { outcome } = await carryOn(place);
  await finished(place, outcome);
  assert.equal(sideBranches(place.repo).length, 1);
});

test("a file that a person changed after the build was killed in the repair stays in the project: it stops with the reason; once it is put aside the build goes on", LONG, async () => {
  const place = await killedAt("repair");
  // The kill was a while ago: the last sign of life of the repair turn is older than the edit.
  const live = join(place.repo, ".osa", "runs", place.runId, "live-turns.json");
  const then = new Date((await stat(live)).mtimeMs - 60_000);
  await utimes(live, then, then);
  await writeFile(join(place.repo, "README.md"), "edited by a person\n");
  const head = git(place.repo, "rev-parse", "HEAD");
  const { outcome, session } = await carryOn(place);
  assert.equal(outcome.ok, false);
  assert.match(outcome.problems.join("\n"), /because README\.md changed after the build had stopped, so that change may be yours/);
  assert.equal(await readFile(join(place.repo, "README.md"), "utf8"), "edited by a person\n");
  assert.equal(git(place.repo, "rev-parse", "HEAD"), head);
  assert.deepEqual(sideBranches(place.repo), []);
  assert.equal(session.turnCalls().length, 0, "nothing was run");
  git(place.repo, "checkout", "-q", "--", "README.md");
  // A file that git does not know is not moved by going back, so it is not in the way.
  await writeFile(join(place.repo, "mine.txt"), "mine\n");
  await finished(place, (await carryOn(place)).outcome);
  assert.equal(await readFile(join(place.repo, "mine.txt"), "utf8"), "mine\n");
});

test("a half that was killed after its commit goes on only when that commit is the build's own: with a person's commit on its branch it stops, and nothing moves", LONG, async () => {
  const place = await killedAt("part-b");
  const half = join(place.worktreeRoot, "p1-b");
  const own = git(half, "rev-parse", "HEAD");
  await writeFile(join(half, "mine.md"), "by a person\n");
  git(half, "add", "mine.md");
  git(half, "commit", "-q", "-m", "a person's commit");
  const head = git(half, "rev-parse", "HEAD");
  const { outcome } = await carryOn(place);
  assert.equal(outcome.ok, false);
  assert.match(outcome.problems.join("\n"), /cannot be shown to be that turn's own work/);
  assert.equal(git(half, "rev-parse", "HEAD"), head);
  assert.equal(git(half, "rev-parse", "HEAD^"), own);
});

for (const how of ["cancelled between the repair and the test run after it", "a review that failed after the repair"] as const) {
  test(`stopped in an orderly way (${how}): what KStack itself wrote about the run does not count as a person's change, and the build goes on from the join`, LONG, async () => {
    const stop = new AbortController();
    const cancel = how.startsWith("cancelled");
    const session = new BuildSession({ task: await loadMeetingTask(), parts: 2, parallel: true, mode: "fake", seats: DEFAULT_SEATS, oneProvider: true, fake: { failReviewer: !cancel }, onEvent: (e) => (cancel && e === "repair_changed_tests" ? stop.abort() : undefined) });
    await session.prepare();
    made.push(session.place());
    await session.invoke(stop.signal);
    assert.equal((await session.outcome()).ok, false);
    // KStack's own summary of the stopped run, as a stop at another point leaves it.
    await writeFile(join(session.repo, "runs", session.runId, "note-of-the-run.md"), "stopped\n");
    if (session.world !== null) session.world.options = {};
    await session.invoke();
    const outcome = await session.outcome();
    await finished(session.place(), outcome);
    assert.equal(sideBranches(session.repo).length, 1);
    assert.equal((outcome.warnings ?? []).some((w) => /To bring it all back/.test(w)), false, "nothing of a person's was set aside");
  });
}

test("what a killed repair had not committed is set aside with a line that brings it back, never lost", LONG, async () => {
  const place = await killedAt("repair");
  await writeFile(join(place.repo, "src", "index.ts"), "// half written\n");
  const { outcome } = await carryOn(place);
  await finished(place, outcome);
  const told = (outcome.warnings ?? []).find((w) => /To bring it all back/.test(w)) ?? "";
  const ref = /refs\/kstack\/kept\/[^\s`]+/.exec(told)?.[0] ?? "";
  assert.notEqual(ref, "", JSON.stringify(outcome.warnings));
  assert.equal(git(place.repo, "show", `${ref}:src/index.ts`), "// half written");
});
