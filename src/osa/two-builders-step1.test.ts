// Two builders for real use, step 1: the rules made of plain code (docs/osa/TWO_BUILDERS_PLAN.md, section 5). Whole builds are in
// bench/lib/two-builders-step1.test.ts and bench/lib/two-builders-kill.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fixableDeclarationProblem, parseDeclaredFiles, planPartSplit } from "../dispatch/part-split.ts";
import { declarationRules, FILES_DECLARATION_RULES, phaseShape } from "../dispatch/phase-shape.ts";
import { refusedByProvider } from "../dispatch/failure-kind.ts";
import { buildFixNote } from "../dispatch/run-loop.ts";
import { gateWithWaitedTests, joinedRepairNote, looksLikeTestFile, repairedTests, repairedTestsNote, repairedTestsWarning, waitedTests } from "../dispatch/repair-tests.ts";
import { specFocusFor } from "../dispatch/spec-focus.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import type { ProviderId } from "../domain/run.ts";
import { decideParallel, oneAfterTheOther } from "./parallel-decision.ts";
import { builderLimitsFor, schedulerLimitsFor, testsWouldNotRun } from "./pipeline.ts";
import type { TestCommandPin } from "./test-command.ts";
import { tempGitRepo } from "./fixtures.test.ts";

const spec = (line: string, filesB = "src/b.ts, test/both.test.ts"): string =>
  `# Phase 1\n\n## Contract between parts\nPart A owns the line format.\n\n## Part A (first agent)\nFiles: src/a.ts\nBuild A.\n\n## Part B (second agent)\nFiles: ${filesB}\n${line}\nBuild B.\n`;

// ---- the line ----

test("the 'After joining:' line is read like the 'Files:' line and belongs to its own part", () => {
  for (const line of ["After joining: test/both.test.ts", "- **After joining:** `test/both.test.ts`", "after  joining : ./test/both.test.ts;"]) {
    const r = parseDeclaredFiles(spec(line));
    assert.ok(r.ok, line);
    assert.deepEqual(r.parts, [{ letter: "A", files: ["src/a.ts"] }, { letter: "B", files: ["src/b.ts", "test/both.test.ts"], afterJoining: ["test/both.test.ts"] }], line);
  }
  const folder = parseDeclaredFiles(spec("After joining: test/deep/x.test.ts", "src/b.ts, test"));
  assert.deepEqual(folder.ok ? folder.parts[1]?.afterJoining : null, ["test/deep/x.test.ts"], "a file in a folder of the part");
});

test("without the line, or with 'none', a declaration is exactly what it was", () => {
  for (const line of ["", "After joining: none", "After joining: nothing."]) {
    const r = parseDeclaredFiles(spec(line));
    assert.ok(r.ok);
    assert.equal(r.parts.some((p) => "afterJoining" in p), false, line);
  }
});

test("an unsafe path, a path that is not the part's own, an empty line and a second line are refused, and the author is told once", () => {
  for (const [line, why] of [
    ["After joining: ../secret.test.ts", /'After joining:' line names a path KStack cannot read: "\.\.\/secret\.test\.ts"/],
    ["After joining: /etc/passwd", /cannot read/],
    ["After joining: C:\\x.test.ts", /cannot read/],
    ["After joining: test/*.test.ts", /cannot read/],
    ["After joining: src/a.ts", /names src\/a\.ts, which is not in that part's own 'Files:' line/],
    ["After joining: test/unknown.test.ts", /names test\/unknown\.test\.ts, which is not in that part's own/],
    ["After joining:", /lists no files/],
    ["After joining: test/both.test.ts\nAfter joining: src/b.ts", /has 2 'After joining:' lines/],
  ] as const) {
    const plan = planPartSplit(spec(line));
    assert.equal(plan.parallel, false, line);
    assert.match(plan.parallel ? "" : plan.reason, why, line);
    assert.match(fixableDeclarationProblem(spec(line)) ?? "", why, line);
  }
  assert.equal(fixableDeclarationProblem(spec("After joining: test/both.test.ts")), null);
});

test("a builder that skips the other part's section still sees which tests wait there", () => {
  const long = `${spec("After joining: test/both.test.ts")}${"More of B.\n".repeat(30)}`;
  const focus = specFocusFor(long, "A");
  assert.ok(focus !== null);
  const at = long.split("\n").findIndex((l) => l.startsWith("After joining:")) + 1;
  assert.equal(focus.skipped.some((r) => r.from <= at && at <= r.to), false);
});

// ---- the planner ----

test("the planner is told what the halves may not load and how a waiting test is named; with parallel off, or without the second cut, nothing changed", () => {
  const on = declarationRules(phaseShape({ level: "full", parallelEnabled: true, secondCut: true })).join("\n").replace(/\s+/g, " ");
  assert.match(on, /NEITHER PART LOADS WHAT THE OTHER MAKES: no code or test of one part may import, load or start a file that the other part creates/);
  assert.match(on, /'After joining: <comma-separated test files>'\. Each path must also be in that same part's 'Files:' line/);
  assert.match(on, /when most tests of a part would have to wait, the cut is not sound\. So one or a few such tests are no reason for \(b\)/);
  assert.doesNotMatch(FILES_DECLARATION_RULES.join("\n"), /After joining|NEITHER PART LOADS/);
  assert.deepEqual(declarationRules(phaseShape({ level: "full", parallelEnabled: false, secondCut: true })), []);
  assert.deepEqual(declarationRules(phaseShape({ level: "light", parallelEnabled: true, secondCut: true })), []);
});

// ---- the test command ----

const decision = (why: string | null) =>
  decideParallel({ phase: 2, setting: true, maxParts: 2, gate: { allowed: true }, light: false, startedSequentially: false, partProviders: ["claude-code", "codex-cli"], limits: {}, specMd: spec("After joining: test/both.test.ts"), submodules: false, worktreeRoot: { ok: true }, suiteGate: true, testsWouldNotRun: why, tokenCap: false });

test("a phase is split only when an approved test command really runs", async () => {
  assert.equal(decision(null).parallel, true);
  const no = decision("this project has no known test command");
  assert.equal(no.parallel ? "" : no.toPerson, "Phase 2 is built one part after the other, not two parts at the same time, because this project has no known test command, so nothing would test the joined work.");
  const pin = (over: object): TestCommandPin => ({ argv: ["npm", "test"], approved: true, command_sha256: "0".repeat(64), ...over }) as unknown as TestCommandPin;
  const repo = await tempGitRepo();
  const run = "11111111-1111-4111-8111-111111111111";
  assert.equal(await testsWouldNotRun(repo, run, pin({})), null);
  assert.match((await testsWouldNotRun(repo, run, null)) ?? "", /no known test command/);
  assert.match((await testsWouldNotRun(repo, run, pin({ argv: null, status: "none" }))) ?? "", /no known test command/);
  assert.match((await testsWouldNotRun(repo, run, pin({ approved: false }))) ?? "", /was not approved/);
});

// ---- places ----

test("two places only where both builders sit on one provider and no pool is set; the run's own scheduler and a set limit stay as they are", () => {
  const plan = (a: ProviderId, b: ProviderId) => ({ pair: [a, b] as const, seatModels: [null, null] as const });
  const config = (providers: object, enabled = true): OsaConfig => OsaConfig.parse({ providers, build: { parallel: { enabled } } });
  const one = config({ pair: ["claude-code", "claude-code"] });
  assert.deepEqual(builderLimitsFor(one, plan("claude-code", "claude-code")), { "claude-code": 2 });
  assert.deepEqual(schedulerLimitsFor(one, plan("claude-code", "claude-code")), { "claude-code": 1 });
  assert.equal(one.providers.pool, undefined, "no pool appears, so the research and spec swarms stay off");
  assert.deepEqual(builderLimitsFor(config({ pair: ["claude-code", "claude-code"] }, false), plan("claude-code", "claude-code")), { "claude-code": 1 }, "off: as before");
  assert.deepEqual(builderLimitsFor(config({ pair: ["claude-code", "codex-cli"] }), plan("claude-code", "codex-cli")), { "claude-code": 1, "codex-cli": 1 }, "never more than two builders in all");
  assert.deepEqual(builderLimitsFor(config({ pair: ["claude-code", "codex-cli"], rolePins: { "codex-cli": "reviewer" } }), plan("claude-code", "codex-cli")), { "claude-code": 2, "codex-cli": 1 }, "a builder and a reviewer");
  for (const maxConcurrent of [1, 3]) assert.deepEqual(builderLimitsFor(config({ pair: ["claude-code", "claude-code"], pool: [{ provider: "claude-code", maxConcurrent }] }), plan("claude-code", "claude-code")), { "claude-code": maxConcurrent });
});

test("a refused second session is recognised by its kind or by the provider's words, and nothing else is", () => {
  const failure = (details: object): unknown => ({ details });
  assert.equal(refusedByProvider(failure({ failureKind: "rate_limit" })), "limit");
  assert.equal(refusedByProvider(failure({ failureKind: "rate_limit", stderrExcerpt: "429: too many concurrent sessions" })), "second_session", "the closer reason");
  for (const text of ["Too many concurrent sessions", "Error: concurrency limit reached", "Another session is already running", "only one session at a time", "maximum number of parallel agents exceeded"]) {
    assert.equal(refusedByProvider(failure({ failureKind: "nonzero_exit", stderrExcerpt: text })), "second_session", text);
  }
  for (const text of ["boom", "too many open files", "the session ended", "run the tests in parallel"]) assert.equal(refusedByProvider(failure({ failureKind: "nonzero_exit", stderrExcerpt: text })), null, text);
  assert.equal(refusedByProvider(failure({ failureKind: "stalled", stop: {}, original: "too many concurrent sessions" })), null);
  assert.equal(refusedByProvider(null), null);
});

// ---- the repair ----

test("the fix notice of an ordinary phase has none of the words for joined work", () => {
  const verdict = { kind: "not_passed", testedCommit: "abc", result: "failed", entryId: "e", logPath: null, baseline: "new" } as const;
  assert.doesNotMatch(buildFixNote(verdict, "touched"), /JOINED|RED TEST|Never delete/);
  assert.match(joinedRepairNote([]), /RED TEST <name>/);
  assert.doesNotMatch(joinedRepairNote([]), /is expected/);
});

test("tests, fixtures and recorded output are recognised by name in common languages; code and KStack's own folders are not", () => {
  for (const p of ["src/a.test.ts", "a_test.go", "test_a.py", "tests/helpers.rb", "src/ParserTest.java", "x/ParserTests.cs", "spec/a_spec.rb", "src/__snapshots__/a.snap", "src/off.golden.json", "conftest.py", "test/run.mjs"]) assert.equal(looksLikeTestFile(p), true, p);
  for (const p of ["src/a.ts", "src/latest.ts", "src/contest.py", "src/Attestation.java", "docs/protest.md", "runs/1/spec/PHASE_1_SPEC.md", ".osa/test/x"]) assert.equal(looksLikeTestFile(p), false, p);
});

test("the list of changed tests: unexpected and deleted first, a long difference is cut but never hides a file, the rest is named too", async (t) => {
  const repo = await tempGitRepo();
  t.after(() => rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  const put = async (path: string, text: string): Promise<void> => {
    await mkdir(join(repo, path, ".."), { recursive: true });
    await writeFile(join(repo, path), text);
  };
  await put("src/a.ts", "1\n");
  await put("test/gone.test.ts", "x\n");
  await put("test/with space.test.ts", "x\n");
  await put("recorded.json", "{}\n");
  await put("test/big.test.ts", "x\n");
  git("add", "-A");
  git("commit", "-q", "-m", "join");
  const from = git("rev-parse", "HEAD");
  await rm(join(repo, "test/gone.test.ts"));
  await put("src/a.ts", "2\n");
  await put("test/with space.test.ts", "x\ntest.skip('y', () => {});\n");
  await put("recorded.json", "{\"a\":1}\n");
  await put("test/big.test.ts", "a longer line of a test\n".repeat(3000));
  git("add", "-A");
  git("commit", "-q", "-m", "repair");
  const r = await repairedTests({ repoDir: repo, from, to: git("rev-parse", "HEAD"), expected: ["recorded.json"] });
  assert.deepEqual(r.tests.map((x) => [x.path, x.change, x.skipMarks, x.expected]), [["test/gone.test.ts", "deleted", 0, false], ["test/with space.test.ts", "changed", 1, false], ["test/big.test.ts", "changed", 0, false], ["recorded.json", "changed", 0, true]]);
  assert.deepEqual(r.others, ["src/a.ts"]);
  const note = repairedTestsNote(r);
  assert.ok(note.length < 30_000, String(note.length));
  for (const x of r.tests) assert.ok(note.includes(`- ${x.path}: `), x.path);
  assert.match(note, /cut here; the whole difference: git diff [0-9a-f]{40} [0-9a-f]{40} -- test\/big\.test\.ts/);
  assert.match(note, /- recorded\.json: changed, \+1 -1 \(EXPECTED/);
  assert.match(repairedTestsWarning(3, r) ?? "", /^Phase 3: .*test\/gone\.test\.ts: DELETED/);
  assert.doesNotMatch(repairedTestsWarning(3, r) ?? "", /recorded\.json/);
});

test("a waiting test that the repair deleted or emptied of its checks is not passed off as expected; one that only changed its data is", async (t) => {
  const repo = await tempGitRepo();
  t.after(() => rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  const files = ["both.test.ts", "gone.test.ts", "data.json"];
  await writeFile(join(repo, "both.test.ts"), "test('x', () => {\n  assert.equal(f(1), 2);\n});\n");
  await writeFile(join(repo, "gone.test.ts"), "x\n");
  await writeFile(join(repo, "data.json"), "{}\n");
  git("add", "-A");
  git("commit", "-q", "-m", "join");
  const from = git("rev-parse", "HEAD");
  await writeFile(join(repo, "both.test.ts"), "test('x', () => {\n  f(1);\n});\n");
  await rm(join(repo, "gone.test.ts"));
  await writeFile(join(repo, "data.json"), "{\"a\":1}\n");
  git("add", "-A");
  git("commit", "-q", "-m", "repair");
  const r = await repairedTests({ repoDir: repo, from, to: git("rev-parse", "HEAD"), expected: files });
  assert.deepEqual(r.tests.map((x) => [x.path, x.removedChecks]), [["gone.test.ts", 0], ["both.test.ts", 1], ["data.json", 0]]);
  const told = repairedTestsWarning(2, r) ?? "";
  assert.match(told, /gone\.test\.ts: DELETED/);
  assert.match(told, /both\.test\.ts: changed, \+1 -1, 1 line that checks something removed or replaced/);
  assert.doesNotMatch(told, /data\.json/);
  assert.equal(repairedTestsNote(r).match(/\(EXPECTED/g)?.length, 1);
});

test("a green test run counts only when every test that waited is there and not empty; other results, and a phase without such tests, are passed on as they are", async (t) => {
  const repo = await tempGitRepo();
  t.after(() => rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  await mkdir(join(repo, "pkg", "test", "deep"), { recursive: true });
  await writeFile(join(repo, "pkg", "test", "deep", "Here.test.ts"), "it.skip('x');\n");
  await writeFile(join(repo, "pkg", "test", "empty.test.ts"), "");
  git("add", "-A");
  git("commit", "-q", "-m", "join");
  const head = git("rev-parse", "HEAD");
  // The project is a folder of a larger repository: paths are the project's.
  const dir = join(repo, "pkg");
  assert.deepEqual(await waitedTests(dir, head, ["test/deep/here.test.ts", "test/deep", "test/empty.test.ts", "test/none.test.ts"]), { missing: ["test/empty.test.ts", "test/none.test.ts"], switchedOff: ["test/deep/Here.test.ts", "test/deep/Here.test.ts"] });
  const said: string[] = [];
  const passed = { kind: "passed", testedCommit: head, reused: false, entryId: "e", durationMs: 1 } as const;
  const inner = { verify: () => Promise.resolve(passed), willRun: () => true };
  const input = { phase: 1, phaseRunId: "r", point: "before_review" } as const;
  assert.equal(gateWithWaitedTests(inner, dir, [], () => undefined), inner);
  assert.equal(await gateWithWaitedTests(inner, dir, ["test/deep"], (s) => said.push(s)).verify(input), passed);
  assert.equal(said.length, 0);
  const strict = gateWithWaitedTests(inner, dir, ["test/none.test.ts"], (s) => said.push(s));
  assert.equal(strict.willRun?.(), true);
  for (let i = 0; i < 2; i += 1) assert.equal((await strict.verify(input)).kind, "not_passed");
  assert.equal(said.length, 1, "said once");
  for (const reason of ["no_tests", "could_not_start"] as const) {
    const nothingRan = await gateWithWaitedTests({ verify: () => Promise.resolve({ kind: "unverified", reason } as const) }, dir, ["test/none.test.ts"], () => undefined).verify(input);
    assert.equal(nothingRan.kind === "not_passed" ? nothingRan.testedCommit : null, head, reason);
  }
  const unverified = { kind: "unverified", reason: "no_command" } as const;
  assert.equal(await gateWithWaitedTests({ verify: () => Promise.resolve(unverified) }, dir, ["test/none.test.ts"], () => undefined).verify(input), unverified);
});

test("why a phase is not built by two at once is one sentence, whatever the reason was", () => {
  const say = (reason: string): string => oneAfterTheOther(3, { parallel: false, reason });
  const start = "Phase 3 is built one part after the other, not two parts at the same time";
  assert.equal(say("Parallel parts are not used because the repository has submodules."), `${start}, because the repository has submodules.`);
  assert.equal(say("Parallel parts are not used on a light run."), `${start}, because this is a light run.`);
  assert.equal(say("Parallel parts are not used: Part B has no 'Files:' line."), `${start}. Part B has no 'Files:' line.`);
  assert.equal(say("The phase has 3 parts, more than build.parallel.maxParts (2)."), `${start}. The phase has 3 parts, more than build.parallel.maxParts (2).`);
  const own = decision("this project has no known test command");
  assert.equal(own.parallel ? "" : oneAfterTheOther(2, own), own.parallel ? "" : own.toPerson);
  const capped = decideParallel({ phase: 2, setting: true, maxParts: 2, gate: { allowed: true }, light: false, startedSequentially: false, partProviders: ["claude-code", "codex-cli"], limits: {}, specMd: spec("After joining: test/both.test.ts"), submodules: false, worktreeRoot: { ok: true }, suiteGate: true, testsWouldNotRun: null, tokenCap: true });
  assert.equal(capped.parallel ? "" : oneAfterTheOther(2, capped), "Phase 2 is built one part after the other, not two parts at the same time, because a token limit is set, and it cannot be kept over two builders at once.");
});
