// The run summary (OSA_DIRECTIVE.md "Plain-language surfaces", WS4.4): a single `runs/<id>/summary.md` written
// for a non-engineer -- what was built, what was decided on their behalf, what is uncertain, and how it was
// checked. Deterministic assembly of pieces that are already plain language (the PRD's TL;DR, each stage's
// layman summary, logged warnings); no model call, so it exists even when everything else went wrong.

import { mkdir, writeFile } from "node:fs/promises";
import type { BabyPrd } from "../domain/intake.ts";
import { repoRelToAbs } from "../util/paths.ts";
import { aboutOwnWork, INTERNAL_MARK, testsSentence } from "./for-a-person.ts";
import { isCredentialWarning, isOwnReview } from "./plain-warnings.ts";
import { MAX_PLAIN_CHOICES } from "./plain-choices.ts";
import { looksTechnical } from "./step14.ts";
import type { HowToTry } from "./how-to-try.ts";
import type { FinalTests } from "./tests-passed.ts";
import { redactText } from "../util/redact.ts";

/** One stage's plain-language note (from step 14). */
export interface StageNote {
  readonly phase: number;
  readonly ok: boolean;
  readonly summary: string;
  /** Where the whole note is kept. With it the summary shows only what was built and what is uncertain; without it all of the note. */
  readonly file?: string;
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
  /** The choices a person would notice, in plain words (plain-choices.ts); empty when they could not be put so. */
  readonly specDecisions: readonly string[];
  /** Every decision of the spec as it was written. They stand in the choices file only. */
  readonly rawDecisions?: readonly string[];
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

/** The sections of a stage's note by their headings; what stands before the first one is under "". */
function sectionsOf(note: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of `\n${note}`.split(/\n(?=## )/)) {
    const m = /^## ([^\n]*)\n?([\s\S]*)$/.exec(part);
    out.set(m === null ? "" : (m[1] as string).trim(), (m === null ? part : (m[2] as string)).trim());
  }
  return out;
}

const linesOf = (text: string | undefined): string[] => (text ?? "").split("\n").map((l) => l.replace(/^\s*[-*]\s+/, "").trim()).filter((l) => l !== "");
/** `Nothing was flagged as uncertain.`; not `Nothing was tested on a phone.`, which is something to know. */
const NOTHING_UNCERTAIN = /^(?:nothing|none)(?: (?:else |more )?(?:(?:is|was|has been) )?(?:left |known to be )?(?:flagged|uncertain|unclear|open|noted|to (?:report|note|flag|mention))(?: (?:as|at|in|for|from) [^,;:]{0,40})?)?[.!]?$/i;
/** What a kept note says below its sections (step14.ts); it has sections of its own in the summary. */
const RECORDED = /^(?:Tests|Review): /;
const MAX_UNCERTAIN = 6;
const MAX_BUILT_LINES = 4;

/** The short or whole number of a commit: letters and digits, so that `1000000 rows` is none. */
const COMMIT = String.raw`\b(?=[a-f]*\d)(?=\d*[a-f])[0-9a-f]{7,40}\b`;
/** `... at commit 1a2b3c4`, `(1a2b3c4)`: the sentence stands without it. */
const COMMIT_AT = new RegExp(String.raw`,? (?:(?:at|in|on|as|with|since|after|from) )?(?:(?:the )?commit )?(?:\(|${"`"})?(?:commit )?${"`"}?${COMMIT}(?:\)|${"`"})*(?=[\s.,;:)]|$)`, "gi");
/** A line of a stage's note as the person reads it, or null when it is a line of the log or still holds an internal mark: that is for an engineer. */
function forPerson(line: string): string | null {
  if (isCredentialWarning(line) || isOwnReview(line)) return null;
  if (!INTERNAL_MARK.test(line) || aboutOwnWork("note", line.replace(/^Note: /, "")) !== null) return line;
  const without = line.replace(COMMIT_AT, "");
  // A plain number of seven digits is no mark.
  return INTERNAL_MARK.test(without.replace(/\b\d{7,}\b/g, "")) ? null : without;
}

/** What the notes of the stages call uncertain, without what is said above it already; `raw`: the lines that are for an engineer. */
function uncertainOf(i: RunSummaryInput): { readonly shown: string[]; readonly raw: string[] } {
  const said = new Set(i.warnings);
  const all = i.stages.flatMap((s) => (s.file === undefined ? [] : linesOf(sectionsOf(s.summary).get("What is uncertain")).map((line) => ({ phase: s.phase, line }))));
  const raw = all.filter(({ line }) => forPerson(line) === null);
  const open = all.flatMap(({ phase, line }) => (forPerson(line) === null ? [] : [{ phase, line: forPerson(line) as string }])).filter(({ line }) => !NOTHING_UNCERTAIN.test(line) && !said.has(line.replace(/^Note: /, "")) && !RECORDED.test(line));
  const out = open.slice(0, MAX_UNCERTAIN).map(({ phase, line }) => `- Stage ${String(phase)}: ${line}`);
  if (open.length > MAX_UNCERTAIN) out.push(`- ${String(open.length - MAX_UNCERTAIN)} more, in the notes of the stages named below.`);
  return { shown: out, raw: raw.map(({ phase, line }) => `stage ${String(phase)}: ${line}`) };
}

function stageText(s: StageNote): string[] {
  const title = `### Stage ${String(s.phase)}${s.ok ? "" : " (did not complete)"}`;
  const built = sectionsOf(s.summary).get("What was built");
  if (s.file === undefined || built === undefined || built === "") return [title, s.summary.replace(/^## /gm, "#### ").trim()];
  const lines = built.split("\n");
  return [title, "#### What was built", ...lines.slice(0, MAX_BUILT_LINES), "", `${lines.length > MAX_BUILT_LINES ? "The rest of this list and what was decided are" : "What was decided is"} in \`${s.file}\`.`];
}

/** The groups of choices behind the summary, each with what the person had to do with them. */
function choiceGroups(i: RunSummaryInput): { readonly title: string; readonly label: string; readonly items: readonly string[] }[] {
  const auto = i.autoAcceptedBy ?? null;
  return [
    { title: "Risky ones in the plan", label: auto === null ? "you confirmed this risky one" : `auto-accepted by ${auto}; nobody confirmed this risky one`, items: i.lockedRiskyAssumptions },
    { title: "Risky ones in the spec", label: auto === null ? "you confirmed this risky one, from the spec" : `auto-accepted by ${auto}; nobody confirmed this risky one, from the spec`, items: i.lockedSpecRiskyAssumptions ?? [] },
    { title: "Usual ones KStack took", label: auto === null ? "you accepted this as-is" : `auto-accepted as-is by ${auto}`, items: i.lockedDefaultedAssumptions ?? [] },
  ].filter((g) => g.items.length > 0);
}

/** The file with every choice, or null when the summary itself shows them all. Pure. */
export function renderChoices(i: RunSummaryInput): string | null {
  const groups = choiceGroups(i);
  const raw = i.rawDecisions ?? [];
  if (groups.length === 0 && raw.length === 0 && i.specDecisions.length <= MAX_PLAIN_CHOICES) return null;
  return [
    "# All the choices made for this project",
    "",
    "The few that you are most likely to notice are also in `summary.md`, beside this file.",
    ...(i.specDecisions.length > 0 ? ["", "## In plain words", ...i.specDecisions.map((d) => `- ${d}`)] : []),
    ...groups.flatMap((g) => ["", `## ${g.title}`, ...g.items.map((a) => `- (${g.label}) ${a}`)]),
    ...(raw.length > 0 ? ["", "## For engineers: the decisions of the spec, as they were written", ...raw.map((d) => `- decision: ${d}`)] : []),
    "",
  ].join("\n");
}

/** At most five choices a person would notice, and one sentence that names the file with all of them. */
function choicesSection(i: RunSummaryInput, file: string): string[] {
  const groups = choiceGroups(i);
  const known = groups.flatMap((g) => g.items.filter((a) => !looksTechnical(a)).map((a) => `(${g.label}) ${a}`));
  const shown = (i.specDecisions.length > 0 ? i.specDecisions : known).slice(0, MAX_PLAIN_CHOICES).map((d) => `- ${d}`);
  if (renderChoices(i) === null) return shown.length === 0 ? ["- None beyond what was in the plan you locked."] : shown;
  const risky = i.lockedRiskyAssumptions.length + (i.lockedSpecRiskyAssumptions?.length ?? 0);
  const who = risky === 0 ? "" : i.autoAcceptedBy === undefined ? `, also the ${String(risky)} risky one(s) you confirmed,` : `, also the ${String(risky)} risky one(s) that nobody confirmed (accepted by ${i.autoAcceptedBy}),`;
  return [...shown, ...(shown.length > 0 ? [""] : []), `All the choices${who} are in \`${file}\`.`];
}

/** Renders the summary. `choicesFile`: where {@link renderChoices} is written. Pure. */
export function renderRunSummary(i: RunSummaryInput, choicesFile = "choices.md"): string {
  // A warning with an id, a hash or an internal mark in it is for an engineer; the person is told only that there is one. Not so what is about their own work.
  const technicalOnly = (w: string): boolean => INTERNAL_MARK.test(w) && aboutOwnWork("note", w) === null;
  const plain = i.warnings.filter((w) => !technicalOnly(w));
  const internal = i.warnings.filter(technicalOnly);
  const uncertain = uncertainOf(i);
  const technical = [...internal, ...uncertain.raw, ...(i.testLines ?? []).filter((t) => INTERNAL_MARK.test(t.line)).map((t) => `stage ${String(t.phase)}: ${t.line}`), ...(i.technicalDetail ?? [])];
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
  if (internal.length + uncertain.raw.length > 0) L.push(`- ${String(internal.length + uncertain.raw.length)} technical note(s) are under "For engineers" at the end.`);
  if (uncertain.shown.length > 0) L.push("", "## What is uncertain", ...uncertain.shown);
  if (i.applicationNotes !== undefined && i.applicationNotes.length > 0) L.push("", "## Does it actually work?", ...i.applicationNotes.map((n) => `- ${n}`));
  L.push("", "## Choices made for you", ...choicesSection(i, choicesFile));
  L.push("", "## Stage by stage");
  if (i.stages.length === 0) L.push("", "_No build stage ran._");
  for (const s of i.stages) {
    L.push("", ...stageText(s));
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
    const reviewed = i.reviewLines === undefined ? null : i.reviewLines.filter((r) => !/did not run|the same AI model/.test(r.line)).length;
    L.push(
      reviewed === null || (reviewed === i.reviewLines?.length && reviewed > 0)
        ? "- Every build stage was written by one AI and reviewed by a different one, and every change was recorded in git."
        : `- A different AI reviewed ${String(reviewed)} of ${String(i.reviewLines?.length ?? 0)} build stage(s); the others were ${(i.reviewLines ?? []).some((r) => r.line.includes("the same AI model")) ? "not reviewed, or only by the model that wrote them" : "not reviewed"}. Every change was recorded in git.`,
    );
  }
  if (technical.length > 0) {
    L.push("", "## For engineers (technical detail)", "", "_Everything above is written for non-engineers; this is the raw detail behind it._", "", ...technical.map((t) => `- \`${t.replace(/`/g, "'").replace(/\s+/g, " ").slice(0, 600)}\``));
  }
  L.push("");
  return L.join("\n");
}

/** The choices file beside a summary. */
export const choicesPathOf = (summaryPath: string): string => summaryPath.replace(/summary\.md$/, "choices.md");

/** Writes `<folder>/<runId>/summary.md` (folder `runs` unless given) and, when there is more to say about them, `choices.md` beside it; returns the summary's repo-relative path. */
export async function writeRunSummary(repoDir: string, runId: string, input: RunSummaryInput, folder = "runs"): Promise<string> {
  const rel = `${folder}/${runId}/summary.md`;
  await mkdir(repoRelToAbs(repoDir, `${folder}/${runId}`), { recursive: true });
  const choices = renderChoices(input);
  if (choices !== null) await writeFile(repoRelToAbs(repoDir, choicesPathOf(rel)), redactText(choices), "utf8");
  await writeFile(repoRelToAbs(repoDir, rel), redactText(renderRunSummary(input, choicesPathOf(rel))), "utf8");
  return rel;
}
