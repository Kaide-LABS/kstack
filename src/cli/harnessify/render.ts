import type { RunSnapshot } from "./run-store.ts";
import { renderLiveLine } from "./live-view.ts";
import { secondsSince, spell } from "./turn-words.ts";

export const SUMMARY_MAX = 160;

export function renderEventLine(raw: string): string {
  try {
    const ev = JSON.parse(raw) as { at?: unknown; event?: unknown; data?: unknown };
    const at = typeof ev.at === "string" ? ev.at : "-";
    const type = typeof ev.event === "string" ? ev.event : "-";
    const data = ev.data === undefined ? "" : JSON.stringify(ev.data);
    return `${at} ${type} ${truncate(data)}`.trimEnd();
  } catch {
    return truncate(raw);
  }
}

function truncate(text: string): string {
  return text.length > SUMMARY_MAX ? text.slice(0, SUMMARY_MAX) : text;
}

export function renderFinalLine(s: RunSnapshot): string {
  const word = s.status === "completed" ? "DONE" : s.open !== undefined ? "NOT FINISHED" : "FAILED";
  const v = s.verification;
  return `${word} ${s.runId} | ${s.open === undefined ? "" : `${s.open.what} | next: ${s.open.next} | `}tests: ${v.tests} | typecheck: ${v.typecheck} | review: ${v.reviewVerdict} | folder: ${s.folder}`;
}

export function renderStatus(s: RunSnapshot, nowMs: number = Date.now()): string {
  const running = s.liveTurns === undefined ? [] : ["running turns:", ...s.liveTurns.map((t) => `  ${renderLiveLine(t, nowMs)}`)];
  return [
    `run: ${s.runId}`,
    `status: ${s.open?.what ?? s.status}`,
    ...(s.open === undefined ? [] : [`next: ${s.open.next}`]),
    `stage: ${s.stage ?? "not recorded"}`,
    ...(s.phase === undefined ? [] : [`phase: ${String(s.phase.now)}${s.phase.of === null ? "" : ` of ${String(s.phase.of)}`}`]),
    `events: ${String(s.eventCount)}${s.lastEventType !== null ? ` (last: ${s.lastEventType})` : ""}`,
    `tests: ${s.verification.tests}`,
    `typecheck: ${s.verification.typecheck}`,
    `review: ${s.verification.reviewVerdict}`,
    ...(s.tokens === undefined ? [] : [`tokens: ${s.tokens.used === null ? "unknown (token-totals.json cannot be read)" : `about ${String(s.tokens.used)}`} of the run's cap of ${String(s.tokens.cap)} (providers.maxRunTokens)`]),
    `folder: ${s.folder}`,
    ...running,
    ...(s.lastEventAt === undefined ? [] : [`now: no AI turn is running; the last event was written ${spell(secondsSince(s.lastEventAt, nowMs))} ago`]),
    ...(s.note === undefined ? [] : [`note: ${s.note}`]),
  ].join("\n") + "\n";
}

export function renderWatchJson(s: RunSnapshot): string {
  return JSON.stringify({ runId: s.runId, status: s.status, verification: s.verification, folder: s.folder, eventCount: s.eventCount, ...(s.note === undefined ? {} : { note: s.note }) }) + "\n";
}

export function renderSnapshotJson(s: RunSnapshot): string {
  return JSON.stringify(s) + "\n";
}

export function renderUnknownJson(runId: string): string {
  return JSON.stringify({ error: `unknown run ${runId}` }) + "\n";
}
