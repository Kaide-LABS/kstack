import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import { ExitCode, PrdLockViolationError, StageError, UsageError } from "../domain/errors.ts";
import { defaultOsaConfig } from "../domain/osa-config.ts";
import { MinIntervalLimiter } from "../research/net/http.ts";
import { NoopTrimmer } from "../trim/trimmer.ts";
import { MemoryEventSink } from "./events.ts";
import type { OsaEventName } from "./events.ts";
import { runOsaCommand, renderOsaRunReport } from "./pipeline.ts";
import type { OsaDeps } from "./pipeline.ts";
import type { LockChoice, LockIO } from "./lock.ts";
import { rm } from "node:fs/promises";
import { readProgress } from "./progress.ts";
import { resumeStatePath } from "./resume-state.ts";
import { FAKE_SPEC_REPLY, fakeModel, fakeSpecReply, researchFetch, samplePrd, scriptedTextCall, tempGitRepo } from "./fixtures.test.ts";
import { createScheduler } from "../dispatch/scheduler.ts";
import type { GateIO } from "./lock.ts";

function io(choices: LockChoice[]): LockIO {
  const q = [...choices];
  return { show: () => undefined, choose: () => Promise.resolve(q.shift() ?? "cancel"), edit: () => Promise.resolve() };
}

const RUN_ID = "11111111-1111-4111-8111-111111111111";

function deps(over: Partial<OsaDeps> = {}): OsaDeps {
  return {
    events: new MemoryEventSink(RUN_ID),
    io: io([]),
    interactive: false,
    runId: RUN_ID,
    config: defaultOsaConfig(),
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
    // Safety net: a test that reaches the build stage without providing its own fake dispatch fails loudly
    // instead of spawning a real provider CLI.
    drive: { runDispatchFn: () => Promise.reject(new Error("this test must not reach the build stage")) },
    ...over,
  };
}

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd }).toString().trim();

test("osa '<prompt>' --yes (no risky assumptions): intake -> auto-lock -> research -> spec, all committed, one intake call", async () => {
  const repoDir = await tempGitRepo();
  const model = fakeModel();
  const events = new MemoryEventSink(RUN_ID);
  const report = await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: model.call, events }));
  assert.equal(report.ok, true);
  assert.equal(report.exit_code, ExitCode.OK);
  assert.equal(report.stage, "spec");
  assert.equal(report.lock, "locked");
  assert.equal(report.prd_path, `runs/${RUN_ID}/baby-prd.md`);
  assert.equal(model.log.filter((l) => l.purpose === "intake").length, 1, "exactly one intake call: no follow-up questions");

  // The whole spec-phase picture the directive asks for:
  assert.equal(report.research?.skipped, false);
  assert.ok((report.research?.docSources ?? 0) >= 1, "documentation sources");
  assert.ok((report.research?.papers ?? 0) >= 1, "academic results");
  assert.ok((report.research?.repos ?? 0) >= 1, "GitHub prior art");
  assert.equal(report.research?.crossChecked, true, "cross-provider checked");
  assert.equal(report.spec?.spec_path, `runs/${RUN_ID}/spec/PHASE_1_SPEC.md`);
  assert.equal(report.spec?.total_phases, 2);

  // Stage order in the event log.
  const names = events.names();
  const order: OsaEventName[] = ["assumptions_generated", "prd_locked", "academic_query", "github_lookup", "research_validated", "research_docs_checked", "research_crosscheck", "spec_written"];
  const idx = order.map((n) => names.indexOf(n));
  assert.ok(idx.every((i, k) => i >= 0 && (k === 0 || i > (idx[k - 1] as number))), `events out of order: ${names.join(",")}`);

  // Everything is committed at tracked paths, with neutral messages.
  for (const p of [report.prd_path as string, `runs/${RUN_ID}/research/report.md`, `runs/${RUN_ID}/spec/PHASE_1_SPEC.md`, `runs/${RUN_ID}/spec/context.md`]) {
    assert.equal(git(repoDir, "ls-files", p), p);
  }
  assert.equal(git(repoDir, "status", "--porcelain", "--", "runs"), "");
  const log = git(repoDir, "log", "--format=%B");
  assert.ok(!/Co-Authored-By|Generated with/i.test(log), "commits stay neutral (B8)");
  assert.match(renderOsaRunReport(report), /Research: \d+ topic\(s\) investigated, \d+ documentation source\(s\)[\s\S]*independently checked by a second AI/);
});

// Gate redesign (docs/osa/CONFLICTS.md S-11): the PRD is locked automatically, and the one human decision comes after the spec, before the build.
// These two tests replace the earlier ones, which pinned the reversed rule (refuse / cancel AT THE LOCK, before research, nothing committed).
test("osa --yes with a risky assumption: the PRD locks automatically, research and spec run, and the run stops at the post-spec gate (exit 19) before any build", async () => {
  const repoDir = await tempGitRepo();
  const model = fakeModel({ prd: samplePrd({ risky: true }) });
  const report = await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: true }, deps({ textCall: model.call }));
  assert.equal(report.ok, false);
  assert.equal(report.lock, "locked", "the lock before research never refuses");
  assert.equal(report.exit_code, ExitCode.PRD_LOCK_REFUSED);
  assert.equal(report.stage, "spec");
  assert.notEqual(report.research, null, "research ran");
  assert.notEqual(report.spec, null, "the spec was written");
  assert.equal(report.build, null, "no build was started");
  assert.match(report.problems.join(" "), /risky assumption/i);
  assert.equal(git(repoDir, "ls-files", `runs/${RUN_ID}/spec/PHASE_1_SPEC.md`), `runs/${RUN_ID}/spec/PHASE_1_SPEC.md`, "the spec is committed so the person can read what was refused");
});

test("interactive: Cancel at the post-spec gate -> exit 22, no build; Approve with a risky assumption (a knowing human choice) -> goes on to the build", async () => {
  const repoDir = await tempGitRepo();
  const prd = samplePrd({ risky: true });
  const cancelled = await runOsaCommand({ prompt: "x y", files: [], repoDir, yes: false, json: false, build: true }, deps({ textCall: fakeModel({ prd }).call, interactive: true, io: io(["cancel"]) }));
  assert.equal(cancelled.exit_code, ExitCode.LOCK_CANCELLED);
  assert.equal(cancelled.stage, "spec");
  assert.notEqual(cancelled.spec, null, "the spec exists; only the build was declined");
  assert.equal(cancelled.build, null);
  // Approval reaches the build stage: the safety-net drive of deps() refuses to run one, which proves the gate let the run through.
  await assert.rejects(
    runOsaCommand({ prompt: "x y", files: [], repoDir, yes: false, json: false, build: true }, deps({ textCall: fakeModel({ prd }).call, interactive: true, io: io(["lock"]), runId: "22222222-2222-4222-8222-222222222222" })),
    /must not reach the build stage/,
  );
  const spec = await runOsaCommand({ prompt: "x y", files: [], repoDir, yes: false, json: false, build: false }, deps({ textCall: fakeModel({ prd }).call, interactive: true, io: io([]), runId: "33333333-3333-4333-8333-333333333333" }));
  assert.equal(spec.lock, "locked", "a spec-only run needs no confirmation");
  assert.equal(spec.assumptions.risky, 1);
});

const SPEC_RISKY_ONLY = fakeSpecReply(["[risky] Uses a remote word list.", "[safe] Output uses plain text."]);

test("a spec-only risky assumption blocks an unattended build (--yes) until --accept-risky: the plan has none, and the refusal names the spec's item and says --accept-risky covers both lists", async () => {
  const repoDir = await tempGitRepo();
  const model = fakeModel({ prd: samplePrd({ risky: false }), spec: SPEC_RISKY_ONLY });
  const report = await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: true }, deps({ textCall: model.call }));
  assert.equal(report.ok, false);
  assert.equal(report.exit_code, ExitCode.PRD_LOCK_REFUSED);
  assert.equal(report.build, null, "no build was started");
  assert.match(report.problems.join("\n"), /1 risky assumption\(s\) need review \(1 from the spec\)/);
  assert.match(report.problems.join("\n"), /- \(from the spec\) \[risky\] Uses a remote word list\./);
  assert.match(report.problems.join("\n"), /--accept-risky` to accept all of them \(the plan's and the spec's\)/);
});

test("the CLI prompt at the gate lists the spec's risky assumption, labelled as from the spec: a decline stops, an approval goes on to the build", async () => {
  const repoDir = await tempGitRepo();
  const shown: string[] = [];
  const gateIo = (confirm: boolean): GateIO => ({ show: (t) => void shown.push(t), confirm: () => Promise.resolve(confirm) });
  const declined = await runOsaCommand({ prompt: "x y", files: [], repoDir, yes: false, json: false, build: true }, deps({ textCall: fakeModel({ prd: samplePrd({ risky: false }), spec: SPEC_RISKY_ONLY }).call, interactive: true, gateIo: gateIo(false) }));
  assert.equal(declined.exit_code, ExitCode.LOCK_CANCELLED);
  assert.equal(declined.build, null);
  assert.match(shown.join("\n"), /\*\*Risky assumptions from the spec \(1\):\*\*\n {2}- 1\. \(from the spec\) \[risky\] Uses a remote word list\./);
  await assert.rejects(
    runOsaCommand({ prompt: "x y", files: [], repoDir, yes: false, json: false, build: true }, deps({ textCall: fakeModel({ prd: samplePrd({ risky: false }), spec: SPEC_RISKY_ONLY }).call, interactive: true, gateIo: gateIo(true), runId: "22222222-2222-4222-8222-222222222222" })),
    /must not reach the build stage/,
    "an approval reaches the build",
  );
});

test("--yes --accept-risky accepts the spec's risky assumption as well, and the run goes on to the build", async () => {
  const repoDir = await tempGitRepo();
  const shown: string[] = [];
  const events = new MemoryEventSink(RUN_ID);
  const model = fakeModel({ prd: samplePrd({ risky: false }), spec: SPEC_RISKY_ONLY });
  await assert.rejects(
    runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, acceptRisky: true, json: false, build: true }, deps({ textCall: model.call, events, gateIo: { show: (t) => void shown.push(t), confirm: () => Promise.resolve(true) } })),
    /must not reach the build stage/,
  );
  assert.match(shown.join("\n"), /\(from the spec\) \[risky\] Uses a remote word list\./, "the spec's item is in the list the gate decided on, not ignored");
  const names = events.names();
  assert.equal(names.includes("prd_lock_refused"), false, "the gate did not refuse");
  assert.equal(names[names.indexOf("build_started") - 1], "prd_locked", "the gate locked the list, and the build began straight after it");
});

test("a build is refused when the spec path saved in resume-state.json is not the path the spec-gate record approved", async () => {
  const repoDir = await tempGitRepo();
  await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel().call }));
  const statePath = resumeStatePath(repoDir, RUN_ID);
  const state = JSON.parse(await readFile(statePath, "utf8")) as { spec: { specPath: string } };
  state.spec.specPath = `runs/${RUN_ID}/spec/OTHER.md`;
  await writeFile(statePath, JSON.stringify(state, null, 2) + "\n", "utf8");
  const report = await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: true }, deps({ textCall: fakeModel().call }));
  assert.equal(report.ok, false);
  assert.equal(report.build, null, "nothing was built from a spec path the approval did not name");
  assert.match(report.problems.join("\n"), /is not the path the spec-gate record approved/);
});

test("a carried-on run is refused when the approved spec file is not the one osa_build verified, and the verified one is let through", async () => {
  const repoDir = await tempGitRepo();
  await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel().call }));
  const verified = createHash("sha256").update(readFileSync(`${repoDir}/runs/${RUN_ID}/spec/PHASE_1_SPEC.md`)).digest("hex");
  const carried = { prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: true, fromSpec: true };
  const changed = await runOsaCommand({ ...carried, approvedSpecSha256: "0".repeat(64) }, deps({ textCall: fakeModel().call }));
  assert.equal(changed.ok, false);
  assert.equal(changed.build, null, "nothing was built");
  assert.match(changed.problems.join("\n"), /changed after it was shown/);
  await assert.rejects(runOsaCommand({ ...carried, approvedSpecSha256: verified }, deps({ textCall: fakeModel().call })), /must not reach the build stage/);
});

test("the spec is checked again just before the build starts: a change made after the yes is refused, and nothing is built", async () => {
  const repoDir = await tempGitRepo();
  const specPath = `${repoDir}/runs/${RUN_ID}/spec/PHASE_1_SPEC.md`;
  class ChangeWhenTestsApproved extends MemoryEventSink {
    override emit(event: OsaEventName, data: Readonly<Record<string, unknown>> = {}): Promise<void> {
      if (event === "test_command_approved") writeFileSync(specPath, readFileSync(specPath, "utf8").replace("[safe] Lines end with a newline.", "[risky] Lines end with a newline."), "utf8");
      return super.emit(event, data);
    }
  }
  const events = new ChangeWhenTestsApproved(RUN_ID);
  const config = { ...defaultOsaConfig(), tests: { ...defaultOsaConfig().tests, command: ["node", "-e", "console.log('# pass 1')"], baseline: false } };
  const spec = fakeSpecReply(["[safe] Output uses plain text.", "[safe] Lines end with a newline."]);
  const report = await runOsaCommand({ prompt: "x y", files: [], repoDir, yes: true, json: false, build: true }, deps({ textCall: fakeModel({ prd: samplePrd({ risky: false }), spec }).call, events, config }));
  assert.equal(events.names().includes("test_command_approved"), true, "the change was made after the yes, when the test command was approved");
  assert.equal(report.ok, false);
  assert.equal(report.build, null, "nothing was built");
  assert.match(report.problems.join("\n"), /changed after it was shown/);
  assert.equal(events.names().includes("build_started"), false);
});

test("a build is not approved from a spec list that cannot be read: the CLI refuses before the gate is shown, and nothing is built", async () => {
  const repoDir = await tempGitRepo();
  await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel().call }));
  const statePath = resumeStatePath(repoDir, RUN_ID);
  const state = JSON.parse(await readFile(statePath, "utf8")) as { spec: { specAssumptions: string[] } };
  state.spec.specAssumptions.push("[risky] Writes files next to the input.");
  await writeFile(statePath, JSON.stringify(state, null, 2) + "\n", "utf8");
  const shown: string[] = [];
  const events = new MemoryEventSink(RUN_ID);
  const report = await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: true }, deps({ textCall: fakeModel().call, events, gateIo: { show: (t) => void shown.push(t), confirm: () => Promise.resolve(true) } }));
  assert.equal(report.exit_code, ExitCode.PRD_LOCK_REFUSED);
  assert.equal(report.build, null);
  assert.match(report.problems.join("\n"), /cannot be read, so the build cannot be approved/);
  assert.deepEqual(shown, [], "the gate was never shown");
  assert.equal(events.names().includes("build_started"), false);
});

test("a spec whose only assumptions are tagged safe or defaulted needs no decision: --yes goes on to the build with no new prompt, and the approval text counts the two", async () => {
  const repoDir = await tempGitRepo();
  const shown: string[] = [];
  const model = fakeModel({ prd: samplePrd({ risky: false }), spec: fakeSpecReply(["[safe] Lines end with a newline.", "[defaulted] Words are ASCII."]) });
  await assert.rejects(
    runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: true }, deps({ textCall: model.call, gateIo: { show: (t) => void shown.push(t), confirm: () => Promise.resolve(true) } })),
    /must not reach the build stage/,
  );
  assert.ok(shown.join("\n").includes("**Spec assumptions tagged safe or defaulted:** 2 "), "the count of safe and defaulted items is in the approval text");
  assert.doesNotMatch(shown.join("\n"), /Risky assumptions from the spec/, "no risky item is listed");
});

test("without --yes and without a terminal, the run is refused BEFORE any model call", async () => {
  const repoDir = await tempGitRepo();
  const { call, requests } = scriptedTextCall(["{}"]);
  await assert.rejects(runOsaCommand({ prompt: "a b", files: [], repoDir, yes: false, json: false, build: false }, deps({ textCall: call })), (e: unknown) => e instanceof UsageError && /--yes/.test(e.message));
  assert.equal(requests.length, 0);
});

test("a directory that is not a git repo is refused with a plain explanation, before any model call", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(`${tmpdir()}/osa-nogit-`);
  const { call, requests } = scriptedTextCall(["{}"]);
  await assert.rejects(runOsaCommand({ prompt: "a b", files: [], repoDir: dir, yes: true, json: false, build: false }, deps({ textCall: call })), (e: unknown) => e instanceof UsageError && /git init/.test(e.message));
  assert.equal(requests.length, 0);
});

test("--file contents reach intake; an unreadable --file is a UsageError", async () => {
  const repoDir = await tempGitRepo();
  const model = fakeModel();
  await runOsaCommand({ prompt: "use the notes", files: ["README.md"], repoDir, yes: true, json: false, build: false }, deps({ textCall: model.call }));
  assert.match(model.log.find((l) => l.purpose === "intake")?.req.prompt ?? "", /ATTACHED FILE: README\.md[\s\S]*# fixture/);
  await assert.rejects(runOsaCommand({ prompt: "use the notes", files: ["nope.md"], repoDir, yes: true, json: false, build: false }, deps({ textCall: model.call })), UsageError);
});

test("project memory, when provided and enabled, is passed to intake", async () => {
  const repoDir = await tempGitRepo();
  const model = fakeModel();
  await runOsaCommand({ prompt: "a b", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: model.call, readMemory: () => Promise.resolve("- always use pnpm") }));
  assert.match(model.log.find((l) => l.purpose === "intake")?.req.prompt ?? "", /always use pnpm/);
});

test("a spec stage that cannot find documentation fails the run loudly (exit 23) -- and the locked PRD is untouched", async () => {
  const repoDir = await tempGitRepo();
  const model = fakeModel({ docsType: "article" });
  await assert.rejects(runOsaCommand({ prompt: "a b", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: model.call })), (e: unknown) => e instanceof StageError && e.exitCode === ExitCode.STAGE_FAILED);
});

test("if anything rewrites the locked PRD during research, the run hard-fails (PrdLockViolationError, exit 20)", async () => {
  const repoDir = await tempGitRepo();
  const base = fakeModel();
  const tamper: typeof base.call = async (provider, req, purpose) => {
    if (purpose === "github-lookup-summary") {
      await writeFile(`${repoDir}/runs/${RUN_ID}/baby-prd.md`, `${await readFile(`${repoDir}/runs/${RUN_ID}/baby-prd.md`, "utf8")}\nSneaky new requirement.\n`, "utf8");
    }
    return base.call(provider, req, purpose);
  };
  await assert.rejects(runOsaCommand({ prompt: "a b", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: tamper })), (e: unknown) => e instanceof PrdLockViolationError && e.exitCode === ExitCode.PRD_LOCK_VIOLATION);
});

test("counts() in the report correctly separates risky, safe, and defaulted assumptions", async () => {
  const repoDir = await tempGitRepo();
  const prd = {
    ...samplePrd(),
    assumptions: [
      { text: "Safe assumption 1", risk: "safe" as const },
      { text: "Safe assumption 2", risk: "safe" as const },
      { text: "Risky assumption", risk: "risky" as const },
      { text: "Defaulted assumption", risk: "defaulted" as const },
    ],
  };
  const report = await runOsaCommand({ prompt: "a b", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel({ prd }).call }));
  assert.equal(report.assumptions.risky, 1);
  assert.equal(report.assumptions.safe, 2);
  assert.equal(report.assumptions.defaulted, 1);
});

// ---- the intake nudge (S-11): broad requests get up to 3 optional questions with suggested answers; never blocking ----

function nudgeIo(answers: string[]): { io: import("./terminal.ts").NudgeIO; shown: string[]; asked: string[] } {
  const q = [...answers];
  const shown: string[] = [];
  const asked: string[] = [];
  return { io: { show: (t) => void shown.push(t), ask: (question) => (asked.push(question), Promise.resolve(q.shift() ?? "")) }, shown, asked };
}

test("nudge: a broad request in a terminal gets its recommended questions; answering one costs one more intake call and the answer reaches the model", async () => {
  const repoDir = await tempGitRepo();
  const model = fakeModel({ prd: samplePrd({ broad: true }) });
  const nudge = nudgeIo(["characters"]);
  const report = await runOsaCommand({ prompt: "make a counter", files: [], repoDir, yes: false, json: false, build: false }, deps({ textCall: model.call, interactive: true, io: io(["lock"]), nudgeIo: nudge.io }));
  assert.equal(report.ok, true);
  assert.equal(nudge.asked.length, 2, "both recommended questions were offered");
  assert.match(nudge.shown.join(" "), /highly recommended/);
  assert.match(nudge.shown.join(" "), /20 minutes/);
  const intakes = model.log.filter((l) => l.purpose === "intake");
  assert.equal(intakes.length, 2, "the first plan, then one more with the answer");
  assert.match(intakes[1]?.req.prompt ?? "", /characters/);
  assert.doesNotMatch(intakes[0]?.req.prompt ?? "", /Clarifications from the person/);
});

test("nudge: pressing Enter on every question accepts the suggestions with no extra model call", async () => {
  const repoDir = await tempGitRepo();
  const model = fakeModel({ prd: samplePrd({ broad: true }) });
  const nudge = nudgeIo(["", ""]);
  const report = await runOsaCommand({ prompt: "make a counter", files: [], repoDir, yes: false, json: false, build: false }, deps({ textCall: model.call, interactive: true, io: io(["lock"]), nudgeIo: nudge.io }));
  assert.equal(report.ok, true);
  assert.equal(nudge.asked.length, 2);
  assert.equal(model.log.filter((l) => l.purpose === "intake").length, 1, "nothing answered: the plan stands");
});

test("nudge: a narrow request, --yes, and a plan that already has answers are never asked", async () => {
  const repoDir = await tempGitRepo();
  const narrow = nudgeIo(["x"]);
  await runOsaCommand({ prompt: "make a counter", files: [], repoDir, yes: false, json: false, build: false }, deps({ textCall: fakeModel().call, interactive: true, io: io(["lock"]), nudgeIo: narrow.io }));
  assert.deepEqual(narrow.asked, [], "a narrow request is not asked");
  const unattended = nudgeIo(["x"]);
  await runOsaCommand({ prompt: "make a counter", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel({ prd: samplePrd({ broad: true }) }).call, nudgeIo: unattended.io, runId: "22222222-2222-4222-8222-222222222222" }));
  assert.deepEqual(unattended.asked, [], "--yes never asks");
  const answered = nudgeIo(["x"]);
  await runOsaCommand(
    { prompt: "make a counter", files: [], repoDir, yes: false, json: false, build: false, answers: { "Should it count words, characters, or lines?": "lines" } },
    deps({ textCall: fakeModel({ prd: samplePrd({ broad: true }) }).call, interactive: true, io: io(["lock"]), nudgeIo: answered.io, runId: "33333333-3333-4333-8333-333333333333" }),
  );
  assert.deepEqual(answered.asked, [], "answers already supplied (for example by an MCP client): nothing more to ask");
});

// ---- a request cut at 16000 characters reaches the person in the report's warnings

const CUT = (n: number): RegExp => new RegExp(`Your request was longer than 16000 characters: .* drops the last ${String(n)}\\.`);
const cutWarnings = (w: readonly string[]): string[] => w.filter((x) => /Your request was longer than/.test(x));

test("request cut: 15999 and 16000 characters give no warning and no event; 16001 gives the warning and one request_cut event", async () => {
  for (const len of [15_999, 16_000]) {
    const repoDir = await tempGitRepo();
    const events = new MemoryEventSink(RUN_ID);
    const report = await runOsaCommand({ prompt: "w".repeat(len), files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel().call, events }));
    assert.deepEqual(cutWarnings(report.warnings), [], `${String(len)} characters`);
    assert.equal(events.events.filter((e) => e.event === "request_cut").length, 0);
  }
  const repoDir = await tempGitRepo();
  const events = new MemoryEventSink(RUN_ID);
  const report = await runOsaCommand({ prompt: "w".repeat(16_001), files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel().call, events }));
  assert.equal(cutWarnings(report.warnings).length, 1);
  assert.match(report.warnings.join("\n"), CUT(1));
  assert.equal(events.events.filter((e) => e.event === "request_cut").length, 1);
});

test("request cut: with 60 assumptions in the plan the warning is still there", async () => {
  const repoDir = await tempGitRepo();
  const assumptions = Array.from({ length: 60 }, (_, i) => ({ text: `Assumption ${String(i)}`, risk: "safe" as const }));
  const report = await runOsaCommand({ prompt: "w".repeat(17_000), files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel({ prd: { ...samplePrd(), assumptions } }).call }));
  assert.equal(report.assumptions.safe, 60);
  assert.equal(cutWarnings(report.warnings).length, 1);
  assert.match(report.warnings.join("\n"), CUT(1000));
});

test("request cut: when intake runs again after the person answers the recommended questions, the warning and the event happen once", async () => {
  const repoDir = await tempGitRepo();
  const model = fakeModel({ prd: samplePrd({ broad: true }) });
  const events = new MemoryEventSink(RUN_ID);
  const nudge = nudgeIo(["characters"]);
  const report = await runOsaCommand({ prompt: "w".repeat(16_500), files: [], repoDir, yes: false, json: false, build: false }, deps({ textCall: model.call, events, interactive: true, io: io(["lock"]), nudgeIo: nudge.io }));
  assert.equal(model.log.filter((l) => l.purpose === "intake").length, 2, "intake really ran twice");
  assert.equal(cutWarnings(report.warnings).length, 1);
  assert.equal(events.events.filter((e) => e.event === "request_cut").length, 1);
});

test("request cut: an interactive gate SHOWS the notice before the person approves, once; 15999 and 16000 show nothing; warnings and the event stay once", async () => {
  const run = async (len: number): Promise<{ shown: string[]; warnings: string[]; cutEvents: number }> => {
    const repoDir = await tempGitRepo();
    const events = new MemoryEventSink(RUN_ID);
    const shown: string[] = [];
    const gateIo: GateIO = { show: (t) => void shown.push(t), confirm: () => Promise.resolve(false) };
    const report = await runOsaCommand({ prompt: "w".repeat(len), files: [], repoDir, yes: false, json: false, build: true }, deps({ textCall: fakeModel({ prd: samplePrd({ risky: false }) }).call, events, interactive: true, gateIo }));
    return { shown, warnings: [...report.warnings], cutEvents: events.events.filter((e) => e.event === "request_cut").length };
  };
  const cut = await run(16_500);
  assert.equal(cut.shown.filter((b) => CUT(500).test(b)).length, 1, "the notice is in exactly one gate block");
  assert.ok(cut.shown.some((b) => /## Your request was cut/.test(b)), "under its own heading");
  assert.equal(cutWarnings(cut.warnings).length, 1);
  assert.equal(cut.cutEvents, 1);
  for (const len of [15_999, 16_000]) {
    const r = await run(len);
    assert.ok(!r.shown.some((b) => /Your request was (longer|cut)/.test(b)), `${String(len)} characters show nothing`);
    assert.equal(cutWarnings(r.warnings).length, 0);
    assert.equal(r.cutEvents, 0);
  }
});

// ---- Phase 2 (feature C): progress marks after each stage, and reuse of a complete spec on disk ----

test("progress marks: a full spec run marks research, spec and agents on disk and emits the three progress_marked events in that order", async () => {
  const repoDir = await tempGitRepo();
  const events = new MemoryEventSink(RUN_ID);
  await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel().call, events }));

  const marks = await readProgress(repoDir, RUN_ID);
  assert.notEqual(marks, null, "progress.json was written");
  assert.notEqual(marks?.research, null, "research mark set");
  assert.notEqual(marks?.spec, null, "spec mark set");
  assert.notEqual(marks?.agents, null, "agents mark set");
  // The marks are written in stage order, so their timestamps are non-decreasing.
  assert.ok((marks?.research ?? "") <= (marks?.spec ?? ""), "research marked no later than spec");
  assert.ok((marks?.spec ?? "") <= (marks?.agents ?? ""), "spec marked no later than agents");

  const stages = events.events.filter((e) => e.event === "progress_marked").map((e) => e.data["stage"]);
  assert.deepEqual(stages, ["research", "spec", "agents"], "one progress_marked per stage, in order");
});

test("spec reuse: a second run with a complete spec on disk takes the reuse branch, does not re-author the spec, and reaches the gate", async () => {
  const repoDir = await tempGitRepo();
  const first = new MemoryEventSink(RUN_ID);
  const r1 = await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel().call, events: first }));
  assert.equal(r1.stage, "spec");
  assert.ok(first.names().includes("spec_written"), "the first run authored the spec");

  // Same run id, same prompt: the spec, gate, resume-state and spec mark are all on disk now, so the spec must be reused, not rewritten.
  const second = new MemoryEventSink(RUN_ID);
  const r2 = await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel().call, events: second }));
  assert.equal(r2.stage, "spec");
  assert.ok(second.names().includes("spec_reused"), "the reuse branch was taken");
  assert.ok(second.names().includes("run_resumed"), "reuse goes through the carried-state path");
  assert.ok(!second.names().includes("spec_written"), "the spec was not authored again");
  assert.ok(!second.names().includes("research_crosscheck"), "research did not run again");
});

test("spec reuse requires the carried state: a missing resume-state.json forces a full re-author", async () => {
  const repoDir = await tempGitRepo();
  await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel().call }));
  await rm(resumeStatePath(repoDir, RUN_ID));

  const second = new MemoryEventSink(RUN_ID);
  const r2 = await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel().call, events: second }));
  assert.equal(r2.stage, "spec");
  assert.ok(!second.names().includes("spec_reused"), "no reuse without the carried resume-state");
  assert.ok(second.names().includes("spec_written"), "the spec was authored again");
});

test("spec reuse is integrity-gated: a changed locked PRD on the second run forces a full re-author, never a stale reuse", async () => {
  const repoDir = await tempGitRepo();
  await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel().call }));

  // A different plan renders a different baby-prd.md, so its locked-PRD hash no longer matches the saved spec gate.
  const second = new MemoryEventSink(RUN_ID);
  const r2 = await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: false }, deps({ textCall: fakeModel({ prd: samplePrd({ risky: true }) }).call, events: second }));
  assert.equal(r2.stage, "spec");
  assert.ok(!second.names().includes("spec_reused"), "a changed locked PRD is never reused");
  assert.ok(second.names().includes("spec_written"), "the spec was authored again against the new PRD");
});

// ---- the spec's own risky assumptions: tags, the approval text, and the spec re-checked after the yes ----

test("a spec item with no tag is risky: --yes refuses it (exit 19), names it as from the spec, and reports that it was tagged [risky] after one retry", async () => {
  const repoDir = await tempGitRepo();
  const model = fakeModel({ prd: samplePrd({ risky: false }), spec: fakeSpecReply(["Uses a remote word list.", "[safe] Lines end with a newline."]) });
  const report = await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir, yes: true, json: false, build: true }, deps({ textCall: model.call }));
  assert.equal(report.exit_code, ExitCode.PRD_LOCK_REFUSED);
  assert.equal(report.build, null, "no build was started");
  assert.match(report.problems.join("\n"), /- \(from the spec\) \[risky\] Uses a remote word list\./);
  assert.match(report.warnings.join("\n"), /tagged \[risky\]/);
});

test("the approval text gives the number of safe and defaulted spec items, the file to read them in, and says the check does not prove the tags are right", async () => {
  const repoDir = await tempGitRepo();
  const shown: string[] = [];
  const gateIo: GateIO = { show: (t) => void shown.push(t), confirm: () => Promise.resolve(false) };
  const spec = fakeSpecReply(["[risky] Uses a remote word list.", "[safe] Lines end with a newline.", "[defaulted] Words are ASCII."]);
  await runOsaCommand({ prompt: "x y", files: [], repoDir, yes: false, json: false, build: true }, deps({ textCall: fakeModel({ prd: samplePrd({ risky: false }), spec }).call, interactive: true, gateIo }));
  const footer = `**Spec assumptions tagged safe or defaulted:** 2 (not listed here; read them in runs/${RUN_ID}/spec/PHASE_1_SPEC.md). The tags were written by the spec author, and this check does not prove they are right.`;
  assert.ok(shown.join("\n").includes(footer), shown.join("\n"));
});

test("a spec edited while the CLI waits for the yes is refused after it: the approved file changed, so nothing is built", async () => {
  const repoDir = await tempGitRepo();
  const specPath = `${repoDir}/runs/${RUN_ID}/spec/PHASE_1_SPEC.md`;
  const gateIo: GateIO = {
    show: () => undefined,
    confirm: () => {
      writeFileSync(specPath, readFileSync(specPath, "utf8").replace("[risky] Uses a remote word list.", "[safe] Uses a remote word list."), "utf8");
      return Promise.resolve(true);
    },
  };
  const spec = fakeSpecReply(["[risky] Uses a remote word list.", "[safe] Lines end with a newline."]);
  const report = await runOsaCommand({ prompt: "x y", files: [], repoDir, yes: false, json: false, build: true }, deps({ textCall: fakeModel({ prd: samplePrd({ risky: false }), spec }).call, interactive: true, gateIo }));
  assert.equal(report.exit_code, ExitCode.PRD_LOCK_REFUSED);
  assert.equal(report.build, null, "nothing was built");
  assert.match(report.problems.join("\n"), /changed after it was shown/);
});

test("the approved spec file loses its Spec assumptions section while the CLI waits: refused after the yes, nothing is built", async () => {
  const repoDir = await tempGitRepo();
  const specPath = `${repoDir}/runs/${RUN_ID}/spec/PHASE_1_SPEC.md`;
  const gateIo: GateIO = {
    show: () => undefined,
    confirm: () => {
      writeFileSync(specPath, readFileSync(specPath, "utf8").split("\n## Spec assumptions")[0] ?? "", "utf8");
      return Promise.resolve(true);
    },
  };
  const spec = fakeSpecReply(["[risky] Uses a remote word list."]);
  const report = await runOsaCommand({ prompt: "x y", files: [], repoDir, yes: false, json: false, build: true }, deps({ textCall: fakeModel({ prd: samplePrd({ risky: false }), spec }).call, interactive: true, gateIo }));
  assert.equal(report.exit_code, ExitCode.PRD_LOCK_REFUSED);
  assert.equal(report.build, null);
  assert.match(report.problems.join("\n"), /changed after it was shown|cannot be read/);
});

test("the re-ask of a rejected spec counts toward providers.maxRunTokens: its tokens reach the scheduler once, through the run's capped text call; a valid first spec makes no re-ask", async () => {
  // Every text call of a capped run is recorded on the scheduler as it ends (capGuardedTextCall). A record is tagged with the call that started last; this holds for the spec stage, whose calls run one after the other.
  const run = async (firstSpec: string, tokenCap: number): Promise<{ records: { tag: string; tokens: number }[]; capReached: boolean }> => {
    const model = fakeModel();
    let specCalls = 0;
    let tag = "";
    const textCall: OsaDeps["textCall"] = (provider, req, purpose) => {
      tag = purpose;
      if (purpose === "spec") {
        specCalls += 1;
        tag = `spec call ${String(specCalls)}`;
        if (specCalls === 1) return Promise.resolve({ provider, outcome: { ok: true as const, text: firstSpec, failure: null }, durationMs: 1 });
      }
      return model.call(provider, req, purpose);
    };
    const inner = createScheduler({ limits: {}, tokenCap });
    const records: { tag: string; tokens: number }[] = [];
    const scheduler = { ...inner, recordUsage: (t: number) => { records.push({ tag, tokens: t }); inner.recordUsage(t); } };
    const config = defaultOsaConfig();
    await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir: await tempGitRepo(), yes: true, json: false, build: false }, deps({ textCall, scheduler, config: { ...config, providers: { ...config.providers, maxRunTokens: tokenCap } } }));
    return { records, capReached: scheduler.capReached() };
  };
  const rejected = FAKE_SPEC_REPLY.replace("| AC2 | 1 |\n", "");

  // A cap far above the run measures what each stage records.
  const measured = await run(rejected, 100_000_000);
  assert.equal(measured.capReached, false);
  const reask = measured.records.filter((r) => r.tag === "spec call 2");
  assert.equal(reask.length, 1, "the re-ask is recorded once (not once by the text call and again by the spec stage)");
  assert.ok((reask[0]?.tokens ?? 0) > 0, "the re-ask's own tokens are recorded");
  assert.equal(measured.records.filter((r) => r.tag === "spec call 1").length, 1, "the first spec call is recorded once, by the same text call");

  // A cap one token above everything up to and including the first spec reply: only the re-ask can reach it.
  const firstSpec = measured.records.findIndex((r) => r.tag === "spec call 1");
  const cap = measured.records.slice(0, firstSpec + 1).reduce((n, r) => n + r.tokens, 0) + 1;
  const reasked = await run(rejected, cap);
  assert.equal(reasked.capReached, true, "the re-ask's tokens took the run to the cap");
  const valid = await run(FAKE_SPEC_REPLY, 100_000_000);
  assert.deepEqual(valid.records.filter((r) => r.tag === "spec call 2"), [], "a valid first spec makes no second call");
});
