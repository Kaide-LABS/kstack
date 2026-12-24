// Shared by the clock probes: the real `runParts` (scheduler, worktrees, run loop, ledger) with a fake builder. The truth is taken by the fake itself.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const OSA_RUN = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";
const INPUTS = ["baby_prd.md", "context.md", "PHASE_1_SPEC.md"];
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
export const runIdOf = (l: string): string => `3fa85f64-5717-4562-b3fc-2c963f66afa${String("abcd".indexOf(l.toLowerCase()) + 1)}`;

export async function load(rootArg: string) {
  const root = resolve(rootArg);
  const m = (p: string): Promise<any> => import(pathToFileURL(join(root, p)).href);
  const [swarm, ledger, errors, relay, run, exec, hash, paths, phase, index] = await Promise.all(["src/dispatch/parts-swarm.ts", "src/dispatch/turn-ledger.ts", "src/domain/errors.ts", "src/domain/relay.ts", "src/domain/run.ts", "src/util/exec.ts", "src/util/hash.ts", "src/util/paths.ts", "src/osa/parallel-phase.ts", "src/dispatch/parts-index.ts"].map(m));
  const measure = await m("bench/lib/measure.ts");
  return { root, swarm, ledger, errors, relay, run, exec, hash, paths, phase, index, measure };
}
export type K = Awaited<ReturnType<typeof load>>;

export async function git(k: K, cwd: string, ...args: string[]): Promise<string> {
  const r = await k.exec.runProcess({ command: "git", args, cwd, timeoutMs: 60_000 });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
export async function makeRepo(k: K): Promise<string> {
  const repo = join(await realpath(await mkdtemp(join(tmpdir(), "rv-clock-"))), "repo");
  await mkdir(repo);
  await git(k, repo, "init", "-q", "-b", "main");
  await git(k, repo, "config", "user.email", "t@example.invalid");
  await git(k, repo, "config", "user.name", "t");
  for (const f of INPUTS) await writeFile(join(repo, f), `${f}\n`);
  await git(k, repo, "add", "-A");
  await git(k, repo, "commit", "-qm", "base");
  return repo;
}
export const drop = (repo: string): Promise<void> => rm(join(repo, ".."), { recursive: true, force: true });

/** What the fake does for one process: "ok" writes the record, "norecord" ends without one, "blocked" writes a blocked record, "throw", "hang" (until killed), or a failure kind. */
export type Act = "ok" | "norecord" | "blocked" | "throw" | "hang" | "cli_missing";
export interface Scenario { seats: Record<string, number>; providers?: string[]; secondPass?: string; act?: (part: string, turn: number, provider: string) => Act; ms?: number; fallback?: "auto"; signal?: AbortSignal; realMissingCli?: boolean; letters?: string[]; onStart?: (n: number) => void }

export async function runScenario(k: K, repo: string, sc: Scenario) {
  const truthFile = join(repo, "..", "truth.jsonl");
  const healthy = { cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] };
  const providers = sc.providers ?? ["claude-code", "claude-code"];
  const adapterFor = (id: string) => ({
    id, preflight: () => Promise.resolve({ provider: id, ...healthy }), resolveEffort: () => "low",
    buildInvocation: (req: any) => ({ command: "no-such-cli-for-review", args: [], env: { RV: JSON.stringify({ t: req.turnIndex, p: id, r: req.runId }) }, cwd: req.repoDir, stdin: req.prompt }),
    interpretResult: (raw: any) => raw.exitCode === 0 ? { ok: true, record: null, failure: null } : { ok: false, record: null, failure: raw.stderr === "cli_missing" ? new k.errors.InternalError("cli missing", { failureKind: "cli_missing" }) : new k.errors.InternalError(`fake failed ${String(raw.stderr)}`) },
  });
  let started = 0;
  const fakeProcess = async (o: any): Promise<any> => {
    const who = JSON.parse(o.env.RV) as { t: number; p: string; r: string };
    const part = basename(o.cwd);
    const from = Date.now();
    const done = (): void => appendFileSync(truthFile, `${JSON.stringify({ part, turn: who.t, from, to: Date.now() })}\n`);
    sc.onStart?.(++started);
    const act = sc.act?.(part, who.t, who.p) ?? "ok";
    const res = (exitCode: number, stderr = "") => ({ exitCode, signal: null, stdout: "", stderr, durationMs: 1, timedOut: false });
    if (act === "hang") { // A real child process, so the harness's own cancel kills it.
      try { return await k.exec.runProcess({ command: process.execPath, args: ["-e", "setInterval(()=>{},1000)"], cwd: o.cwd, timeoutMs: 60_000 }); } finally { done(); }
    }
    await sleep(sc.ms ?? 250);
    if (act === "throw") { done(); throw new Error("spawn blew up"); }
    if (act === "cli_missing") { done(); return res(1, "cli_missing"); }
    await writeFile(join(o.cwd, `${part}-${String(who.t)}.txt`), "x\n");
    await git(k, o.cwd, "add", "-A", "--", `${part}-${String(who.t)}.txt`);
    await git(k, o.cwd, "commit", "-qm", `${part} work ${String(who.t)}`);
    if (act !== "norecord") await k.relay.writeHandoffRecord(k.paths.handoffPath(o.cwd, who.r, 1, who.t, "executor", who.p), {
      schema_version: 1, run_id: who.r, phase: 1, turn_index: who.t, role: "executor", provider: who.p, model_tier: "high-volume-low-effort",
      started_at: new Date(0).toISOString(), completed_at: new Date(9e9).toISOString(),
      repo: { branch: "x", head_before: "0".repeat(40), head_after: "1".repeat(40), commits: ["1".repeat(40)] }, spec_ref: { path: "x.md", sha256: "0".repeat(64) },
      artifacts_read: await Promise.all(INPUTS.map(async (path) => ({ path, sha256: await k.hash.sha256File(join(o.cwd, path)) }))),
      artifacts_written: [{ path: `${part}-${String(who.t)}.txt`, sha256: "a".repeat(64) }], status: act === "blocked" ? "blocked" : "completed", work_done: "did work", next_steps: act === "blocked" ? ["the rest"] : [], open_questions: [], halt: null });
    done();
    return res(0);
  };
  const baseSha = existsSync(join(repo, "..", "base")) ? readFileSync(join(repo, "..", "base"), "utf8") : await git(k, repo, "rev-parse", "HEAD");
  await writeFile(join(repo, "..", "base"), baseSha);
  const config = k.run.RunConfig.parse({ run_id: "3fa85f64-5717-4562-b3fc-2c963f66afa6", repo_dir: "/template/unused", executor_providers: providers, turn_timeout_ms: 60_000, phase: 1, spec_path: "PHASE_1_SPEC.md", baby_prd_path: "baby_prd.md", context_path: "context.md" });
  const events: { event: string; data: any }[] = [];
  const out = await k.swarm.runParts(
    { repoDir: repo, osaRunId: OSA_RUN, phase: 1, baseSha, baseConfig: config, worktreeRoot: join(repo, "..", "wt"), parts: (sc.letters ?? ["A", "B", "C", "D"]).map((letter) => ({ letter, phaseRunId: runIdOf(letter), files: [`p1-${letter.toLowerCase()}-0.txt`, `p1-${letter.toLowerCase()}-1.txt`, `p1-${letter.toLowerCase()}-2.txt`] })), secondPass: sc.secondPass ?? "never", concurrentWorktrees: true },
    { limits: sc.seats, ...(sc.fallback ? { fallback: sc.fallback } : {}), ...(sc.signal ? { signal: sc.signal } : {}), events: { emit: (event: string, data: any) => { events.push({ event, data }); return Promise.resolve(); } },
      dispatchDeps: { adapters: { "claude-code": adapterFor("claude-code"), "codex-cli": adapterFor("codex-cli") }, ...(sc.realMissingCli ? {} : { runProcessFn: fakeProcess }), sleepFn: () => Promise.resolve(), networkRetryDelaysMs: [],
        preflightFn: () => Promise.resolve({ node: { found: true, version: "24.0.0", inRange: true }, git: { found: true, version: "2.54.0", inRange: true }, providers: [...new Set(providers)].map((provider) => ({ provider, ...healthy })), ok: true, problems: [] }) } });
  const truth: { part: string; turn: number; from: number; to: number }[] = existsSync(truthFile) ? readFileSync(truthFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { out, events, truth, baseSha };
}

/** The benchmark's count for the files as they stand, and the turns behind it. */
export async function count(k: K, repo: string, out: any, baseSha: string) {
  const data = await k.phase.partsBalanceData({ repoDir: repo, osaRunId: OSA_RUN, phase: 1, baseSha }, out);
  const clock = await k.measure.partClock(join(repo, ".osa", "runs", OSA_RUN), `${JSON.stringify({ event: "parts_balance", data })}\n`);
  return { complete: clock.complete as boolean, n: k.measure.maxConcurrent(clock.spans.map((s: any) => ({ key: s.part, from: s.from, to: s.to }))) as number, spans: clock.spans as { part: string; from: number; to: number }[], rows: data.parts };
}
