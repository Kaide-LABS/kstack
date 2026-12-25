// Redaction at the writing points: what a model, a command or the user said must not reach a log, a record or the terminal with a secret in it,
// and the structured files must stay valid and keep their ids, paths and hashes. The redactor itself is tested in src/util/redact.test.ts. The chat
// log, the live file, the suite output, the text-call event and the remote suite are tested beside their own modules.
// Fake secrets: src/util/redact-fixtures.test.ts (built by concatenation).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileEventSink, eventsPath } from "./events.ts";
import { renderRunSummary, writeRunSummary } from "./summary.ts";
import type { RunSummaryInput } from "./summary.ts";
import { readResumeState, writeResumeState, resumeStatePath } from "./resume-state.ts";
import type { ResumeState } from "./resume-state.ts";
import { makeTerminalGateIO, makeTerminalLockIO, makeTerminalNudgeIO } from "./terminal.ts";
import { samplePrd, tempGitRepo } from "./fixtures.test.ts";
import { writePremortemReport } from "../premortem/premortem.ts";
import type { PremortemVerdict } from "../premortem/premortem.ts";
import { writeApplicationReport } from "../agents/application.ts";
import type { ApplicationVerdict } from "../agents/application.ts";
import { HandoffRecord, parseHandoffRecord, readHandoffRecord, redactHandoffText, writeHandoffRecord } from "../domain/relay.ts";
import { appendDriverLog } from "../dispatch/driver-loop.ts";
import { runForeground } from "../cli/harnessify/control.ts";
import { redactSecrets as remoteRedact } from "./remote-suite.ts";
import { FAKE_SECRETS, SECRET_CORE } from "../util/redact-fixtures.test.ts";

const GH = FAKE_SECRETS["github"] as string;
const GH_CORE = SECRET_CORE["github"] as string;
const PW = FAKE_SECRETS["passwordEquals"] as string;
const PW_CORE = SECRET_CORE["passwordEquals"] as string;
const RUN_ID = "84ef52b0-6fd5-4f60-8d52-5a7f0b3c1e22";
const SHA = "4b8f0c2d9e7a1b3c5d6e7f8091a2b3c4d5e6f708";
const SHA256 = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

async function tempDir(t: { after(fn: () => Promise<void>): void }): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "log-redaction-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function assertClean(text: string, label: string): void {
  for (const [kind, core] of Object.entries(SECRET_CORE)) {
    if (kind === "github" || kind === "passwordEquals") assert.equal(text.includes(core), false, `${label}: the ${kind} secret was written`);
  }
}

test("events.jsonl: a secret in an event's data is redacted, every line is valid JSON, and ids, paths, commit ids and numbers are kept", async (t) => {
  const dir = await tempDir(t);
  const sink = new FileEventSink(dir, RUN_ID);
  await sink.emit("text_call", { failure: `provider said ${GH}`, evidence: `${PW} then more`, headBefore: SHA, path: `.osa/runs/${RUN_ID}/events.jsonl`, n: 3, nested: { list: [`x ${GH}`, 1] } });
  await sink.emit("run_started", { message: "clean" });
  assert.equal(sink.lastError, null);
  const lines = (await readFile(eventsPath(dir, RUN_ID), "utf8")).split("\n").filter((l) => l !== "");
  assert.equal(lines.length, 2);
  const first = JSON.parse(lines[0] as string) as { run_id: string; event: string; data: Record<string, unknown> };
  assert.equal(first.run_id, RUN_ID);
  assert.equal(first.event, "text_call");
  assert.equal(first.data["headBefore"], SHA);
  assert.equal(first.data["path"], `.osa/runs/${RUN_ID}/events.jsonl`);
  assert.equal(first.data["n"], 3);
  assert.match(String(first.data["failure"]), /^provider said \[redacted:/);
  assertClean(lines.join("\n"), "events");
  assert.deepEqual((JSON.parse(lines[1] as string) as { data: unknown }).data, { message: "clean" });
});

test("the run summary (committed under runs/) is written with secrets redacted and ordinary text unchanged", async () => {
  const repoDir = await tempGitRepo();
  const input: RunSummaryInput = {
    prd: samplePrd(),
    outcome: "stopped",
    stoppedBecause: `The provider failed with ${GH}`,
    stages: [{ phase: 1, ok: false, summary: `## What was built\nConfig had ${PW} in it. Commit ${SHA} on branch fix/redact-logs.\n` }],
    lockedRiskyAssumptions: [],
    specDecisions: [],
    research: null,
    warnings: [`warning with ${GH}`],
    technicalDetail: [`stderr: ${PW}`],
  };
  const rel = await writeRunSummary(repoDir, RUN_ID, input);
  const text = await readFile(`${repoDir}/${rel}`, "utf8");
  assertClean(text, "summary");
  assert.ok(text.includes(SHA), "the commit id is kept");
  assert.ok(text.includes("fix/redact-logs"), "the branch name is kept");
  assert.ok(text.includes("[redacted:"));
  const clean = renderRunSummary({ ...input, stoppedBecause: "plain", stages: [], warnings: [], technicalDetail: [] });
  const repoDir2 = await tempGitRepo();
  const rel2 = await writeRunSummary(repoDir2, RUN_ID, { ...input, stoppedBecause: "plain", stages: [], warnings: [], technicalDetail: [] });
  assert.equal(await readFile(`${repoDir2}/${rel2}`, "utf8"), clean, "a summary with no secret is byte-identical to the rendered text");
});

test("resume-state.json: model text is redacted, the paths and ids a carry-on depends on are not, and the file still parses", async () => {
  const repoDir = await tempGitRepo();
  const state: ResumeState = {
    schema_version: 1,
    run_id: RUN_ID,
    spec: { specPath: `runs/${RUN_ID}/spec/PHASE_1_SPEC.md`, contextPath: `runs/${RUN_ID}/spec/context.md`, totalPhases: 2, specAssumptions: [`assume ${PW}`] },
    research: { skipped: false, items: 1, docSources: 1, papers: 0, repos: 0, crossChecked: true, degradedCheck: false, flaggedClaims: [`claim ${GH}`], failedItems: [{ slug: "docs-item-with-a-long-name-0123456789", problem: `failed: ${PW}` }] },
    architecture: { chosen: "planned", why: `because ${GH}`, provider: "codex-cli" },
    implications: null,
    tldr: ["Plan", `TL;DR mentions ${PW}`],
    created_at: "2026-01-01T00:00:00Z",
  };
  await writeResumeState(repoDir, state);
  const raw = await readFile(resumeStatePath(repoDir, RUN_ID), "utf8");
  assertClean(raw, "resume-state");
  const back = await readResumeState(repoDir, RUN_ID);
  assert.ok(back !== null, "the file still validates");
  assert.equal(back.spec.specPath, state.spec.specPath);
  assert.equal(back.spec.contextPath, state.spec.contextPath);
  assert.equal(back.research.failedItems[0]?.slug, "docs-item-with-a-long-name-0123456789");
  assert.equal(back.tldr[0], "Plan");
  assert.match(back.tldr[1] as string, /^TL;DR mentions \[redacted:/);
});

test("the pre-mortem report and the application report (JSON and Markdown) are written with secrets redacted, and the JSON parses", async () => {
  const repoDir = await tempGitRepo();
  const verdict: PremortemVerdict = {
    phase: 1,
    open: [],
    newlyConfirmed: [],
    closed: [],
    refuted: [`claim refuted with ${GH}`],
    unverified: [`could not check ${PW}`],
    downgraded: [],
    couldNotRun: null,
    suite: null,
    unconfirmed: [],
  };
  const dir = await writePremortemReport(repoDir, RUN_ID, verdict);
  const json = await readFile(`${repoDir}/${dir}/phase-1.json`, "utf8");
  const md = await readFile(`${repoDir}/${dir}/phase-1.md`, "utf8");
  assertClean(json + md, "premortem");
  const parsed = JSON.parse(json) as PremortemVerdict;
  assert.equal(parsed.phase, 1);
  assert.equal(parsed.refuted.length, 1);

  const app: ApplicationVerdict = {
    passed: false,
    results: [{ id: "AC1", text: "It prints the count", status: "unmet", reason: null, summary: `Ran it; saw ${GH}`, evidence: [{ command: `curl -H "Authorization: Bearer ${"abcdEFGH1234ijklMNOP5678qrstUVWX"}" x`, exit_code: 1, output_excerpt: `${PW}\nfailed at ${SHA}` }] }],
    unmet: [],
    downgraded: [],
    couldNotRun: null,
    notes: `notes ${PW}`,
  };
  const appDir = await writeApplicationReport(repoDir, RUN_ID, app);
  const evidence = await readFile(`${repoDir}/${appDir}/evidence.json`, "utf8");
  const report = await readFile(`${repoDir}/${appDir}/report.md`, "utf8");
  assertClean(evidence + report, "application");
  assert.equal((evidence + report).includes("abcdEFGH1234ijklMNOP5678qrstUVWX"), false);
  const back = JSON.parse(evidence) as ApplicationVerdict;
  assert.equal(back.results[0]?.id, "AC1");
  assert.equal(back.results[0]?.evidence[0]?.exit_code, 1);
  assert.ok(evidence.includes(SHA), "the commit id in the output is kept");
});

function handoff(over: Record<string, unknown> = {}): HandoffRecord {
  return parseHandoffRecord({
    schema_version: 1,
    run_id: RUN_ID,
    phase: 1,
    turn_index: 0,
    role: "executor",
    provider: "claude-code",
    model_tier: "high-volume-low-effort",
    started_at: "2026-08-16T10:00:00Z",
    completed_at: "2026-08-16T10:05:00Z",
    repo: { branch: "fix/redact-logs", head_before: SHA, head_after: "0123456789abcdef0123456789abcdef01234567", commits: ["0123456789abcdef0123456789abcdef01234567"] },
    spec_ref: { path: "PHASE_1_SPEC.md", sha256: SHA256 },
    artifacts_read: [],
    artifacts_written: [{ path: "src/domain/relay.ts", sha256: SHA256 }],
    status: "completed",
    work_done: `Done. The config had ${PW}.`,
    next_steps: [`Rotate ${GH}`],
    open_questions: ["Is it fine?"],
    halt: null,
    ...over,
  });
}

test("a turn's hand-over record keeps its text redacted, and its ids, paths, commit ids and file hashes unchanged, and it still reads back", async (t) => {
  const dir = await tempDir(t);
  const rec = handoff();
  const safe = redactHandoffText(rec);
  assert.match(safe.work_done, /^Done\. The config had \[redacted:/);
  assert.match(safe.next_steps[0] as string, /^Rotate \[redacted:/);
  assert.deepEqual(safe.open_questions, rec.open_questions);
  assert.deepEqual(safe.repo, rec.repo);
  assert.deepEqual(safe.spec_ref, rec.spec_ref);
  assert.deepEqual(safe.artifacts_written, rec.artifacts_written);
  assert.equal(safe.run_id, rec.run_id);
  assert.equal(rec.work_done.includes(PW_CORE), true, "the original record is not modified");
  const path = join(dir, "r.json");
  await writeHandoffRecord(path, safe);
  assertClean(await readFile(path, "utf8"), "handoff");
  assert.deepEqual(await readHandoffRecord(path), safe);
});

test("a halt message is redacted too, and a redacted field never grows past its schema limit", () => {
  const halted = handoff({ status: "halted", halt: { code: "BLOCKED_BY_SECRET", message: `stopped: ${PW}` } });
  const safe = redactHandoffText(halted);
  assert.match(safe.halt?.message ?? "", /^stopped: \[redacted:/);
  assert.equal(safe.halt?.code, "BLOCKED_BY_SECRET");
  // many short secrets: each marker is longer than the text it replaces
  const many = Array.from({ length: 200 }, () => "password=abcdef").join(" ");
  const long = handoff({ work_done: many.slice(0, 3800), next_steps: [many.slice(0, 480)] });
  const out = redactHandoffText(long);
  assert.ok(out.work_done.length <= 4000);
  assert.ok((out.next_steps[0] as string).length <= 500);
  assert.doesNotThrow(() => parseHandoffRecord(JSON.parse(JSON.stringify(out))));
});

test("the driver's dispatch log redacts the reason text and keeps the ids", async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, "log", "drive.jsonl");
  await appendDriverLog(path, {
    schema_version: 1,
    written_at: "2026-01-01T00:00:00.000Z",
    driver_run_id: RUN_ID,
    phase: 1,
    state_id: "D1_RUN_ERRORED",
    decision_kind: "halt",
    reason: `The run failed: ${GH}`,
    dispatched_run_id: RUN_ID,
    dispatched_run_exit_code: 1,
    next_phase: null,
    exit_code: 1,
  } as unknown as Parameters<typeof appendDriverLog>[1]);
  const text = await readFile(path, "utf8");
  assertClean(text, "driver log");
  const entry = JSON.parse(text) as Record<string, unknown>;
  assert.equal(entry["driver_run_id"], RUN_ID);
  assert.equal(entry["dispatched_run_exit_code"], 1);
  assert.match(String(entry["reason"]), /^The run failed: \[redacted:/);
});

test("cli-result.json (the foreground wrapper's final state) redacts the report and the error, and keeps the shape", async (t) => {
  const runsDir = await tempDir(t);
  const err = { write: (_c: string): void => undefined };
  const base = { runsDir, pid: 1, host: "h", pollIntervalMs: 10, err, now: () => new Date("2026-01-01T00:00:00Z") };
  await runForeground({ ...base, runId: "fg-ok", run: () => Promise.resolve({ ok: true, note: `saw ${GH}`, head: SHA }) });
  const ok = await readFile(join(runsDir, "fg-ok", "cli-result.json"), "utf8");
  assertClean(ok, "cli-result");
  const okBody = JSON.parse(ok) as { report: { head: string; note: string }; error: unknown; cancelled: boolean };
  assert.equal(okBody.report.head, SHA);
  assert.equal(okBody.cancelled, false);
  await assert.rejects(runForeground({ ...base, runId: "fg-err", run: () => Promise.reject(new Error(`boom ${PW}`)) }));
  const bad = await readFile(join(runsDir, "fg-err", "cli-result.json"), "utf8");
  assertClean(bad, "cli-result error");
  assert.match((JSON.parse(bad) as { error: string }).error, /^boom \[redacted:/);
});

test("remote-suite redactSecrets keeps its own scrubs and also applies the shared redactor", () => {
  assert.equal(remoteRedact("push https://user:ghp_aaaaaaaaaaaaaaaaaaaaaa@github.com/x failed"), "push https://[redacted]@github.com/x failed");
  const out = remoteRedact(`log: ${PW} and ${FAKE_SECRETS["awsAccessKeyId"] as string} at ${SHA}`);
  assert.equal(out.includes(PW_CORE), false);
  assert.equal(out.includes(SECRET_CORE["awsAccessKeyId"] as string), false);
  assert.ok(out.includes(SHA));
});

test("terminal output (the lock gate, the approval gate, the nudge) is redacted before it is printed", (t) => {
  const written: string[] = [];
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array): boolean => {
    written.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  t.after(() => {
    process.stdout.write = original;
  });
  makeTerminalLockIO(process.cwd()).show(`PRD says ${PW}\nrun ${RUN_ID} at ${SHA}`);
  makeTerminalGateIO().show(`TL;DR ${GH}`);
  makeTerminalNudgeIO().show(`Question about ${GH}`);
  for (const io of [makeTerminalLockIO(process.cwd()), makeTerminalGateIO(), makeTerminalNudgeIO()]) io.show("CRLF\r\nand\ttab stay\nrun ./evil\r\u001b[2K\u009b1Anpm \u202etest");
  process.stdout.write = original;
  const all = written.join("");
  assertClean(all, "terminal");
  assert.ok(all.includes(RUN_ID) && all.includes(SHA), "run id and commit id are printed as they are");
  assert.equal(written.filter((w) => w.includes("[redacted:")).length, 3);
  // Text of a project must not write over what stands there.
  assert.equal(written.filter((w) => w.includes("CRLF\r\nand\ttab stay\nrun ./evil⟨U+000D⟩⟨U+001B⟩[2K⟨U+009B⟩1Anpm ⟨U+202E⟩test\n")).length, 3);
});
