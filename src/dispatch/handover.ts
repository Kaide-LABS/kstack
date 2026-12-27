// The hand-over note of the turn that follows a deterministic seam check, written in code (`build.parallel.handover: "code"`, the default).
//
// After the seam checks passed, the turn that used to follow was a model turn whose whole job was to write two things: the next phase's artifact (the
// next spec, or `BUILD_COMPLETE.md` in the last phase) and the hand-over record. The record is facts: what the parts changed, their commits, what
// their own reviewers fixed, which checks Harnessify made. Harnessify holds every one of them already, so it writes the record itself.
//
//   facts      `gatherHandoverFacts`: read from git, the parts' own hand-over records (their copies under `.osa/`, or their worktrees), the part reviewers'
//              outcomes and the seam check lines. Anything it cannot establish makes it return a reason instead, and the model turn runs as it did before.
//   record     `draftRecord`: the hand-over record's draft. Every narrative field is assembled from those facts and from the parts' own notes; none is
//              invented. The draft then goes through the same steps as a model-written one (`finishTurn` in turn.ts): reconciliation against git, the
//              required reads, the next artifact, commit neutrality, continuity from the combine record, and the redacted write.
//   artifact   last phase: `BUILD_COMPLETE.md` is assembled from the same facts and committed, and no model runs (mode "code"). Any other phase: the next
//              spec needs judgment, so a model turn still runs, told what is already written and asked only for the spec (mode "record").
//
// Text that reaches a record, a file or a prompt from outside (a commit message, a part's note, a file name) is data. It is flattened to one line,
// stripped of control and direction characters, redacted, and only then clipped, so a secret can never be cut in half and left half-visible, and it
// can never start a new line of a record, a heading of the file, or an instruction of the prompt.

import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { HandoffRecord, readHandoffRecord, type FileRef } from "../domain/relay.ts";
import { getRole } from "../domain/roles.ts";
import type { TurnRequest } from "../domain/run.ts";
import { redactText } from "../util/redact.ts";
import { runProcess } from "../util/exec.ts";
import { writeDurably } from "../util/durable-write.ts";
import { handoffPath, isSafeRepoRelPath, osaDir, partCopyDir, repoRelToAbs } from "../util/paths.ts";
import { blobContentAt, changedPathsNoRenames, commitSummaries, isAncestor, revParse } from "../verify/git.ts";
import { HandoverFallbackError, type CodeRecordContext, type CodeTurn } from "./code-turn.ts";
import type { PartReviewOutcome } from "./part-reviewer.ts";
import { partName, type PartLetter } from "./parts-index.ts";

/** "code": the last phase, no model turn. "record": any other phase, a model turn that writes the next spec only; the record is still made in code. */
export type HandoverMode = "code" | "record";

/** What the plan of a handover is made of: the facts, established before the turn. */
export interface HandoverPlan {
  readonly facts: HandoverFacts;
}

/** One hand-over record of a part's builder, reduced to what the hand-over note states. Every string is already one clean line. */
export interface PartNote {
  readonly role: string;
  readonly provider: string;
  readonly status: string;
  readonly note: string;
}

export interface HandoverPart {
  readonly letter: string;
  /** The files the spec declared for the part. */
  readonly files: readonly string[];
  /** The providers that ran the part's builder turns, in order, without repeats. Empty when the run result did not say. */
  readonly builders: readonly string[];
  /** The part's own records that are in the history of the merge, oldest first. At least one, and the last is `completed`. */
  readonly notes: readonly PartNote[];
  readonly nextSteps: readonly string[];
  readonly openQuestions: readonly string[];
  /** The part's reviewer: who, what it fixed (files) and what it still reported open. */
  readonly review: { readonly reviewer: string | null; readonly fixed: readonly string[]; readonly findings: readonly string[] };
}

export interface HandoverFacts {
  readonly phase: number;
  readonly isFinalPhase: boolean;
  /** `BUILD_COMPLETE.md` or the next phase's spec path. */
  readonly artifactPath: string;
  readonly specPath: string;
  readonly babyPrdPath: string;
  readonly contextPath: string;
  readonly baseSha: string;
  readonly mergeSha: string;
  readonly parts: readonly HandoverPart[];
  /** The newest commits of the combine, up to {@link SHOWN_COMMITS}. */
  readonly commits: readonly { readonly id: string; readonly subject: string }[];
  readonly commitCount: number;
  /** Every file the combine record attests, with its hash at the merge. A file a part deleted has no hash and is not here: see `removed`. */
  readonly changed: readonly FileRef[];
  /** The files the phase deleted (git lists them between the base and the merge, the combine record cannot attest them). Absent = none. */
  readonly removed?: readonly string[];
  /** The seam checks Harnessify made, one line each (the lines the turn is told). */
  readonly seamLines: readonly string[];
  /** The suite runs beside the turn (`tailOverlap`): the turn cannot say it passed. */
  readonly suiteDeferred: boolean;
}

export type GatherResult = { readonly ok: true; readonly facts: HandoverFacts } | { readonly ok: false; readonly reason: string };

const SHOWN_COMMITS = 30;
const NOTE_MAX = 500;
const LIST_ITEM_MAX = 480;
const WORK_DONE_MAX = 3800;
const MAX_FILE_REFS = 200;
const MAX_LIST = 20;

/**
 * Text from outside as one clean line: control, line-break and direction characters become a space, runs of white space collapse, markdown and tag
 * characters (backtick, angle brackets) become an apostrophe, then secret-shaped spans are redacted, and only then is the line clipped to `max`
 * (with an ellipsis). The order matters: clipping first could cut a key in half and leave its first half readable. Pure.
 */
export function oneLine(text: string, max: number): string {
  const flat = text
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Redacted on the text as it was written first: a secret that holds a backtick or an angle bracket (`password=ab\`cd\`efg123`) no longer matches once those
  // characters are changed to an apostrophe, which ends an unquoted value. The markup characters are replaced after that, and the result is checked once more.
  const clean = redactText(redactText(flat).replace(/[`<>]/g, "'"));
  return clean.length <= max ? clean : `${clean.slice(0, Math.max(0, max - 1))}\u2026`;
}

function short(sha: string): string {
  return sha.slice(0, 12);
}

// ---------------------------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------------------------

export interface HandoverPartInput {
  readonly letter: PartLetter;
  readonly files: readonly string[];
  /** The part's worktree, when it still exists; its hand-over records are read from there when the copies under `.osa/` are missing. */
  readonly worktreePath: string | null;
  /** The run id the part's records were written under. */
  readonly phaseRunId: string;
  /** The providers of the part's builder turns, from the part's run result. */
  readonly builders: readonly string[];
}

export interface HandoverGatherInput {
  readonly repoDir: string;
  readonly osaRunId: string;
  readonly phase: number;
  readonly isFinalPhase: boolean;
  readonly artifactPath: string;
  readonly specPath: string;
  readonly babyPrdPath: string;
  readonly contextPath: string;
  /** The verified combine record of the merge. */
  readonly combine: HandoffRecord;
  readonly parts: readonly HandoverPartInput[];
  readonly partReviews: readonly PartReviewOutcome[];
  /** The seam check's own lines (`seamCheck.verified`) and whether the suite is left to run beside the turn. */
  readonly seam: { readonly verified: readonly string[]; readonly suiteDeferred: boolean };
}

/** A part's records, from the copy the combine made under `.osa/` or, failing that, from the part's worktree. Throws with the reason when a record cannot be read. */
async function partRecords(input: HandoverGatherInput, part: HandoverPartInput): Promise<HandoffRecord[]> {
  const dirs = [partCopyDir(input.repoDir, input.osaRunId, partName(input.phase, part.letter), input.phase)];
  if (part.worktreePath !== null) dirs.push(dirname(handoffPath(part.worktreePath, part.phaseRunId, input.phase, 0, "executor", "x")));
  for (const dir of dirs) {
    let names: string[];
    try {
      names = (await readdir(dir)).filter((n) => n.endsWith(".json")).sort();
    } catch {
      continue;
    }
    if (names.length === 0) continue;
    const out: HandoffRecord[] = [];
    for (const name of names) {
      try {
        out.push(await readHandoffRecord(`${dir}/${name}`));
      } catch (err) {
        throw new Error(`Part ${part.letter}'s record ${name} could not be read (${oneLine(err instanceof Error ? err.message : String(err), 160)})`);
      }
    }
    return out;
  }
  throw new Error(`Part ${part.letter} has no hand-over record to read`);
}

/**
 * Reads every fact the hand-over note states, or says why it cannot. Reads only. A fact that cannot be proven is never guessed: the reason is returned and
 * the model turn runs as before.
 */
export async function gatherHandoverFacts(input: HandoverGatherInput): Promise<GatherResult> {
  const { combine } = input;
  try {
    const paths = new Set<string>([input.babyPrdPath, input.contextPath, input.specPath, ...combine.artifacts_written.map((f) => f.path)]);
    if (paths.size > MAX_FILE_REFS) {
      return { ok: false, reason: `the record would have to list ${String(paths.size)} files as read (a record holds at most ${String(MAX_FILE_REFS)}), so it cannot attest everything the combine wrote` };
    }
    if (input.parts.length === 0) return { ok: false, reason: "the phase has no parts to state" };
    const parts: HandoverPart[] = [];
    for (const part of input.parts) {
      const all = await partRecords(input, part);
      // A record counts only when its work is in the history of the merge: a turn that was discarded keeps its file, but nothing it said holds.
      const kept: HandoffRecord[] = [];
      for (const r of all) if (r.repo.head_after === combine.repo.head_after || (await isAncestor(input.repoDir, r.repo.head_after, combine.repo.head_after))) kept.push(r);
      const last = kept.at(-1);
      if (last === undefined) return { ok: false, reason: `none of part ${part.letter}'s hand-over records is in the history of the merge` };
      if (last.status !== "completed") return { ok: false, reason: `part ${part.letter}'s last hand-over record says "${last.status}", not "completed"` };
      const review = input.partReviews.find((r) => r.letter === part.letter);
      if (review === undefined || review.kind !== "done" || !review.complete) return { ok: false, reason: `part ${part.letter} has no completed review outcome` };
      parts.push({
        letter: part.letter,
        files: part.files.map((f) => oneLine(f, 200)),
        builders: [...new Set(part.builders)],
        notes: kept.map((r) => ({ role: r.role, provider: r.provider, status: r.status, note: oneLine(r.work_done, NOTE_MAX) })),
        nextSteps: [...new Set(kept.flatMap((r) => r.next_steps))].map((t) => oneLine(t, LIST_ITEM_MAX)),
        openQuestions: [...new Set(kept.flatMap((r) => r.open_questions))].map((t) => oneLine(t, LIST_ITEM_MAX)),
        review: { reviewer: review.reviewer, fixed: review.fixed.map((f) => oneLine(f, 200)), findings: review.findings.map((f) => oneLine(f, LIST_ITEM_MAX)) },
      });
    }
    // The combine record attests only files that exist at the merge: a deleted file is a change git knows and the record does not. Counting from the record
    // alone would state fewer changed files than the phase made.
    const attested = new Set(combine.artifacts_written.map((f) => f.path));
    const removed = (await changedPathsNoRenames(input.repoDir, combine.repo.head_before, combine.repo.head_after)).filter((p) => !attested.has(p)).sort();
    const shown = combine.repo.commits.slice(0, SHOWN_COMMITS);
    const commits = (await commitSummaries(input.repoDir, shown)).map((c) => ({ id: c.id, subject: oneLine(c.subject, 160) }));
    const facts: HandoverFacts = {
      phase: input.phase,
      isFinalPhase: input.isFinalPhase,
      artifactPath: input.artifactPath,
      specPath: input.specPath,
      babyPrdPath: input.babyPrdPath,
      contextPath: input.contextPath,
      baseSha: combine.repo.head_before,
      mergeSha: combine.repo.head_after,
      parts,
      commits,
      commitCount: combine.repo.commits.length,
      changed: combine.artifacts_written.map((f) => ({ path: f.path, sha256: f.sha256 })),
      ...(removed.length > 0 ? { removed: removed.map((p) => oneLine(p, 200)) } : {}),
      seamLines: input.seam.verified.map((l) => oneLine(l, 400)),
      suiteDeferred: input.seam.suiteDeferred,
    };
    // The record itself must be buildable: the same schema a model-written record is held to, checked on the draft before any turn starts.
    const trial = HandoffRecord.safeParse(draftRecordOf(facts, input.isFinalPhase ? "code" : "record", trialContext(facts), [input.artifactPath]));
    if (!trial.success) return { ok: false, reason: `the record built from the facts is not valid: ${oneLine(trial.error.message, 300)}` };
    return { ok: true, facts };
  } catch (err) {
    return { ok: false, reason: oneLine(err instanceof Error ? err.message : String(err), 400) };
  }
}

/** What {@link draftRecordOf} reads of the turn: the request's identity, and the state around it. */
export type DraftContext = Pick<CodeRecordContext, "branch" | "headBefore" | "headAfter" | "startedAt" | "completedAt"> & { readonly req: Pick<TurnRequest, "runId" | "phase" | "turnIndex" | "provider"> };

/** A context with placeholder values for the schema check made before a turn: the real ones replace them (`reconcileHandoffRecord`). */
function trialContext(facts: HandoverFacts): DraftContext {
  const at = new Date(0).toISOString();
  return {
    req: { runId: "00000000-0000-4000-8000-000000000000", phase: facts.phase, turnIndex: 0, provider: "claude-code" },
    branch: "main",
    headBefore: facts.mergeSha,
    headAfter: facts.mergeSha,
    startedAt: at,
    completedAt: at,
  };
}

// ---------------------------------------------------------------------------------------------
// The text: work_done, the record's lists, BUILD_COMPLETE.md
// ---------------------------------------------------------------------------------------------

/** What the turn did, for the closing sentence of `work_done`. `changed` is every path the turn's own commits changed. */
interface TurnView {
  readonly mode: HandoverMode;
  readonly changed: readonly string[];
}

function listOrNone(values: readonly string[], none: string): string {
  return values.length === 0 ? none : values.join(", ");
}

function partSentence(p: HandoverPart, noteMax: number): string {
  const builders = p.builders.length === 0 ? "" : `built by ${p.builders.join(", ")}; `;
  const reviewer = p.review.reviewer === null ? "reviewed" : `reviewed by ${p.review.reviewer}`;
  const fixed = p.review.fixed.length === 0 ? "it fixed nothing" : `it fixed ${p.review.fixed.join(", ")}`;
  const last = p.notes.at(-1);
  const note = last === undefined || noteMax <= 0 ? "" : ` Its own note: "${oneLine(last.note, noteMax)}".`;
  return `Part ${p.letter} (${listOrNone(p.files, "no declared files")}): ${builders}${reviewer}; ${fixed}; ${String(p.review.findings.length)} open problem(s).${note}`;
}

/** "N file(s) changed", with how many of them were deleted when any were. */
function filesChangedText(f: HandoverFacts): string {
  const removed = f.removed?.length ?? 0;
  return `${String(f.changed.length + removed)} file(s) changed${removed > 0 ? ` (${String(removed)} deleted)` : ""}`;
}

function suiteSentence(f: HandoverFacts): string {
  return f.suiteDeferred
    ? `The full suite on ${short(f.mergeSha)} runs beside this turn, and Harnessify applies its result before the phase is accepted.`
    : "The full suite result for the merge is among the seam check lines above.";
}

function closing(f: HandoverFacts, view: TurnView): string {
  const others = view.changed.filter((p) => p !== f.artifactPath);
  const artifactIn = view.changed.includes(f.artifactPath);
  if (view.mode === "code") {
    return `No model ran in this turn: Harnessify assembled ${f.artifactPath} from these facts and committed it, and changed no other file.`;
  }
  const wrote = artifactIn ? `The model wrote the next phase's spec ${f.artifactPath} in this turn and it is committed.` : `The next phase's spec ${f.artifactPath} is not among the files this turn committed.`;
  const rest = others.length === 0 ? "This turn changed no other file." : `This turn also changed ${others.slice(0, 10).map((p) => oneLine(p, 160)).join(", ")}${others.length > 10 ? ` and ${String(others.length - 10)} more` : ""}, so the suite runs again on it.`;
  return `${wrote} ${rest} Harnessify wrote this record from the facts, and the model did not.`;
}

/** The facts as one block of text (without the closing sentence): what the model turn is told, and the body of `work_done`. */
function factsText(f: HandoverFacts, noteMax: number, commitMax: number): string {
  const lines: string[] = [
    `Phase ${String(f.phase)} was built in ${String(f.parts.length)} part(s) (${f.parts.map((p) => p.letter).join(", ")}) and combined into ${short(f.mergeSha)} (base ${short(f.baseSha)}): ${String(f.commitCount)} commit(s), ${filesChangedText(f)}.`,
    `Seam check, made in code before this turn: ${f.seamLines.map((l) => oneLine(l, 220)).join("; ")}.`,
    suiteSentence(f),
    ...f.parts.map((p) => partSentence(p, noteMax)),
  ];
  if (commitMax > 0 && f.commits.length > 0) {
    const shown = f.commits.slice(0, commitMax);
    lines.push(`Commits: ${shown.map((c) => `${c.id} ${c.subject}`).join("; ")}${f.commitCount > shown.length ? `; and ${String(f.commitCount - shown.length)} more` : ""}.`);
  }
  const steps = f.parts.reduce((n, p) => n + p.nextSteps.length, 0);
  const questions = f.parts.reduce((n, p) => n + p.openQuestions.length + p.review.findings.length, 0);
  if (steps > MAX_LIST || questions > MAX_LIST) {
    lines.push(`The parts recorded ${String(steps)} next step(s) and ${String(questions)} open question(s); this record lists the first ${String(MAX_LIST)} of each, and the rest are in the parts' own records under .osa/.`);
  }
  lines.push(`Attestation: Harnessify listed the ${String(new Set([f.babyPrdPath, f.contextPath, f.specPath, ...f.changed.map((c) => c.path)]).size)} files this turn builds on (the baby PRD, the context file, the spec and every file the combine attests) as read and hashed them at ${short(f.mergeSha)}; no model read them for this record.`);
  return lines.join(" ");
}

const NOTICE = "Harnessify wrote this record in code, from the git history, the build ledger and the parts' own hand-over records; no model wrote it.";

/** `work_done`: the notice, the facts and what the turn did, at most {@link WORK_DONE_MAX} characters. The parts' notes and the commit list shrink first. Pure. */
export function renderWorkDone(f: HandoverFacts, view: TurnView): string {
  for (const [noteMax, commitMax] of [[NOTE_MAX, 8], [300, 4], [160, 0], [80, 0], [0, 0]] as const) {
    const text = `${NOTICE} ${factsText(f, noteMax, commitMax)} ${closing(f, view)}`;
    if (text.length <= WORK_DONE_MAX) return text;
  }
  return `${`${NOTICE} ${factsText(f, 0, 0)}`.slice(0, WORK_DONE_MAX - 300)}\u2026 ${closing(f, view)}`.slice(0, WORK_DONE_MAX);
}

/** The facts as the model turn is told them: the same text as `work_done`, with no closing sentence. Pure. */
export function renderFactsForPrompt(f: HandoverFacts): string {
  return `${NOTICE} ${factsText(f, 300, 8)}`.slice(0, WORK_DONE_MAX);
}

function prefixed(letter: string, texts: readonly string[]): string[] {
  return texts.map((t) => `Part ${letter}: ${t}`);
}

function capList(values: readonly string[], max: number, max_len: number): string[] {
  const out = values.slice(0, max).map((v) => oneLine(v, max_len));
  return out.filter((v) => v !== "");
}

/**
 * The hand-over record's draft for the turn. Every field is a fact or assembled from facts: the identity and clock of the turn, the paths read (the three
 * the guards require, plus every file the combine record attests, which the next turn's continuity check needs), the paths written (what the turn's commits
 * changed, the artifact first), `completed` with no halt, and the notes and lists from the parts' own records. Hashes and `repo` are placeholders that
 * `reconcileHandoffRecord` replaces with ground truth. Pure.
 */
export function draftRecordOf(f: HandoverFacts, mode: HandoverMode, ctx: DraftContext, changed: readonly string[]): HandoffRecord {
  const zero = "0".repeat(64);
  const readPaths = [...new Set([f.babyPrdPath, f.contextPath, f.specPath, ...f.changed.map((c) => c.path)])];
  const written = [f.artifactPath, ...changed.filter((p) => p !== f.artifactPath && isSafeRepoRelPath(p))].slice(0, MAX_FILE_REFS);
  const nextSteps = capList(f.parts.flatMap((p) => prefixed(p.letter, p.nextSteps)), MAX_LIST, 500);
  const questions = capList(f.parts.flatMap((p) => [...prefixed(p.letter, p.openQuestions), ...prefixed(p.letter, p.review.findings)]), MAX_LIST, 500);
  const tier = getRole("reviewer").tier;
  return {
    schema_version: 1,
    run_id: ctx.req.runId,
    phase: ctx.req.phase,
    turn_index: ctx.req.turnIndex,
    role: "reviewer",
    provider: ctx.req.provider,
    model_tier: tier,
    started_at: ctx.startedAt,
    completed_at: ctx.completedAt,
    repo: { branch: ctx.branch, head_before: ctx.headBefore, head_after: ctx.headAfter, commits: [ctx.headAfter] },
    spec_ref: { path: f.specPath, sha256: zero },
    artifacts_read: readPaths.map((path) => ({ path, sha256: zero })),
    artifacts_written: written.map((path) => ({ path, sha256: zero })),
    status: "completed",
    work_done: renderWorkDone(f, { mode, changed }),
    next_steps: nextSteps,
    open_questions: questions,
    halt: null,
  };
}

/** `BUILD_COMPLETE.md`: the final phase's completion record, assembled from the facts. Every outside text is one clean line. Pure. */
export function renderBuildComplete(f: HandoverFacts): string {
  const L: string[] = [
    "# Build complete",
    "",
    "Harnessify assembled this file from the git history, the parts' own hand-over records and the checks it made in code. No model wrote it. It records facts; it is not a review.",
    "",
    `- Final phase: ${String(f.phase)}`,
    `- Merge commit: ${f.mergeSha} (base ${f.baseSha})`,
    `- Parts: ${f.parts.map((p) => p.letter).join(", ")}`,
    `- Commits in the phase: ${String(f.commitCount)}`,
    `- Files changed in the phase: ${String(f.changed.length + (f.removed?.length ?? 0))}${(f.removed?.length ?? 0) > 0 ? ` (${String(f.removed?.length ?? 0)} deleted)` : ""}`,
    "",
    "## Parts",
  ];
  for (const p of f.parts) {
    L.push("", `### Part ${p.letter}`, `- Declared files: ${listOrNone(p.files, "none")}`);
    if (p.builders.length > 0) L.push(`- Built by: ${p.builders.join(", ")}`);
    L.push(`- Reviewed by: ${p.review.reviewer ?? "its reviewer"}; fixed: ${listOrNone(p.review.fixed, "nothing")}; open problems: ${String(p.review.findings.length)}`);
    L.push("- The part's own notes:");
    for (const n of p.notes) L.push(`  - (${n.provider}, ${n.role}, ${n.status}) ${n.note}`);
  }
  L.push("", "## Checks Harnessify made before this file", ...f.seamLines.map((l) => `- ${l}`));
  L.push("", "## Test suite", `- ${suiteSentence(f)}`);
  const listed = [...f.changed.map((c) => `- ${oneLine(c.path, 200)}`), ...(f.removed ?? []).map((p) => `- ${oneLine(p, 200)} (deleted)`)];
  L.push("", "## Files changed in the phase", ...listed.slice(0, 100));
  if (listed.length > 100) L.push(`- and ${String(listed.length - 100)} more`);
  L.push("", "## Commits", ...f.commits.map((c) => `- ${c.id} ${c.subject}`));
  if (f.commitCount > f.commits.length) L.push(`- and ${String(f.commitCount - f.commits.length)} more`);
  const steps = f.parts.flatMap((p) => prefixed(p.letter, p.nextSteps));
  const questions = f.parts.flatMap((p) => [...prefixed(p.letter, p.openQuestions), ...prefixed(p.letter, p.review.findings)]);
  L.push("", "## Left open by the parts", "", "Next steps they recorded:", ...(steps.length === 0 ? ["- none"] : steps.map((s) => `- ${s}`)));
  L.push("", "Open questions they recorded:", ...(questions.length === 0 ? ["- none"] : questions.map((q) => `- ${q}`)));
  // The text is already clean line by line; redacting the whole file once more also covers a secret that only the joining of two lines forms.
  return `${redactText(L.join("\n"))}\n`;
}

// ---------------------------------------------------------------------------------------------
// The turn
// ---------------------------------------------------------------------------------------------

const GIT_TIMEOUT_MS = 60_000;

async function git(repoDir: string, args: readonly string[]) {
  return runProcess({ command: "git", args, cwd: repoDir, timeoutMs: GIT_TIMEOUT_MS });
}

/** The neutral message of the commit Harnessify makes for the last phase's `BUILD_COMPLETE.md`. Fixed prose and ids only: no text from outside, no attribution. */
export function handoverCommitMessage(req: Pick<TurnRequest, "runId" | "phase" | "turnIndex" | "provider" | "archetype">, artifactPath: string): string {
  return [
    `chore: write ${artifactPath} for phase ${String(req.phase)} from the build record`,
    "",
    "Harnessify assembled this file from the git history, the parts' own hand-over records and the checks it made in code.",
    "No model was called for this commit.",
    "",
    `run-id: ${req.runId}`,
    `phase: ${String(req.phase)}`,
    `turn-index: ${String(req.turnIndex)}`,
    `archetype: ${req.archetype}`,
    "",
  ].join("\n");
}

/** The text of the file the code-made turn is about to write, kept with the run: it proves later that an uncommitted one is KStack's own. */
function ownArtifactPath(repoDir: string, runId: string): string {
  return `${osaDir(repoDir)}/runs/${runId}/own-artifact.md`;
}

/**
 * Takes away the file of a code-made turn that was killed between writing it and committing it: it says the build is complete, which it is not, and it would
 * stop the build from being carried on. Only a file that is not in HEAD and holds nothing but what KStack wrote in one of these runs (or the first part of
 * it) is taken away; any other stays. The turn is made again and writes it anew. True when a file was taken away.
 */
export async function takeBackUncommittedArtifact(repoDir: string, artifactPath: string, runIds: readonly string[]): Promise<boolean> {
  const abs = repoRelToAbs(repoDir, artifactPath);
  const found = await readFile(abs, "utf8").catch(() => null);
  if (found === null || (await blobContentAt(repoDir, "HEAD", artifactPath)) !== null) return false;
  const own = await Promise.all(runIds.map((id) => readFile(ownArtifactPath(repoDir, id), "utf8").catch(() => null)));
  if (!own.some((text) => text !== null && text.startsWith(found))) return false;
  await git(repoDir, ["reset", "-q", "HEAD", "--", artifactPath]);
  await rm(abs, { force: true });
  return true;
}

export interface CodeTurnHooks {
  /** Tests only: runs once the file is written and before it is committed. A throw here is a kill: nothing is committed or cleaned up. */
  readonly beforeCommit?: () => void | Promise<void>;
  /** Tests only: runs once the file is committed and before the record is written. A throw here is a kill. */
  readonly afterCommit?: () => void | Promise<void>;
}

/**
 * The turn Harnessify does itself, or the record of a turn a model did, from the established facts. With `mode` "code" (the last phase) `work` writes
 * `BUILD_COMPLETE.md` and commits just that file; a refusal by git (a hook, no identity) is cleaned up, so nothing is left, and is thrown as a
 * {@link HandoverFallbackError} for the run loop to run the model turn instead.
 */
export function codeTurnFor(facts: HandoverFacts, mode: HandoverMode, hooks: CodeTurnHooks = {}): CodeTurn {
  const record = async (ctx: CodeRecordContext): Promise<HandoffRecord> => {
    // A record names files of the project only.
    const changed = (await changedPathsNoRenames(ctx.req.repoDir, ctx.headBefore, ctx.headAfter)).filter((p) => !p.startsWith("../"));
    return draftRecordOf(facts, mode, ctx, changed);
  };
  if (mode === "record") return { record };
  return {
    record,
    work: async (req) => {
      const abs = repoRelToAbs(req.repoDir, facts.artifactPath);
      const before = await revParse(req.repoDir, "HEAD");
      const text = renderBuildComplete(facts);
      await writeDurably(ownArtifactPath(req.repoDir, req.runId), text);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text, "utf8");
      await hooks.beforeCommit?.();
      const undo = async (): Promise<void> => {
        await git(req.repoDir, ["reset", "-q", before, "--", facts.artifactPath]);
        await rm(abs, { force: true });
      };
      const added = await git(req.repoDir, ["add", "--", facts.artifactPath]);
      if (added.exitCode !== 0) {
        await undo();
        throw new HandoverFallbackError(`git add refused ${facts.artifactPath}: ${oneLine(added.stderr, 200)}`);
      }
      const committed = await git(req.repoDir, ["commit", "--quiet", "-m", handoverCommitMessage(req, facts.artifactPath), "--", facts.artifactPath]);
      if (committed.exitCode !== 0) {
        await undo();
        throw new HandoverFallbackError(`git commit refused ${facts.artifactPath}: ${oneLine(committed.stderr || committed.stdout, 200)}`);
      }
      await hooks.afterCommit?.();
    },
  };
}
