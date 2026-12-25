// Real-provider mode. It spends money: the entry point refuses to start without --confirm-spend (see run.ts), after printing the estimate below.
// The OSA run is the one a person starts with `osa "<prompt>"` and the settings are the documented ones; nothing is simulated.

import { execFile } from "node:child_process";
import { cp, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OsaConfig } from "../../src/domain/osa-config.ts";
import { PROVIDER_IDS, type ProviderId } from "../../src/domain/run.ts";
import { writeParallelGate } from "../../src/osa/parallel-gate.ts";
import { packageRoot, readBuildStamp } from "../../src/verify/build-stamp.ts";
import type { TaskDef, Variant } from "./types.ts";

/** Rough guess, NOT measured: a swarm run is assumed to cost up to 115% of a sequential one (the objective's ceiling). */
export const SWARM_TOKEN_CEILING = 1.15;
/** Placeholder blended price in USD per million tokens. It is an assumption for the estimate only; pass --usd-per-mtok with your own rate. */
export const DEFAULT_USD_PER_MTOK = 10;

export interface SpendEstimate {
  readonly runs: number;
  readonly tokens: number;
  readonly usd: number;
  readonly usdPerMTok: number;
}

export function estimateSpend(tasks: readonly TaskDef[], repeats: number, usdPerMTok: number = DEFAULT_USD_PER_MTOK): SpendEstimate {
  const seq = tasks.reduce((n, t) => n + t.estimate.sequentialTokens, 0) * repeats;
  const tokens = Math.round(seq * (1 + SWARM_TOKEN_CEILING));
  return { runs: tasks.length * repeats * 2, tokens, usd: (tokens / 1_000_000) * usdPerMTok, usdPerMTok };
}

export function renderEstimate(e: SpendEstimate): string {
  return [
    `Estimated spend: ${String(e.runs)} OSA builds, about ${e.tokens.toLocaleString("en-US")} tokens, about $${e.usd.toFixed(2)} at an assumed $${String(e.usdPerMTok)} per million tokens.`,
    "This is a rough guess from per-task token budgets in the task files, NOT a measurement; it excludes the intake, research and spec stages' own calls and any retries.",
    "Provider plans that bill by subscription use instead of tokens will show it as usage, not dollars.",
  ].join("\n");
}

export function parseProviders(text: string): [ProviderId, ProviderId] {
  const ids = text.split(",").map((s) => s.trim());
  const valid = (s: string | undefined): s is ProviderId => (PROVIDER_IDS as readonly string[]).includes(s ?? "");
  // One id means one provider on both seats (the engine allows it: one subscription can fill both). The swarm then needs `--seats 2` or more.
  if (ids.length === 1 && valid(ids[0])) return [ids[0], ids[0]];
  const [a, b] = ids;
  if (ids.length !== 2 || !valid(a) || !valid(b)) throw new Error(`--providers needs one or two provider ids from: ${PROVIDER_IDS.join(", ")}`);
  return [a, b];
}

/**
 * Which stages around the build the benchmark leaves on. The swarm is a build-layer feature, so both are OFF by default: research (web research
 * for the spec) and the pre-mortem (after each phase, with up to two extra fix phases, which run one after another and would swamp the build
 * time being compared). Turn either on with `--research` or `--premortem` to measure the whole pipeline.
 */
export interface BenchLayers {
  readonly research: boolean;
  readonly premortem: boolean;
  /** Swarm variant only: turn on build.parallel.overlapReview (needs a build that has it). */
  readonly overlapReview?: boolean;
  /** Swarm variant only: turn on build.parallel.partReviewers (needs a build that has it). */
  readonly partReviewers?: boolean;
  /** Both variants: turns each provider may run at once (providers.pool maxConcurrent). Absent or 1 = no pool (one at a time). */
  readonly seats?: number;
  /** One provider on both seats: the one model both seats run (providers.pool allows one model per provider). Names it in the pool and in the seat plan. */
  readonly providerModel?: string;
  /** build.parallel.maxParts for both variants (1 to 5). Absent = 2, the setting the benchmark has always used. Set only by --max-parts. */
  readonly maxParts?: number;
}

export const BUILD_ONLY: BenchLayers = { research: false, premortem: false };

/** The osa.config.json of one run. Same for both variants except `build.parallel.enabled`. */
export function realConfig(variant: Variant, providers: readonly [ProviderId, ProviderId], layers: BenchLayers = BUILD_ONLY): OsaConfig {
  return OsaConfig.parse({
    providers: {
      pair: [...providers],
      ...(layers.providerModel !== undefined && providers[0] === providers[1] ? { seatModels: [layers.providerModel, layers.providerModel] } : {}),
      ...((layers.seats ?? 1) > 1
        ? { pool: [...new Set(providers)].map((provider) => ({ provider, ...(layers.providerModel !== undefined && providers[0] === providers[1] ? { model: layers.providerModel } : {}), maxConcurrent: layers.seats })) }
        : {}),
    },
    research: { enabled: layers.research },
    premortem: { mode: layers.premortem ? "on" : "off" },
    agents: { application: false },
    memory: { global: { capture: false, reuse: { enabled: false } } },
    build: { parallel: { enabled: variant === "swarm", maxParts: layers.maxParts ?? 2, secondPass: "never", ...(variant === "swarm" && layers.overlapReview === true ? { overlapReview: true } : {}), ...(variant === "swarm" && layers.partReviewers === true ? { partReviewers: true } : {}) } },
    tests: { command: ["node", "--test"] },
  });
}

/** The command line of one run: `osa "<goal>" --yes --accept-risky --level full` in the task's repository. */
export function realCommand(task: TaskDef, repoDir: string): { command: string; args: string[] } {
  return { command: process.execPath, args: [join(packageRoot(), "dist", "cli", "main.js"), task.goal, "--yes", "--accept-risky", "--level", "full", "--repo-dir", repoDir, "--json"] };
}

function sh(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    execFile(command, [...args], { cwd, env, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, _out, stderr) => {
      resolve({ code: err === null ? 0 : typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1, stderr });
    });
  });
}

/**
 * Prepares one repository and runs OSA in it. The swarm refuses to run without a passed parallel-parts gate for this exact build; the gate is
 * meant to be earned by three real runs. Here a benchmark-only gate record is written to a temporary file named by OSA_PARALLEL_GATE (never to
 * the user's ~/.osa), so the swarm can be measured at all. The report says so.
 */
export async function realBuild(task: TaskDef, variant: Variant, providers: readonly [ProviderId, ProviderId], timeoutMs: number, layers: BenchLayers = BUILD_ONLY): Promise<{ repoDir: string; exitCode: number; stderr: string }> {
  const repoDir = await mkdtemp(join(tmpdir(), `osa-bench-${task.id}-${variant}-`));
  await cp(join(task.dir, "fixture"), repoDir, { recursive: true });
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "bench", GIT_AUTHOR_EMAIL: "bench@example.invalid", GIT_COMMITTER_NAME: "bench", GIT_COMMITTER_EMAIL: "bench@example.invalid" };
  await writeFile(join(repoDir, "osa.config.json"), JSON.stringify(realConfig(variant, providers, layers), null, 2));
  for (const args of [["init", "-q"], ["add", "-A"], ["commit", "-q", "-m", "fixture"]]) await sh("git", args, repoDir, gitEnv, 60_000);
  const gateDir = await mkdtemp(join(tmpdir(), "osa-bench-gate-"));
  const gatePath = join(gateDir, "parallel-gate.json");
  const stamp = readBuildStamp(packageRoot());
  if (stamp === null) throw new Error("dist/ has no build stamp: run `npm run build` first");
  await writeParallelGate(gatePath, { schema_version: 1, passed_at: new Date().toISOString(), osa_build_hash: stamp.source_hash, runs_passed: 3, runs_total: 3, resume_checked: true });
  // The settings of the run are ours, so they are also named as the person's own: a project alone may not raise a limit.
  const { command, args } = realCommand(task, repoDir);
  const r = await sh(command, args, repoDir, { ...gitEnv, OSA_PARALLEL_GATE: gatePath, OSA_USER_CONFIG: join(repoDir, "osa.config.json") }, timeoutMs);
  return { repoDir, exitCode: r.code, stderr: r.stderr.slice(-2000) };
}
