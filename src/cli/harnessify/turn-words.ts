// What a running turn is and what it does now, in plain words, for the chat (src/acp/progress.ts) and for `harnessify watch` and `status`. Pure.

import { docsTargetOf } from "../../research/outline.ts";
import type { LiveTurnView } from "./live-view.ts";

const FIXED: Readonly<Record<string, string>> = {
  "provider-probe": "Trying out the AI tool",
  intake: "Planning: reads the request and writes the plan",
  "github-lookup-summary": "Researching: sums up similar projects",
  "research-crosscheck": "Checking the research with a second look",
  "architecture-decision": "Deciding on the way to build it",
  spec: "Writing the spec",
  "spec-merge": "Writing the final spec, with what the checks found",
  "lateral-architecture": "Checking the spec: looks for another way to build it",
  implication: "Checking the spec: looks for what follows from it",
  "red-team": "Checking the spec: looks for weak points",
  fidelity: "Checking the spec: compares it with the request",
  "plain-choices": "Putting the decisions into plain words",
  application: "Final check: tries out what was built",
  premortem: "Looking for hidden faults",
};
const DEBATE: Readonly<Record<string, string>> = { brainstorm: "works out a plan of its own", attack: "looks for faults in another plan", defend: "answers what was said against its plan" };

/** What a call outside the build, or a test run, is there for: "Researching: reads the documentation of X". Null for a turn of the build. */
export function purposeWords(t: Pick<LiveTurnView, "purpose" | "about">): string | null {
  const { purpose, about } = t;
  if (purpose === null) return null;
  if (purpose === "tests") return `Running the tests${about === null ? "" : ` ${about}`}`;
  if (purpose.startsWith("research:")) {
    const docs = about === null ? null : docsTargetOf(about);
    return `Researching: ${docs !== null ? `reads the documentation of ${docs}` : (about ?? purpose.slice(9))}`;
  }
  if (purpose.startsWith("spec-debate:")) return `Debate, ${about === null ? "one of the AIs" : about.replace(/^D(\d+)$/, "AI $1")}: ${DEBATE[purpose.slice(12)] ?? "takes part"}`;
  if (purpose === "premortem" && about !== null) return `Looking for hidden faults ${about}`;
  if (purpose === "provider-probe" && about !== null) return `Trying out ${about}`;
  const phase = /^step14-summary-(\d+)$/.exec(purpose)?.[1];
  if (phase !== undefined) return `Summing up phase ${phase}`;
  return FIXED[purpose] ?? `Working (${purpose})`;
}

/** "40 s", "3 min 20 s", "1 h 5 min". */
export function spell(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s === 0) return "less than 1 s";
  if (s < 60) return `${String(s)} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return s % 60 === 0 ? `${String(min)} min` : `${String(min)} min ${String(s % 60)} s`;
  return min % 60 === 0 ? `${String(Math.floor(min / 60))} h` : `${String(Math.floor(min / 60))} h ${String(min % 60)} min`;
}

/** A time that is still running, in steps: every 10 s in the first minute, every 30 s after it. An entry that shows it then changes a few times a minute at most. */
function sofar(seconds: number): string {
  return spell(seconds < 60 ? Math.floor(seconds / 10) * 10 : Math.floor(seconds / 30) * 30);
}

/** From here on the silence is worth a word. */
const QUIET_S = 10;

export function secondsSince(iso: string, nowMs: number): number {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? 0 : Math.max(0, (nowMs - at) / 1000);
}

/** What the turn does at `nowMs`: "reading src/a.ts", "running npm test, for 2 min", "thinking for 40 s", "writing its answer, 3,400 characters so far". */
export function nowWords(t: LiveTurnView, nowMs: number): string {
  const total = secondsSince(t.started_at, nowMs);
  const since = secondsSince(t.doing_since ?? t.started_at, nowMs);
  if (t.purpose === "tests") return `${t.last_action ?? "running"}${total >= QUIET_S ? `, for ${sofar(total)}` : ""}`;
  if (t.doing === null) {
    if (total < QUIET_S) return "starting";
    // The program prints nothing, or nothing KStack understands: only the time can be told.
    return t.last_event !== null || t.bytes_received > 0 ? `working for ${sofar(total)}` : `working for ${sofar(total)}, no news from the AI tool`;
  }
  if (t.doing === "writing") {
    const what = t.last_action === null || !t.last_action.startsWith("writing ") || t.last_action === "writing reply" ? "writing its answer" : t.last_action;
    const chars = Math.floor(t.written / 100) * 100;
    return chars === 0 ? what : `${what}, ${chars.toLocaleString("en-US")} characters so far`;
  }
  if (t.doing === "tool") return `${t.last_action ?? "working"}${since >= QUIET_S ? `, for ${sofar(since)}` : ""}`;
  if (since >= QUIET_S) return `thinking for ${sofar(since)}`;
  // A step that has just ended stays for a moment: most are over before anybody could read them.
  const last = t.steps.at(-1);
  return last === undefined || t.last_action === "writing reply" ? "thinking" : last;
}
