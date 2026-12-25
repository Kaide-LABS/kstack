// The GitHub Actions test runner against a bare local repository as the remote and a fake `gh`: pass, fail with names, every unverified reason, the
// remote branch removed on every path, cancellation, and the guarantee that nothing ever runs locally instead. No network, no real gh.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { OsaConfig } from "../domain/osa-config.ts";
import { afterApproval, runCancelScope } from "../util/exec.ts";
import { checkRemoteTests, createRemoteSuiteRunner, describeRemoteTests, redactSecrets, remoteBranchName, repoFromRemoteUrl, selectSuiteRunner, stripGhLogPrefix, type RemoteSuiteOptions } from "./remote-suite.ts";
import { fakeGh, git, installPushHook, markerPin, remoteBranches, repoWithRemote, RUN_ID, type FakeGhConfig } from "./remote-suite-kit.test.ts";
import { readSuiteRuns, runTestSuite, type RunTestSuiteInput } from "./test-runner.ts";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const TIGHT = { pollMs: 40, noRunGraceMs: 400 };
const TEST_MS = 60_000;

function settings(over: Record<string, unknown> = {}): RemoteSuiteOptions["remote"] {
  return { ...OsaConfig.parse({ tests: { runner: "github-actions" } }).tests.remote, waitMs: 20_000, ...over } as RemoteSuiteOptions["remote"];
}

interface Setup {
  readonly repo: string;
  readonly bare: string;
  readonly head: string;
  readonly gh: Awaited<ReturnType<typeof fakeGh>>;
  readonly warnings: string[];
  readonly run: (over?: Partial<RunTestSuiteInput>) => ReturnType<ReturnType<typeof createRemoteSuiteRunner>>;
  readonly marker: string;
}

async function setup(t: { after: (fn: () => Promise<void>) => void }, gh: FakeGhConfig = {}, opts: { remote?: Record<string, unknown>; ghCommand?: readonly string[] } = {}): Promise<Setup> {
  const { repo, bare, head } = await repoWithRemote(t);
  const fake = await fakeGh(t, bare, gh);
  const { pin, marker } = await markerPin(t);
  const warnings: string[] = [];
  const runner = createRemoteSuiteRunner({ remote: settings(opts.remote), ghCommand: opts.ghCommand ?? fake.command, env: fake.env, onWarning: (m) => warnings.push(m), ...TIGHT });
  const run = (over: Partial<RunTestSuiteInput> = {}) => afterApproval(() => runner({ repoDir: repo, osaRunId: RUN_ID, pin, kind: "phase", phase: 1, phaseRunId: null, ...over }));
  return { repo, bare, head, gh: fake, warnings, run, marker };
}

function onlyUserBranches(bare: string): string[] {
  return remoteBranches(bare).filter((b) => !b.startsWith("osa-ci/"));
}

test("pass: the commit is pushed to a new branch, the run is read, the branch is gone, and nothing ran locally", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t);
  const { entry } = await s.run();
  assert.equal(entry.result, "passed");
  assert.equal(entry.tested_commit, s.head);
  assert.ok(entry.duration_ms !== null);
  const during = await s.gh.branchesDuringRun();
  assert.deepEqual(during?.filter((b) => b.startsWith("osa-ci/")), [remoteBranchName("osa-ci/", RUN_ID, 1, "")]);
  assert.deepEqual(remoteBranches(s.bare).filter((b) => b.startsWith("osa-ci/")), []);
  assert.equal(existsSync(s.marker), false, "the pinned command never ran on this machine");
  const calls = await s.gh.calls();
  const list = calls.find((c) => c[0] === "run" && c[1] === "list");
  assert.ok(list?.includes(s.head) && list.includes("--commit"));
  assert.equal((await readSuiteRuns(s.repo, RUN_ID))?.runs.length, 1);
  assert.deepEqual(s.warnings, []);
});

test("the user's own branch is never pushed to or changed", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t);
  const before = git(s.repo, "--no-pager", "ls-remote", "origin");
  await s.run();
  const after = git(s.repo, "--no-pager", "ls-remote", "origin");
  assert.equal(after, before);
});

test("fail: failed job names and failed test names are read from gh, and the whole suite is run once more (capped at one)", { timeout: TEST_MS }, async (t) => {
  const log = ["build\tTest\t2026-01-01T00:00:00.0000000Z TAP version 13", "build\tTest\t2026-01-01T00:00:01.0000000Z not ok 1 - adds numbers", "build\tTest\t2026-01-01T00:00:02.0000000Z # fail 1"].join("\n");
  const s = await setup(t, { conclusions: ["failure", "failure"], failedJobs: ["check (ubuntu-latest)"], failedLog: log });
  const { entry } = await s.run();
  assert.equal(entry.result, "failed");
  assert.deepEqual(entry.failed_tests, ["adds numbers"]);
  assert.match(entry.note ?? "", /check \(ubuntu-latest\)/);
  assert.equal(entry.rerun?.status, "failed");
  const pushes = (await s.gh.calls()).filter((c) => c[0] === "run" && c[1] === "list" && c.includes("--branch"));
  const branches = new Set(pushes.map((c) => c[c.indexOf("--branch") + 1]));
  assert.equal(branches.size, 2, "exactly one more remote run, on a fresh branch name");
  assert.deepEqual(onlyUserBranches(s.bare), remoteBranches(s.bare));
  assert.ok(entry.output_log !== null);
});

test("a failure that passes on the second remote run is flaky, never a pass", { timeout: TEST_MS }, async (t) => {
  const log = "build\tTest\t2026-01-01T00:00:01.0000000Z not ok 1 - flaky one\n";
  const s = await setup(t, { conclusions: ["failure", "success"], failedJobs: ["check"], failedLog: log });
  const { entry } = await s.run();
  assert.equal(entry.result, "flaky");
  assert.deepEqual(entry.flaky_tests, ["flaky one"]);
  assert.equal(entry.rerun?.status, "passed");
  assert.deepEqual(remoteBranches(s.bare).filter((b) => b.startsWith("osa-ci/")), []);
});

test("a baseline run is remote too and is never re-run", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t, { conclusions: ["failure"], failedJobs: ["check"], failedLog: "x\ty\t2026-01-01T00:00:01.0000000Z not ok 1 - broken\n" });
  const { entry } = await s.run({ kind: "baseline", phase: 0, phaseRunId: null });
  assert.equal(entry.kind, "baseline");
  assert.equal(entry.result, "failed");
  assert.equal(entry.rerun, undefined);
  const branches = new Set((await s.gh.calls()).filter((c) => c[1] === "list").map((c) => c[c.indexOf("--branch") + 1]));
  assert.deepEqual([...branches], [remoteBranchName("osa-ci/", RUN_ID, 0, "")]);
  assert.deepEqual(remoteBranches(s.bare).filter((b) => b.startsWith("osa-ci/")), []);
});

test("rerunFailed: false makes one remote run only", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t, { conclusions: ["failure"], failedLog: "" });
  const { entry } = await s.run({ rerunFailed: false });
  assert.equal(entry.result, "failed");
  const branches = new Set((await s.gh.calls()).filter((c) => c[1] === "list").map((c) => c[c.indexOf("--branch") + 1]));
  assert.equal(branches.size, 1);
  assert.equal(entry.failed_tests, null);
});

test("timeout: unverified with a plain reason, the branch is deleted, nothing runs locally", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t, { neverCompletes: true }, { remote: { waitMs: 500 } });
  const { entry } = await s.run();
  assert.equal(entry.result, "could_not_start");
  assert.equal(entry.tested_commit, null);
  assert.match(entry.note ?? "", /did not finish within/);
  assert.deepEqual(remoteBranches(s.bare).filter((b) => b.startsWith("osa-ci/")), []);
  assert.equal(existsSync(s.marker), false);
});

test("gh missing: unverified, nothing pushed, nothing runs locally", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t, {}, { ghCommand: ["definitely-not-an-installed-gh-program"] });
  const { entry } = await s.run();
  assert.equal(entry.result, "could_not_start");
  assert.match(entry.note ?? "", /GitHub CLI \(gh\) was not found/);
  assert.deepEqual(remoteBranches(s.bare), onlyUserBranches(s.bare));
  assert.equal(existsSync(s.marker), false);
});

test("gh not logged in: unverified, and the reason shows no token", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t, { authed: false });
  const { entry } = await s.run();
  assert.equal(entry.result, "could_not_start");
  assert.match(entry.note ?? "", /not logged in/);
  assert.doesNotMatch(JSON.stringify(entry), /gho_/);
  assert.equal(existsSync(s.marker), false);
});

test("no run triggered: unverified, says the workflow may exclude the branch, and the branch is deleted", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t, { noRuns: true });
  const { entry } = await s.run();
  assert.equal(entry.result, "could_not_start");
  assert.match(entry.note ?? "", /No workflow run started/);
  assert.match(entry.note ?? "", /branches-ignore/);
  assert.deepEqual(remoteBranches(s.bare).filter((b) => b.startsWith("osa-ci/")), []);
});

test("push refused: unverified with the reason, no remote branch, nothing local", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t);
  await installPushHook(s.bare, "refuse-all");
  const { entry } = await s.run();
  assert.equal(entry.result, "could_not_start");
  assert.match(entry.note ?? "", /refused or failed/);
  assert.deepEqual(remoteBranches(s.bare).filter((b) => b.startsWith("osa-ci/")), []);
  assert.equal(existsSync(s.marker), false);
});

test("a failure to delete the remote branch only warns, and the pass stands", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t);
  await installPushHook(s.bare, "refuse-delete");
  const { entry } = await s.run();
  assert.equal(entry.result, "passed");
  assert.equal(s.warnings.length, 1);
  assert.match(s.warnings[0] ?? "", /could not be deleted/);
  assert.match(s.warnings[0] ?? "", /--delete/);
});

test("a remote that does not exist is unverified", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t, {}, { remote: { remote: "nowhere" } });
  const { entry } = await s.run();
  assert.equal(entry.result, "could_not_start");
  assert.match(entry.note ?? "", /remote "nowhere" does not exist/);
});

test("uncommitted changes are unverified: only the commit is tested remotely", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t);
  await writeFile(join(s.repo, "new-file.txt"), "not committed\n", "utf8");
  const { entry } = await s.run();
  assert.equal(entry.result, "could_not_start");
  assert.match(entry.note ?? "", /not committed/);
  assert.deepEqual(remoteBranches(s.bare), onlyUserBranches(s.bare));
});

test("an existing branch of that name is never pushed to", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t);
  const name = remoteBranchName("osa-ci/", RUN_ID, 1, "");
  git(s.repo, "push", "-q", "origin", `HEAD:refs/heads/${name}`);
  const { entry } = await s.run();
  assert.equal(entry.result, "could_not_start");
  assert.match(entry.note ?? "", /already exists/);
  assert.ok(remoteBranches(s.bare).includes(name), "the existing branch was left alone, not deleted");
});

test("two runs for the same phase use two branch names", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t);
  await s.run();
  await s.run();
  const branches = new Set((await s.gh.calls()).filter((c) => c[1] === "list").map((c) => c[c.indexOf("--branch") + 1]));
  assert.equal(branches.size, 2);
});

test("cancellation: the run is recorded as cancelled and the remote branch is deleted", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t, { neverCompletes: true }, { remote: { waitMs: 60_000 } });
  const controller = new AbortController();
  const running = runCancelScope(controller.signal, () => s.run());
  const end = Date.now() + 30_000;
  while ((await s.gh.branchesDuringRun()) === null && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  controller.abort();
  const { entry } = await running;
  assert.equal(entry.result, "cancelled");
  assert.equal(entry.tested_commit, s.head);
  assert.ok(entry.duration_ms !== null);
  assert.deepEqual(remoteBranches(s.bare).filter((b) => b.startsWith("osa-ci/")), []);
  assert.equal(existsSync(s.marker), false);
});

test("several workflow runs: one failing run fails the suite", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t, { runCount: 2, conclusions: ["failure"], failedLog: "" });
  const { entry } = await s.run({ rerunFailed: false });
  assert.equal(entry.result, "failed");
});

test("a run cancelled on GitHub is unverified, not a failure", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t, { conclusions: ["cancelled"] });
  const { entry } = await s.run();
  assert.equal(entry.result, "could_not_start");
  assert.match(entry.note ?? "", /was cancelled/);
});

test("a list error that repeats is unverified with a redacted reason", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t, { listError: "HTTP 401: bad credentials ghp_abcdefghijklmnopqrstuvwxyz0123456789" });
  const { entry } = await s.run();
  assert.equal(entry.result, "could_not_start");
  assert.doesNotMatch(entry.note ?? "", /ghp_/);
  assert.deepEqual(remoteBranches(s.bare).filter((b) => b.startsWith("osa-ci/")), []);
});

test("an unapproved pin and a missing command never reach the remote", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t);
  const noCommand = createRemoteSuiteRunner({ remote: settings(), ghCommand: s.gh.command, env: s.gh.env, ...TIGHT });
  const { pin } = await markerPin(t);
  const a = await noCommand({ repoDir: s.repo, osaRunId: RUN_ID, pin: { ...pin, argv: null, approved: false }, kind: "phase", phase: 1, phaseRunId: null });
  assert.equal(a.entry.result, "no_command");
  const b = await noCommand({ repoDir: s.repo, osaRunId: RUN_ID, pin: { ...pin, approved: false }, kind: "phase", phase: 1, phaseRunId: null });
  assert.equal(b.entry.result, "could_not_start");
  assert.deepEqual((await s.gh.calls()), []);
});

test("config: defaults, bounds and strictness", () => {
  const d = OsaConfig.parse({}).tests;
  assert.equal(d.runner, "local");
  assert.deepEqual(d.remote, { remote: "origin", branchPrefix: "osa-ci/", waitMs: 3_600_000, pollSeconds: 20 });
  const c = OsaConfig.parse({ tests: { runner: "github-actions", remote: { remote: "up", branchPrefix: "ci-x/", workflow: "ci.yml", waitMs: 14_400_000, pollSeconds: 5 } } }).tests;
  assert.equal(c.runner, "github-actions");
  assert.equal(c.remote.workflow, "ci.yml");
  assert.equal(OsaConfig.safeParse({ tests: { runner: "docker" } }).success, false);
  assert.equal(OsaConfig.safeParse({ tests: { remote: { waitMs: 14_400_001 } } }).success, false);
  assert.equal(OsaConfig.safeParse({ tests: { remote: { pollSeconds: 0 } } }).success, false);
  assert.equal(OsaConfig.safeParse({ tests: { remote: { surprise: 1 } } }).success, false);
  assert.equal(OsaConfig.safeParse({ tests: { remote: { branchPrefix: "-rf " } } }).success, false);
  assert.equal(OsaConfig.safeParse({ tests: { remote: { branchPrefix: "a/../b" } } }).success, false);
  assert.equal(OsaConfig.safeParse({ tests: { remote: { workflow: "../x.yml" } } }).success, false);
  assert.equal(OsaConfig.safeParse({ tests: { remote: { remote: "--upload-pack=x" } } }).success, false);
});

test("the runner is chosen by the config, and the remote runner is never the local one", () => {
  assert.equal(selectSuiteRunner(OsaConfig.parse({}).tests), runTestSuite);
  assert.notEqual(selectSuiteRunner(OsaConfig.parse({ tests: { runner: "github-actions" } }).tests), runTestSuite);
});

test("plan-approval lines: none for local, a clear line for github-actions", () => {
  assert.deepEqual(describeRemoteTests(OsaConfig.parse({}).tests), []);
  const lines = describeRemoteTests(OsaConfig.parse({ tests: { runner: "github-actions", remote: { remote: "upstream", branchPrefix: "ci/tmp-" } } }).tests);
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? "", /run on GitHub Actions/);
  assert.match(lines[0] ?? "", /pushes branch `ci\/tmp-<run id>-p<phase>` to remote `upstream`/);
  assert.match(lines[0] ?? "", /never run locally/);
});

test("doctor lines: gh found and logged in, remote exists, workflow files", { timeout: TEST_MS }, async (t) => {
  const s = await setup(t);
  const tests = OsaConfig.parse({ tests: { runner: "github-actions" } }).tests;
  const ok = await checkRemoteTests(s.repo, tests, { ghCommand: s.gh.command, env: s.gh.env });
  assert.equal(ok.info.gh_found, true);
  assert.equal(ok.info.gh_authenticated, true);
  assert.equal(ok.info.remote_exists, true);
  assert.equal(ok.info.workflows_found, false);
  assert.match(ok.lines.join("\n"), /gh found; gh is logged in; remote "origin" exists/);
  assert.doesNotMatch(ok.lines.join("\n"), /gho_/);
  const missing = await checkRemoteTests(s.repo, OsaConfig.parse({ tests: { runner: "github-actions", remote: { remote: "nowhere" } } }).tests, { ghCommand: ["definitely-not-an-installed-gh-program"], env: s.gh.env });
  assert.equal(missing.info.gh_found, false);
  assert.equal(missing.info.remote_exists, false);
  assert.match(missing.lines.join("\n"), /NOT found/);
});

test("helpers: remote URL to repo, log prefix stripping, secret redaction", () => {
  assert.equal(repoFromRemoteUrl("https://github.com/Kaide-LABS/harnessify.git"), "Kaide-LABS/harnessify");
  assert.equal(repoFromRemoteUrl("git@github.com:Kaide-LABS/harnessify.git"), "Kaide-LABS/harnessify");
  assert.equal(repoFromRemoteUrl("ssh://git@ghe.example.com/a/b.git"), "ghe.example.com/a/b");
  assert.equal(repoFromRemoteUrl("/tmp/some/origin.git"), null);
  assert.equal(repoFromRemoteUrl("C:\\work\\origin.git"), null);
  assert.equal(stripGhLogPrefix("job\tstep\t2026-01-01T00:00:00.0000000Z \u001b[31mnot ok 1 - a\u001b[0m"), "not ok 1 - a");
  assert.equal(redactSecrets("push https://user:ghp_aaaaaaaaaaaaaaaaaaaaaa@github.com/x failed"), "push https://[redacted]@github.com/x failed");
});

test("redactSecrets leaves prose that mentions a token, a bearer scheme or authorization alone", () => {
  for (const text of ["The token expired after 5 minutes", "Bearer authentication is required", "authorization failed for user bob"]) assert.equal(redactSecrets(text), text);
  assert.match(redactSecrets("Authorization: Bearer " + ["abcd1234", "efgh5678", "ijkl9012"].join("")), /\[redacted/);
});
