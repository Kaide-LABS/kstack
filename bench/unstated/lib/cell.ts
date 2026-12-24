// One run of the product up to the finished spec, for one arm; and the plan the arms of a block share. Nothing is built.
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { OsaConfig } from "../../../src/domain/osa-config.ts";
import { makeTextCall } from "../../../src/dispatch/text-call.ts";
import { MemoryEventSink } from "../../../src/osa/events.ts";
import { parseBabyPrd } from "../../../src/osa/baby-prd.ts";
import { runOsaCommand } from "../../../src/osa/pipeline.ts";
import type { OsaDeps } from "../../../src/osa/pipeline.ts";
import { readAssumptionsSection } from "../../../src/osa/spec-risky.ts";
import { findClaudeTranscript } from "../../../src/osa/tokens.ts";
import { judgedDocument, questionsIn } from "./blind.ts";
import { addUsage, callsUsd, DEBATE_KINDS, NO_USAGE, outsideFailure, readCalls, resultOf, REVIEW_KINDS, usageOf } from "./calls.ts";
import type { CallRecord } from "./calls.ts";
import { UNSTATED_DIR } from "./data.ts";
import type { FakeSettings } from "./fake.ts";
import { selfcheckingWriter } from "./selfcheck.ts";
import type { Arm, CellKey, CellRow, RequestDef } from "./types.ts";
import { freshWorkspace } from "./workspace.ts";

export interface Engine {
  readonly mode: "fake" | "real";
  readonly model: string;
  /** Real mode: the absolute path of the claude program. */
  readonly claude: string | null;
  readonly fake: Omit<FakeSettings, "request" | "repeat" | "arm">;
}

/** Thrown when a run could not be judged on its merits: a usage limit, a lost sign-in, no network. The run is thrown away and made again. */
export class OutsideTrouble extends Error {
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

/** The settings of one arm. Everything that is not named here is the product's default, the review agents after the draft included. */
export function armConfig(arm: Arm, model: string): OsaConfig {
  const debaters = arm === "talk2" ? 2 : arm === "talk3" ? 3 : null;
  return OsaConfig.parse({
    providers: { pair: ["claude-code", "claude-code"], seatModels: [model, model], independence: "off" },
    // Off in every arm: web research varies from run to run and is not what is compared.
    research: { enabled: false },
    // The same model on every seat, said outright, because the product would otherwise pick a different one for the second opinion.
    agents: { lateralArchitectureProvider: "claude-code", lateralArchitectureModel: model, implicationProvider: "claude-code", implicationModel: model },
    memory: { global: { capture: false, reuse: { enabled: false } } },
    // One provider with one slot makes debaters wait for each other, which two providers would not. The time limits are widened so that waiting does not cut the
    // discussion short, and the token budget so that three debaters on an existing codebase can finish: arguing gets its best case, and pays for it in the cost.
    ...(debaters === null ? {} : { spec: { discussion: { enabled: true, debaters, allowSingleProvider: true, maxTokens: 900_000, maxStageMs: 7_200_000, callTimeoutMs: 900_000 } } }),
  });
}

/** Puts this test's stand-in for `claude` first on the PATH and points it at `callsDir`. Returns a function that puts everything back. */
export function installShim(engine: Engine, callsDir: string, runId: string, fake: FakeSettings): () => void {
  mkdirSync(callsDir, { recursive: true });
  const bin = join(dirname(callsDir), "bin");
  mkdirSync(bin, { recursive: true });
  const quote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(join(UNSTATED_DIR, "lib", "shim.ts"))} "$@"\n`);
  chmodSync(join(bin, "claude"), 0o755);
  const saved = new Map<string, string | undefined>();
  const set = (k: string, v: string | undefined): void => {
    saved.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  };
  set("PATH", `${bin}:${process.env["PATH"] ?? ""}`);
  set("UNSTATED_BIN", bin);
  set("UNSTATED_CALLS", callsDir);
  set("UNSTATED_RUN_ID", runId);
  set("UNSTATED_MODEL", engine.model);
  set("UNSTATED_CLAUDE", engine.claude ?? "");
  set("UNSTATED_ALLOW_REAL", engine.mode === "real" ? "yes" : undefined);
  set("UNSTATED_FAKE", JSON.stringify(fake));
  return () => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

/** Stops with OutsideTrouble when a call failed for a reason that is not the arm's doing. */
export function assertNoOutsideTrouble(calls: readonly CallRecord[]): void {
  for (const c of calls) {
    if (c.exitCode === 97) throw new Error(`a call was refused before it started: ${c.stderr.trim()}`);
    const why = outsideFailure(c);
    if (why !== null) throw new OutsideTrouble(why, `${why}: ${(c.stderr.trim() || String(resultOf(c.stdout)?.result ?? c.stdout)).slice(0, 300)}`);
  }
}

const SILENT = { write: () => undefined };
const baseDeps = (runId: string, config: OsaConfig): OsaDeps => ({
  events: new MemoryEventSink(runId),
  io: { show: () => undefined, choose: () => Promise.resolve("cancel" as const), edit: () => Promise.resolve() },
  interactive: false,
  runId,
  config,
  planOut: SILENT,
});

/** Runs the product's own first step on the request and keeps the plan, which every arm of the block then starts from. */
export async function makePlan(o: { readonly engine: Engine; readonly request: RequestDef; readonly repeat: number; readonly tree: string | null; readonly runId: string; readonly outDir: string }): Promise<void> {
  rmSync(o.outDir, { recursive: true, force: true });
  const calls = join(o.outDir, "calls");
  const dir = await freshWorkspace(o.request, o.tree, null);
  const restore = installShim(o.engine, calls, o.runId, { ...o.engine.fake, request: o.request.id, repeat: o.repeat, arm: "plan" });
  try {
    const report = await runOsaCommand({ prompt: o.request.text, files: [], repoDir: dir, yes: true, json: false, build: false, stopAfterPlan: true, level: "full" }, baseDeps(o.runId, armConfig("one", o.engine.model)));
    assertNoOutsideTrouble(readCalls(calls));
    if (!report.ok) throw new Error(`no plan was made for ${o.request.id}: ${report.problems.join("; ")}`);
    for (const sub of ["runs", ".osa/runs"]) {
      const from = join(dir, sub, o.runId);
      if (existsSync(from)) cpSync(from, join(o.outDir, "files", sub, o.runId), { recursive: true });
    }
    writeFileSync(join(o.outDir, "plan.json"), JSON.stringify({ runId: o.runId, usd: callsUsd(readCalls(calls)) }, null, 2));
  } finally {
    restore();
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Files an agent opened that it should not know about: this repository, the results folder, or the saved sessions of other runs. Read from the session
 * transcripts Claude Code keeps. A run with any is thrown away, because the hidden checklist may have been seen.
 */
export function forbiddenReads(calls: readonly CallRecord[], forbidden: readonly string[], transcript: (session: string) => string | null = (s) => findClaudeTranscript(s)): string[] {
  const seen = new Set<string>();
  for (const c of calls) {
    const session = resultOf(c.stdout)?.session_id;
    const file = typeof session === "string" ? transcript(session) : null;
    if (file === null) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.includes('"tool_use"')) continue;
      let entry: { message?: { content?: unknown } };
      try {
        entry = JSON.parse(line) as typeof entry;
      } catch {
        continue;
      }
      for (const block of Array.isArray(entry.message?.content) ? (entry.message.content as { type?: string; input?: unknown }[]) : []) {
        if (block.type !== "tool_use") continue;
        const input = JSON.stringify(block.input ?? {});
        if (forbidden.some((f) => input.includes(f))) seen.add(input.slice(0, 200));
      }
    }
  }
  return [...seen];
}

/** Wall time saved if the calls of each discussion step had run side by side. */
function overlapSaving(calls: readonly CallRecord[]): number {
  return DEBATE_KINDS.reduce((n, kind) => {
    const ms = calls.filter((c) => c.kind === kind).map((c) => c.ms);
    return ms.length < 2 ? n : n + ms.reduce((a, b) => a + b, 0) - Math.max(...ms);
  }, 0);
}

export interface CellInput {
  readonly engine: Engine;
  readonly request: RequestDef;
  readonly key: CellKey;
  readonly tree: string | null;
  readonly planDir: string;
  readonly outDir: string;
  /** What the draft of `selfcheck` may cost, in list price. */
  readonly targetUsd: number;
  readonly attempts: number;
  readonly forbidden: readonly string[];
}

/** Runs one arm in a fresh folder and keeps everything it produced under `outDir`. A run that ends without a spec is a result (status "failed"), not an exception. */
export async function runCell(o: CellInput): Promise<CellRow> {
  rmSync(o.outDir, { recursive: true, force: true });
  const callsDir = join(o.outDir, "calls");
  const { runId } = JSON.parse(readFileSync(join(o.planDir, "plan.json"), "utf8")) as { runId: string };
  const dir = await freshWorkspace(o.request, o.tree, join(o.planDir, "files"));
  const restore = installShim(o.engine, callsDir, runId, { ...o.engine.fake, request: o.request.id, repeat: o.key.repeat, arm: o.key.arm });
  const deps = baseDeps(runId, armConfig(o.key.arm, o.engine.model));
  const events = deps.events as MemoryEventSink;
  const started = Date.now();
  let error: string | null = null;
  try {
    const selfcheck = o.key.arm === "selfcheck" ? { textCall: selfcheckingWriter(makeTextCall({ events }), { spentUsd: () => callsUsd(readCalls(callsDir)), targetUsd: o.targetUsd }) } : {};
    try {
      const report = await runOsaCommand({ prompt: o.request.text, files: [], repoDir: dir, yes: true, json: false, build: false, fromDraft: true, stopAfterSpec: true, acceptRisky: true, level: "full" }, { ...deps, ...selfcheck });
      if (!report.ok) error = report.problems.join("; ") || `stopped at ${report.stage}`;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const wallMs = Date.now() - started;
    const calls = readCalls(callsDir);
    assertNoOutsideTrouble(calls);
    if (calls.length === 0) throw new Error(`no model call was made for ${o.request.id} (${o.key.arm}): ${error ?? "no reason given"}`);
    const leaks = forbiddenReads(calls, o.forbidden);
    if (leaks.length > 0) throw new OutsideTrouble("leak", `an agent looked at files of the test itself: ${leaks.slice(0, 3).join(" | ")}`);

    for (const sub of ["runs", ".osa/runs"]) if (existsSync(join(dir, sub, runId))) cpSync(join(dir, sub, runId), join(o.outDir, "product", sub), { recursive: true });
    writeFileSync(join(o.outDir, "events.json"), JSON.stringify(events.events, null, 1));

    const specFile = join(dir, "runs", runId, "spec", "PHASE_1_SPEC.md");
    const contextFile = join(dir, "runs", runId, "spec", "context.md");
    const prdFile = join(dir, "runs", runId, "baby-prd.md");
    if (error === null && !existsSync(specFile)) error = "the run ended without a spec";
    const plan = parseBabyPrd(readFileSync(prdFile, "utf8"));
    const spec = error === null ? readFileSync(specFile, "utf8") : "";
    const context = error === null ? readFileSync(contextFile, "utf8") : "";
    if (error === null) writeFileSync(join(o.outDir, "judged.json"), JSON.stringify(judgedDocument(plan, context, spec), null, 1));
    const listed = readAssumptionsSection(spec);
    const tags = { risky: 0, safe: 0, defaulted: 0, untagged: 0 };
    for (const a of listed.kind === "ok" ? listed.items : []) tags[(/^\[(risky|safe|defaulted)\]/.exec(a)?.[1] ?? "untagged") as keyof typeof tags] += 1;
    const has = (name: string): Record<string, unknown> | undefined => events.events.find((e) => e.event === name) as Record<string, unknown> | undefined;
    const draft = calls.filter((c) => !REVIEW_KINDS.has(c.kind));
    const discussed = o.key.arm === "talk2" || o.key.arm === "talk3";
    const row: CellRow = {
      ...o.key,
      source: o.engine.mode,
      status: error === null ? "ok" : "failed",
      error: error === null ? null : error.slice(0, 600),
      fellBack: discussed && has("spec_discussion_fallback") !== undefined,
      droppedDebaters: events.events.filter((e) => e.event === "spec_discussion_debater_dropped").length,
      stoppedEarly: has("spec_discussion_budget_stop") === undefined ? null : "the discussion stopped before all its steps",
      calls: calls.length,
      usage: calls.reduce((u, c) => addUsage(u, usageOf(c.stdout) ?? NO_USAGE), NO_USAGE),
      usd: callsUsd(calls),
      draftUsd: callsUsd(draft),
      wallMs,
      overlapMs: wallMs - overlapSaving(calls),
      words: `${context} ${spec}`.split(/\s+/).filter((w) => w !== "").length,
      assumptions: tags,
      questionsInPlan: plan.recommendedQuestions.length,
      questionsInSpec: questionsIn(spec),
      attempts: o.attempts,
    };
    writeFileSync(join(o.outDir, "row.json"), JSON.stringify(row, null, 2));
    return row;
  } finally {
    restore();
    rmSync(dir, { recursive: true, force: true });
  }
}
