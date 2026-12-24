// Turns what the claude wrapper wrote down into sessions with tokens and cost.
import { copyFile, mkdir, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { NO_TOKENS } from "./types.ts";
import type { Arm, Session, Tokens } from "./types.ts";

/**
 * List prices of claude-sonnet-5-5 in USD per million tokens (Anthropic's price list as of 2026-12-10; a cache write is 1.25 x input for five minutes).
 * Used for the estimates, and for a session that was stopped before it could report its own cost.
 */
export const LIST_PRICE: Tokens = { input: 2, output: 10, cache_write: 2.5, cache_read: 0.1 };

export const listCost = (t: Tokens): number => (t.input * LIST_PRICE.input + t.output * LIST_PRICE.output + t.cache_write * LIST_PRICE.cache_write + t.cache_read * LIST_PRICE.cache_read) / 1e6;
export const addTokens = (a: Tokens, b: Tokens): Tokens => ({ input: a.input + b.input, output: a.output + b.output, cache_write: a.cache_write + b.cache_write, cache_read: a.cache_read + b.cache_read });
export const totalTokens = (t: Tokens): number => t.input + t.output + t.cache_write + t.cache_read;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The result object of `claude -p`: with json one object (or a list of messages), with stream-json the last line. */
export function resultObject(stdout: string): Json | null {
  for (const text of [stdout.trim(), ...stdout.trim().split("\n").reverse()]) {
    try {
      const v: unknown = JSON.parse(text);
      const found = Array.isArray(v) ? v.findLast((x) => isObject(x) && x["type"] === "result") : v;
      if (isObject(found) && (found["type"] === "result" || "total_cost_usd" in found)) return found;
    } catch {
      /* not this one */
    }
  }
  return null;
}

/** Tokens as the CLI reports them. `modelUsage` is preferred because it covers the session's own helper agents too. */
export function reportedTokens(result: Json): Tokens | null {
  const models = result["modelUsage"];
  if (isObject(models) && Object.keys(models).length > 0) {
    return Object.values(models).filter(isObject).reduce<Tokens>((t, m) => addTokens(t, { input: num(m["inputTokens"]), output: num(m["outputTokens"]), cache_write: num(m["cacheCreationInputTokens"]), cache_read: num(m["cacheReadInputTokens"]) }), NO_TOKENS);
  }
  const u = result["usage"];
  return isObject(u) ? { input: num(u["input_tokens"]), output: num(u["output_tokens"]), cache_write: num(u["cache_creation_input_tokens"]), cache_read: num(u["cache_read_input_tokens"]) } : null;
}

/** Tokens added up from a session file. One answer is written as several lines with the same message id and usage, so each id counts once. */
export function transcriptTokens(jsonl: string, since = 0): Tokens | null {
  const byId = new Map<string, Tokens>();
  for (const line of jsonl.split("\n")) {
    try {
      const v: unknown = JSON.parse(line);
      const m = isObject(v) ? v["message"] : null;
      if (!isObject(v) || !isObject(m) || !isObject(m["usage"]) || typeof m["id"] !== "string") continue;
      if (typeof v["timestamp"] === "string" && Date.parse(v["timestamp"]) < since) continue;
      const u = m["usage"];
      byId.set(m["id"], { input: num(u["input_tokens"]), output: num(u["output_tokens"]), cache_write: num(u["cache_creation_input_tokens"]), cache_read: num(u["cache_read_input_tokens"]) });
    } catch {
      /* a half-written last line */
    }
  }
  return byId.size === 0 ? null : [...byId.values()].reduce(addTokens, NO_TOKENS);
}

/** The subscription's own limit, or a sign-in that no longer works: nobody's fault but the account's, so the test pauses instead of failing the arm. */
const ACCOUNT_STOP = /(?:usage|session|weekly|5-hour|opus|sonnet) limit (?:reached|hit)|(?:hit|reached) your (?:\w+[ -]){0,3}limit|out of (?:extra )?usage|credit balance is too low|invalid api key|please run \/login|oauth token (?:has )?expired|authentication_error/i;
export function accountStop(result: Json | null, stdout: string): boolean {
  if (result === null) return stdout.length < 2000 && ACCOUNT_STOP.test(stdout);
  return result["is_error"] === true && ACCOUNT_STOP.test(String(result["result"] ?? ""));
}

const KSTACK_ROLES: readonly (readonly [string, RegExp])[] = [
  ["probe", /^Reply with exactly the single word OK/],
  ["review", /role: exactly "executor" or "reviewer"\. For this turn it is "reviewer"/],
  ["build", /role: exactly "executor" or "reviewer"\. For this turn it is "executor"/],
  ["intake", /You are the intake stage/],
  ["research", /You are (?:a research agent|the independent reviewer of a research report)/],
  ["spec", /You are the (?:spec author|final writer|planner who)/],
  ["spec critics", /You are the (?:request-fidelity|lateral-architecture|implication) reviewer|You are the RED TEAM/],
  ["pre-mortem", /You are the pre-mortem agent/],
  ["final check", /You are the application tester/],
];

/** What a session was for. The wording of KStack's prompts decides; one that matches nothing is "other" and still counts in full. */
export function roleOf(arm: Arm, index: number, prompt: string): string {
  if (arm === "plain") return index === 0 ? "plain" : "nested";
  if (arm === "plain-review") return index === 0 ? "plain" : prompt.startsWith(REVIEW_OPENING) ? "review" : "nested";
  return KSTACK_ROLES.find(([, re]) => re.test(prompt))?.[0] ?? "other";
}
/** First words of the second session of arm A2 (see arms.ts). */
export const REVIEW_OPENING = "Another developer has just worked on the request below";

const read = (p: string): Promise<string | null> => readFile(p, "utf8").catch(() => null);

export async function findTranscript(session: string, claudeDir: string): Promise<string | null> {
  const projects = join(claudeDir, "projects");
  for (const p of await readdir(projects).catch(() => [] as string[])) {
    const path = join(projects, p, `${session}.jsonl`);
    if ((await read(path)) !== null) return path;
  }
  return null;
}

/** Every session recorded in `logDir`, oldest first. Session files found are copied to `keepDir`. */
export async function readSessions(arm: Arm, logDir: string, keepDir: string | null, claudeDir = process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude")): Promise<Session[]> {
  const names = (await readdir(logDir).catch(() => [] as string[])).filter((n) => n.endsWith(".start.json"));
  const starts = (await Promise.all(names.map(async (n) => JSON.parse(await readFile(join(logDir, n), "utf8")) as { id: string; session: string | null; asked_model: string | null; started_at: string }))).sort((a, b) => a.started_at.localeCompare(b.started_at));
  if (keepDir !== null) await mkdir(keepDir, { recursive: true });
  return Promise.all(
    starts.map(async (s, index): Promise<Session> => {
      const [endText, stdout, prompt] = await Promise.all([read(join(logDir, `${s.id}.end.json`)), read(join(logDir, `${s.id}.stdout.txt`)), read(join(logDir, `${s.id}.prompt.txt`))]);
      const end = endText === null ? null : (JSON.parse(endText) as { code: number | null; wall_ms: number });
      const result = resultObject(stdout ?? "");
      const transcript = s.session === null ? null : await findTranscript(s.session, claudeDir);
      if (transcript !== null && keepDir !== null) await copyFile(transcript, join(keepDir, `${s.session ?? s.id}.jsonl`));
      let tokens = result === null ? null : reportedTokens(result);
      let source: Session["token_source"] = "cli";
      if (tokens === null && transcript !== null) {
        tokens = transcriptTokens((await read(transcript)) ?? "", Date.parse(s.started_at));
        source = "transcript";
      }
      const cost = result?.["total_cost_usd"];
      return {
        id: s.id,
        role: roleOf(arm, index, prompt ?? ""),
        started_at: s.started_at,
        wall_ms: end?.wall_ms ?? null,
        exit_code: end?.code ?? null,
        asked_model: s.asked_model,
        tokens: tokens ?? NO_TOKENS,
        token_source: tokens === null ? "none" : source,
        cost_usd: typeof cost === "number" ? cost : tokens === null ? 0 : listCost(tokens),
        cost_source: typeof cost === "number" ? "cli" : tokens === null ? "none" : "list",
        limit_hit: accountStop(result, stdout ?? ""),
        failed: result?.["is_error"] === true,
      };
    }),
  );
}
