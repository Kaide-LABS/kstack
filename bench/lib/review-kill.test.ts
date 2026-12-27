// A build of two parts, killed for real after its joint review had ended and before the phase was closed: while the result is noted, in the pre-mortem (an AI
// call of up to 15 minutes), in the note of the phase. Another process carries it on without a second review and without asking anybody, but only when the
// repository proves that nothing changed since the review. Fake builders, real git, no model.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectMeeting } from "../../evals/sw5/gate.ts";
import { BuildSession, git, killedBuildSpec, SW5_DIR, type BuildOutcome, type BuildPlace } from "../../evals/sw5/lib.ts";

const LONG = { timeout: 300_000 };
const NOTED = "before rename .osa/runs/ID/combine/phase-1-review.json#2";
const PREMORTEM = 'before git commit "chore: pre-mortem for phase 1 of OSA run ID"#1';
const FIX_PHASE = 'after git commit "chore: pre-mortem fix phase 2 for OSA run ID"#1';
const STEP14 = 'before git commit "chore: step 14 handoff for phase 1 of OSA run ID"#1';
const FOUND = JSON.stringify({ hypotheses: [{ claim: "an empty name is lost", severity: "high", status: "confirmed", location: "src/index.ts:1", evidence: { command: "node repro.mjs", output: "TypeError" }, regression_test: null }], rechecks: [] });
const FIXED = JSON.stringify({ hypotheses: [], rechecks: [{ id: "PM1-1", status: "fixed", evidence: { command: "node repro.mjs", output: "ok", exit_code: 0 } }] });

const made: BuildPlace[] = [];
after(async () => {
  for (const p of made) for (const dir of [p.repo, dirname(p.worktreeRoot)]) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
});

async function killedAt(write: string, given: { readonly place?: BuildPlace; readonly reviewers?: boolean; readonly replies?: readonly string[] } = {}): Promise<BuildPlace> {
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const child = spawn(process.execPath, ["--import", pathToFileURL(join(SW5_DIR, "kill-at-write.ts")).href, join(SW5_DIR, "kill-child.ts"), "at-write", ...(given.reviewers === true ? ["reviewers"] : [])], {
    env: { ...env, KSTACK_KILL_AT: write, ...(given.place !== undefined ? { KSTACK_CARRY_ON: JSON.stringify(given.place) } : {}), ...(given.replies !== undefined ? { KSTACK_PREMORTEM: JSON.stringify(given.replies) } : {}) },
    stdio: ["ignore", "pipe", "ignore"],
  });
  let text = "";
  child.stdout.on("data", (d) => (text += String(d)));
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  assert.notEqual(code, 9, `the build never came to: ${write}`);
  const line = text.split("\n").find((l) => l.startsWith('{"runId"'));
  assert.ok(line !== undefined, `the child never said where its build is: ${text.slice(0, 500)}`);
  const place = JSON.parse(line) as BuildPlace;
  if (given.place === undefined) made.push(place);
  return place;
}

async function carryOn(place: BuildPlace, reviewers = false, replies: readonly string[] = []): Promise<{ readonly outcome: BuildOutcome; readonly session: BuildSession }> {
  const session = new BuildSession({ ...(await killedBuildSpec(reviewers)), eventsFile: true, premortemReplies: replies }, place);
  await session.prepare();
  await session.invoke();
  return { outcome: await session.outcome(), session };
}

const sideBranches = (repo: string): string => git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/osa/*/repair-*");

for (const [when, write] of [["before its result was noted", NOTED], ["at the end of the pre-mortem", PREMORTEM], ["before the note of the phase was committed", STEP14]] as const) {
  test(`killed after the joint review, ${when}: no turn runs again, nobody is asked, and the build ends`, LONG, async () => {
    const place = await killedAt(write);
    const reviewed = git(place.repo, "log", "--format=%H", "--grep=^review turn", "-1");
    const { outcome, session } = await carryOn(place);
    assert.equal(outcome.ok, true, JSON.stringify(outcome.problems));
    assert.equal(outcome.stepIns, 0);
    assert.deepEqual(session.turnCalls(), []);
    assert.equal(sideBranches(place.repo), "");
    assert.equal(git(place.repo, "merge-base", "HEAD", reviewed), reviewed, "the reviewed work is in the project");
    assert.equal(git(place.repo, "ls-files", "*BUILD_COMPLETE.md"), `runs/${place.runId}/BUILD_COMPLETE.md`, "the completion file was not taken for an old build's");
    assert.ok((outcome.warnings ?? []).some((w) => /the joint review had already ended when the build stopped/.test(w)), JSON.stringify(outcome.warnings));
    assert.deepEqual(await inspectMeeting(place.repo), []);
  });
}

test("the same with a reviewer for each part, whose last turn KStack itself makes; killed a second time in the same place", LONG, async () => {
  const place = await killedAt(PREMORTEM, { reviewers: true });
  await killedAt(PREMORTEM, { reviewers: true, place });
  const { outcome, session } = await carryOn(place, true);
  assert.equal(outcome.ok, true, JSON.stringify(outcome.problems));
  assert.deepEqual(session.turnCalls(), []);
});

test("killed when the pre-mortem had added its fix phase: the phase is not checked again, and the build goes on with the fix phase", LONG, async () => {
  const place = await killedAt(FIX_PHASE, { replies: [FOUND] });
  assert.equal(existsSync(join(place.repo, "BUILD_COMPLETE.md")), false);
  const { outcome, session } = await carryOn(place, false, [FIXED]);
  assert.equal(outcome.ok, true, JSON.stringify(outcome.problems));
  assert.ok(session.turnCalls().length > 0 && session.turnCalls().every((c) => c.part === null && c.repair !== true), JSON.stringify(session.turnCalls()));
  assert.equal(git(place.repo, "log", "--format=%s", `--grep=pre-mortem fix phase 2`).split("\n").length, 1);
  assert.equal(git(place.repo, "log", "--format=%s", `--grep=pre-mortem for phase 1 `).split("\n").length, 1, "the first phase was not checked a second time");
});

test("killed while the fix phase was being closed: it is not taken for finished, but checked and closed like any other", LONG, async () => {
  const place = await killedAt('before git commit "chore: pre-mortem for phase 2 of OSA run ID"#1', { replies: [FOUND, FIXED] });
  const { outcome, session } = await carryOn(place, false, [FIXED]);
  assert.equal(outcome.ok, true, JSON.stringify(outcome.problems));
  assert.deepEqual(session.turnCalls(), []);
  for (const file of ["premortem/phase-2.json", "step14/phase-2-summary.md"]) assert.notEqual(git(place.repo, "ls-files", `runs/${place.runId}/${file}`), "", `${file} is committed`);
  assert.equal(git(place.repo, "status", "--porcelain", "--", "runs"), "");
});

test("a person's commit, edit, new file or other branch after the review: it stops as before and says what is there; nothing moves; without it the build ends", LONG, async () => {
  const place = await killedAt(PREMORTEM);
  const head = git(place.repo, "rev-parse", "HEAD");
  const main = git(place.repo, "rev-parse", "--abbrev-ref", "HEAD");
  const refused = async (why: RegExp): Promise<void> => {
    const [at, status] = [git(place.repo, "rev-parse", "HEAD"), git(place.repo, "status", "--porcelain")];
    const { outcome, session } = await carryOn(place);
    assert.equal(outcome.ok, false);
    assert.match(outcome.problems.join("\n"), /passed in an earlier attempt/);
    assert.match(outcome.problems.join("\n"), why);
    assert.equal(git(place.repo, "rev-parse", "HEAD"), at, "HEAD did not move");
    assert.equal(git(place.repo, "status", "--porcelain"), status);
    assert.deepEqual(session.turnCalls(), []);
  };
  await writeFile(join(place.repo, "mine.md"), "by a person\n");
  await refused(/changes that are not committed: mine\.md/);
  git(place.repo, "add", "mine.md");
  git(place.repo, "commit", "-q", "-m", "a person's commit", "--", "mine.md");
  await refused(/1 commit\(s\) since the parts were joined were not made by this build/);
  git(place.repo, "reset", "-q", "--mixed", head);
  await rm(join(place.repo, "mine.md"));

  const index = await readFile(join(place.repo, "src", "index.ts"), "utf8");
  await writeFile(join(place.repo, "src", "index.ts"), `${index}// a person's line\n`);
  await refused(/changes that are not committed: src\/index\.ts/);
  await writeFile(join(place.repo, "src", "index.ts"), index);

  git(place.repo, "switch", "-q", "-c", "mine");
  await refused(/the project is on branch mine now/);
  git(place.repo, "switch", "-q", main);

  const { outcome, session } = await carryOn(place);
  assert.equal(outcome.ok, true, JSON.stringify(outcome.problems));
  assert.deepEqual(session.turnCalls(), []);
});

test("stopped in an orderly way while the ended review was only being closed: the review still counts, and the next run closes it", LONG, async () => {
  const place = await killedAt(PREMORTEM);
  const stop = new AbortController();
  const cancelled = new BuildSession({ ...(await killedBuildSpec(false)), eventsFile: true, onEvent: (e) => (e === "review_carried_on" ? stop.abort() : undefined) }, place);
  await cancelled.prepare();
  await cancelled.invoke(stop.signal);
  assert.equal(stop.signal.aborted, true);
  assert.equal((await cancelled.outcome()).ok, false);
  const { outcome, session } = await carryOn(place);
  assert.equal(outcome.ok, true, JSON.stringify(outcome.problems));
  assert.deepEqual(session.turnCalls(), []);
});
