// Question 1b of SWARM_SCALE_DESIGN.md: is "git worktree add failed: failed to read .git/worktrees/p1-a/commondir" a real race?
//
// (1) RAW: N `git worktree add -b` commands started at the same moment in one repository, with no retry, repeated. Counts the failures by message.
// (2) PRODUCT: the same N through `createPartWorktree` the way `build.parallel.concurrentWorktrees` calls it (registry reads and writes through one
//     gate, `git worktree add` outside it, with the product's own retry). Counts failures and the back-off waits the retry spent.
//
//   node docs/osa/swarm-scale/sim-worktree-race.ts [rounds=30]
//
// Real git, real files, no model.

import { join } from "node:path";
import { runProcess } from "../../../src/util/exec.ts";
import { ADD_RACE, createPartWorktree } from "../../../src/verify/worktree.ts";
import { cleanup, makeRepo } from "./lib.ts";

const ROUNDS = Number(process.argv[2] ?? "30");
const RUN = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";

function inOrder(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn);
    tail = run.catch(() => undefined);
    return run;
  };
}

async function raw(n: number): Promise<{ failed: number; race: number; other: string[]; ms: number }> {
  let failed = 0;
  let race = 0;
  let ms = 0;
  const other: string[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    const { repoDir, baseSha, rootDir } = await makeRepo(300);
    try {
      const t = Date.now();
      const results = await Promise.all(
        Array.from({ length: n }, (_, i) => runProcess({ command: "git", args: ["worktree", "add", "-b", `sim/part-${String(i)}`, join(rootDir, `p1-${String(i)}`), baseSha], cwd: repoDir, timeoutMs: 60_000 })),
      );
      ms += Date.now() - t;
      for (const r of results) {
        if (r.exitCode === 0) continue;
        failed += 1;
        if (ADD_RACE.test(r.stderr)) race += 1;
        else other.push((r.stderr.split("\n").find((l) => /^(fatal|error):/.test(l)) ?? r.stderr).slice(0, 160));
      }
    } finally {
      await cleanup(repoDir, rootDir);
    }
  }
  return { failed, race, other, ms: Math.round(ms / ROUNDS) };
}

async function product(n: number): Promise<{ failed: number; reasons: string[]; waits: number; ms: number }> {
  let failed = 0;
  let waits = 0;
  let ms = 0;
  const reasons: string[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    const { repoDir, baseSha, rootDir } = await makeRepo(300);
    try {
      const serialize = inOrder();
      const t = Date.now();
      const results = await Promise.all(
        Array.from({ length: n }, (_, i) =>
          createPartWorktree({ repoDir, root: join(rootDir, "worktrees"), runId: RUN, part: `p1-${String(i)}`, baseSha }, { serialize, onWait: () => { waits += 1; } }),
        ),
      );
      ms += Date.now() - t;
      for (const r of results) {
        if (r.created) continue;
        failed += 1;
        reasons.push(r.reason.slice(0, 160));
      }
    } finally {
      await cleanup(repoDir, rootDir);
    }
  }
  return { failed, reasons, waits, ms: Math.round(ms / ROUNDS) };
}

console.log(`rounds per row: ${String(ROUNDS)}; each round is a fresh repository of about 300 files`);
for (const n of [2, 4, 5, 10, 20]) {
  const r = await raw(n);
  const uniq = [...new Set(r.other)];
  console.log(`RAW     n=${String(n).padStart(2)}: ${String(r.failed)} of ${String(n * ROUNDS)} adds failed; ${String(r.race)} with the commondir/gitdir/HEAD race message; mean ${String(r.ms)} ms per round${uniq.length > 0 ? `; other: ${uniq.slice(0, 3).join(" | ")}` : ""}`);
}
for (const n of [2, 4, 5, 10, 20]) {
  const p = await product(n);
  const uniq = [...new Set(p.reasons)];
  console.log(`PRODUCT n=${String(n).padStart(2)}: ${String(p.failed)} of ${String(n * ROUNDS)} creations failed; ${String(p.waits)} back-off waits; mean ${String(p.ms)} ms per round${uniq.length > 0 ? `; reasons: ${uniq.slice(0, 3).join(" | ")}` : ""}`);
}
