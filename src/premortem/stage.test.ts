// Ported from Harness Anything (https://github.com/AJ-505/harness-anything, MIT, Copyright its authors): the pre-mortem, from PR 7 (fix/premortem-safety,
// built on feat/premortem). Ported commits: 8ec36b8, 0014d3a, a0dd41f, 564082c, 315eb70, f72dada, 5332870, 789517f, 887b433. See NOTICE.
// Changed for Harnessify: provider lease, test queue and token cap, the per-run suite gate for closing findings, the build swarm, resume.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { StageError } from "../domain/errors.ts";
import type { ProviderId, RunConfig } from "../domain/run.ts";
import { defaultOsaConfig } from "../domain/osa-config.ts";
import type { OsaConfig } from "../domain/osa-config.ts";
import type { TextCall } from "../ports/text-provider.ts";
import type { Sandbox } from "../agents/application.ts";
import type { RunResult } from "../dispatch/run-loop.ts";
import type { PhaseHookContext } from "../dispatch/driver-loop.ts";
import { MemoryEventSink } from "../osa/events.ts";
import { tempGitRepo } from "../osa/fixtures.test.ts";
import { afterApproval } from "../util/exec.ts";
import { choosePremortemProvider, createPremortemStage } from "./stage.ts";
import type { PremortemProviderChoice, PremortemStageInput } from "./stage.ts";
import type { Finding } from "./premortem.ts";

type PremortemConfig = OsaConfig["premortem"];

const RUN_ID = "22222222-2222-4222-8222-222222222222";
const CLAIM = "the parser crashes on an empty input";
const SPEC = "specs/PHASE_1_SPEC.md";
const PHASE_2_SPEC = "specs/PHASE_2_SPEC.md";
const PAIR = ["claude-code", "codex-cli"] as const;
const WITHHELD = "[withheld: looks like a secret]";
const SECRET = `ghp_${"Q".repeat(36)}`;
const pick = (r: PremortemProviderChoice): string | null => (r.ok ? r.provider : null);

const ok: RunResult = { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };

const REPORT = JSON.stringify({
  hypotheses: [
    {
      claim: CLAIM,
      severity: "high",
      status: "confirmed",
      location: "src/parse.ts:12",
      evidence: { command: "node check.mjs", output: "TypeError: cannot read properties of undefined" },
      regression_test: null,
    },
  ],
  rechecks: [],
});

function premortem(over: Partial<PremortemConfig> = {}): PremortemConfig {
  return { ...defaultOsaConfig().premortem, mode: "on", ...over };
}

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd }).toString().trim();

async function repoWithBuildComplete(): Promise<string> {
  const dir = await tempGitRepo();
  await writeFile(`${dir}/BUILD_COMPLETE.md`, "done\n", "utf8");
  git(dir, "add", "--", "BUILD_COMPLETE.md");
  git(dir, "commit", "-q", "-m", "build complete");
  return dir;
}

/** A commit-msg hook that rejects the pre-mortem's fix-phase commit. Executable: POSIX git silently skips a hook that is not. */
async function rejectFixPhaseCommits(dir: string): Promise<void> {
  const hook = `${dir}/.git/hooks/commit-msg`;
  // The shared repo template (repo-template.test.ts) copies a repository without the sample hooks folder.
  await mkdir(`${dir}/.git/hooks`, { recursive: true });
  await writeFile(hook, "#!/bin/sh\ngrep -q 'fix phase' \"$1\" && exit 1\nexit 0\n", "utf8");
  await chmod(hook, 0o755);
}

function fakeTextCall(text: string): { call: TextCall; calls: ProviderId[] } {
  const calls: ProviderId[] = [];
  const call: TextCall = (provider) => {
    calls.push(provider);
    return Promise.resolve({ provider, outcome: { ok: true, text, failure: null }, durationMs: 1 });
  };
  return { call, calls };
}

function fakeSandboxFactory(): (repoDir: string) => Promise<Sandbox> {
  return async () => ({ dir: await mkdtemp(`${tmpdir()}/premortem-sandbox-`), cleanup: () => Promise.resolve() });
}

function stageFor(repoDir: string, pm: PremortemConfig, text: string = REPORT, extra: Partial<PremortemStageInput> = {}) {
  const { call, calls } = fakeTextCall(text);
  const stage = createPremortemStage({
    repoDir,
    runId: RUN_ID,
    prdPath: "baby_prd.md",
    contextPath: "context.md",
    buildCompletePath: "BUILD_COMPLETE.md",
    premortem: pm,
    provider: "claude-code",
    modelOverride: null,
    textCall: call,
    events: new MemoryEventSink(RUN_ID),
    sandboxFactory: fakeSandboxFactory(),
    ...extra,
  });
  return { stage, calls };
}

function phaseCtx(phase: number, isFinalPhase: boolean): PhaseHookContext {
  return { phase, specPath: SPEC, isFinalPhase, runConfig: {} as RunConfig };
}

test("choosePremortemProvider: an explicit provider that cannot execute is a warning, not a throw", () => {
  const r = choosePremortemProvider(premortem({ provider: "codex-cli" }), PAIR, (p) => p !== "codex-cli");
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.warning, /codex-cli/);
});

test("choosePremortemProvider: an explicit provider that can execute is used, whatever the pair holds", () => {
  assert.equal(pick(choosePremortemProvider(premortem({ provider: "opencode-cli" }), PAIR, () => true)), "opencode-cli");
});

test("choosePremortemProvider: with no explicit provider, seat 1 (pair[1]) is picked when it can execute", () => {
  assert.equal(pick(choosePremortemProvider(premortem(), PAIR, () => true)), "codex-cli");
});

test("choosePremortemProvider: with no explicit provider, seat 0 (pair[0]) is picked when seat 1 cannot execute", () => {
  assert.equal(pick(choosePremortemProvider(premortem(), PAIR, (p) => p === "claude-code")), "claude-code");
});

test("choosePremortemProvider: when neither seat can execute it is a warning, not a throw", () => {
  const r = choosePremortemProvider(premortem(), PAIR, () => false);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.warning, /pre-mortem/);
});

test("a non-final phase: no outcome, the finding claim is in the context block, and the report is written and committed under runs/<runId>/premortem", async () => {
  const repoDir = await tempGitRepo();
  const { stage, calls } = stageFor(repoDir, premortem());
  const result = await stage.afterPhase(phaseCtx(1, false), ok);
  assert.equal(result.outcome, undefined);
  assert.ok(result.contextBlock.includes(CLAIM));
  assert.deepEqual(stage.open().map((f) => f.claim), [CLAIM]);
  assert.equal(calls.length, 1);
  const report = JSON.parse(await readFile(`${repoDir}/runs/${RUN_ID}/premortem/phase-1.json`, "utf8")) as { open: unknown[] };
  assert.equal(report.open.length, 1);
  assert.equal(git(repoDir, "ls-files", `runs/${RUN_ID}/premortem/phase-1.json`), `runs/${RUN_ID}/premortem/phase-1.json`);
});

test("the final phase with an open finding: returns extraPhases 1, removes BUILD_COMPLETE.md and writes the next phase spec", async () => {
  const repoDir = await repoWithBuildComplete();
  const { stage } = stageFor(repoDir, premortem());
  const result = await stage.afterPhase(phaseCtx(1, true), ok);
  assert.deepEqual(result.outcome, { extraPhases: 1 });
  await assert.rejects(stat(`${repoDir}/BUILD_COMPLETE.md`), { code: "ENOENT" });
  assert.equal(git(repoDir, "ls-files", "BUILD_COMPLETE.md"), "", "the removal is committed");
  const spec = await readFile(`${repoDir}/specs/PHASE_2_SPEC.md`, "utf8");
  assert.ok(spec.includes(CLAIM));
});

test("the final phase with premortem.fixPhases 0: no outcome, BUILD_COMPLETE.md is kept, and warnings() names the open finding", async () => {
  const repoDir = await repoWithBuildComplete();
  const { stage } = stageFor(repoDir, premortem({ fixPhases: 0 }));
  const result = await stage.afterPhase(phaseCtx(1, true), ok);
  assert.equal(result.outcome, undefined);
  await stat(`${repoDir}/BUILD_COMPLETE.md`);
  assert.ok(stage.warnings().length > 0);
  assert.ok(stage.warnings().some((w) => w.includes(CLAIM)));
});

test("when RunResult.ok is false the textCall is never called and no outcome is returned", async () => {
  const repoDir = await tempGitRepo();
  const { stage, calls } = stageFor(repoDir, premortem());
  const failed: RunResult = { ok: false, exitCode: 6, turns: [], halt: null, problems: ["continuity failed"], warnings: [] };
  const result = await stage.afterPhase(phaseCtx(1, false), failed);
  assert.equal(calls.length, 0);
  assert.equal(result.outcome, undefined);
  assert.equal(result.verdict, null);
});

test("a provider call that throws is a warning: afterPhase resolves with no outcome and the build goes on", async () => {
  const repoDir = await tempGitRepo();
  const stage = createPremortemStage({
    repoDir,
    runId: RUN_ID,
    prdPath: "baby_prd.md",
    contextPath: "context.md",
    buildCompletePath: "BUILD_COMPLETE.md",
    premortem: premortem(),
    provider: "claude-code",
    modelOverride: null,
    textCall: () => Promise.reject(new Error("pipe closed")),
    events: new MemoryEventSink(RUN_ID),
    sandboxFactory: fakeSandboxFactory(),
  });
  const result = await stage.afterPhase(phaseCtx(1, false), ok);
  assert.equal(result.outcome, undefined);
  assert.ok(stage.warnings().some((w) => /pipe closed/.test(w)));
});

test("a report that cannot be written is a warning: afterPhase resolves and the build goes on", async () => {
  const repoDir = await tempGitRepo();
  await writeFile(`${repoDir}/runs`, "a file where the report directory must be\n", "utf8");
  const { stage } = stageFor(repoDir, premortem());
  const result = await stage.afterPhase(phaseCtx(1, false), ok);
  assert.equal(result.outcome, undefined);
  assert.ok(stage.warnings().length > 0);
});

test("the final phase: when the fix stage cannot be committed, BUILD_COMPLETE.md is kept, no fix stage is scheduled, and a warning says so", async () => {
  const repoDir = await repoWithBuildComplete();
  await rejectFixPhaseCommits(repoDir);
  const { stage } = stageFor(repoDir, premortem());
  const result = await afterApproval(() => stage.afterPhase(phaseCtx(1, true), ok));
  assert.equal(result.outcome, undefined);
  await stat(`${repoDir}/BUILD_COMPLETE.md`);
  await assert.rejects(stat(`${repoDir}/specs/PHASE_2_SPEC.md`));
  assert.ok(stage.warnings().some((w) => /could not/.test(w)));
  assert.equal(git(repoDir, "diff", "--cached", "--name-only"), "", "nothing is left staged");
  assert.equal(git(repoDir, "status", "--porcelain", "--", ".", ":(exclude).osa"), "", "the working tree is clean (apart from .osa/, where OSA journals its own commits)");
});

test("the final phase: when the fix stage cannot be committed and a fix spec already existed, that spec is put back as it was", async () => {
  const repoDir = await repoWithBuildComplete();
  await mkdir(`${repoDir}/specs`, { recursive: true });
  await writeFile(`${repoDir}/${PHASE_2_SPEC}`, "original spec\n", "utf8");
  git(repoDir, "add", "--", PHASE_2_SPEC);
  git(repoDir, "commit", "-q", "-m", "existing spec");
  await rejectFixPhaseCommits(repoDir);
  const { stage } = stageFor(repoDir, premortem());
  const result = await afterApproval(() => stage.afterPhase(phaseCtx(1, true), ok));
  assert.equal(result.outcome, undefined);
  assert.equal(await readFile(`${repoDir}/${PHASE_2_SPEC}`, "utf8"), "original spec\n");
  assert.equal(git(repoDir, "diff", "--cached", "--name-only"), "", "nothing is left staged");
  assert.equal(git(repoDir, "status", "--porcelain", "--", ".", ":(exclude).osa"), "", "the working tree is clean (apart from .osa/, where OSA journals its own commits)");
});

async function repoWithDeclaredDependencies(): Promise<string> {
  const dir = await repoWithBuildComplete();
  await writeFile(`${dir}/package.json`, JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { test: 'node -e "process.exit(0)"' }, devDependencies: { typescript: "7.0.2" } }), "utf8");
  git(dir, "add", "--", "package.json");
  git(dir, "commit", "-q", "-m", "declare dependencies");
  return dir;
}

const earlierFinding = (id: string, claim: string): Finding => ({ id, phase: 1, claim, severity: "high", location: null, command: `node scripts/${id}.ts`, output: "boom", regressionTest: null });

const RECHECK_FIXED_PM1_1 = JSON.stringify({
  hypotheses: [],
  rechecks: [{ id: "PM1-1", status: "fixed", evidence: { command: "node scripts/PM1-1.ts", output: "ok", exit_code: 0 } }],
});

test("when the suite could not run, a finding reported fixed gets no extra fix stage, and the warning says so", async () => {
  const repoDir = await repoWithDeclaredDependencies();
  const { stage } = stageFor(repoDir, premortem(), RECHECK_FIXED_PM1_1, { earlier: [earlierFinding("PM1-1", "the first defect")] });
  const result = await stage.afterPhase(phaseCtx(2, true), ok);
  assert.equal(result.outcome, undefined);
  await stat(`${repoDir}/BUILD_COMPLETE.md`);
  await assert.rejects(stat(`${repoDir}/specs/PHASE_3_SPEC.md`));
  assert.ok(stage.warnings().includes("The pre-mortem could not run this project's tests, so it cannot confirm 1 finding(s) as fixed. They stay open and no extra fix stage is added for them."));
  assert.deepEqual(stage.open().map((f) => f.id), ["PM1-1"]);
  const md = await readFile(`${repoDir}/runs/${RUN_ID}/premortem/phase-2.md`, "utf8");
  assert.match(md, /could_not_run/);
});

test("when the suite could not run, a finding not reported fixed still gets the fix stage, and that stage lists only that finding", async () => {
  const repoDir = await repoWithDeclaredDependencies();
  const { stage } = stageFor(repoDir, premortem(), RECHECK_FIXED_PM1_1, { earlier: [earlierFinding("PM1-1", "the first defect"), earlierFinding("PM1-2", "the second defect")] });
  const result = await stage.afterPhase(phaseCtx(2, true), ok);
  assert.deepEqual(result.outcome, { extraPhases: 1 });
  const spec = await readFile(`${repoDir}/specs/PHASE_3_SPEC.md`, "utf8");
  assert.ok(spec.includes("the second defect"));
  assert.ok(!spec.includes("the first defect"));
});

test("a failed final phase schedules no fix stage and runs no pre-mortem check", async () => {
  const repoDir = await repoWithBuildComplete();
  const { stage, calls } = stageFor(repoDir, premortem());
  const failed: RunResult = { ok: false, exitCode: 6, turns: [], halt: null, problems: ["the phase failed"], warnings: [] };
  const result = await stage.afterPhase(phaseCtx(2, true), failed);
  assert.equal(calls.length, 0);
  assert.equal(result.outcome, undefined);
  await stat(`${repoDir}/BUILD_COMPLETE.md`);
});

test("no secret-looking evidence reaches a committed file: the report and the fix spec carry the withheld marker instead", async () => {
  const repoDir = await repoWithBuildComplete();
  const leaking = JSON.stringify({
    hypotheses: [{ claim: CLAIM, severity: "high", status: "confirmed", location: null, evidence: { command: "node leak.mjs", output: `token ${SECRET}` }, regression_test: null }],
    rechecks: [],
  });
  const { stage } = stageFor(repoDir, premortem(), leaking);
  const result = await stage.afterPhase(phaseCtx(1, true), ok);
  assert.deepEqual(result.outcome, { extraPhases: 1 }, "the withheld finding is still open, so a fix stage is scheduled");
  const json = await readFile(`${repoDir}/runs/${RUN_ID}/premortem/phase-1.json`, "utf8");
  const md = await readFile(`${repoDir}/runs/${RUN_ID}/premortem/phase-1.md`, "utf8");
  const spec = await readFile(`${repoDir}/specs/PHASE_2_SPEC.md`, "utf8");
  for (const text of [json, md, spec]) assert.ok(!text.includes(SECRET));
  assert.ok(spec.includes(WITHHELD));
  assert.ok(!stage.warnings().join("\n").includes(SECRET));
});

test("a refused resume runs no check and says it refused, because the last phase's findings cannot be read", async () => {
  const repoDir = await tempGitRepo();
  const { stage, calls } = stageFor(repoDir, premortem(), REPORT, { refusal: "the findings of phase 1 cannot be read (the report is corrupt)" });
  const result = await stage.afterPhase(phaseCtx(2, false), ok);
  assert.equal(calls.length, 0);
  assert.equal(result.outcome, undefined);
  assert.ok(stage.warnings().some((w) => /refused/.test(w) && /cannot be read/.test(w)));
});
