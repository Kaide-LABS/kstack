// Which commits since a cut-off turn started can be shown to be the turn's own, from the build-turn ledger's recorded starts and stops.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { tempGitRepo } from "../osa/fixtures.test.ts";
import { recordOwnCommit } from "../verify/own-commits.ts";
import { assessCutOffWork, cutOffWorkUsable } from "./cut-off-work.ts";
import type { TurnLedgerEntry } from "./turn-ledger.ts";

const PRUN = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const git = (repo: string, ...args: string[]): string => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();

async function commit(repo: string, name: string): Promise<string> {
  await writeFile(join(repo, name), `${name}\n`, "utf8");
  git(repo, "add", "--", name);
  git(repo, "commit", "-q", "-m", `write ${name}`);
  return git(repo, "rev-parse", "HEAD");
}

function entry(turnIndex: number, o: { before: string; after?: string; from?: string; state?: TurnLedgerEntry["state"] }): TurnLedgerEntry {
  return {
    phase: 1,
    phase_run_id: PRUN,
    turn_index: turnIndex,
    slot_index: 1,
    archetype: "executor",
    provider: "claude-code",
    session: { support: "none", id: null, mode: "none" },
    state: o.state ?? (o.after === undefined ? "started" : "stopped"),
    head_before: o.before,
    ...(o.after !== undefined ? { head_after: o.after } : {}),
    ...(o.from !== undefined ? { reconcile_from: o.from } : {}),
    commits: [],
    handoff_path: `.osa/runs/${PRUN}/handoff/1/00${String(turnIndex)}-executor-claude-code.json`,
    failure_kind: null,
    started_at: "2026-01-01T00:00:00.000Z",
    ended_at: null,
  };
}

async function history(): Promise<{ repo: string; b: string; c1: string; c2: string; c3: string }> {
  const repo = await tempGitRepo("osa-cut-off-work-");
  const b = await commit(repo, "base.txt");
  const c1 = await commit(repo, "one.txt");
  const c2 = await commit(repo, "two.txt");
  const c3 = await commit(repo, "three.txt");
  return { repo, b, c1, c2, c3 };
}

test("no commits since the turn started: nothing to count and nothing to prove", async () => {
  const h = await history();
  assert.equal(await assessCutOffWork({ repoDir: h.repo, base: h.c3, head: h.c3, attempts: [] }), null);
  assert.equal(await assessCutOffWork({ repoDir: h.repo, base: h.c3, head: h.c3, attempts: [entry(1, { before: h.c3 })] }), null, "even for an attempt that never ended");
});

test("an attempt that recorded where it stopped, with HEAD still there, proves every commit since the base", async () => {
  const h = await history();
  const work = await assessCutOffWork({ repoDir: h.repo, base: h.b, head: h.c3, attempts: [entry(1, { before: h.b, after: h.c3 })] });
  assert.deepStrictEqual(work?.commits, [h.c1, h.c2, h.c3]);
  assert.deepStrictEqual(work?.unproven, []);
  assert.equal(work?.why, null);
  assert.ok(work !== null && cutOffWorkUsable(work));
});

test("an attempt OSA never saw stop (a crash) or an entry from before head_after existed proves nothing", async () => {
  const h = await history();
  for (const attempts of [[entry(1, { before: h.b })], [entry(1, { before: h.b, state: "stopped" })]]) {
    const work = await assessCutOffWork({ repoDir: h.repo, base: h.b, head: h.c3, attempts });
    assert.deepStrictEqual(work?.unproven, [h.c1, h.c2, h.c3]);
    assert.match(work?.why ?? "", /never saw attempt 1 of this turn stop/);
    assert.ok(work !== null && !cutOffWorkUsable(work));
    assert.ok(work !== null && cutOffWorkUsable({ ...work, acceptedByPerson: true }));
  }
});

test("HEAD that moved after the recorded stop leaves only the later commits unproven", async () => {
  const h = await history();
  const work = await assessCutOffWork({ repoDir: h.repo, base: h.b, head: h.c3, attempts: [entry(1, { before: h.b, after: h.c1 })] });
  assert.deepStrictEqual(work?.unproven, [h.c2, h.c3]);
  assert.match(work?.why ?? "", /HEAD moved after KStack recorded where the last attempt of this turn stopped/);
});

test("no attempt on record (a run recorded before the ledger existed) proves nothing", async () => {
  const h = await history();
  const work = await assessCutOffWork({ repoDir: h.repo, base: h.b, head: h.c2, attempts: [] });
  assert.deepStrictEqual(work?.unproven, [h.c1, h.c2]);
  assert.match(work?.why ?? "", /no record of an attempt/);
});

test("attempts must chain: a start that is not where the one before stopped breaks the proof there", async () => {
  const h = await history();
  const work = await assessCutOffWork({
    repoDir: h.repo,
    base: h.b,
    head: h.c3,
    attempts: [entry(1, { before: h.b, after: h.c1 }), entry(2, { before: h.c2, after: h.c3 })],
  });
  assert.deepStrictEqual(work?.unproven, [h.c2, h.c3], "the commit between the two attempts was not made by either");
  assert.match(work?.why ?? "", /commits were made in between that KStack did not see/);
});

test("two attempts that chain prove the whole turn, and a rewind back to the base starts the chain again", async () => {
  const h = await history();
  const chained = await assessCutOffWork({ repoDir: h.repo, base: h.b, head: h.c3, attempts: [entry(1, { before: h.b, after: h.c1 }), entry(2, { before: h.c1, after: h.c3 })] });
  assert.deepStrictEqual(chained?.unproven, []);
  // attempt 1 went on to c3 and was then rewound (a continuity retry); attempt 2 started again at the base and stopped at c2, where HEAD is
  const rewound = await assessCutOffWork({ repoDir: h.repo, base: h.b, head: h.c2, attempts: [entry(1, { before: h.b, after: h.c3, state: "completed" }), entry(2, { before: h.b, after: h.c2 })] });
  assert.deepStrictEqual(rewound?.unproven, []);
});

test("a resumed attempt's reconcile_from vouches for what the resume before it proved or had accepted; a different base does not", async () => {
  const h = await history();
  // attempt 1 crashed (no stop recorded); a person accepted everything up to c1 and attempt 2 was resumed from there, then stopped at c3.
  const vouched = await assessCutOffWork({ repoDir: h.repo, base: h.b, head: h.c3, attempts: [entry(1, { before: h.b }), entry(2, { before: h.c1, after: h.c3, from: h.b })] });
  assert.deepStrictEqual(vouched?.unproven, []);
  const other = await assessCutOffWork({ repoDir: h.repo, base: h.b, head: h.c3, attempts: [entry(1, { before: h.b }), entry(2, { before: h.c1, after: h.c3, from: h.c1 })] });
  assert.deepStrictEqual(other?.unproven, [h.c1, h.c2, h.c3]);
  const missing = await assessCutOffWork({ repoDir: h.repo, base: h.b, head: h.c3, attempts: [entry(1, { before: h.b }), entry(2, { before: h.c1, after: h.c3 })] });
  assert.deepStrictEqual(missing?.unproven, [h.c1, h.c2, h.c3]);
});

test("a recorded stop that does not follow its start is not believed", async () => {
  const h = await history();
  const branch = git(h.repo, "rev-parse", "--abbrev-ref", "HEAD");
  git(h.repo, "checkout", "-q", "-b", "side", h.b);
  const side = await commit(h.repo, "side.txt");
  git(h.repo, "checkout", "-q", branch);
  const work = await assessCutOffWork({ repoDir: h.repo, base: h.c1, head: h.c3, attempts: [entry(1, { before: h.c1, after: side })] });
  assert.deepStrictEqual(work?.unproven, [h.c2, h.c3]);
  assert.match(work?.why ?? "", /does not follow its start/);
});

test("commits OSA made itself after the stop (its closing bookkeeping) are not unproven; a hand commit among them still is", async () => {
  const h = await history();
  const stoppedAt = h.c1;
  // c2 was made by OSA's own commit function after the stop; c3 by hand.
  await recordOwnCommit(h.repo, h.c2);
  const mixed = await assessCutOffWork({ repoDir: h.repo, base: h.b, head: h.c3, attempts: [entry(1, { before: h.b, after: stoppedAt })] });
  assert.deepStrictEqual(mixed?.unproven, [h.c3]);
  const ownOnly = await assessCutOffWork({ repoDir: h.repo, base: h.b, head: h.c2, attempts: [entry(1, { before: h.b, after: stoppedAt })] });
  assert.deepStrictEqual(ownOnly?.unproven, []);
  assert.equal(ownOnly?.why, null);
  assert.deepStrictEqual(ownOnly?.commits, [h.c1, h.c2], "they are still part of the range the record covers");
});
