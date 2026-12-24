// One run: a fresh folder, one arm, a time limit, then the grading and the counting.
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { collectRun } from "../../lib/measure.ts";
import { cliResultError } from "../../lib/runner.ts";
import type { CheckResult } from "../../lib/types.ts";
import { PLAIN_ARGS, isKstack, kstackArgs, kstackEnding, kstackProgram, reviewPrompt } from "./arms.ts";
import { grade, regressionsOf, shareOf } from "./grade.ts";
import { runLimited } from "./process.ts";
import { addTokens, readSessions } from "./sessions.ts";
import { canaryOf } from "./tasks.ts";
import { NO_TOKENS } from "./types.ts";
import type { Arm, Outcome, Row, Session, Size, Task } from "./types.ts";
import { changesSinceStart, newRun, readText } from "./workspace.ts";
import type { RunPlace, Shared } from "./workspace.ts";

/** The time one run may take, the same for every arm; both sessions of A2 share it. */
export const LIMIT_MIN: Readonly<Record<Size, number>> = { small: 60, medium: 90, large: 150 };

/** The account cannot go on (a usage limit, or a sign-in that ended). The run says nothing about the arm: it is thrown away and done again later. */
export class AccountStopped extends Error {}

export interface RunOptions {
  readonly task: Task;
  readonly arm: Arm;
  readonly repeat: number;
  readonly shared: Shared;
  readonly limitMs: number;
  /** Where the raw outputs of this run are kept. */
  readonly keep: string;
  readonly checkNames: readonly string[];
  readonly keepFolder?: boolean;
  /** Pretend runs only: the plan for the pretend claude, and the pretend KStack program (null = run the real one). */
  readonly pretend?: { readonly env: Readonly<Record<string, string>>; readonly program: string | null; readonly gradeCache: Map<string, readonly CheckResult[]> };
  /** Tells the caller which processes to stop if the test itself is stopped. */
  readonly onStart?: (token: string) => void;
}

interface Ended {
  readonly outcome: Outcome;
  readonly note: string | null;
  readonly wallMs: number;
  readonly exitCode: number | null;
}

async function work(o: RunOptions, place: RunPlace): Promise<Ended> {
  const started = Date.now();
  const run = (command: string, args: readonly string[], input: string, name: string): ReturnType<typeof runLimited> =>
    runLimited({ command, args, cwd: place.repo, env: place.env, input, stdout: join(place.log, `${name}.out`), stderr: join(place.log, `${name}.err`), limitMs: o.limitMs - (Date.now() - started), token: place.token });
  const end = (outcome: Outcome, note: string | null, exitCode: number | null): Ended => ({ outcome, note, exitCode, wallMs: Date.now() - started });
  const late = (code: number | null): Ended => end("timeout", `stopped at the limit of ${String(Math.round(o.limitMs / 60_000))} minutes`, code);

  if (isKstack(o.arm)) {
    const r = await run(process.execPath, kstackArgs(o.pretend?.program ?? kstackProgram(o.shared.kstackHome), o.task.request), "", "main");
    if (r.timedOut) return late(r.exitCode);
    const cause = r.exitCode === 0 ? null : ((await cliResultError(place.repo)) ?? (await readText(join(place.log, "main.err"))).trim().split("\n").at(-1)?.slice(0, 300) ?? null);
    const e = kstackEnding(r.exitCode, cause);
    return end(e.outcome, e.note, r.exitCode);
  }
  const prompts = o.arm === "plain" ? [o.task.request] : [o.task.request, reviewPrompt(o.task.request)];
  let last: Ended = end("crashed", "nothing was started", null);
  for (const [i, prompt] of prompts.entries()) {
    const r = await run("claude", PLAIN_ARGS, prompt, `session-${String(i + 1)}`);
    if (r.timedOut) return late(r.exitCode);
    // The reviewer runs also after a first session that crashed, as a person would let it; the run ends the way its last session ended.
    last = r.exitCode === 0 ? end("finished", null, 0) : end("crashed", `session ${String(i + 1)} ended with code ${String(r.exitCode)}`, r.exitCode);
  }
  return last;
}

async function filesUnder(dir: string): Promise<string[]> {
  return (await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
}
async function anyFileHolds(dirs: readonly string[], needle: string): Promise<boolean> {
  for (const dir of dirs) for (const f of await filesUnder(dir)) if (readFileSync(f).includes(needle)) return true;
  return false;
}

export async function runArm(o: RunOptions): Promise<Row> {
  await rm(o.keep, { recursive: true, force: true }); // what a stopped earlier try left behind
  await mkdir(o.keep, { recursive: true });
  const place = await newRun(o.task, o.arm, o.shared, o.pretend?.env);
  o.onStart?.(place.token);
  const startedAt = new Date().toISOString();
  try {
    let ended = await work(o, place);
    const sessions: Session[] = await readSessions(o.arm, place.log, join(o.keep, "transcripts"), place.env["CLAUDE_CONFIG_DIR"]);
    await cp(place.log, join(o.keep, "sessions"), { recursive: true });
    const osa = join(place.repo, ".osa");
    await cp(osa, join(o.keep, "kstack"), { recursive: true }).catch(() => undefined);
    if (sessions.some((s) => s.limit_hit)) throw new AccountStopped(`the account cannot go on (seen while ${o.arm} worked on ${o.task.id})`);

    if (!isKstack(o.arm) && ended.outcome === "finished" && sessions.at(-1)?.failed === true) ended = { ...ended, outcome: "crashed", note: "Claude Code reported that its session ended in an error" };

    const lines = await changesSinceStart(place.repo, join(o.keep, "changes.patch"));
    if (await anyFileHolds([join(o.keep, "transcripts"), join(o.keep, "sessions"), join(o.keep, "kstack")], await canaryOf(o.task))) {
      ended = { ...ended, outcome: "saw-checks", note: "the hidden checks appear in this run's transcript, so its result cannot count" };
    }
    const key = `${o.task.id}:${readFileSync(join(o.keep, "changes.patch"), "utf8")}`;
    const checks = o.pretend?.gradeCache.get(key) ?? (await grade(o.task, place.repo, o.shared, o.checkNames));
    o.pretend?.gradeCache.set(key, checks);
    const measured = isKstack(o.arm) ? await collectRun(place.repo) : null;
    const share = shareOf(checks);
    return {
      task: o.task.id, arm: o.arm, repeat: o.repeat, outcome: ended.outcome, note: ended.note,
      score: ended.outcome === "finished" ? share : 0,
      score_as_left: share,
      checks, regressions: regressionsOf(checks), wall_ms: ended.wallMs, sessions,
      tokens: sessions.reduce((t, s) => addTokens(t, s.tokens), NO_TOKENS),
      cost_usd: sessions.reduce((n, s) => n + s.cost_usd, 0),
      cost_incomplete: sessions.length === 0 || sessions.some((s) => s.cost_source === "none"),
      lines,
      kstack: isKstack(o.arm) ? { exit_code: ended.exitCode, level: await levelOf(place.repo), parts_made: measured?.partInfo.parts_made ?? 0, builders_at_once: measured?.partInfo.builders_overlapped ?? 0 } : null,
      started_at: startedAt,
    };
  } finally {
    if (o.keepFolder !== true) await rm(place.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** Whether KStack chose its light or its full process, from its own record. */
async function levelOf(repo: string): Promise<string | null> {
  for (const f of await filesUnder(join(repo, ".osa", "runs"))) {
    if (!f.endsWith("measurements.json")) continue;
    const level = /"level":\s*"(light|full)"/.exec(await readText(f))?.[1];
    if (level !== undefined) return level;
  }
  return null;
}
