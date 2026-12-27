import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { loadOsaConfig } from "../../util/config-file.ts";
import { lastTaker, lookAtRun } from "../../osa/run-owner.ts";
import type { RunLook } from "../../osa/run-owner.ts";
import { readPartsIndex } from "../../dispatch/parts-index.ts";
import { readTurnLedger } from "../../dispatch/turn-ledger.ts";
import { readResumeState } from "../../osa/resume-state.ts";
import { readSavedTotals, totalOf } from "../../osa/token-totals.ts";
import { isVerb, parseVerb } from "./route.ts";
import { eventLogPath, hasEvent, readFinalState, stoppedByCapState, readForegroundRecord, readRunSnapshot } from "./run-store.ts";
import { SLOW_LOOK, removeCancelRequest, writeCancelRequest } from "./control.ts";
import type { RunSnapshot } from "./run-store.ts";
import { notifyMessageFor, sendNotification } from "./notify.ts";
import type { NotifyMessage } from "./notify.ts";
import { EventTailer } from "./tailer.ts";
import { LiveWatchPrinter } from "./live-view.ts";
import { renderEventLine, renderFinalLine, renderSnapshotJson, renderStatus, renderUnknownJson, renderWatchJson } from "./render.ts";

export { isHarnessifyCommand } from "./route.ts";
export { readRunSnapshot } from "./run-store.ts";
export type { CheckState, RunSnapshot, RunStatus, VerificationView } from "./run-store.ts";
export { EventTailer } from "./tailer.ts";

export const DEFAULT_POLL_INTERVAL_MS = 300;

export interface HarnessifyDeps {
  runsDir: string;
  pollIntervalMs: number;
  now(): number;
  out: { write(chunk: string): void; isTTY?: boolean };
  err: { write(chunk: string): void };
  runFlow(argv: string[]): Promise<number>;
  /** Carries on a failed or cancelled run; 0 on success. */
  resume(runId: string, opts: { acceptRisky: boolean }): Promise<number>;
  /** Stops a running foreground run after its cancel request was written; 0 on success. */
  cancel(runId: string): Promise<number>;
  /** This machine's host name (compared with the foreground record). */
  hostName(): string;
  /** Sends a desktop notification (best effort). */
  notify(message: NotifyMessage): Promise<void>;
  /** The `notify` key of osa.config.json. */
  notifyConfig: boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function exitFor(s: RunSnapshot): number {
  return s.status === "completed" ? 0 : 1;
}

function unknown(runId: string, json: boolean, deps: HarnessifyDeps): number {
  if (json) deps.out.write(renderUnknownJson(runId));
  else deps.err.write(`error: unknown run ${runId}\n`);
  return 1;
}

const repoOf = (snap: RunSnapshot): string => resolve(snap.folder, "..", "..", "..");

/** With a token cap configured for the run's repository, what the run has used of it. Without one, or with an unreadable config, nothing is added. */
async function addTokenUse(snap: RunSnapshot): Promise<void> {
  const repoDir = repoOf(snap);
  const cap = await loadOsaConfig(repoDir).then((l) => l.config.providers.maxRunTokens, () => undefined);
  if (cap === undefined) return;
  const saved = await readSavedTotals(repoDir, snap.runId);
  snap.tokens = { used: saved.kind === "ok" ? totalOf(saved.sessions) : null, cap };
}

/** Whether a run without a recorded end is really worked on, and where. `stopped`: nobody works on it, so a build that had begun can be carried on. */
async function whoWorks(snap: RunSnapshot, deps: HarnessifyDeps, look?: RunLook): Promise<{ readonly stopped: boolean; readonly note: string | null }> {
  look ??= await lookAtRun(snap.folder, undefined, () => deps.err.write(SLOW_LOOK));
  if (look.heldBy !== null) return { stopped: false, note: await (await import("../../mcp/tools/osa.ts")).ownedElsewhere(repoOf(snap), snap.runId, look) };
  // Runs from before owner files existed do not tell.
  if (look.number === 0) return { stopped: false, note: null };
  const resumeIt = `Carry it on with \`harnessify resume ${snap.runId}\``;
  const how = (await hasEvent(snap.folder, "build_started"))
    ? `${resumeIt}.`
    : (await hasEvent(snap.folder, "prd_locked"))
      ? `Its build had not begun. ${resumeIt}: what is done already is kept, and you are shown the spec and asked before anything is built. Or ask your AI tool for the osa_status of this run.`
      : "Its plan was not approved yet, so nothing was built. Start again with your request.";
  return { stopped: true, note: `Nobody works on this run now: its window or program was closed, or the computer was restarted, before it ended. ${how}` };
}

/** Nobody works on the run: it does not run, and what its last process left as running turns is over too. */
function markStopped(snap: RunSnapshot): void {
  snap.status = "stopped";
  delete snap.liveTurns;
}

/** The phase a build is in and, when no turn is live, how long ago something happened. A record that cannot be read adds nothing. */
async function addProgress(snap: RunSnapshot): Promise<void> {
  if (snap.liveTurns === undefined) {
    const at = await stat(eventLogPath(snap.folder)).then((s) => s.mtime.toISOString(), () => null);
    if (at !== null && snap.eventCount > 0) snap.lastEventAt = at;
  }
  if (!(await hasEvent(snap.folder, "build_started"))) return;
  snap.stage = "build";
  const repoDir = repoOf(snap);
  const turns = (await readTurnLedger(repoDir, snap.runId).catch(() => null))?.entries ?? [];
  const parts = (await readPartsIndex(repoDir, snap.runId).catch(() => null))?.entries ?? [];
  const now = Math.max(0, ...turns.map((t) => t.phase), ...parts.map((p) => p.phase));
  const of = (await readResumeState(repoDir, snap.runId).catch(() => null))?.spec.totalPhases ?? null;
  // The pre-mortem can add phases after the last one of the spec.
  if (now > 0) snap.phase = { now, of: of === null ? null : Math.max(of, now) };
}

async function status(runId: string, json: boolean, deps: HarnessifyDeps): Promise<number> {
  let snap = await readRunSnapshot(deps.runsDir, runId);
  if (snap === null) return unknown(runId, json, deps);
  await addTokenUse(snap);
  if (snap.status === "running") {
    const works = await whoWorks(snap, deps);
    // The look takes seconds: a run that ended meanwhile is told by what it wrote.
    const now = await readRunSnapshot(deps.runsDir, runId);
    if (now !== null) snap = { ...now, ...(snap.tokens === undefined ? {} : { tokens: snap.tokens }) };
    if (snap.status === "running") {
      if (works.note !== null) snap.note = works.note;
      if (works.stopped) markStopped(snap);
      else if (works.note !== null) await addProgress(snap);
    }
  }
  deps.out.write(json ? renderSnapshotJson(snap) : renderStatus(snap, deps.now()));
  return 0;
}

/** A run that names no owner (a plan nobody started, or a run of an earlier version) is given up after this long without a new event: longer than any turn may take. */
const SILENT_RUN_MS = 10_800_000;
/** Polls between two looks at who works on the run (5 seconds). Two looks in a row must say nobody: a run changes hands between its stages. */
const POLLS_PER_LOOK = 17;

/** Looks again and again, beside the watching, whether anybody works on the run. Resolves with what to say when nobody does. */
async function untilNobodyWorks(first: RunSnapshot, deps: HarnessifyDeps, over: AbortSignal): Promise<string | null> {
  for (let free: number | null = null; !over.aborted; ) {
    const look = await lookAtRun(first.folder);
    if (look.number === 0) {
      const last = await stat(eventLogPath(first.folder)).then((s) => s.mtimeMs, () => Date.now());
      if (Date.now() - last > SILENT_RUN_MS) return "Nothing has happened in this run for more than three hours, and it does not say who works on it. Ask your AI tool for the osa_status of this run: that says how to carry it on.";
    } else if (look.heldBy !== null) free = null;
    else if (free === look.number) return (await whoWorks(first, deps, look)).note;
    else free = look.number;
    // Does not keep the program alive once the watching is over.
    await new Promise((r) => setTimeout(r, deps.pollIntervalMs * POLLS_PER_LOOK).unref());
  }
  return null;
}

async function watch(runId: string, json: boolean, notify: boolean, deps: HarnessifyDeps): Promise<number> {
  let snap = await readRunSnapshot(deps.runsDir, runId);
  if (snap === null) return unknown(runId, json, deps);
  const tailer = new EventTailer(eventLogPath(snap.folder), (m) => deps.err.write(m + "\n"));
  // One live line per running turn (see live-view.ts); never in --json output, which keeps its shape.
  const live = new LiveWatchPrinter(deps.out.isTTY === true);
  const write = (s: string): void => deps.out.write(s);
  const print = (lines: string[]): void => {
    if (json) return;
    if (lines.length > 0) live.clear(write);
    for (const l of lines) deps.out.write(renderEventLine(l) + "\n");
  };
  const over = new AbortController();
  let nobody: string | null = null;
  if (snap.status === "running") void untilNobodyWorks(snap, deps, over.signal).then((note) => (nobody = note), () => undefined);
  for (;;) {
    if (snap.status !== "running" || nobody !== null) {
      over.abort();
      print(await tailer.flush());
      if (!json) live.clear(write);
      break;
    }
    print(await tailer.poll());
    if (!json) live.update(snap.liveTurns ?? [], deps.now(), write);
    await sleep(deps.pollIntervalMs);
    const next = await readRunSnapshot(deps.runsDir, runId);
    if (next === null) return unknown(runId, json, deps);
    snap = next;
  }
  if (snap.status === "running" && nobody !== null) {
    snap.note = nobody;
    markStopped(snap);
  }
  deps.out.write(json ? renderWatchJson(snap) : `${snap.note ?? renderFinalLine(snap)}\n`);
  if (notify || deps.notifyConfig) await sendNotification(deps.notify, notifyMessageFor(snap));
  return exitFor(snap);
}

export async function runHarnessify(argv: string[], deps: HarnessifyDeps): Promise<number> {
  const verb = argv[0];
  if (!isVerb(verb)) return deps.runFlow(argv);
  const parsed = parseVerb(verb, argv.slice(1));
  if (parsed.kind === "usage") {
    deps.err.write(parsed.message + "\n");
    return 2;
  }
  switch (parsed.verb) {
    case "status":
      return status(parsed.runId, parsed.json, deps);
    case "watch":
      return watch(parsed.runId, parsed.json, parsed.notify, deps);
    case "resume":
      return resume(parsed.runId, parsed.acceptRisky, deps);
    case "cancel":
      return cancel(parsed.runId, deps);
  }
}

async function resume(runId: string, acceptRisky: boolean, deps: HarnessifyDeps): Promise<number> {
  const snap = await readRunSnapshot(deps.runsDir, runId);
  if (snap === null) return unknown(runId, false, deps);
  const working = snap.status === "running" ? await whoWorks(snap, deps) : null;
  if (working?.stopped === false && working.note !== null) {
    deps.err.write(`error: ${working.note}\n`);
    return 1;
  }
  if (snap.status !== "failed" && snap.status !== "cancelled" && working?.stopped !== true) {
    deps.err.write(`error: run ${runId} is ${snap.status}; only a failed or cancelled build can be resumed.\n`);
    return 1;
  }
  // A run that the token cap stopped before its build, or whose window was closed, is carried on to the approval gate, where the person is asked.
  const toGate = working?.stopped === true && (await hasEvent(snap.folder, "prd_locked"));
  if (!toGate && !(await hasEvent(snap.folder, "build_started")) && !stoppedByCapState(await readFinalState(snap.folder))) {
    deps.err.write(
      `error: run ${runId} never started its build. A run waiting at the approval gate is approved with osa_build, because approving it from here would build a spec nobody was shown.\n`,
    );
    return 1;
  }
  return (await deps.resume(runId, { acceptRisky })) === 0 ? 0 : 1;
}

async function cancel(runId: string, deps: HarnessifyDeps): Promise<number> {
  const snap = await readRunSnapshot(deps.runsDir, runId);
  if (snap === null) return unknown(runId, false, deps);
  if (snap.status !== "running") {
    deps.err.write(`error: run ${runId} is ${snap.status}, not running; nothing to cancel.\n`);
    return 1;
  }
  const record = await readForegroundRecord(snap.folder, runId);
  // Carried on by another process than the one the terminal's record names: that one is gone, and the new one does not read a cancel request.
  const taker = await lastTaker(snap.folder);
  if (record !== null && taker !== null && taker.pid !== record.pid) {
    const works = await whoWorks(snap, deps);
    deps.err.write(works.stopped ? `error: ${works.note ?? ""} There is nothing to cancel.\n` : `error: run ${runId} was carried on after it had stopped, so it cannot be cancelled from here. ${works.note ?? ""} In a terminal, Ctrl+C there stops it; in an AI tool, osa_cancel does.\n`);
    return 1;
  }
  if (record === null) {
    deps.err.write(`error: run ${runId} was not started from a terminal. Stop it with osa_cancel in the tool that started it.\n`);
    return 1;
  }
  if (record.host !== deps.hostName()) {
    deps.err.write(`error: run ${runId} runs on host ${record.host}, not on this machine; cancel it there.\n`);
    return 1;
  }
  if ((await writeCancelRequest(deps.runsDir, runId, new Date(deps.now()).toISOString())) === "exists") {
    deps.err.write(`error: a cancel request for run ${runId} already exists.\n`);
    return 1;
  }
  let code = 1;
  try {
    code = await deps.cancel(runId);
  } finally {
    if (code !== 0) await removeCancelRequest(deps.runsDir, runId);
  }
  return code === 0 ? 0 : 1;
}
