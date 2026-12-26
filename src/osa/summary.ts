// The run summary (OSA_DIRECTIVE.md "Plain-language surfaces", WS4.4): a single `runs/<id>/summary.md` written
// for a non-engineer -- what was built, what was decided on their behalf, what is uncertain, and how it was
// checked. Deterministic assembly of pieces that are already plain language (the PRD's TL;DR, each stage's
// layman summary, logged warnings); no model call, so it exists even when everything else went wrong.

import { mkdir, writeFile } from "node:fs/promises";
import type { BabyPrd } from "../domain/intake.ts";
import { repoRelToAbs } from "../util/paths.ts";
import { aboutOwnWork, INTERNAL_MARK, testsSentence } from "./for-a-person.ts";
import type { HowToTry } from "./how-to-try.ts";
import type { FinalTests } from "./tests-passed.ts";
import { redactText } from "../util/redact.ts";

/** One stage's plain-language note (from step 14). */
export interface StageNote {
  readonly phase: number;
  readonly ok: boolean;
  readonly summary: string;
}

/** Inputs of {@link renderRunSummary}. */
export interface RunSummaryInput {
  readonly prd: BabyPrd;
  readonly outcome: "finished" | "stopped";
  /** Plain-language reason it stopped (only for `stopped`). */
  readonly stoppedBecause: string | null;
  readonly stages: readonly StageNote[];
  /** Assumptions the person locked (risky first), as written in the PRD. */
  readonly lockedRiskyAssumptions: readonly string[];
  /** The spec's own risky assumptions the person accepted (see spec-risky.ts), listed after the plan's. */
  readonly lockedSpecRiskyAssumptions?: readonly string[];
  /** Set when the plan was approved by a flag, not by the person (`--yes`, with `--accept-risky` for risky ones): the summary says "auto-accepted" and names it. */
  readonly autoAcceptedBy?: string;
  /** Defaulted assumptions (when --yes --accept-risky is used). */
  readonly lockedDefaultedAssumptions?: readonly string[];
  readonly specDecisions: readonly string[];
  readonly research: { readonly skipped: boolean; readonly docSources: number; readonly papers: number; readonly repos: number; readonly crossChecked: boolean; readonly degradedCheck: boolean; /** What the research limit left out, in words. */ readonly limited?: readonly string[] } | null;
  /** Warnings, already phrased for people. */
  readonly warnings: readonly string[];
  /** Application-check lines (WS6), if any. */
  readonly applicationNotes?: readonly string[];
  /** One deterministic "Tests:" line per stage (OSA's own result, never model text). Absent for callers that do not report tests. */
  readonly testLines?: readonly { readonly phase: number; readonly line: string }[];
  /** Whether the tests passed on the finished files; absent for a run that stopped. */
  readonly tests?: FinalTests;
  /** One deterministic "Review:" line per stage (from the turn ledger: did a reviewer run). Absent for callers that do not report reviews. */
  readonly reviewLines?: readonly { readonly phase: number; readonly line: string }[];
  /** The run's token estimate summed over every session of the run, and the configured cap (`providers.maxRunTokens`, null when none is set). */
  readonly tokens?: { readonly total: number; readonly sessions: number; readonly thisSession: number; readonly cap: number | null };
  /** True for a run that started before OSA ran test commands: the summary says so plainly and never reports a pass. */
  readonly testsLegacy?: boolean;
  /** Raw technical problems (paths, error text). Rendered ONLY in a clearly labelled section at the very end. */
  readonly technicalDetail?: readonly string[];
  /** How the person can try the project (how-to-try.ts). Said only when a command is sure; the last message points at the README otherwise. */
  readonly howToTry?: HowToTry | null;
}

/** Renders the summary. Pure. */
export function renderRunSummary(i: RunSummaryInput): string {
  // A warning with an id, a hash or an internal mark in it is for an engineer; the person is told only that there is one. Not so what is about their own work.
  const technicalOnly = (w: string): boolean => INTERNAL_MARK.test(w) && aboutOwnWork("note", w) === null;
  const plain = i.warnings.filter((w) => !technicalOnly(w));
  const internal = i.warnings.filter(technicalOnly);
  const technical = [...internal, ...(i.testLines ?? []).filter((t) => INTERNAL_MARK.test(t.line)).map((t) => `stage ${String(t.phase)}: ${t.line}`), ...(i.technicalDetail ?? [])];
  const L: string[] = [
    `# ${i.outcome === "finished" ? "What KStack built" : "What KStack got done before it stopped"}`,
    "",
    "## In short",
    ...i.prd.tldr.map((l) => `- ${l}`),
    "",
    `${i.outcome === "finished" ? "It is in the project folder." : "What was built so far is in the project folder."}${
      i.howToTry == null || i.howToTry.command === null ? "" : ` To try it, run \`${i.howToTry.command}\` there${i.howToTry.yourFile === null ? "" : `, with a file of your own in place of \`${i.howToTry.yourFile}\``}.`
    }${i.tests === undefined ? "" : ` ${testsSentence(i.tests)}`}`,
  ];
  if (i.outcome === "stopped") {
    L.push("", "## It did not finish", i.stoppedBecause ?? "The run stopped before the project was complete.");
  }
  L.push("", "## What to look at", ...(i.warnings.length === 0 ? ["- Nothing was flagged."] : plain.map((w) => `- ${w}`)));
  if (internal.length > 0) L.push(`- ${String(internal.length)} technical note(s) are under "For engineers" at the end.`);
  L.push("", "## Stage by stage");
  if (i.stages.length === 0) L.push("", "_No build stage ran._");
  for (const s of i.stages) {
    L.push("", `### Stage ${String(s.phase)}${s.ok ? "" : " (did not complete)"}`, s.summary.replace(/^## /gm, "#### ").trim());
  }
  if (i.testsLegacy === true || (i.testLines !== undefined && i.testLines.length > 0)) {
    L.push("", "## Tests");
    if (i.testsLegacy === true) L.push("- Tests unverified: this run started before KStack ran test commands.");
    for (const t of i.testLines ?? []) L.push(`- Stage ${String(t.phase)}: ${t.line.replace(/^Tests: /, "").replace(/ (?:at|on) (?:commit )?[0-9a-f]{7,64}\b/g, "")}`);
  }
  if (i.reviewLines !== undefined && i.reviewLines.length > 0) {
    L.push("", "## Review");
    for (const r of i.reviewLines) L.push(`- Stage ${String(r.phase)}: ${r.line.replace(/^Review: /, "")}`);
  }
  if (i.tokens !== undefined) {
    const t = i.tokens;
    L.push(
      "",
      "## Cost",
      `- About ${String(t.total)} tokens were used in total (an estimate)${t.sessions > 1 ? `, added up over ${String(t.sessions)} sessions of this run; this session alone used about ${String(t.thisSession)}` : ""}.`,
      t.cap === null ? "- No token limit is set for this run (providers.maxRunTokens is not configured)." : `- The token limit set for this run is ${String(t.cap)} tokens (providers.maxRunTokens).`,
    );
  }
  const auto = i.autoAcceptedBy ?? null;
  L.push("", "## Choices made for you");
  const choices = [
    ...i.lockedRiskyAssumptions.map((a) => `- (${auto === null ? "you confirmed this risky one" : `auto-accepted by ${auto}; nobody confirmed this risky one`}) ${a}`),
    ...(i.lockedSpecRiskyAssumptions ?? []).map((a) => `- (${auto === null ? "you confirmed this risky one, from the spec" : `auto-accepted by ${auto}; nobody confirmed this risky one, from the spec`}) ${a}`),
    ...(i.lockedDefaultedAssumptions ?? []).map((a) => `- (${auto === null ? "you accepted this as-is" : `auto-accepted as-is by ${auto}`}) ${a}`),
    ...i.specDecisions.map((d) => `- ${d}`)
  ];
  L.push(...(choices.length === 0 ? ["- None beyond what was in the plan you locked."] : choices));
  if (i.research !== null) {
    L.push("", "## How it was checked");
    const r = i.research;
    L.push(
      r.skipped
        ? "- Research was switched off in the settings, so the plan was not backed by looked-up sources."
        : `- Research: ${String(r.docSources)} official documentation source(s), ${String(r.papers)} academic paper(s) and ${String(r.repos)} existing project(s) were consulted.`,
    );
    if (!r.skipped) {
      for (const text of r.limited ?? []) L.push(`- ${text}`);
      L.push(
        r.crossChecked
          ? r.degradedCheck
            ? "- A second AI reviewed the research, but could not open the web sources, so it only checked for consistency."
            : "- A second, different AI checked the research against its sources."
          : "- The research was NOT independently checked (that check was switched off).",
      );
    }
    const reviewed = i.reviewLines === undefined ? null : i.reviewLines.filter((r) => !/did not run/.test(r.line)).length;
    L.push(
      reviewed === null || (reviewed === i.reviewLines?.length && reviewed > 0)
        ? "- Every build stage was written by one AI and reviewed by a different one, and every change was recorded in git."
        : `- A different AI reviewed ${String(reviewed)} of ${String(i.reviewLines?.length ?? 0)} build stage(s); the others were not reviewed. Every change was recorded in git.`,
    );
  }
  if (i.applicationNotes !== undefined && i.applicationNotes.length > 0) L.push("", "## Does it actually work?", ...i.applicationNotes.map((n) => `- ${n}`));
  if (technical.length > 0) {
    L.push("", "## For engineers (technical detail)", "", "_Everything above is written for non-engineers; this is the raw detail behind it._", "", ...technical.map((t) => `- \`${t.replace(/`/g, "'").replace(/\s+/g, " ").slice(0, 600)}\``));
  }
  L.push("");
  return L.join("\n");
}

/** Writes `<folder>/<runId>/summary.md` (folder `runs` unless given); returns its repo-relative path. */
export async function writeRunSummary(repoDir: string, runId: string, input: RunSummaryInput, folder = "runs"): Promise<string> {
  const rel = `${folder}/${runId}/summary.md`;
  await mkdir(repoRelToAbs(repoDir, `${folder}/${runId}`), { recursive: true });
  await writeFile(repoRelToAbs(repoDir, rel), redactText(renderRunSummary(input)), "utf8");
  return rel;
}
