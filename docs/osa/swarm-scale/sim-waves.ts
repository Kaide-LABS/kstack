// Question 2 of SWARM_SCALE_DESIGN.md: can dependent work be built in waves with the swarm code main already has?
//
// A prototype, not product code. It builds one phase of five parts with fake providers and REAL swarm functions (`runPart`, `runParts`, `combineParts`,
// `commitCombine`, real worktrees, real git):
//
//   wave 0   Part A   the shared piece (src/store.mjs) and package.json      one builder, alone
//   wave 1   Parts B, C, D   three commands that import the store            three builders at once, each worktree made FROM the merge of wave 0
//   wave 2   Part E   the index file that imports B, C and D                 one builder, worktree made from the merge of wave 1
//
// Each fake builder first checks that the files it needs are really in its worktree (a consumer runs its "test" against the real store), then writes
// only its own files. After each wave the existing combine checks run (every part changed only its declared files) and the wave is merged and committed.
// The script prints the wall time of three plans for the same work: one builder after another, the written-interface split (all five at once, each
// consumer against a stub) and waves; then it shows a failing consumer and the carry-on.
//
//   node docs/osa/swarm-scale/sim-waves.ts
//
// What it had to work around is listed at the end: that list is the product change a real wave build needs.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { RunConfig as RunConfigSchema, type ProviderId } from "../../../src/domain/run.ts";
import { commitCombine } from "../../../src/dispatch/combine-record.ts";
import { combineParts, type CombinePart } from "../../../src/dispatch/parts-combine.ts";
import type { PartLetter } from "../../../src/dispatch/parts-index.ts";
import { runPart } from "../../../src/dispatch/parts-run.ts";
import { runParts } from "../../../src/dispatch/parts-swarm.ts";
import { readWorktreeRegistry } from "../../../src/dispatch/worktree-registry.ts";
import { adapters, cleanup, fakeProvider, git, healthyPreflight, makeRepo } from "./lib.ts";

const OSA_RUN = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";
const RUN_ID = (letter: string): string => `3fa85f64-5717-4562-b3fc-2c963f66afa${String("abcde".indexOf(letter.toLowerCase()) + 1)}`;
const TEMPLATE = RunConfigSchema.parse({
  run_id: "3fa85f64-5717-4562-b3fc-2c963f66afa9",
  repo_dir: "/template/unused",
  executor_providers: ["claude-code", "claude-code"],
  turn_timeout_ms: 60_000,
  phase: 1,
  spec_path: "PHASE_1_SPEC.md",
  baby_prd_path: "baby_prd.md",
  context_path: "context.md",
});

interface Part {
  readonly letter: PartLetter;
  readonly files: readonly string[];
  /** Parts whose finished code this part needs in its worktree. */
  readonly needs: readonly PartLetter[];
  /** Fake builder work, real ms (1 ms stands for 0.5 s). */
  readonly workMs: number;
}
/** The "notes" shape of the gap test: a store, commands over it, and an index. package.json belongs to the part that is built alone. */
const PARTS: readonly Part[] = [
  { letter: "A", files: ["src/store.mjs", "package.json"], needs: [], workMs: 240 },
  { letter: "B", files: ["src/add.mjs"], needs: ["A"], workMs: 200 },
  { letter: "C", files: ["src/list.mjs"], needs: ["A"], workMs: 260 },
  { letter: "D", files: ["src/remove.mjs"], needs: ["A"], workMs: 220 },
  { letter: "E", files: ["src/index.mjs"], needs: ["B", "C", "D"], workMs: 120 },
];
const byName = (name: string): Part => PARTS.find((p) => `p1-${p.letter.toLowerCase()}` === name) as Part;

/** Wave of a part = longest chain of needs under it. Pure; a cycle would loop, and the real thing must refuse one first (`findCycle` on the interface branch). */
function waveOf(part: Part): number {
  return part.needs.length === 0 ? 0 : 1 + Math.max(...part.needs.map((l) => waveOf(PARTS.find((p) => p.letter === l) as Part)));
}

const fail = new Set<string>();
function provider() {
  return fakeProvider({
    runIdOf: (name) => RUN_ID(byName(name).letter),
    workMs: (name) => byName(name).workMs,
    stamp: () => ({ started_at: "2026-12-24T12:00:00Z", completed_at: "2026-12-24T12:05:00Z" }),
    files: (name) => byName(name).files.map((path) => ({ path, content: path.endsWith(".json") ? '{ "type": "module" }\n' : `// ${name}\n${byName(name).needs.map((l) => `import "./${(PARTS.find((p) => p.letter === l) as Part).files[0]?.replace("src/", "") ?? ""}";`).join("\n")}\nexport const ${name.replace("-", "_")} = true;\n` })),
    check: async (name, cwd) => {
      if (fail.has(name)) throw new Error(`${name}: the fake builder was told to fail`);
      for (const letter of byName(name).needs) {
        const needed = (PARTS.find((p) => p.letter === letter) as Part).files[0] ?? "";
        if (!existsSync(join(cwd, needed))) throw new Error(`${name}: ${needed} (Part ${letter}) is not in this worktree`);
      }
    },
  });
}

const dispatchDeps = (fake: ReturnType<typeof provider>) => ({ adapters: adapters(), runProcessFn: fake.runProcessFn, preflightFn: healthyPreflight, sleepFn: () => Promise.resolve(), networkRetryDelaysMs: [] });

/** One wave: build its parts from `baseSha`, run the existing combine checks, merge and commit. Returns the merge commit. */
async function buildWave(repoDir: string, rootDir: string, baseSha: string, parts: readonly Part[], fake: ReturnType<typeof provider>): Promise<{ ok: true; mergeSha: string; ms: number } | { ok: false; reason: string; states: string }> {
  const t = Date.now();
  const worktreeRoot = join(rootDir, "worktrees");
  const base = { repoDir, osaRunId: OSA_RUN, phase: 1, baseSha, baseConfig: TEMPLATE, worktreeRoot, secondPass: "never" as const };
  let outcomes: { letter: PartLetter; state: string; worktreePath: string | null; branch: string | null; reason: string | null }[];
  if (parts.length === 1) {
    // WORKAROUND 1: `runParts` refuses fewer than two parts (MIN_PARTS), so a wave of one part goes through `runPart`.
    const p = parts[0] as Part;
    try {
      const out = await runPart({ ...base, phaseRunId: RUN_ID(p.letter), letter: p.letter, files: p.files }, { dispatchDeps: dispatchDeps(fake) });
      outcomes = [{ letter: p.letter, state: out.state, worktreePath: out.worktreePath, branch: out.branch, reason: out.reason ?? out.runResult?.problems.join("; ") ?? null }];
    } catch (err) {
      outcomes = [{ letter: p.letter, state: "failed", worktreePath: null, branch: null, reason: err instanceof Error ? err.message : String(err) }];
    }
  } else {
    const out = await runParts(
      { ...base, parts: parts.map((p) => ({ letter: p.letter, phaseRunId: RUN_ID(p.letter), files: p.files })), concurrentWorktrees: true },
      { limits: { "claude-code": 4 } as Partial<Record<ProviderId, number>>, dispatchDeps: dispatchDeps(fake) },
    );
    outcomes = out.parts.map((p) => ({ letter: p.letter, state: p.state, worktreePath: p.worktreePath, branch: p.branch, reason: p.reason }));
  }
  const states = outcomes.map((o) => `${o.letter}:${o.state}`).join(" ");
  const bad = outcomes.find((o) => o.state !== "built");
  if (bad !== undefined) return { ok: false, reason: `Part ${bad.letter} ${bad.state}: ${(bad.reason ?? "").slice(0, 140)}`, states };
  const registry = (await readWorktreeRegistry(repoDir, OSA_RUN))?.entries ?? [];
  const toCombine: CombinePart[] = parts.map((p) => {
    const o = outcomes.find((x) => x.letter === p.letter);
    return { letter: p.letter, branch: o?.branch ?? "", worktreePath: o?.worktreePath ?? "", declaredFiles: p.files };
  });
  // WORKAROUND 2: the combine refuses a part that names a shared file such as package.json (`declaredProblem`). A wave of ONE part has nobody to clash
  // with, so the prototype hides the manifest from that check for a one-part wave only; the part's real diff still has to stay inside its files.
  const forCheck = parts.length === 1 ? toCombine.map((c) => ({ ...c, declaredFiles: c.declaredFiles.filter((f) => f !== "package.json") })) : toCombine;
  const soloManifest = parts.length === 1 && (parts[0] as Part).files.includes("package.json");
  let mergedFiles: readonly string[];
  if (soloManifest) {
    // The one-part wave with a manifest: merged by hand here, since `combineParts` would refuse the diff (package.json is "outside" the hidden list).
    const tip = (await git(repoDir, ["rev-parse", toCombine[0]?.branch ?? ""])).trim();
    const changed = (await git(repoDir, ["diff", "--name-only", "--no-renames", baseSha, tip])).split("\n").filter((x) => x !== "");
    const outside = changed.filter((f) => !(parts[0] as Part).files.includes(f));
    if (outside.length > 0) return { ok: false, reason: `Part ${(parts[0] as Part).letter} changed ${outside.join(", ")}, outside its files`, states };
    await git(repoDir, ["merge", "--no-ff", "--no-commit", tip]);
    mergedFiles = changed;
  } else {
    const combined = await combineParts({ repoDir, baseSha, parts: forCheck, registry });
    if (!combined.ok) return { ok: false, reason: combined.reason.slice(0, 200), states };
    mergedFiles = combined.mergedFiles;
  }
  const commit = await commitCombine({ repoDir, phase: 1, parts: parts.map((p) => p.letter), mergedFiles });
  if (!commit.ok) return { ok: false, reason: commit.reason, states };
  return { ok: true, mergeSha: commit.commit, ms: Date.now() - t };
}

async function waves(label: string): Promise<void> {
  const { repoDir, baseSha, rootDir } = await makeRepo(50);
  try {
    const fake = provider();
    const t0 = Date.now();
    let base = baseSha;
    const depth = Math.max(...PARTS.map(waveOf));
    console.log(`\n== ${label}`);
    for (let w = 0; w <= depth; w++) {
      const members = PARTS.filter((p) => waveOf(p) === w);
      const done = await buildWave(repoDir, rootDir, base, members, fake);
      if (!done.ok) {
        console.log(`   wave ${String(w)} (${members.map((p) => p.letter).join(", ")}) STOPPED: ${done.reason}   [${done.states}]`);
        console.log(`   kept: HEAD is the merge of wave ${String(w - 1)} (${(await git(repoDir, ["rev-parse", "--short", "HEAD"])).trim()}); nothing of wave ${String(w)} was merged; later waves never started (no builder, no worktree).`);
        // The carry-on: the failed part is fixed and the SAME wave is run again. Parts recorded built are not run again by `runPart`.
        fail.clear();
        const index = JSON.parse(await readFile(join(repoDir, ".osa", "runs", OSA_RUN, "parts.json"), "utf8")) as { entries: { name: string; state: string }[] };
        console.log(`   parts index after the stop: ${index.entries.map((e) => `${e.name}=${e.state}`).join(", ")}`);
        console.log("   WORKAROUND 3: a part recorded `failed` is never run again (parts-run.ts:235-240), and its worktree is not reused (worktree.ts:169-171); the product resumes only `stopped` parts. A real wave build needs the same rule as today: a failed part stops the phase for a person.");
        return;
      }
      console.log(`   wave ${String(w)} (${members.map((p) => p.letter).join(", ")}) built, checked and merged as ${done.mergeSha.slice(0, 8)} in ${String(done.ms)} ms; fake builders at once so far: ${String(fake.peak())}`);
      base = done.mergeSha;
    }
    const total = Date.now() - t0;
    const tracked = (await git(repoDir, ["ls-files", "src", "package.json"])).split("\n").filter((x) => x !== "").join(", ");
    console.log(`   final tree holds: ${tracked}`);
    const work = (ls: readonly string[]): number => Math.max(...PARTS.filter((p) => ls.includes(p.letter)).map((p) => p.workMs));
    const seq = PARTS.reduce((s, p) => s + p.workMs, 0);
    const allAtOnce = work(["A", "B", "C", "D", "E"]);
    const waveSum = work(["A"]) + work(["B", "C", "D"]) + work(["E"]);
    console.log(`   builder work (fake ms; x0.5 = seconds): one after another ${String(seq)}; waves ${String(waveSum)}; all five at once against stubs ${String(allAtOnce)}`);
    console.log(`   as a share of one-after-another: waves ${String(Math.round((waveSum / seq) * 100))}%, all at once ${String(Math.round((allAtOnce / seq) * 100))}%`);
    console.log(`   what the harness itself added for three waves (worktrees, run loop, checks, merges, commits), in REAL ms: ${String(total - waveSum)} (about ${String(Math.round((total - waveSum) / (depth + 1)))} per wave; a real builder turn is minutes)`);
  } finally {
    await cleanup(repoDir, rootDir);
  }
}

await waves("waves: A, then B C D at once from A's merge, then E from their merge");
fail.add("p1-c");
await waves("the same, but Part C's builder fails");
