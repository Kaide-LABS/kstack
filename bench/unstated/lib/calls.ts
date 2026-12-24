// What one model call was for, what it used, and what that costs at list price. Pure, except readCalls.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyFailure } from "../../../src/dispatch/failure-kind.ts";
import type { Usage } from "./types.ts";

export const CALL_KINDS = ["plan", "brainstorm", "attack", "defend", "spec", "self-list", "self-draft", "self-critique", "self-revise", "alternatives", "decision", "implications", "judge", "other"] as const;
export type CallKind = (typeof CALL_KINDS)[number];

/** Marker lines this folder's own prompts carry; the product's prompts are recognised by their first line or step heading. */
export const SELF_MARK: Readonly<Record<"list" | "draft" | "critique" | "revise", string>> = {
  list: "=== YOUR STEP NOW: LIST WHAT IS UNSTATED ===",
  draft: "=== YOUR STEP NOW: WRITE THE SPEC ===",
  critique: "=== YOUR STEP NOW: CRITICISE YOUR OWN SPEC ===",
  revise: "=== YOUR STEP NOW: REVISE YOUR SPEC ===",
};
export const JUDGE_MARK = "You check whether a software specification says certain things.";

export function classifyPrompt(prompt: string): CallKind {
  const at = (s: string): boolean => prompt.includes(s);
  if (prompt.startsWith(JUDGE_MARK)) return "judge";
  if (at(SELF_MARK.list)) return "self-list";
  if (at(SELF_MARK.draft)) return "self-draft";
  if (at(SELF_MARK.critique)) return "self-critique";
  if (at(SELF_MARK.revise)) return "self-revise";
  if (at("=== YOUR STEP: BRAINSTORM")) return "brainstorm";
  if (at("=== YOUR STEP: ATTACK")) return "attack";
  if (at("=== YOUR STEP: DEFEND")) return "defend";
  if (prompt.startsWith("You are the intake stage of OSA")) return "plan";
  if (prompt.startsWith("You are the spec author for OSA")) return "spec";
  if (prompt.startsWith("You are the planner who wrote the context")) return "decision";
  if (at("You are the lateral-architecture reviewer for OSA")) return "alternatives";
  if (at("You are the implication reviewer for OSA")) return "implications";
  return "other";
}

/** The calls every arm makes after the spec is drafted (today's default review agents). */
export const REVIEW_KINDS: ReadonlySet<CallKind> = new Set<CallKind>(["alternatives", "decision", "implications"]);
export const DEBATE_KINDS: readonly CallKind[] = ["brainstorm", "attack", "defend"];

export const NO_USAGE: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
export const addUsage = (a: Usage, b: Usage): Usage => ({ input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite });
export const totalTokens = (u: Usage): number => u.input + u.output + u.cacheRead + u.cacheWrite;

/**
 * List price of claude-sonnet-5-5 in USD per million tokens, as published in December 2026. Cache writes are priced at the one-hour rate (2x input),
 * the dearer of the two, so the figure errs high. A subscription is not billed this way; the price is only a common unit for unlike tokens.
 */
export const PRICE = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 4 } as const;
export const usdOf = (u: Usage): number => (u.input * PRICE.input + u.output * PRICE.output + u.cacheRead * PRICE.cacheRead + u.cacheWrite * PRICE.cacheWrite) / 1_000_000;

/** What the shim writes for every call. */
export interface CallRecord {
  readonly seq: string;
  readonly kind: CallKind;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly startedAt: number;
  readonly ms: number;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly prompt: string;
  readonly stdout: string;
  readonly stderr: string;
}

interface ResultJson {
  readonly result?: unknown;
  readonly is_error?: unknown;
  readonly session_id?: unknown;
  readonly usage?: Record<string, unknown>;
}

export function resultOf(stdout: string): ResultJson | null {
  try {
    const v = JSON.parse(stdout) as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as ResultJson) : null;
  } catch {
    return null;
  }
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Token counts as `claude -p --output-format json` reports them. Null when the reply reports none, so that a missing count is never read as free. */
export function usageOf(stdout: string): Usage | null {
  const u = resultOf(stdout)?.usage;
  if (u === undefined) return null;
  return { input: num(u["input_tokens"]), output: num(u["output_tokens"]), cacheRead: num(u["cache_read_input_tokens"]), cacheWrite: num(u["cache_creation_input_tokens"]) };
}

/** A call that failed for a reason that says nothing about the arm: a usage limit, a lost sign-in, no network, no program. Null for anything else. */
export function outsideFailure(c: CallRecord): "limit" | "sign-in" | "network" | "missing" | null {
  if (c.exitCode === 0 && resultOf(c.stdout)?.is_error !== true) return null;
  if (c.signal !== null) return null; // stopped by the product's own time limit: that is a failure of the run, not of the outside world
  const { kind } = classifyFailure({ exitCode: c.exitCode === 0 ? 1 : c.exitCode, signal: null, stdout: c.stdout, stderr: c.stderr, durationMs: c.ms, timedOut: false });
  return kind === "rate_limit" ? "limit" : kind === "auth" ? "sign-in" : kind === "network" ? "network" : kind === "cli_missing" ? "missing" : null;
}

export function readCalls(dir: string): CallRecord[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => /^\d+-.*\.json$/.test(n)).sort().map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")) as CallRecord);
}

export const callsUsd = (calls: readonly CallRecord[]): number => calls.reduce((n, c) => n + usdOf(usageOf(c.stdout) ?? NO_USAGE), 0);
