// Carrying on a build whose next phase was built as parts (SW5 step 10): refused exactly as before when parts are not allowed (the setting is off),
// and carried on at the phase with nothing reset when they are. The parts themselves resume through their own records (parallel-phase.ts).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { tempGitRepo } from "./fixtures.test.ts";
import { phaseBoundaryMessage, planBuildResume } from "./build-resume.ts";
import { upsertPart } from "../dispatch/parts-index.ts";
import { BUILD_MARK } from "../util/git-switches.ts";

const RUN = "abcdabcd-abcd-4bcd-8bcd-abcdabcdabcd";
const SPEC1 = `runs/${RUN}/spec/PHASE_1_SPEC.md`;
const PART_RUN = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

/** The commits stand for those of a build, so they carry its mark. */
const git = (repo: string, ...args: string[]): string => execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, ...BUILD_MARK } }).trim();

async function commit(repo: string, file: string, text: string, message: string): Promise<string> {
  await mkdir(`${repo}/${file.split("/").slice(0, -1).join("/") || "."}`, { recursive: true });
  await writeFile(`${repo}/${file}`, text, "utf8");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

/** Phase 1 closed (its work, the phase 2 spec, the closing commit) and recorded ok; phase 2 has begun with one commit of its own. */
async function phaseTwoBegun(): Promise<{ repo: string; boundary: string }> {
  const repo = await tempGitRepo();
  await commit(repo, SPEC1, "# phase 1\n", "chore: spec for the run");
  await commit(repo, ".osa-fixture/context.md", "context\n", phaseBoundaryMessage(RUN, 0));
  await commit(repo, "src/phase1.txt", "work of phase 1\n", "phase 1 work");
  await commit(repo, `runs/${RUN}/spec/PHASE_2_SPEC.md`, "# phase 2\n", "phase 1 wrote the next spec");
  const boundary = await commit(repo, ".osa-fixture/phase-1.md", "closed 1\n", phaseBoundaryMessage(RUN, 1));
  await mkdir(`${repo}/.osa/runs/${RUN}`, { recursive: true });
  await writeFile(
    `${repo}/.osa/runs/${RUN}/events.jsonl`,
    JSON.stringify({ schema_version: 1, at: "2026-01-01T00:00:00.000Z", run_id: RUN, event: "step14_done", data: { phase: 1, ok: true } }) + "\n",
    "utf8",
  );
  await commit(repo, "src/phase2-part.txt", "half of phase 2\n", "phase 2 turn 1");
  return { repo, boundary };
}

const input = (repo: string) => ({ repoDir: repo, runId: RUN, specPath: SPEC1, totalPhases: 3 });

test("parts not allowed (the setting is off): a phase built as parts is refused, as before, and nothing is reset", async () => {
  const { repo } = await phaseTwoBegun();
  await upsertPart(repo, RUN, { phase: 2, part: "A", name: "p2-a", phase_run_id: PART_RUN, state: "pending", updated_at: "2026-01-01T00:00:00.000Z" });
  const head = git(repo, "rev-parse", "HEAD");
  const plan = await planBuildResume(input(repo));
  assert.equal(plan.kind, "refused");
  assert.match(plan.kind === "refused" ? plan.reason : "", /built as parts \(p2-a\).*Nothing was changed\.$/);
  assert.equal(git(repo, "rev-parse", "HEAD"), head);
});

test("parts allowed: a phase built as parts is carried on at that phase, with no reset, no folded commits and no turn plan", async () => {
  const { repo } = await phaseTwoBegun();
  await upsertPart(repo, RUN, { phase: 2, part: "A", name: "p2-a", phase_run_id: PART_RUN, state: "pending", updated_at: "2026-01-01T00:00:00.000Z" });
  const head = git(repo, "rev-parse", "HEAD");
  const plan = await planBuildResume({ ...input(repo), partsAllowed: true });
  assert.equal(plan.kind, "drive");
  if (plan.kind !== "drive") throw new Error("expected a drive");
  assert.equal(plan.lastFinishedPhase, 1);
  assert.equal(plan.startingPhase, 2);
  assert.equal(plan.foldedCommits, 0);
  assert.equal(plan.turnResume, undefined);
  assert.equal(git(repo, "rev-parse", "HEAD"), head, "HEAD is where the parts left it");
});

test("parts allowed, but no part of the next phase is recorded: the build is planned as before", async () => {
  const { repo, boundary } = await phaseTwoBegun();
  const plan = await planBuildResume({ ...input(repo), partsAllowed: true });
  assert.equal(plan.kind, "drive");
  if (plan.kind !== "drive") throw new Error("expected a drive");
  assert.equal(plan.startingPhase, 2);
  assert.equal(plan.foldedCommits, 1, "the uncounted commit of the unfinished sequential phase is folded back, as before");
  assert.equal(git(repo, "rev-parse", "HEAD"), boundary);
});
