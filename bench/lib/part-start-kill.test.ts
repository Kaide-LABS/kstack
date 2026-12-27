// A build of two parts, killed for real at one write of a state file or at one git command, then carried on by another process: while the parts are being set
// up, before their first turn, and while they are joined. The moment is named by the write, not by time (evals/sw5/kill-at-write.ts), so a slow machine hits
// the same one. Fake builders, real git, no model.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectMeeting } from "../../evals/sw5/gate.ts";
import { BuildSession, git, killedBuildSpec, SW5_DIR, type BuildOutcome, type BuildPlace } from "../../evals/sw5/lib.ts";
import { readPartsIndex } from "../../src/dispatch/parts-index.ts";

const LONG = { timeout: 300_000 };
const made: BuildPlace[] = [];
after(async () => {
  for (const p of made) for (const dir of [p.repo, dirname(p.worktreeRoot)]) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
});

/** Runs a build in a process of its own. `ended`: it never came to that write and finished. */
async function killedAt(write: string, reviewers = false): Promise<{ readonly place: BuildPlace; readonly ended: boolean }> {
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const preload = pathToFileURL(join(SW5_DIR, "kill-at-write.ts")).href;
  const child = spawn(process.execPath, ["--import", preload, join(SW5_DIR, "kill-child.ts"), "at-write", ...(reviewers ? ["reviewers"] : [])], { env: { ...env, KSTACK_KILL_AT: write }, stdio: ["ignore", "pipe", "ignore"] });
  let text = "";
  child.stdout.on("data", (d) => (text += String(d)));
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  const line = text.split("\n").find((l) => l.startsWith('{"runId"'));
  assert.ok(line !== undefined, `the child never said where its build is: ${text.slice(0, 500)}`);
  const place = JSON.parse(line) as BuildPlace;
  made.push(place);
  return { place, ended: code === 9 };
}

async function carryOn(place: BuildPlace, reviewers = false): Promise<{ readonly outcome: BuildOutcome; readonly session: BuildSession }> {
  const session = new BuildSession({ ...(await killedBuildSpec(reviewers)), eventsFile: true }, place);
  await session.prepare();
  await session.invoke();
  return { outcome: await session.outcome(), session };
}

const statesOf = async (place: BuildPlace): Promise<Record<string, string>> => Object.fromEntries(((await readPartsIndex(place.repo, place.runId))?.entries ?? []).map((e) => [e.name, e.state]));

/** Carries the killed build on to its end: both parts are in it, and no part that had been built is built again. */
async function finishes(place: BuildPlace): Promise<BuildSession> {
  const before = await statesOf(place);
  const { outcome, session } = await carryOn(place);
  assert.equal(outcome.ok, true, JSON.stringify(outcome.problems));
  assert.deepEqual(await inspectMeeting(place.repo), []);
  for (const part of ["a", "b"]) {
    const turns = session.turnCalls().filter((c) => c.part === part).length;
    assert.equal(turns, before[`p1-${part}`] === "built" ? 0 : 1, `turns of part ${part}, which was ${before[`p1-${part}`] ?? "not noted"} at the kill`);
  }
  return session;
}

const START: readonly (readonly [string, string])[] = [
  ["before the setup of the build was committed", 'before git commit "chore: initial phase context for OSA run ID"#1'],
  ["when git had made a part's folder and KStack had not noted it", "after git worktree add osa/RUN/part-p1-a#1"],
  ["when the folders were noted and no part was", "before rename .osa/runs/ID/parts.json#1"],
  ["when the first part was noted and not started", "after rename .osa/runs/ID/parts.json#1"],
  ["when both parts were noted as started, before their first turn", "after rename .osa/runs/ID/parts.json#4"],
];
for (const [when, write] of START) {
  test(`killed ${when}: both parts are built, once`, LONG, async () => {
    const { place, ended } = await killedAt(write);
    assert.equal(ended, false, `the build never came to: ${write}`);
    if (write.endsWith("parts.json#4")) assert.deepEqual(await statesOf(place), { "p1-a": "running", "p1-b": "running" });
    await finishes(place);
    assert.deepEqual((await readdir(place.worktreeRoot)).filter((n) => n.includes("unused")), [], "nothing of a person's was there to be moved aside");
  });
}

test("killed when the parts were merged and the merge was not committed: it is taken back and made again, and no part is built again", LONG, async () => {
  const { place, ended } = await killedAt('before git commit "chore: combine the parts of phase 1"#1');
  assert.equal(ended, false);
  assert.notEqual(git(place.repo, "rev-parse", "MERGE_HEAD"), "", "the merge is in progress");
  assert.deepEqual(await statesOf(place), { "p1-a": "built", "p1-b": "built" });
  const session = await finishes(place);
  assert.equal(session.turnCalls().filter((c) => c.part !== null).length, 0);
});

// A file that is only ever put in place whole cannot be caught half written: the build then comes to its end.
for (const file of ["combine/phase-1.json", "combine/phase-1.sha256", "parts/p1-a/handoff/1/000-executor-claude-code.json"]) {
  test(`killed half way through writing ${file}: no half of it is left in the way`, LONG, async () => {
    const { place, ended } = await killedAt(`half writeFile .osa/runs/ID/${file}#1`);
    if (!ended) await finishes(place);
    assert.deepEqual(await inspectMeeting(place.repo), []);
  });
}

test("killed when KStack had written the completion file itself and not committed it: the file does not stop the build, and no builder runs again", LONG, async () => {
  const { place, ended } = await killedAt('before git commit "chore: write BUILD_COMPLETE.md for phase 1 from the build record"#1', true);
  assert.equal(ended, false);
  assert.equal(git(place.repo, "status", "--porcelain", "--", "BUILD_COMPLETE.md"), "A  BUILD_COMPLETE.md");
  const { outcome, session } = await carryOn(place, true);
  assert.equal(outcome.ok, true, JSON.stringify(outcome.problems));
  assert.equal(session.turnCalls().filter((c) => c.archetype === "executor").length, 0);
});
