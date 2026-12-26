// Shared fakes for the spec discussion tests: debater replies, a fake provider that answers by step, a writer reply, and a harness that wires the
// orchestrator to a real scheduler and a real token accountant. Named *.test.ts like fixtures.test.ts: only data builders, no test of its own.

import { OsaConfig } from "../domain/osa-config.ts";
import { RunCancelledError, StageError } from "../domain/errors.ts";
import { createScheduler } from "../dispatch/scheduler.ts";
import type { Scheduler } from "../dispatch/scheduler.ts";
import type { PhaseShape } from "../dispatch/phase-shape.ts";
import type { DocsReport } from "../research/docs.ts";
import type { TextCall, TextCallResult, TextRequest } from "../ports/text-provider.ts";
import type { ProviderId } from "../domain/run.ts";
import { MemoryEventSink } from "./events.ts";
import { FAKE_SPEC_REPLY, tempGitRepo } from "./fixtures.test.ts";
import { DEBATE_PURPOSES } from "./spec-discussion.ts";
import type { SpecDiscussionInput } from "./spec-discussion.ts";
import { TokenAccountant, accountedTextCall } from "./tokens.ts";

export const RUN_ID = "33333333-3333-4333-8333-333333333333";
export const PARALLEL_SHAPE: PhaseShape = { builderTurns: 2, parts: 2, requireFiles: true };
export const SEQUENTIAL_SHAPE: PhaseShape = { builderTurns: 2, parts: 2, requireFiles: false };
export const DOCS: DocsReport = { sources: [{ title: "Node docs", url: "https://example.org/docs-node-js", itemSlug: "docs-node-js" }], covered: ["Node.js"], uncovered: [] };

/** What a debater adds to each proposal when it is asked for a bolder design (the ambition push). */
export const PUSH_FIELDS = {
  default: "one module per part",
  banned: "a shared types file; an event bus; a config object",
  axis: "representation",
  move: "one plain function, 1 shared name instead of 3",
  floor: "1 shared name cannot go lower while there are two parts",
  firstCheck: "count the names both parts mention",
};
/** A usual brainstorm reply, with the push's fields when the prompt asks for them, as a debater that follows its prompt gives. */
function asAsked(reply: string, prompt: string): string {
  if (!prompt.includes('"firstCheck"')) return reply;
  const r = JSON.parse(reply) as { proposals: Record<string, unknown>[] };
  return JSON.stringify({ ...r, proposals: r.proposals.map((p) => ({ ...p, ...PUSH_FIELDS })) });
}

export interface PlanOptions {
  /** Proof of every proposal. Default: a runnable command. */
  readonly proof?: string;
  /** The parts mention `formatTotal` in both parts but the contract does not list it. */
  readonly unlisted?: boolean;
  /** P1 says the parts are not independent. */
  readonly notIndependent?: boolean;
  readonly filesA?: string[];
  readonly filesB?: string[];
  /** Extra assumptions. */
  readonly assumptions?: { text: string; tag: "risky" | "safe" | "defaulted"; riskClass?: string }[];
  /** Words added to P2's approach, so two plans differ in text. */
  readonly flavour?: string;
}

/** One debater's brainstorm reply (JSON text). */
export function brainstormJson(o: PlanOptions = {}): string {
  const proof = o.proof ?? "`node --test test/count.test.js`";
  const shared = o.unlisted === true ? " and `formatTotal`" : "";
  const common = (point: string, approach: string) => ({ point, approach, why: "AC1 needs the count printed", invariant: "AC1 and AC2 stay as written", proof, risk: "the two parts disagree on a name" });
  return JSON.stringify({
    proposals: [
      {
        ...common("P1", `Part A builds the counter; Part B builds the report. ${o.flavour ?? ""}`.trim()),
        parts: { A: "Implements `countWords` in `src/count.js`" + shared, B: "Prints the report using `countWords`" + shared },
        ...(o.notIndependent === true ? { notIndependent: { reason: "Part B cannot run without Part A's module" } } : { files: { A: o.filesA ?? ["src/count.js"], B: o.filesB ?? ["src/report.js"] } }),
      },
      { ...common("P2", `One shared function. ${o.flavour ?? ""}`.trim()), contract: [{ name: "countWords", shape: "(text: string) => number", owner: "A", usedBy: "B" }] },
      { ...common("P3", "Each part owns its tests"), tests: { A: "`test/count.test.js` covers `countWords`" + shared, B: "`test/report.test.js` covers the error line and `countWords`" + shared } },
    ],
    assumptions: o.assumptions ?? [{ text: "An empty file counts as zero words.", tag: "defaulted" }],
  });
}

export function attackJson(attacks: { point?: string; severity?: string; scenario?: string; test?: string }[] | null = null): string {
  return JSON.stringify({ attacks: (attacks ?? [{}]).map((a) => ({ point: a.point ?? "P2", severity: a.severity ?? "blocker", scenario: a.scenario ?? "A file with only blank lines is passed to the counter", test: a.test ?? "`node --test test/count.test.js`" })) });
}

/** A defence that accepts every attack on the debater (each answer gets the revised proposal of the attacked point, taken from the debater's own brainstorm). */
export function acceptAll(prompt: string, plan: PlanOptions = {}): string {
  const ids = [...prompt.matchAll(/^(A\d+-\d+) \[(P\d), /gm)].map((m) => ({ id: m[1] as string, point: m[2] as string }));
  const brainstorm = JSON.parse(brainstormJson(plan)) as { proposals: { point: string }[] };
  const given = new Set<string>();
  return JSON.stringify({
    answers: ids.map((a) => {
      const first = !given.has(a.point);
      given.add(a.point);
      return { attack: a.id, answer: "accept", ...(first ? { revised: brainstorm.proposals.find((p) => p.point === a.point) } : {}) };
    }),
  });
}

export function rebutAll(prompt: string, evidence: string): string {
  const ids = [...prompt.matchAll(/^(A\d+-\d+) \[/gm)].map((m) => m[1] as string);
  return JSON.stringify({ answers: ids.map((id) => ({ attack: id, answer: "rebut", evidence })) });
}

/** The writer's reply for the default plans on a shape that declares files: the usual four sections plus a Contract section. */
export const WRITER_REPLY = FAKE_SPEC_REPLY.replace("## Part A (first agent)\nImplement countWords and the CLI entry point.", "## Part A (first agent)\nFiles: src/count.js\nImplement `countWords` and the CLI entry point.")
  .replace("## Part B (second agent)\nAdd edge-case tests", "## Part B (second agent)\nFiles: src/report.js\nAdd edge-case tests")
  .replace("## Acceptance-criteria mapping\n- AC1", "## Contract between parts\n- `countWords` | (text: string) => number | owner Part A | used by Part B\n\n## Acceptance-criteria mapping\n- AC1");

/** The writer's reply for a sequential shape (no Files lines): FAKE_SPEC_REPLY itself. */
export const WRITER_REPLY_SEQUENTIAL = FAKE_SPEC_REPLY;

export interface CallLogEntry {
  readonly provider: ProviderId;
  readonly purpose: string;
  readonly debater: number | null;
  readonly prompt: string;
  readonly req: TextRequest;
}

export interface ModelOptions {
  readonly plans?: Record<number, PlanOptions>;
  /** Replaces a debater's brainstorm reply: text, an Error (a failed call) or "hang" (never answers). */
  readonly brainstorm?: (debater: number, attempt: number) => string | Error | "hang" | undefined;
  readonly attack?: (from: number, attempt: number) => string | Error | "hang" | undefined;
  readonly defend?: (debater: number, prompt: string, attempt: number) => string | Error | "hang" | undefined;
  readonly writer?: (prompt: string, attempt: number) => string | Error | undefined;
  /** Called first for every call; may throw (a kill or a cancel). */
  readonly before?: (entry: CallLogEntry) => void | Promise<void>;
  /** Pads every debater reply with this many characters of blank space inside the JSON (to make a step cost tokens). */
  readonly pad?: number;
  readonly delayMs?: number;
}

/** A fake provider that answers by step. Records every call. */
export function discussionModel(opts: ModelOptions = {}): { call: TextCall; log: CallLogEntry[]; active: { now: number; max: number } } {
  const log: CallLogEntry[] = [];
  const active = { now: 0, max: 0 };
  const attempts = new Map<string, number>();
  const bump = (key: string): number => {
    const n = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, n);
    return n;
  };
  const call: TextCall = async (provider, req, purpose): Promise<TextCallResult> => {
    const who = /you are D(\d)/.exec(req.prompt);
    const debater = who === null ? null : Number(who[1]) - 1;
    const entry: CallLogEntry = { provider, purpose, debater, prompt: req.prompt, req };
    log.push(entry);
    await opts.before?.(entry);
    active.now += 1;
    active.max = Math.max(active.max, active.now);
    try {
      if ((opts.delayMs ?? 0) > 0) await new Promise((r) => setTimeout(r, opts.delayMs));
      const ok = (text: string): TextCallResult => ({ provider, outcome: { ok: true, text, failure: null }, durationMs: 1 });
      const failed = (err: Error): TextCallResult => ({ provider, outcome: { ok: false, text: null, failure: err as never }, durationMs: 1 });
      const pick = (r: string | Error | "hang" | undefined, fallback: string): Promise<TextCallResult> | TextCallResult => {
        if (r === "hang") return new Promise<TextCallResult>(() => undefined);
        if (r instanceof Error) return failed(r);
        const text = r ?? fallback;
        return ok(opts.pad === undefined ? text : `${text}\n${" ".repeat(opts.pad)}`);
      };
      const d = debater ?? 0;
      if (purpose === DEBATE_PURPOSES.brainstorm) return await pick(opts.brainstorm?.(d, bump(`b${String(d)}`)), asAsked(brainstormJson(opts.plans?.[d]), req.prompt));
      if (purpose === DEBATE_PURPOSES.attack) return await pick(opts.attack?.(d, bump(`a${String(d)}`)), attackJson());
      if (purpose === DEBATE_PURPOSES.defend) return await pick(opts.defend?.(d, req.prompt, bump(`d${String(d)}`)), acceptAll(req.prompt, opts.plans?.[d]));
      if (purpose === "spec") {
        const r = opts.writer?.(req.prompt, bump("w"));
        if (r instanceof Error) return failed(r);
        return ok(r ?? (req.prompt.includes("Files: <comma-separated") || req.prompt.includes("Do exactly ONE of these") ? WRITER_REPLY : WRITER_REPLY_SEQUENTIAL));
      }
      return ok("{}");
    } finally {
      active.now -= 1;
    }
  };
  return { call, log, active };
}

/** An OsaConfig with the discussion on. */
export function discussionConfig(discussion: Record<string, unknown> = {}, more: Record<string, unknown> = {}): OsaConfig {
  return OsaConfig.parse({ providers: { pair: ["claude-code", "codex-cli"] }, spec: { discussion: { enabled: true, ...discussion } }, ...more });
}

export interface Harness {
  readonly repoDir: string;
  readonly events: MemoryEventSink;
  readonly acct: TokenAccountant;
  readonly scheduler: Scheduler;
  readonly model: ReturnType<typeof discussionModel>;
  readonly input: SpecDiscussionInput;
  /** Total tokens the scheduler was told about. */
  readonly recorded: { total: number };
}

/** The orchestrator's input with a real scheduler, a real token accountant and the fake provider. Pass `textCall` to replace the fake (for example a cap-guarded one). */
export async function harness(o: { readonly config?: OsaConfig; readonly model?: ReturnType<typeof discussionModel>; readonly modelOptions?: ModelOptions; readonly shape?: PhaseShape; readonly tokenCap?: number; readonly repoDir?: string; readonly limits?: Partial<Record<ProviderId, number>>; readonly guard?: (raw: TextCall, acct: TokenAccountant, scheduler: Scheduler) => TextCall; readonly now?: () => number; readonly hardGraceMs?: number } = {}): Promise<Harness> {
  const repoDir = o.repoDir ?? (await tempGitRepo());
  const model = o.model ?? discussionModel(o.modelOptions);
  const acct = new TokenAccountant();
  const limits = o.limits ?? {};
  const inner = createScheduler({ limits, ...(o.tokenCap !== undefined ? { tokenCap: o.tokenCap } : {}) });
  const recorded = { total: 0 };
  const scheduler: Scheduler = { ...inner, recordUsage: (n) => { recorded.total += n; inner.recordUsage(n); } };
  const textCall = o.guard !== undefined ? o.guard(model.call, acct, scheduler) : accountedTextCall(model.call, acct);
  const events = new MemoryEventSink(RUN_ID);
  const input: SpecDiscussionInput = {
    repoDir,
    runId: RUN_ID,
    prdMarkdown: "# Baby PRD\nthe locked text",
    acceptanceCriteria: ["the counter prints the word count", "a missing file exits non-zero"],
    reportMarkdown: "# Research report\nfindings",
    docs: DOCS,
    flaggedClaims: [],
    shape: o.shape ?? PARALLEL_SHAPE,
    config: o.config ?? discussionConfig(),
    textCall,
    events,
    scheduler,
    usageTotal: () => acct.breakdown(null).total,
    limits,
    ...(o.now !== undefined ? { now: o.now } : {}),
    ...(o.hardGraceMs !== undefined ? { hardGraceMs: o.hardGraceMs } : {}),
  };
  return { repoDir, events, acct, scheduler, model, input, recorded };
}

export { RunCancelledError, StageError };
