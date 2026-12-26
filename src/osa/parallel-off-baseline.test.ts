// The byte-identical proof for SW5 step 10: with `build.parallel.enabled` false, four runs through the real pipeline (real run loop, fake provider
// processes, fake test command) produce the same events, prompts, ledger, approval text, TL;DR, summary, phase notes, commits and report as the recorded
// baseline in parallel-off-baseline.golden.json: a two-phase full run, a two-phase light run, a build stopped and carried on (resume), and a halted
// build (a phase that fails). The golden was recorded from the code before the parallel wiring.
//
// Compared: every key the golden section holds. A key that is not in a recorded section is not compared (and so the approval and TL;DR keys are
// compared once the section is re-recorded). A case whose section is absent is skipped, with the reason shown, until it is recorded.
// Re-record ONLY on the base commit, and only when a change to the sequential path is intended and reviewed: OSA_RECORD_GOLDEN=1.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ClaudeCodeAdapter } from "../adapters/claude-code.ts";
import { runDispatch } from "../dispatch/run-loop.ts";
import type { RunDispatchDeps } from "../dispatch/run-loop.ts";
import { readTurnLedger } from "../dispatch/turn-ledger.ts";
import { ExitCode, InternalError } from "../domain/errors.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import type { BabyPrd, ProcessAssessment } from "../domain/intake.ts";
import type { FileRef, HandoffRecord } from "../domain/relay.ts";
import { writeHandoffRecord } from "../domain/relay.ts";
import type { ProviderId, RawInvocationResult, RunConfig, TurnOutcome, TurnRequest } from "../domain/run.ts";
import type { Invocation, PreflightReport, ProviderAdapter } from "../ports/provider-adapter.ts";
import { MinIntervalLimiter } from "../research/net/http.ts";
import { NoopTrimmer } from "../trim/trimmer.ts";
import { runProcess } from "../util/exec.ts";
import { sha256File, sha256String } from "../util/hash.ts";
import { handoffPath } from "../util/paths.ts";
import { blobContentAt } from "../verify/git.ts";
import type { PreflightSummary } from "../verify/preflight.ts";
import { MemoryEventSink } from "./events.ts";
import { FAKE_LIGHT_SPEC_REPLY, FAKE_SPEC_REPLY, fakeModel, researchFetch, samplePrd, tempGitRepo } from "./fixtures.test.ts";
import type { GateIO } from "./lock.ts";
import { runOsaCommand } from "./pipeline.ts";
import type { OsaCommandOptions, OsaDeps, OsaRunReport } from "./pipeline.ts";

const ALL_PROVIDERS: readonly ProviderId[] = ["claude-code", "codex-cli", "antigravity-cli", "opencode-cli", "copilot-cli"];
const RUN_ID = "efefefef-efef-4fef-8fef-efefefefefef";
const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const GOLDEN = join(dirname(fileURLToPath(import.meta.url)), "parallel-off-baseline.golden.json");
const E2E_TEST_MS = 360_000;
const RECORDING = process.env["OSA_RECORD_GOLDEN"] === "1";
const SECTIONS: Record<string, Record<string, unknown>> = existsSync(GOLDEN) ? (JSON.parse(readFileSync(GOLDEN, "utf8")) as Record<string, Record<string, unknown>>) : {};

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, ...GIT_ENV } }).trim();
}

function configWith(tests: Record<string, unknown>): OsaConfig {
  return OsaConfig.parse({
    // Off, as it was when the golden was recorded: so this is also the proof that a run with the discussion off is byte for byte what it was before tasks were graded.
    spec: { discussion: { enabled: false } },
    providers: { pair: ["codex-cli", "claude-code"] },
    // The baseline was recorded before the adversarial reviewer existed; "standard" is the earlier reviewer prompt exactly (src/dispatch/review-style.test.ts),
    // so this test keeps proving that the sequential path is unchanged. The adversarial reviewer's own runs are in review-style-run.test.ts.
    agents: { application: false, reviewer: { style: "standard" } },
    memory: { global: { capture: false, reuse: { enabled: false } } },
    build: { parallel: { enabled: false } },
    // The baseline was recorded before the pre-mortem existed; it compares runs in which nothing about the pre-mortem applies. The pre-mortem's own
    // runs are in premortem-pipeline.test.ts.
    premortem: { mode: "off" },
    tests,
  });
}

function healthyPreflight(): Promise<PreflightSummary> {
  return Promise.resolve({
    node: { found: true, version: "24.15.0", inRange: true },
    git: { found: true, version: "2.54.0", inRange: true },
    providers: ALL_PROVIDERS.map((provider) => ({ provider, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated" as const, problems: [] })),
    ok: true,
    problems: [],
  });
}

class RecordingAdapter implements ProviderAdapter {
  readonly id: ProviderId;
  private readonly real: ProviderAdapter | null;
  private readonly log: TurnRequest[];
  constructor(id: ProviderId, real: ProviderAdapter | null, log: TurnRequest[]) {
    this.id = id;
    this.real = real;
    this.log = log;
  }
  preflight(): Promise<PreflightReport> {
    return Promise.resolve({ provider: this.id, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] });
  }
  resolveEffort(): string {
    return "low";
  }
  buildInvocation(req: TurnRequest): Invocation {
    this.log.push(req);
    return this.real !== null ? this.real.buildInvocation(req) : { command: "fake-cli", args: [], env: {}, cwd: req.repoDir, stdin: req.prompt };
  }
  interpretResult(raw: RawInvocationResult): TurnOutcome {
    if (raw.exitCode !== 0) return { ok: false, record: null, failure: new InternalError(raw.stderr || "fake-cli failed") };
    return { ok: true, record: null, failure: null };
  }
}

/** Fake provider turns that commit one file per turn and write hand-over records, as in phase3-e2e.test.ts. */
class FakeWorld {
  readonly log: TurnRequest[] = [];
  readonly aRefs = new Map<number, FileRef>();
  readonly bRefs = new Map<number, FileRef>();
  readonly lastWritten = new Map<number, FileRef>();
  repo = "";
  private ids = 0;

  readonly sessionIdFn = (format: "uuid" | "opencode"): string => {
    this.ids += 1;
    const d = String(this.ids).padStart(2, "0");
    return format === "uuid" ? `00000000-0000-4000-8000-0000000000${d}` : `ses_${"a".repeat(24)}${d}`;
  };

  private async commitFile(rel: string, content: string, message: string): Promise<void> {
    await mkdir(dirname(`${this.repo}/${rel}`), { recursive: true });
    await writeFile(`${this.repo}/${rel}`, content, "utf8");
    git(this.repo, "add", "--", rel);
    git(this.repo, "commit", "-q", "-m", message);
  }

  private async baseRefs(req: TurnRequest): Promise<FileRef[]> {
    const head = git(this.repo, "rev-parse", "HEAD");
    const refs: FileRef[] = [];
    for (const path of [req.babyPrdPath, req.contextPath, req.specRef.path]) {
      refs.push({ path, sha256: sha256String((await blobContentAt(this.repo, head, path)) ?? "") });
    }
    return refs;
  }

  private async record(req: TurnRequest, read: readonly FileRef[], written: readonly FileRef[]): Promise<void> {
    const rec: HandoffRecord = {
      schema_version: 1,
      run_id: req.runId,
      phase: req.phase,
      turn_index: req.turnIndex,
      role: req.archetype as "executor" | "reviewer",
      provider: req.provider,
      model_tier: "high-volume-low-effort",
      started_at: "2026-08-16T10:00:00Z",
      completed_at: "2026-08-16T10:05:00Z",
      repo: { branch: "placeholder", head_before: "0".repeat(40), head_after: "1".repeat(40), commits: ["1".repeat(40)] },
      spec_ref: { path: "PLACEHOLDER.md", sha256: "0".repeat(64) },
      artifacts_read: [...read],
      artifacts_written: [...written],
      status: "completed",
      work_done: "did work",
      next_steps: [],
      open_questions: [],
      halt: null,
    };
    await writeHandoffRecord(handoffPath(this.repo, req.runId, req.phase, req.turnIndex, req.archetype, req.provider), rec);
  }

  readonly runProcessFn: typeof runProcess = async () => {
    const req = this.log.at(-1) as TurnRequest;
    const ok: RawInvocationResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };
    const p = String(req.phase);
    const base = await this.baseRefs(req);
    if (req.archetype === "reviewer") {
      const contextText = await readFile(join(this.repo, req.contextPath), "utf8");
      const rows = [...contextText.matchAll(/AC(\d+)/g)].map((m) => m[1]).filter((n, i, all) => all.indexOf(n) === i)
        .map((n) => `| AC${String(n)} | ${String(req.phase + 1)} |`)
        .join("\n");
      await this.commitFile(req.expectedArtifactPath as string, `# next\n\n## Acceptance-criteria mapping\n\n| Criterion | Phase |\n|---|---|\n${rows}\n`, `turn ${String(req.turnIndex)}`);
      const next = { path: req.expectedArtifactPath as string, sha256: await sha256File(`${this.repo}/${req.expectedArtifactPath as string}`) };
      await this.record(req, [...base, this.lastWritten.get(req.phase) as FileRef], [next]);
      return ok;
    }
    if (req.provider === "codex-cli") {
      await this.commitFile(`a-p${p}.txt`, "a\n", `turn ${String(req.turnIndex)}`);
      const aRef = { path: `a-p${p}.txt`, sha256: await sha256File(`${this.repo}/a-p${p}.txt`) };
      this.aRefs.set(req.phase, aRef);
      await this.record(req, base, [aRef]);
      return ok;
    }
    await this.commitFile(`b-p${p}.txt`, `b ${String(req.turnIndex)}\n`, `turn ${String(req.turnIndex)}`);
    const bRef = { path: `b-p${p}.txt`, sha256: await sha256File(`${this.repo}/b-p${p}.txt`) };
    this.bRefs.set(req.phase, bRef);
    this.lastWritten.set(req.phase, bRef);
    const aRef = this.aRefs.get(req.phase) ?? { path: `a-p${p}.txt`, sha256: sha256String("") };
    await this.record(req, [...base, aRef], [bRef]);
    return ok;
  };

  readonly dispatchFn = (rc: RunConfig, d?: RunDispatchDeps) =>
    runDispatch(rc, {
      ...(d ?? {}),
      adapters: { "codex-cli": new RecordingAdapter("codex-cli", null, this.log), "claude-code": new RecordingAdapter("claude-code", new ClaudeCodeAdapter(), this.log) },
      preflightFn: healthyPreflight,
      sessionIdFn: this.sessionIdFn,
      monitorOverride: { stallMs: 1_500, pollMs: 100, ceilingMs: 20_000 },
    });
}

/** The approval text the gate shows, kept in order. */
function gate(shown: string[]): GateIO {
  return { show: (text) => void shown.push(text), confirm: () => Promise.resolve(true) };
}

async function fakeSuite(): Promise<{ argv: string[]; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "osa-baseline-"));
  const script = join(dir, "suite.cjs");
  const marker = join(dir, "runs.txt");
  const lines = ['const fs = require("node:fs");', "const marker = process.argv[2];", 'fs.appendFileSync(marker, "run\\n");', 'console.log("# pass 1");', ""];
  await writeFile(script, lines.join("\n"), "utf8");
  return { argv: [process.execPath, script, marker], dir };
}

const LIGHT: ProcessAssessment = { level: "light", smallSize: true, easyToReverse: true, riskyAreas: [], declaredPaths: ["a-p1.txt", "b-p1.txt", "a-p2.txt", "b-p2.txt"], reason: "two small files" };

function lightPrd(): BabyPrd {
  return { ...samplePrd({ risky: false }), assumptions: [], processAssessment: LIGHT } as unknown as BabyPrd;
}

const TIME_KEY = /(^ms|_ms|Ms|_at|At|duration|elapsed)$/;
/** Counts that follow the length of a temporary path, or how many pieces a timed indexer reached, so they differ between machines and between two runs. */
const MACHINE_COUNT_KEY = /^(total|handoffs|file_exploration|model_output|research_input|spec_prd|tool_output|chunks|added|changed|removed|unchanged|files)$/;
/**
 * A run of code-index hits as they are listed in a prompt or in the approval text ("- `path:1-9` (symbol) score 0.42" and its indented snippet).
 * Which hits come back, how many, and in what order depends on how far the timed indexer got, so the whole list is one label.
 */
const INDEX_HITS = /(?:^[+\- ]?- `[^`\n]*:\d+-\d+`.*score [\d.]+\n(?:[+\- ]? {4}.*(?:\n|$))*)+/gm;
/** A git diff's hunk header ("@@ -7,8 +7,14 @@"): its line counts follow the number of index hits in the diffed file. */
const HUNK_HEADER = /@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/g;
/** The summary line that repeats the token estimate. */
const TOKEN_LINE = /tokens \(estimated\): \d+ total(?: over \d+ session\(s\) \(this session \d+\))? -- [^`]*/g;
/** The summary's cost section repeats the token estimate in plain words. */
const COST_LINE = /About \d+ tokens were used in total \(an estimate\)[^\\]*?\./g;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SHA = /\b[0-9a-f]{40}\b|\b[0-9a-f]{12}\b/g;
const ISO = /\d{4}-\d{2}-\d{2}T[\d:.]+Z/g;
/** The code index's ranked hits: their order and scores vary with timing, and their text is the repository's own. Only their presence is compared. */
const INDEX_BLOCK = /<<<UNTRUSTED-DATA code search results[\s\S]*?(?:<<<END-UNTRUSTED-DATA[^>\\"]*>>>|(?=(?<!\\)"))/g;
/** The abbreviated blob ids of a git diff ("index 8e2ad1e..56b57eb"), which the resumed scenario's prompts carry and which vary between runs. */
const GIT_INDEX = /index ([0-9a-f]{7,40})\.\.([0-9a-f]{7,40})/g;

/**
 * Replaces every run-specific value (temporary folders, ids, commit ids, times, durations) by a label in order of first appearance. `blobIds`
 * also labels the abbreviated blob ids of git diffs; it is set only where they vary, since the recorded sections hold them as they are.
 */
function canon(value: unknown, roots: readonly string[], blobIds = false): unknown {
  let text = JSON.stringify(value, (key, v: unknown) => (TIME_KEY.test(key) && typeof v !== "object" ? "<time>" : MACHINE_COUNT_KEY.test(key) && typeof v === "number" ? "<n>" : typeof v === "string" ? v.replace(INDEX_HITS, "<index hits>\n").replace(HUNK_HEADER, "@@ <hunk> @@") : v));
  for (const root of roots) {
    text = text.split(JSON.stringify(root).slice(1, -1)).join("<dir>").split(root).join("<dir>");
  }
  // The node binary differs between machines, and Windows separates path parts with a backslash (two characters in JSON text).
  text = text.split(JSON.stringify(process.execPath).slice(1, -1)).join("<node>").split(process.execPath).join("<node>");
  text = text.replace(/<dir>(?:(?:\\\\|\/)[\w.-]+)+/g, (m) => m.replace(/\\\\/g, "/")).replace(TOKEN_LINE, "tokens (estimated): <n> total -- <split>").replace(COST_LINE, "About <n> tokens were used in total (an estimate).");
  const ordinals = new Map<string, string>();
  const label = (prefix: string, match: string): string => {
    const key = `${prefix}:${match.toLowerCase()}`;
    if (!ordinals.has(key)) ordinals.set(key, `<${prefix}${String(ordinals.size + 1)}>`);
    return ordinals.get(key) as string;
  };
  if (blobIds) text = text.replace(GIT_INDEX, (_m, from: string, to: string) => `index ${label("sha", from)}..${label("sha", to)}`);
  text = text.replace(INDEX_BLOCK, "<<<UNTRUSTED-DATA code index block>>>").replace(UUID, (m) => label("uuid", m)).replace(SHA, (m) => label("sha", m)).replace(ISO, "<ts>").replace(/ score \d\.\d+/g, " score <n>").replace(/\(\d+(\.\d+)? s\)/g, "(<s> s)").replace(/\d+ ms\b/g, "<ms> ms");
  return JSON.parse(text) as unknown;
}

/**
 * Events of the same name that follow each other (the research items, which run at once) are ordered by their data, since their order depends on
 * which request answers first. Every other event keeps its place in the stream.
 */
function settleConcurrentRuns(events: readonly { readonly event: string; readonly data: unknown }[]): { readonly event: string; readonly data: unknown }[] {
  const grouped: { readonly event: string; readonly data: unknown }[] = [];
  let i = 0;
  while (i < events.length) {
    let j = i + 1;
    while (j < events.length && events[j]?.event === events[i]?.event) j++;
    grouped.push(...events.slice(i, j).sort((a, b) => JSON.stringify(a.data).localeCompare(JSON.stringify(b.data))));
    i = j;
  }
  return grouped;
}

interface Capture {
  readonly events: unknown;
  readonly prompts: unknown;
  readonly ledger: unknown;
  readonly report: unknown;
  readonly tldr: unknown;
  readonly approval: unknown;
  readonly summary: unknown;
  readonly phaseNotes: unknown;
  readonly git: unknown;
}

/**
 * The scenarios: `full` and `light` build two phases; `resumed` stops a build at its first phase and carries it on; `failed` builds with a phase that
 * fails, so the run is halted.
 */
type Scenario = "full" | "light" | "resumed" | "failed";

async function captureRun(scenario: Scenario): Promise<Capture> {
  const repo = await tempGitRepo();
  const suite = await fakeSuite();
  const world = new FakeWorld();
  world.repo = repo;
  const events = new MemoryEventSink(RUN_ID);
  const shown: string[] = [];
  const model = fakeModel({ prd: scenario === "light" ? lightPrd() : samplePrd({ risky: false }), spec: scenario === "light" ? FAKE_LIGHT_SPEC_REPLY : FAKE_SPEC_REPLY });
  const common = {
    events,
    interactive: true,
    runId: RUN_ID,
    config: configWith({ command: suite.argv }),
    textCall: model.call,
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
    gateIo: gate(shown),
  };
  const working = { runDispatchFn: world.dispatchFn as never, runProcessFn: world.runProcessFn };
  const failing = { runDispatchFn: (() => Promise.resolve({ ok: false, exitCode: 1, turns: [], halt: null, problems: ["stopped for the golden"], warnings: [] })) as never, runProcessFn: world.runProcessFn };
  const base: OsaCommandOptions = { prompt: "make a word counter", files: [], repoDir: repo, yes: false, json: false, ...(scenario === "light" ? { level: "light" as const } : {}) };
  let report: OsaRunReport;
  if (scenario === "resumed") {
    await runOsaCommand(base, { ...common, drive: failing } as OsaDeps);
    report = await runOsaCommand({ ...base, fromDraft: true, fromSpec: true, resumeBuild: true }, { ...common, drive: working } as OsaDeps);
  } else {
    report = await runOsaCommand(base, { ...common, drive: scenario === "failed" ? failing : working } as OsaDeps);
  }
  const roots = [repo, suite.dir];
  const entries = (await readTurnLedger(repo, RUN_ID))?.entries ?? [];
  const notesDir = join(repo, "runs", RUN_ID, "step14");
  const notes: Record<string, string> = {};
  for (const name of (await readdir(notesDir).catch(() => [] as string[])).sort()) notes[name] = await readFile(join(notesDir, name), "utf8");
  const summary = report.summary_path === null ? null : await readFile(join(repo, report.summary_path), "utf8");
  const log = git(repo, "log", "--reverse", "--format=%s", "--name-status");
  return {
    events: canon(settleConcurrentRuns(events.events.map((e) => ({ event: e.event, data: e.data }))), roots),
    prompts: canon(world.log.map((r) => ({ archetype: r.archetype, phase: r.phase, turnIndex: r.turnIndex, provider: r.provider, prompt: r.prompt })), roots, scenario === "resumed"),
    ledger: canon(entries, roots),
    report: canon(report, roots),
    tldr: canon(report.tldr ?? null, roots),
    approval: canon(shown, roots),
    summary: canon(summary, roots),
    phaseNotes: canon(notes, roots),
    git: canon(log, roots),
  };
}

/** The path of the first value that differs between two captures, or null when they are equal. */
function firstDifference(a: unknown, b: unknown, path = "$"): string | null {
  if (typeof a === "string" && typeof b === "string" && a !== b) {
    let at = 0;
    while (a[at] === b[at]) at++;
    return `${path}: at ${String(at)}: ${JSON.stringify(a.slice(Math.max(0, at - 120), at + 120))} vs ${JSON.stringify(b.slice(Math.max(0, at - 120), at + 120))}`;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return JSON.stringify(a) === JSON.stringify(b) ? null : `${path}: ${JSON.stringify(a)?.slice(0, 200)} vs ${JSON.stringify(b)?.slice(0, 200)}`;
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  for (const k of keys) {
    const found = firstDifference((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
    if (found !== null) return found;
  }
  return null;
}

/** The capture's keys the recorded section holds: the keys a re-recording adds (approval, TL;DR) are compared once they are recorded. */
function recordedPart(capture: Capture, section: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(section)) out[key] = (capture as unknown as Record<string, unknown>)[key];
  return out;
}

const CASES: readonly { readonly label: string; readonly key: string; readonly scenario: Scenario }[] = [
  { label: "parallel parts off: a two-phase full run", key: "full", scenario: "full" },
  { label: "parallel parts off: a two-phase light run", key: "light", scenario: "light" },
  { label: "parallel parts off: a build stopped and carried on (resume)", key: "resumed", scenario: "resumed" },
  { label: "parallel parts off: a halted build (a phase that fails)", key: "failed", scenario: "failed" },
];

for (const { label, key, scenario } of CASES) {
  const absent = !RECORDING && SECTIONS[key] === undefined;
  test(
    `${label} matches the recorded baseline (events, prompts, ledger, approval, TL;DR, summary, phase notes, commits, report)`,
    { timeout: E2E_TEST_MS },
    async (t) => {
      const first = await captureRun(scenario);
      const second = await captureRun(scenario);
      assert.equal(firstDifference(first, second), null, "the capture is deterministic between two runs");
      if (RECORDING) {
        const existing = existsSync(GOLDEN) ? (JSON.parse(await readFile(GOLDEN, "utf8")) as Record<string, unknown>) : {};
        await writeFile(GOLDEN, `${JSON.stringify({ ...existing, [key]: first }, null, 2)}\n`, "utf8");
        return;
      }
      if (absent) {
        t.skip(`the golden section "${key}" is not recorded yet: record it on the base commit with OSA_RECORD_GOLDEN=1`);
        return;
      }
      const section = SECTIONS[key] as Record<string, unknown>;
      const actual = recordedPart(first, section);
      assert.equal(firstDifference(actual, section), null, "the capture matches the recorded baseline");
      assert.deepEqual(actual, section);
    },
  );
}
