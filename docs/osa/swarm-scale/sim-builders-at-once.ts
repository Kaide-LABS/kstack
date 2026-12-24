// Question 1 of SWARM_SCALE_DESIGN.md: with 4 parts and 4 free seats, how many builders really run at once, and what does the benchmark report?
//
// Runs the REAL `runParts` (real scheduler, real worktree creation, real run loop, real ledger) with fake providers that sleep. Truth is taken with
// this script's own clock, three ways. The benchmark's number is computed with the benchmark's own functions (`partSpans`, `maxConcurrent`) from the
// hand-over records, whose two timestamps are typed by the builder model and are never replaced by the harness.
//
//   node docs/osa/swarm-scale/sim-builders-at-once.ts
//
// One real millisecond of fake work stands for half a second of a real builder, so the "model's" timestamps are written on a clock 500 times faster.

import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { RunConfig as RunConfigSchema, type ProviderId } from "../../../src/domain/run.ts";
import { runParts, type PartsRunResult } from "../../../src/dispatch/parts-swarm.ts";
import { readTurnLedger } from "../../../src/dispatch/turn-ledger.ts";
import { handoffPath } from "../../../src/util/paths.ts";
import { maxConcurrent, partSpans } from "../../../bench/lib/measure.ts";
import { adapters, cleanup, fakeProvider, healthyPreflight, makeRepo, peakOf } from "./lib.ts";

const OSA_RUN = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";
const RUN_IDS: Readonly<Record<string, string>> = {
  "p1-a": "3fa85f64-5717-4562-b3fc-2c963f66afa1",
  "p1-b": "3fa85f64-5717-4562-b3fc-2c963f66afa2",
  "p1-c": "3fa85f64-5717-4562-b3fc-2c963f66afa3",
  "p1-d": "3fa85f64-5717-4562-b3fc-2c963f66afa4",
};
const LETTERS = ["A", "B", "C", "D"] as const;
/** Fake builder work per part, real ms. At 1 ms = 0.5 s these are builders of 150, 250, 200 and 325 s (the benchmark's swarm builds took 229 to 296 s). */
const WORK_MS: Readonly<Record<string, number>> = { "p1-a": 300, "p1-b": 500, "p1-c": 400, "p1-d": 650 };
const SCALE = 500;

const TEMPLATE = RunConfigSchema.parse({
  run_id: "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  repo_dir: "/template/unused",
  // One provider on both seats, as the benchmark of 2026-12-24 ran it.
  executor_providers: ["claude-code", "claude-code"],
  turn_timeout_ms: 60_000,
  phase: 1,
  spec_path: "PHASE_1_SPEC.md",
  baby_prd_path: "baby_prd.md",
  context_path: "context.md",
});

type Stamp = (part: string, from: number, to: number, t0: number) => { from: number; to: number };
/** What a builder model might type into started_at / completed_at. Only the first is the truth; the others are ASSUMED behaviours, named in the design doc. */
const STAMPS: Readonly<Record<string, Stamp>> = {
  "honest (reads the clock at start and at end)": (_p, from, to) => ({ from, to }),
  "one clock read at the end, started_at = completed_at": (_p, _from, to) => ({ from: to, to }),
  "one clock read at the end, started_at guessed 60 s earlier": (_p, _from, to) => ({ from: to - 60_000 / SCALE, to }),
  "A and B honest, C and D guess 60 s": (p, from, to) => (p === "p1-a" || p === "p1-b" ? { from, to } : { from: to - 60_000 / SCALE, to }),
  "A honest, the others guess 60 s": (p, from, to) => (p === "p1-a" ? { from, to } : { from: to - 60_000 / SCALE, to }),
  "every builder copies the same made-up pair": (_p, _f, _t, t0) => ({ from: t0, to: t0 + 300_000 / SCALE }),
};

const iso = (realMs: number, t0: number): string => new Date(Date.parse("2026-12-24T12:00:00Z") + (realMs - t0) * SCALE).toISOString();

async function scenario(name: string, limit: number, concurrentWorktrees: boolean): Promise<void> {
  const { repoDir, baseSha, rootDir } = await makeRepo(300);
  try {
    const t0 = Date.now();
    const fake = fakeProvider({ runIdOf: (part) => RUN_IDS[part] ?? "", workMs: (part) => WORK_MS[part] ?? 300, stamp: (_part, from, to) => ({ started_at: iso(from, t0), completed_at: iso(to, t0) }) });
    const out: PartsRunResult = await runParts(
      {
        repoDir,
        osaRunId: OSA_RUN,
        phase: 1,
        baseSha,
        baseConfig: TEMPLATE,
        worktreeRoot: join(rootDir, "worktrees"),
        parts: LETTERS.map((letter) => ({ letter, phaseRunId: RUN_IDS[`p1-${letter.toLowerCase()}`] ?? "", files: [`p1-${letter.toLowerCase()}.txt`] })),
        secondPass: "never",
        ...(concurrentWorktrees ? { concurrentWorktrees: true } : {}),
      },
      {
        limits: { "claude-code": limit } as Partial<Record<ProviderId, number>>,
        dispatchDeps: { adapters: adapters(), runProcessFn: fake.runProcessFn, preflightFn: healthyPreflight, sleepFn: () => Promise.resolve(), networkRetryDelaysMs: [] },
      },
    );
    if (out.halted) throw new Error(`the fake parts run halted: ${out.reason ?? ""}`);

    // Truth 1: fake processes in flight (this script's clock). Truth 2: the parts runner's own times. Truth 3: each part's turn ledger (harness clock).
    const runner = out.parts.map((p) => ({ from: p.builderStartedAt ?? 0, to: p.endedAt ?? 0 }));
    const ledger: { from: number; to: number }[] = [];
    for (const p of out.parts) {
      for (const e of (await readTurnLedger(p.worktreePath ?? "", OSA_RUN))?.entries ?? []) {
        if (e.archetype === "executor" && e.ended_at !== null) ledger.push({ from: Date.parse(e.started_at), to: Date.parse(e.ended_at) });
      }
    }
    console.log(`\n== ${name}`);
    console.log(`   setup before each builder started (ms, harness clock): ${out.parts.map((p) => `${p.name} ${String((p.builderStartedAt ?? 0) - (p.startedAt ?? 0))}`).join(", ")}`);
    console.log(`   builder spans from the run start (ms): ${out.parts.map((p) => `${p.name} ${String((p.builderStartedAt ?? 0) - t0)}-${String((p.endedAt ?? 0) - t0)}`).join(", ")}`);
    console.log(`   TRUE builders at once: fake processes ${String(fake.peak())}, parts runner ${String(peakOf(runner))}, turn ledgers ${String(peakOf(ledger))}`);

    // The benchmark's count for the same run, for each thing the model might have typed. The copies are laid out as `copyPartRecords` lays them out.
    for (const [label, stamp] of Object.entries(STAMPS)) {
      const runDir = join(rootDir, `bench-view-${String(Object.keys(STAMPS).indexOf(label))}`);
      for (const p of out.parts) {
        const src = dirname(handoffPath(p.worktreePath ?? "", RUN_IDS[p.name] ?? "", 1, 0, "executor", "x"));
        const dst = join(runDir, "parts", p.name, "handoff", "1");
        await mkdir(dst, { recursive: true });
        await cp(src, dst, { recursive: true });
        const span = fake.spans.find((s) => s.part === p.name);
        if (span === undefined) throw new Error("no span");
        const typed = stamp(p.name, span.from, span.to, t0);
        for (const f of (await readdir(dst)).filter((x) => x.endsWith(".json"))) {
          const rec = JSON.parse(await readFile(join(dst, f), "utf8")) as Record<string, unknown>;
          rec["started_at"] = iso(typed.from, t0);
          rec["completed_at"] = iso(typed.to, t0);
          await writeFile(join(dst, f), JSON.stringify(rec));
        }
      }
      const spans = await partSpans(runDir);
      console.log(`   benchmark "builders at once" when the model typed: ${label.padEnd(58)} -> ${String(maxConcurrent(spans.map((s) => ({ key: s.part, from: s.from, to: s.to }))))}`);
    }
  } finally {
    await cleanup(repoDir, rootDir);
  }
}

await scenario("4 parts, 4 seats, worktrees made at the same time (the pipeline's setting)", 4, true);
await scenario("4 parts, 4 seats, worktrees made one at a time (the old setting)", 4, false);
await scenario("4 parts, 1 seat: builders truly run one after another", 1, true);
