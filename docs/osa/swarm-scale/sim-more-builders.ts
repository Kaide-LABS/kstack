// Question 3 of SWARM_SCALE_DESIGN.md: when does the step after the builders become the limit, and does combining in tiers help?
//
// Part 1 is MEASURED: the real combine (`combineParts`: every check per part, then one octopus `git merge`) on N real worktrees, N = 2 to 20.
// Part 2 is a MODEL, every figure an estimate: build time against the number of builders for three request sizes, fitted to the two medians of the
//   2026-12-24 `fourindep` benchmark (464.8 s one after another, 258.5 s with 4 parts).
// Part 3 is a MODEL: a seam that breaks sends the build to a repair; flat combine against combine in groups of 5, 20000 random builds per row.
//
//   node docs/osa/swarm-scale/sim-more-builders.ts
//
// No model is called. Parts 2 and 3 are arithmetic; change the constants at the top of each to test another assumption.

import { join } from "node:path";
import { combineParts, type CombinePart } from "../../../src/dispatch/parts-combine.ts";
import type { PartLetter } from "../../../src/dispatch/parts-index.ts";
import { readWorktreeRegistry } from "../../../src/dispatch/worktree-registry.ts";
import { createPartWorktree } from "../../../src/verify/worktree.ts";
import { cleanup, commitFile, git, makeRepo } from "./lib.ts";

const RUN = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";

function inOrder(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn);
    tail = run.catch(() => undefined);
    return run;
  };
}

// ---------- Part 1: the real combine ----------
async function combineCost(n: number): Promise<{ createMs: number; combineMs: number; ok: boolean; reason: string }> {
  const { repoDir, baseSha, rootDir } = await makeRepo(300);
  try {
    const serialize = inOrder();
    const t0 = Date.now();
    const made = await Promise.all(Array.from({ length: n }, (_, i) => createPartWorktree({ repoDir, root: join(rootDir, "worktrees"), runId: RUN, part: `p1-${String(i)}`, baseSha }, { serialize })));
    const createMs = Date.now() - t0;
    const parts: CombinePart[] = [];
    for (const [i, m] of made.entries()) {
      if (!m.created) return { createMs, combineMs: 0, ok: false, reason: m.reason };
      await git(m.path, ["config", "user.email", "sim@example.invalid"]);
      for (let f = 0; f < 4; f++) await commitFile(m.path, `part${String(i)}-file${String(f)}.js`, `export const v${String(f)} = ${String(i)};\n`.repeat(60), `part ${String(i)} file ${String(f)}`);
      // The letter is only a label in the combine's messages; the product type stops at E (MAX_PARTS 5), so the cast is the simulation's own.
      parts.push({ letter: String.fromCharCode(65 + i) as PartLetter, branch: m.branch, worktreePath: m.path, declaredFiles: Array.from({ length: 4 }, (_, f) => `part${String(i)}-file${String(f)}.js`) });
    }
    const registry = (await readWorktreeRegistry(repoDir, RUN))?.entries ?? [];
    const t1 = Date.now();
    const combined = await combineParts({ repoDir, baseSha, parts, registry });
    return { createMs, combineMs: Date.now() - t1, ok: combined.ok, reason: combined.ok ? "" : combined.reason };
  } finally {
    await cleanup(repoDir, rootDir);
  }
}

console.log("PART 1 (measured, real git): the combine of N parts, each 4 files / 240 lines, in a repository of about 300 files");
for (const n of [2, 4, 5, 10, 20]) {
  const r = await combineCost(n);
  console.log(`  N=${String(n).padStart(2)}: worktrees made in ${String(r.createMs).padStart(4)} ms; checks + octopus merge ${String(r.combineMs).padStart(4)} ms; ${r.ok ? "merged" : `REFUSED: ${r.reason.slice(0, 120)}`}`);
}

// ---------- Part 2: build time against the number of builders (ESTIMATES) ----------
// Fitted to the benchmark: one-after-another = 2F + W + R = 464.8 s; four parts = F + u*W/4 + R = 258.5 s.
const F = 30; // ESTIMATE: a builder's cold start (new session, reads spec, PRD, context) in seconds. Not measured.
const U = 1.15; // ESTIMATE: longest part over the mean part. 1 = perfectly even.
const SEQ = 464.8;
const SWARM4 = 258.5;
const W_FIT = (SEQ - 2 * F - (SWARM4 - F)) / (1 - U / 4); // total builder work of fourindep under these two assumptions
const R_FIT = SWARM4 - F - (U * W_FIT) / 4; // everything in the build stage after the last builder: merge, suite, one review turn, records, step 14
const PER_PART = 0.3; // seconds the combine and worktree add per part (Part 1 rounds up to this)
console.log(`\nPART 2 (MODEL, estimates): fitted to the benchmark with cold start F=${String(F)} s and imbalance u=${String(U)}: builder work W=${W_FIT.toFixed(0)} s, serial tail R=${R_FIT.toFixed(0)} s`);
console.log("  build seconds = F + u*W/N + R + 0.3*N   (N=1 is today's one-after-another build: 2F + W + R)");
const sizes: readonly (readonly [string, number])[] = [
  ["ordinary request (fourindep size)", W_FIT],
  ["5x the builder work", W_FIT * 5],
  ["25x the builder work", W_FIT * 25],
];
for (const [label, w] of sizes) {
  // The review reads more code on a bigger request: ESTIMATE that half of the tail grows with the work and half is fixed.
  const r = R_FIT * (0.5 + 0.5 * (w / W_FIT));
  const seq = 2 * F + w + r;
  const row = [2, 3, 4, 5, 10, 20].map((n) => {
    const t = F + (U * w) / n + r + PER_PART * n;
    return `N=${String(n)}: ${t.toFixed(0)} s (${((t / seq) * 100).toFixed(0)}%, tail ${((r / t) * 100).toFixed(0)}%)`;
  });
  console.log(`  ${label}: W=${w.toFixed(0)} s, tail R=${r.toFixed(0)} s, one after another ${seq.toFixed(0)} s`);
  console.log(`     ${row.join("; ")}`);
  // The same with each part reviewed beside the builders and no model turn in the tail (settings main already has): the tail is the suite and the records.
  const shortTail = 45; // ESTIMATE: suite + merge + records + step 14 when no review turn is left in the tail
  const perPartReview = (r - shortTail) / 2; // ESTIMATE: a part's own review costs half of what the one big review cost, whatever N is (a cold start dominates)
  const row2 = [2, 3, 4, 5, 10, 20].map((n) => {
    const t = F + (U * w) / n + Math.max(0, perPartReview) + shortTail + PER_PART * n;
    return `N=${String(n)}: ${t.toFixed(0)} s (${((t / seq) * 100).toFixed(0)}%)`;
  });
  console.log(`     with part reviewers and a code-made tail (ESTIMATE): ${row2.join("; ")}`);
}

// ---------- Part 3: a seam that breaks, flat combine against tiers (MODEL) ----------
// Each part's seam with the rest breaks with probability P_SEAM, independently. A broken build costs one repair: a model turn whose length grows with
// the number of parts it must read, plus the suite again. Tiers: groups of GROUP parts are merged and their own tests run first (at the same time, in
// their own worktrees); a break inside a group is repaired there by a turn that reads GROUP parts; then one final merge and the whole suite.
const SUITE = 30; // ESTIMATE, seconds
const REPAIR_BASE = 60; // ESTIMATE: a repair turn's cold start
const REPAIR_PER_PART = 25; // ESTIMATE: seconds of reading per part the repair turn has to look at
const GROUP = 5;
function mulberry(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
console.log(`\nPART 3 (MODEL, estimates): seconds spent AFTER the builders, mean of 20000 random builds; suite ${String(SUITE)} s, a repair turn ${String(REPAIR_BASE)} s + ${String(REPAIR_PER_PART)} s per part it reads`);
for (const pSeam of [0.02, 0.05, 0.15]) {
  const cells: string[] = [];
  for (const n of [4, 5, 10, 20]) {
    const rand = mulberry(n * 1000 + Math.round(pSeam * 100));
    let flat = 0;
    let tiered = 0;
    let broken = 0;
    const trials = 20000;
    for (let i = 0; i < trials; i++) {
      const bad = Array.from({ length: n }, () => rand() < pSeam);
      const anyBad = bad.some(Boolean);
      if (anyBad) broken += 1;
      // Flat: one merge, the suite; when anything broke, one repair that reads every part, then the suite again.
      flat += SUITE + (anyBad ? REPAIR_BASE + REPAIR_PER_PART * n + SUITE : 0);
      // Tiered: the group suites run at the same time (wall = one suite), the slowest group's repair, then the final suite. Half of the breaks are between
      // groups (ESTIMATE) and are only seen at the final merge, where the repair reads every part as in the flat case.
      const groups = Math.ceil(n / GROUP);
      let groupWall = 0;
      let lateBreak = false;
      for (let g = 0; g < groups; g++) {
        const members = bad.slice(g * GROUP, (g + 1) * GROUP);
        let inGroup = false;
        for (const b of members) {
          if (!b) continue;
          if (rand() < 0.5) inGroup = true;
          else lateBreak = true;
        }
        groupWall = Math.max(groupWall, SUITE + (inGroup ? REPAIR_BASE + REPAIR_PER_PART * members.length + SUITE : 0));
      }
      tiered += (groups > 1 ? groupWall : 0) + SUITE + ((groups > 1 ? lateBreak : anyBad) ? REPAIR_BASE + REPAIR_PER_PART * n + SUITE : 0);
    }
    cells.push(`N=${String(n)}: breaks ${((broken / trials) * 100).toFixed(0)}%, flat ${(flat / trials).toFixed(0)} s, tiers of ${String(GROUP)} ${(tiered / trials).toFixed(0)} s`);
  }
  console.log(`  a part's seam breaks ${(pSeam * 100).toFixed(0)}% of the time -> ${cells.join("; ")}`);
}
