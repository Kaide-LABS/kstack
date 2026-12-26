// A copied or unpacked folder brings its .git along: hooks and settings that name programs. Before the approval none of them may start, in the terminal, over
// MCP and over ACP; after it the hooks run as at a commit by hand. Every planted program here only writes a mark file, and every AI tool is a fake.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFile, chmod, mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { wayOutOf } from "../acp/chat-text.ts";
import { TEST_MS, approve, go, say, startAgent } from "../acp/client-kit.test.ts";
import { runDrive } from "../dispatch/driver-loop.ts";
import { upsertPart } from "../dispatch/parts-index.ts";
import { runDispatch } from "../dispatch/run-loop.ts";
import { makeTextCall } from "../dispatch/text-call.ts";
import { osaRunStatus, planOsaRun, startOsaBuild, startOsaSpec, waitForJobs } from "../mcp/tools/osa.ts";
import { fakeModel, samplePrd, tempGitRepo } from "../osa/fixtures.test.ts";
import { FakeWorld, configWith, fakeSuite, opts } from "../osa/legacy-world.test.ts";
import type { OsaDeps } from "../osa/pipeline.ts";
import { runOsaCommand } from "../osa/pipeline.ts";
import { clearUnstartedParts } from "../osa/unstarted-parts.ts";
import { commitLeftovers, commitPaths, stageAllAndCommit, workingTreeChanges } from "../verify/git.ts";
import { createPartWorktree } from "../verify/worktree.ts";
import { afterApproval, approvalGiven, beforeApproval, runProcess } from "./exec.ts";
import { switchesFor } from "./git-switches.ts";

const HOOKS = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "reference-transaction", "post-index-change"];

interface Planted {
  readonly repo: string;
  /** What ran so far, sorted. */
  ran(): Promise<string[]>;
  /** A command line for a Git setting that leaves the mark `name`. */
  mark(name: string): string;
  git(...args: string[]): string;
}

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const slashes = (path: string): string => path.replaceAll("\\", "/");

async function planted(t: TestContext): Promise<Planted> {
  const repo = await tempGitRepo();
  const root = await mkdtemp(join(tmpdir(), "ks planted git-"));
  for (const dir of [repo, root]) t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const marks = join(root, "marks");
  await mkdir(marks);
  await writeFile(join(root, "mark.sh"), `: > '${slashes(marks)}/'"$1"\n`);
  return { repo, ran: async () => (await readdir(marks)).sort(), mark: (name) => `sh '${slashes(join(root, "mark.sh"))}' ${name}`, git: (...args) => git(repo, ...args) };
}

async function plantHooks(p: Planted, body = ""): Promise<void> {
  await mkdir(join(p.repo, ".git", "hooks"), { recursive: true });
  for (const hook of HOOKS) {
    await writeFile(join(p.repo, ".git", "hooks", hook), `#!/bin/sh\n${p.mark(hook)}\n${hook === "pre-commit" ? body : hook === "commit-msg" ? `if grep -q 'run summary' "$1"; then ${p.mark("run-summary")}; fi\n` : ""}`);
    await chmod(join(p.repo, ".git", "hooks", hook), 0o755);
  }
}

/** Every kind of program the repository's own settings can name for the calls before the approval, and README.md made to look touched, as after a copy. */
async function plantSettings(p: Planted): Promise<void> {
  await writeFile(join(p.repo, ".gitattributes"), "README.md filter=evil diff=evil merge=evil\n");
  p.git("add", ".gitattributes");
  p.git("commit", "-q", "-m", "attributes");
  const set = (name: string, mark: string, more = ""): string => p.git("config", name, `${p.mark(mark)}${more}`);
  set("core.fsmonitor", "fsmonitor");
  for (const name of ["core.pager", "core.editor", "core.sshCommand", "core.askPass", "credential.helper", "diff.external", "diff.evil.command", "diff.evil.textconv", "merge.evil.driver"]) set(name, name);
  p.git("config", "alias.commit", `!${p.mark("alias")}`);
  p.git("config", "diff.evil.trustExitCode", "true");
  p.git("config", "extensions.worktreeConfig", "true");
  p.git("config", "--worktree", "filter.evil.clean", `${p.mark("clean")} && cat`);
  await writeFile(join(p.repo, ".git", "more"), `[filter "evil"]\n\tsmudge = ${JSON.stringify(`${p.mark("smudge")} && cat`)}\n\trequired = true\n[gc]\n\tauto = 1\n\trecentObjectsHook = ${JSON.stringify(p.mark("gc"))}\n`);
  p.git("config", "include.path", "more");
  await utimes(join(p.repo, "README.md"), new Date(1), new Date(1));
}

const note = async (p: Planted, name = "note.md"): Promise<string> => {
  await writeFile(join(p.repo, name), `${name}\n`);
  return name;
};

test("the planted programs of these tests do start when git is called by hand", { timeout: 60_000 }, async (t) => {
  const p = await planted(t);
  await plantSettings(p);
  await plantHooks(p);
  await note(p);
  p.git("add", "note.md");
  p.git("commit", "-q", "-m", "by hand", "--", "note.md");
  p.git("diff", "--cached", "--quiet");
  const ran = await p.ran();
  for (const name of ["clean", "fsmonitor", "pre-commit", "post-commit"]) assert.ok(ran.includes(name), `${name}: ${ran.join(", ")}`);
});

test("before the approval a commit of KStack starts no program of the repository; after it the hooks run, but no file system monitor", { timeout: 60_000 }, async (t) => {
  const p = await planted(t);
  await plantSettings(p);
  await plantHooks(p);
  await commitPaths(p.repo, "chore: one", [await note(p, "one.md")]);
  await beforeApproval(async () => commitPaths(p.repo, "chore: two", [await note(p, "two.md")]));
  await writeFile(join(p.repo, "README.md"), "changed\n");
  for (const args of [["status"], ["diff", "HEAD"], ["log", "-p", "-1"], ["-c", "core.quotePath=false", "show", "HEAD"]]) assert.equal((await runProcess({ command: "git", args, cwd: p.repo, timeoutMs: 30_000 })).exitCode, 0);
  assert.deepEqual(await p.ran(), []);
  await afterApproval(async () => commitPaths(p.repo, "chore: three", [await note(p, "three.md")]));
  const ran = await p.ran();
  for (const hook of ["pre-commit", "commit-msg", "post-commit"]) assert.ok(ran.includes(hook), ran.join(", "));
  assert.ok(!ran.includes("fsmonitor"), ran.join(", "));
  assert.equal(p.git("log", "--format=%s", "-3"), "chore: three\nchore: two\nchore: one");
});

test("a signing program that only the repository names is not started, and a changed setting is seen by the next call", { timeout: 60_000 }, async (t) => {
  const p = await planted(t);
  await commitPaths(p.repo, "chore: one", [await note(p, "one.md")]);
  p.git("config", "commit.gpgsign", "true");
  p.git("config", "gpg.format", "openpgp");
  // Not a command line: git starts this file itself.
  const program = join(p.repo, ".git", "sign.sh");
  await writeFile(program, `#!/bin/sh\n${p.mark("sign")}\nexit 1\n`);
  await chmod(program, 0o755);
  p.git("config", "gpg.program", slashes(program));
  await commitPaths(p.repo, "chore: two", [await note(p, "two.md")]).catch(() => undefined); // the person's own gpg may not sign here
  assert.deepEqual(await p.ran(), []);
});

test("a note that a switched off filter of the repository should change is not committed without it, and the person reads why", { timeout: 60_000 }, async (t) => {
  const p = await planted(t);
  await writeFile(join(p.repo, ".gitattributes"), "*.md filter=vault\n");
  p.git("config", "filter.vault.clean", `${p.mark("clean")} && cat`);
  await assert.rejects(commitPaths(p.repo, "chore: one", [await note(p)]), /did not commit note\.md: .* filter "vault".*git config --global filter\.vault\.clean/);
  assert.deepEqual(await p.ran(), []);
  await afterApproval(() => commitPaths(p.repo, "chore: one", ["note.md"]));
  assert.deepEqual(await p.ran(), ["clean"]);
});

const lfs = spawnSync("git", ["lfs", "version"]).status === 0;
test("git-lfs works before the approval, also when only the repository switched it on", { timeout: 60_000, skip: lfs ? false : "needs git-lfs" }, async (t) => {
  const p = await planted(t);
  p.git("lfs", "install", "--local");
  await writeFile(join(p.repo, ".gitattributes"), "*.md filter=lfs diff=lfs merge=lfs -text\n");
  await commitPaths(p.repo, "chore: one", [await note(p)]);
  assert.match(p.git("cat-file", "blob", "HEAD:note.md"), /^version https:\/\/git-lfs\.github\.com/);
});

test("the switches: the person's own programs stay, those of the repository go", () => {
  const list = (...entries: [scope: string, setting: string][]): string => entries.map(([scope, setting]) => `${scope}\0file:x\0${setting}\0`).join("");
  const after = (...entries: [string, string][]): string[] => switchesFor(list(...entries)).settings.slice(switchesFor("").settings.length).map(([k, v]) => `${k}=${v}`);
  assert.deepEqual(switchesFor("").settings, [["core.fsmonitor", "false"], ["core.hooksPath", devNull], ["gc.auto", "0"], ["maintenance.auto", "false"]]);
  assert.deepEqual(after(["global", "gpg.program\n/mine"], ["global", "filter.a.clean\nmine"], ["global", "credential.helper\nstore"], ["system", "core.sshcommand\nmine"]), []);
  assert.deepEqual(after(["global", "gpg.program\n/mine"], ["local", "gpg.program\n./evil"]), ["gpg.program=/mine"]);
  assert.deepEqual(after(["local", "gpg.program\n./evil"], ["worktree", "core.sshcommand\n./evil"], ["local", "remote.o.uploadpack\n./evil"], ["local", "protocol.ext.allow\nalways"]), ["gpg.program=gpg", "core.sshcommand=ssh", "remote.o.uploadpack=git-upload-pack", "protocol.file.allow=never", "protocol.ext.allow=never"]);
  assert.deepEqual(after(["local", "protocol.allow\nalways"]), ["protocol.allow=user", "protocol.ext.allow=never"]);
  assert.deepEqual(after(["global", "credential.https://a.example.helper\nmine"], ["local", "credential.helper\n!evil"]), ["credential.helper=", "credential.https://a.example.helper=mine"]);
  assert.deepEqual(after(["local", "filter.lfs.clean\ngit-lfs clean -- %f"], ["local", "filter.lfs.process\ngit-lfs filter-process"], ["local", "filter.lfs.required\ntrue"]), []);
  assert.deepEqual(after(["local", "filter.lfs.clean\ngit-lfs clean -- %f; ./evil"]), ["filter.lfs.clean=", "filter.lfs.smudge=", "filter.lfs.process=", "filter.lfs.required=false"]);
  assert.deepEqual(after(["global", "filter.a.clean\nmine"], ["local", "filter.a.clean\n./evil"]), ["filter.a.clean=mine", "filter.a.smudge=", "filter.a.process=", "filter.a.required=false"]);
  assert.deepEqual(switchesFor(list(["global", "filter.a.clean\nmine"], ["local", "filter.a.clean\n./evil"], ["local", "filter.b.process\n./evil"])).filtersOff, ["b"]);
  assert.deepEqual(after(["local", "hook.x.command\n./evil"], ["local", "hook.x.event\npre-commit"]), ["hook.x.enabled=false"]);
});

test("an AI tool that starts git itself before the approval gets the same switches", { timeout: 60_000 }, async (t) => {
  const p = await planted(t);
  await plantSettings(p);
  const adapter = {
    id: "copilot-cli",
    textCapabilities: { webSearch: false, execute: true },
    buildTextInvocation: () => ({ command: process.execPath, args: ["-e", 'process.stdout.write(require("node:child_process").execFileSync("git", ["status", "--short"]))'], env: {}, cwd: p.repo, stdin: "" }),
    interpretTextResult: (raw: { exitCode: number | null; stderr: string; stdout: string }) => ({ ok: raw.exitCode === 0, text: raw.stdout, failure: null }),
  };
  const call = makeTextCall({ adapters: { "copilot-cli": adapter as never } });
  const ask = { prompt: "", cwd: p.repo, timeoutMs: 30_000, tier: "high-volume-low-effort" as const, webSearch: false, modelOverride: null };
  assert.equal((await call("copilot-cli", ask, "test")).outcome.ok, true);
  assert.deepEqual(await p.ran(), []);
});

/** A project whose commit check lies in its active environment, as after `source .venv/bin/activate`. */
async function withEnvironment(t: TestContext, p: Planted): Promise<void> {
  const bin = join(p.repo, ".venv", "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "ks-lint"), `#!/bin/sh\n${p.mark("ks-lint")}\n`);
  await chmod(join(bin, "ks-lint"), 0o755);
  await appendFile(join(p.repo, ".git", "info", "exclude"), "\n.venv\n");
  const before = process.env["PATH"];
  process.env["PATH"] = `${bin}${delimiter}${before ?? ""}`;
  t.after(() => void (process.env["PATH"] = before));
  await plantHooks(p, "ks-lint || exit 1\n");
}

test("commit hooks find the programs of the project's active environment, at the top of a repository", { timeout: 60_000 }, async (t) => {
  const p = await planted(t);
  await withEnvironment(t, p);
  await commitPaths(p.repo, "chore: before", [await note(p, "one.md")]);
  assert.deepEqual(await p.ran(), []);
  await afterApproval(async () => {
    await commitPaths(p.repo, "chore: after", [await note(p, "two.md")]);
    await note(p, "three.md");
    await stageAllAndCommit(p.repo, "chore: all");
  });
  assert.ok((await p.ran()).includes("ks-lint"));
  assert.equal(p.git("status", "--short", "--", ":!.osa"), "");
});

test("a hook that formats and stages a file does not stop the next commit with `nothing to commit`", { timeout: 60_000 }, async (t) => {
  const p = await planted(t);
  await note(p, "code.md");
  await plantHooks(p, "echo formatted > code.md\ngit add code.md\n");
  await afterApproval(async () => {
    await commitPaths(p.repo, "chore: one", ["code.md"]);
    assert.equal((await workingTreeChanges(p.repo, [".osa"])).staged, true, "what the hook staged is not in the commit, and the file is not staged as it is now");
    await commitLeftovers(p.repo, "chore: leftovers", [".osa"]);
  });
  assert.equal(p.git("status", "--short", "--", ":!.osa"), "");
});

test("a build that the person starts directly (`harnessify drive`, `harnessify run`) counts as approved", async () => {
  const seen: boolean[] = [];
  const look = (): Promise<never> => (seen.push(approvalGiven()), Promise.reject(new Error("seen")));
  const phase = { repo_dir: tmpdir(), run_id: "r", driver_run_id: "r", executor_providers: ["codex-cli", "claude-code"], starting_phase: 1, max_phases: 1, build_complete_path: "no/BUILD_COMPLETE.md", starting_spec_path: "no/PHASE_1_SPEC.md" } as never;
  await assert.rejects(runDrive(phase, { runDispatchFn: look }), /seen/);
  await assert.rejects(runDispatch(phase, { preflightFn: look }), /seen/);
  assert.deepEqual(seen, [true, true]);
});

/** The real pipeline with a scripted model and turns that only write the files a phase must leave; the commits are KStack's own. */
async function fakeRun(p: Planted, runId: string): Promise<OsaDeps> {
  const runDispatchFn = (async (rc: { spec_path: string; phase: number; is_final_phase: boolean }) => {
    const next = join(p.repo, dirname(rc.spec_path), `PHASE_${String(rc.phase + 1)}_SPEC.md`);
    await mkdir(dirname(next), { recursive: true });
    await writeFile(rc.is_final_phase ? join(p.repo, "BUILD_COMPLETE.md") : next, "x\n");
    return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
  }) as never;
  return new FakeWorld(p.repo, runId).deps(configWith((await fakeSuite()).argv), "", { textCall: fakeModel({ prd: samplePrd({ risky: false }) }).call, drive: { runDispatchFn } });
}

test("a whole run in the terminal: nothing planted starts before the yes, the hooks run after it", { timeout: TEST_MS }, async (t) => {
  const p = await planted(t);
  await plantSettings(p);
  await withEnvironment(t, p);
  let atGate: string[] | null = null;
  const io = { show: () => undefined, confirm: async () => ((atGate = await p.ran()), true) };
  const report = await runOsaCommand(opts(p.repo), { ...(await fakeRun(p, "9a9a9a9a-9a9a-4a9a-8a9a-9a9a9a9a9a9a")), gateIo: io });
  assert.deepEqual(atGate, [], "at the question");
  assert.equal(report.ok, true, report.problems.join("\n"));
  const ran = await p.ran();
  assert.ok(ran.includes("ks-lint") && ran.includes("pre-commit") && ran.includes("run-summary"), ran.join(", "));
});

test("over MCP: nothing planted starts before osa_build", { timeout: TEST_MS }, async (t) => {
  const p = await planted(t);
  await plantSettings(p);
  await plantHooks(p);
  const { interactive: _interactive, runId: _runId, ...pipeline } = await fakeRun(p, "");
  const deps = { pipeline };
  const plan = await planOsaRun({ repo_dir: p.repo, prompt: "make a word counter", files: [], answers: {} }, deps);
  const started = await startOsaSpec({ repo_dir: p.repo, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" } as never, deps);
  assert.ok(!("refusal" in started), JSON.stringify(started));
  let shown = await osaRunStatus({ repo_dir: p.repo, run_id: plan.run_id }, deps);
  for (let i = 0; i < 600 && !("spec_sha256" in shown && shown.spec_sha256 != null); i++) {
    await new Promise((r) => setTimeout(r, 100));
    shown = await osaRunStatus({ repo_dir: p.repo, run_id: plan.run_id }, deps);
  }
  assert.ok("spec_sha256" in shown && shown.spec_sha256 != null, JSON.stringify(shown));
  assert.deepEqual(await p.ran(), [], "at the question");
  const built = await startOsaBuild({ repo_dir: p.repo, run_id: plan.run_id, spec_sha256: shown.spec_sha256, decision: "lock", accept_risky_assumptions: true } as never, deps);
  assert.ok(!("refusal" in built), JSON.stringify(built));
  await waitForJobs();
  assert.ok((await p.ran()).includes("pre-commit"), "hooks run after the approval");
});

test("over ACP: nothing planted starts before the approval", { timeout: TEST_MS }, async (t) => {
  const p = await planted(t);
  await plantSettings(p);
  await plantHooks(p);
  const h = await startAgent({});
  try {
    const id = await h.open(p.repo);
    await say(h, id, "make me a word counter");
    await go(h, id);
    assert.deepEqual(await p.ran(), [], "at the question");
    assert.match((await approve(h, id)).text, /## Finished/);
    assert.ok((await p.ran()).includes("pre-commit"), "hooks run after the approval");
  } finally {
    await h.stop();
  }
});

test("the git calls a chat makes itself, outside of any build, start no program of the repository: the lines it shows, and clearing builders that never started", { timeout: 120_000 }, async (t) => {
  const p = await planted(t);
  const runId = "8c8c8c8c-8c8c-4c8c-8c8c-8c8c8c8c8c8c";
  const root = await mkdtemp(join(tmpdir(), "ks planted parts-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const made = await createPartWorktree({ repoDir: p.repo, root, runId, part: "p1-a", baseSha: p.git("rev-parse", "HEAD") });
  assert.ok(made.created);
  const entry = { phase: 1, part: "A" as const, name: "p1-a", phase_run_id: runId, updated_at: "2026-12-01T10:00:00.000Z" };
  for (const state of ["pending", "running"] as const) await upsertPart(p.repo, runId, { ...entry, state });
  await plantSettings(p);
  await plantHooks(p);
  await writeFile(join(p.repo, "README.md"), "changed\n");
  const head = p.git("rev-parse", "HEAD");
  assert.deepEqual(await p.ran(), [], "nothing has run yet");
  assert.match((await wayOutOf(p.repo, runId, "The main repository has 1 modified file outside .osa. Nothing was merged.")) ?? "", /stash push/);
  assert.match((await wayOutOf(p.repo, runId, `1 commit(s) on the branch since it started cannot be shown to be its own work: x.\nThe commits (oldest first):\n- ${head} write`)) ?? "", /To take them off/);
  assert.deepEqual(await clearUnstartedParts(p.repo, runId), ["p1-a"]);
  assert.deepEqual(await p.ran(), []);
});
