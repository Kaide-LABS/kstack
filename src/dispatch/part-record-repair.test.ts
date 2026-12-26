// The combine-time second ask for a part's unreadable hand-over record: fake providers and fake processes only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { InternalError } from "../domain/errors.ts";
import { readHandoffRecord } from "../domain/relay.ts";
import { RunConfig, type ProviderId, type RawInvocationResult, type TurnOutcome, type TurnRequest } from "../domain/run.ts";
import type { Invocation, PreflightReport, ProviderAdapter } from "../ports/provider-adapter.ts";
import { runProcess } from "../util/exec.ts";
import { sha256File } from "../util/hash.ts";
import { buildTurnsPath, handoffPath } from "../util/paths.ts";
import { buildCombineRepairNote, missingFieldOf, repairPartRecord } from "./part-record-repair.ts";

const RUN_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const OK_RAW: RawInvocationResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };

async function git(dir: string, args: readonly string[]): Promise<string> {
  const r = await runProcess({ command: "git", args, cwd: dir, timeoutMs: 120_000 });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

class FakeAdapter implements ProviderAdapter {
  readonly id: ProviderId;
  readonly seen: TurnRequest[] = [];
  constructor(id: ProviderId) {
    this.id = id;
  }
  preflight(): Promise<PreflightReport> {
    return Promise.resolve({ provider: this.id, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] });
  }
  resolveEffort(): string {
    return "low";
  }
  buildInvocation(req: TurnRequest): Invocation {
    this.seen.push(req);
    return { command: "fake-cli", args: [], env: {}, cwd: req.repoDir, stdin: req.prompt };
  }
  interpretResult(raw: RawInvocationResult): TurnOutcome {
    return raw.exitCode === 0 ? { ok: true, record: null, failure: null } : { ok: false, record: null, failure: new InternalError("failed") };
  }
}

function recordJson(head: string, tip: string, withHalt: boolean, refs: readonly { path: string; sha256: string }[] = []): string {
  const record: Record<string, unknown> = {
    schema_version: 1, run_id: RUN_ID, phase: 1, turn_index: 0, role: "executor", provider: "kiro-cli", model_tier: "high-volume-low-effort",
    started_at: "2026-08-16T10:00:00Z", completed_at: "2026-08-16T10:05:00Z",
    repo: { branch: "main", head_before: head, head_after: tip, commits: [tip] },
    spec_ref: { path: "PHASE_1_SPEC.md", sha256: "0".repeat(64) }, artifacts_read: refs, artifacts_written: [],
    status: "completed", work_done: "built part B", next_steps: [], open_questions: [],
  };
  if (withHalt) record["halt"] = null;
  return `${JSON.stringify(record, null, 2)}\n`;
}

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = await mkdtemp(`${tmpdir()}/osa-part-repair-`);
  t.after(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await git(dir, ["init", "--quiet", "-b", "main"]);
  await git(dir, ["config", "user.email", "t@example.com"]);
  await git(dir, ["config", "user.name", "T"]);
  for (const f of ["PHASE_1_SPEC.md", "baby_prd.md", "context.md"]) await writeFile(`${dir}/${f}`, `${f}\n`, "utf8");
  await git(dir, ["add", "-A"]);
  await git(dir, ["commit", "--quiet", "-m", "base"]);
  const base = await git(dir, ["rev-parse", "HEAD"]);
  await writeFile(`${dir}/b.txt`, "b\n", "utf8");
  await git(dir, ["add", "b.txt"]);
  await git(dir, ["commit", "--quiet", "-m", "part B"]);
  const tip = await git(dir, ["rev-parse", "HEAD"]);
  const path = handoffPath(dir, RUN_ID, 1, 0, "executor", "kiro-cli");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, recordJson(base, tip, false), "utf8");
  const config = RunConfig.parse({
    run_id: RUN_ID, repo_dir: dir, executor_providers: ["kiro-cli", "claude-code"], reviewer_provider: null, turn_timeout_ms: 60_000,
    phase: 1, spec_path: "PHASE_1_SPEC.md", baby_prd_path: "baby_prd.md", context_path: "context.md", is_final_phase: false, chat_log_gitignored: true,
  });
  const input = {
    worktreePath: dir, phaseRunId: RUN_ID, osaRunId: RUN_ID, config, phase: 1, files: ["b.txt"],
    unreadable: { letter: "B" as const, name: "000-executor-kiro-cli.json", path, problem: "✖ Invalid input: expected object, received undefined\n  → at halt" },
  };
  const refs = await Promise.all(["baby_prd.md", "context.md", "PHASE_1_SPEC.md"].map(async (p) => ({ path: p, sha256: await sha256File(`${dir}/${p}`) })));
  return { dir, base, tip, path, input, refs };
}

test("the second ask names the field and shows the shape of halt, and the record the executor writes is read by the strict schema", async (t) => {
  const f = await fixture(t);
  const adapter = new FakeAdapter("kiro-cli");
  const runProcessFn: typeof runProcess = async () => {
    await writeFile(f.path, recordJson(f.base, f.tip, true, f.refs), "utf8");
    return OK_RAW;
  };
  const out = await repairPartRecord(f.input, { adapters: { "kiro-cli": adapter }, runProcessFn });
  assert.deepEqual(out, { ok: true, provider: "kiro-cli" });
  assert.equal(adapter.seen.length, 1, "asked exactly once");
  const prompt = adapter.seen[0]?.prompt ?? "";
  assert.match(prompt, /RETRY NOTICE: your prior attempt wrote a hand-over record that OSA could not accept/);
  assert.match(prompt, /→ at halt/);
  assert.match(prompt, /"halt": null/);
  assert.match(prompt, /SPEC_UNCLEAR/);
  assert.match(prompt, /nothing will fill it in for you/);
  assert.equal(adapter.seen[0]?.turnIndex, 0, "the same turn number, so the same file is rewritten");
  assert.equal((await readHandoffRecord(f.path)).halt, null);
  assert.equal(await git(f.dir, ["rev-parse", "HEAD"]), f.tip, "the part's commits are untouched");
});

test("the second ask runs on the part's own model: the one its ledger entry names, else the builder's", async (t) => {
  const f = await fixture(t);
  const ask = async (): Promise<string | null | undefined> => {
    const adapter = new FakeAdapter("kiro-cli");
    await repairPartRecord({ ...f.input, config: { ...f.input.config, builder_model: "builder-model" } }, { adapters: { "kiro-cli": adapter }, runProcessFn: async () => OK_RAW });
    return adapter.seen[0]?.modelOverride;
  };
  assert.equal(await ask(), "builder-model");
  const ledger = buildTurnsPath(f.dir, RUN_ID);
  await mkdir(dirname(ledger), { recursive: true });
  await writeFile(ledger, JSON.stringify({ schema_version: 1, osa_run_id: RUN_ID, entries: [{
    phase: 1, phase_run_id: RUN_ID, turn_index: 0, slot_index: 0, archetype: "executor", provider: "kiro-cli", model: "part-model", session: { support: "none", id: null, mode: "none" },
    state: "completed", head_before: f.base, commits: [], handoff_path: "x.json", failure_kind: null, started_at: "2026-12-01T10:00:00Z", ended_at: null,
  }] }), "utf8");
  assert.equal(await ask(), "part-model");
});

test("an executor that writes the record without halt again is not repaired, and nothing is filled in", async (t) => {
  const f = await fixture(t);
  const runProcessFn: typeof runProcess = async () => {
    await writeFile(f.path, recordJson(f.base, f.tip, false), "utf8");
    return OK_RAW;
  };
  const out = await repairPartRecord(f.input, { adapters: { "kiro-cli": new FakeAdapter("kiro-cli") }, runProcessFn });
  assert.equal(out.ok, false);
  if (!out.ok) assert.match(out.reason, /second ask of the kiro-cli executor for 000-executor-kiro-cli\.json failed/);
  assert.doesNotMatch(await readFile(f.path, "utf8"), /"halt"/);
});

test("the field is read from the validator's message", () => {
  assert.equal(missingFieldOf("✖ Invalid input: expected object, received undefined\n  → at halt"), "halt");
  assert.equal(missingFieldOf("nothing named"), "the record");
  assert.match(buildCombineRepairNote("x"), /"halt": null/);
});
