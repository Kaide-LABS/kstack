// The spec discussion's rules, all pure: who attacks whom, how each point is settled by code with any number of debaters, the checks of the written
// spec against what was settled, the criteria code adds, the cap on risky assumptions, the paper estimate and the choice of seats.
// No model calls, no files. Design: docs/osa/spec-discussion-v2.md sections 3.3, 4.6, 7 and 12.

import { planPartSplit, parseDeclaredFiles, normaliseDeclaredPath } from "../dispatch/part-split.ts";
import { classifyModel, compareModels, isDearer, knownModels } from "../adapters/model-classes.ts";
import type { Seat } from "../domain/independence.ts";
import type { ProviderId } from "../domain/run.ts";
import { findSpecDirectives } from "./untrusted.ts";
import { oneLine, splitAssumption, standardAssumption } from "./spec-risky.ts";
import {
  MIN_EVIDENCE_CHARS,
  POINTS,
  UNSAFE_FILE_ENTRY,
  RISK_CLASSES,
  type AnswerKind,
  type ContractItem,
  type DebateAssumption,
  type DebatePart,
  type DefendReply,
  type PointId,
  type Proposal,
  type RiskClass,
  type Severity,
} from "./spec-discussion-schemas.ts";

// ---- boards, attacks, rotation --------------------------------------------------------------------------------------------------

/** A debater's plan: one proposal per point (after any revision), and what it decided where the request was silent. */
export interface DebaterBoard {
  /** 0-based position in the list of debaters. Shown as `D<n+1>`. */
  readonly debater: number;
  readonly proposals: Readonly<Record<PointId, Proposal>>;
  readonly assumptions: readonly DebateAssumption[];
}

/** `D1`, `D2`, ... for the debater at `index`. */
export function debaterLabel(index: number): string {
  return `D${String(index + 1)}`;
}

/** One attack, as the code keeps it. `answer` is null until the attacked debater has answered (or never, if it was not asked or could not). */
export interface AttackRecord {
  readonly id: string;
  /** The debater who attacked. */
  readonly from: number;
  /** The debater whose plan was attacked. */
  readonly to: number;
  readonly point: PointId;
  readonly severity: Severity;
  readonly scenario: string;
  readonly test: string;
  readonly answer: { readonly kind: AnswerKind; readonly evidence: string } | null;
}

/**
 * The fixed rotation: the debaters still in the discussion, in order, form a ring and each attacks the NEXT one's plan. Every plan is attacked once and
 * every debater makes one attack call, so the cost of this step grows with the number of debaters, not with its square. With two debaters each attacks the
 * other. With one debater left there is nothing to attack (null). Pure.
 */
export function attackTarget(active: readonly number[], attacker: number): number | null {
  const at = active.indexOf(attacker);
  if (at === -1 || active.length < 2) return null;
  return active[(at + 1) % active.length] ?? null;
}

/** The ids the attacks of `from` are given, in order: `A<from+1>-<n>`. */
export function attackId(from: number, n: number): string {
  return `A${String(from + 1)}-${String(n)}`;
}

/** Whether an answer deals with its attack. An acceptance does (it brings a revised proposal). A rebuttal or split without evidence counts as no answer. */
export function answerStands(answer: AttackRecord["answer"]): boolean {
  if (answer === null) return false;
  return answer.kind === "accept" || answer.evidence.trim().length >= MIN_EVIDENCE_CHARS;
}

/** The board after a debater's defence: each revised proposal replaces the one it revises. Pure. */
export function applyDefence(board: DebaterBoard, reply: DefendReply): DebaterBoard {
  const proposals: Record<PointId, Proposal> = { ...board.proposals };
  for (const a of reply.answers) if (a.revised !== undefined) proposals[a.revised.point] = a.revised;
  return { ...board, proposals };
}

// ---- names shared by the parts ---------------------------------------------------------------------------------------------------

const SPAN = /`([^`\n]{1,160})`/g;
const MIN_NAME = 3;

/** The identifier at the start of a backticked span or contract name: `countWords(text)` gives `countWords`, `src/a.js` gives `src/a.js`. Null when there is none. */
function nameHead(span: string): string | null {
  const m = /^[A-Za-z_$@][\w$@./-]*/.exec(span.trim());
  const head = (m?.[0] ?? "").replace(/[./-]+$/, "");
  return head.length >= MIN_NAME ? head : null;
}

/** The names (backticked identifiers) a text mentions. Pure. */
export function namesIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(SPAN)) {
    const head = nameHead(m[1] ?? "");
    if (head !== null) out.add(head);
  }
  return out;
}

/** What each part of a board says about itself: what it builds (P1) and the tests it owns (P3). */
function partText(board: DebaterBoard, part: DebatePart): string {
  return `${board.proposals.P1.parts?.[part] ?? ""}\n${board.proposals.P3.tests?.[part] ?? ""}`;
}

/** The names a board's contract lists (P2). */
function contractNames(board: DebaterBoard): Set<string> {
  const out = new Set<string>();
  for (const c of board.proposals.P2.contract ?? []) {
    const head = nameHead(c.name);
    if (head !== null) out.add(head);
  }
  return out;
}

/** The names that BOTH parts of the board's plan mention and its contract does not list. Fewer is a more complete contract. Pure. */
export function unlistedSharedNames(board: DebaterBoard): string[] {
  const a = namesIn(partText(board, "A"));
  const b = namesIn(partText(board, "B"));
  const listed = contractNames(board);
  return [...a].filter((n) => b.has(n) && !listed.has(n)).sort();
}

const COMMAND = /^\s*(?:pytest\b|(?:npm|npx|pnpm|yarn|bun|deno|node|cargo|go|dotnet|mvn|gradle|make|python3?|ruby|php|bash|sh)\s+(?:-{1,2}\w|test\b|run\b|build\b|check\b|verify\b|[\w./-]+\.(?:c?js|mjs|ts|py|rb|php|rs|go|sh)\b))/i;
const TEST_FILE = /(?:\.test\.|\.spec\.|_test\.|test_[\w-]+\.|\/tests?\/)/i;

/** Whether a proof names something that can be run or opened: a backticked command, a test file, or a command word at the start. Pure. */
export function isFalsifiableProof(proof: string): boolean {
  return [...proof.matchAll(SPAN)].some((m) => COMMAND.test(m[1] ?? "") || TEST_FILE.test(m[1] ?? "")) || COMMAND.test(proof) || TEST_FILE.test(proof);
}

/** How many of a board's three proofs are falsifiable. */
export function falsifiableProofs(board: DebaterBoard): number {
  return POINTS.filter((p) => isFalsifiableProof(board.proposals[p].proof)).length;
}

// ---- settling a point ------------------------------------------------------------------------------------------------------------

/** The rule that decided a point: the last rule that left one proposal, or `tie` when none did and the writer chooses. */
export type SettleRule = "only-one" | "blocker" | "not-independent" | "complete-contract" | "proof" | "tie";

/** What became of one point. */
export interface PointSettlement {
  readonly point: PointId;
  /** The debater whose proposal is binding. Null when the writer chooses among `tied`. */
  readonly winner: number | null;
  /** The debaters whose proposals tied. The writer chooses one and tags the choice [defaulted] with a reason. Empty when `winner` is set. */
  readonly tied: readonly number[];
  readonly rule: SettleRule;
  /** The debaters whose proposal lost the point to a blocker that stood. */
  readonly eliminated: readonly { readonly debater: number; readonly reason: string }[];
  /** P1 only: set when the parts are settled as not independent, with the reason of the debater who said so. */
  readonly notIndependent: { readonly by: number; readonly reason: string } | null;
  /** P2 only: contract items that other debaters listed and the winner did not. Not binding; the writer may take them over. */
  readonly alsoRaised: readonly ContractItem[];
  readonly notes: readonly string[];
}

/** The files of a P1 proposal as the text planPartSplit reads. */
function declaredSpec(files: { readonly A: readonly string[]; readonly B: readonly string[] }): string {
  return ["## Part A", `Files: ${files.A.join(", ")}`, "", "## Part B", `Files: ${files.B.join(", ")}`, ""].join("\n");
}

/** Whether a P1 proposal gives a split that planPartSplit accepts for parts built at the same time. Pure. */
export function splitIsAccepted(p: Proposal): boolean {
  if (p.files === undefined) return false;
  // An entry with a line break or a separator would be read as more than the one path it is (a second line is ignored by the reader, so an overlap could hide in it).
  if ([...p.files.A, ...p.files.B].some((f) => UNSAFE_FILE_ENTRY.test(f))) return false;
  return planPartSplit(declaredSpec(p.files)).parallel;
}

/**
 * Settles one point among the debaters' final proposals. Code only, no vote and no control seat, for any number of debaters. In this order; the first
 * rule that leaves one proposal decides:
 *   1. A blocker that stands removes its proposal: an attack of severity `blocker` that was not answered, or whose rebuttal had no evidence.
 *      When every proposal has one, none is removed (and the note says so).
 *   2. (P1 only) "Parts are not independent." stands unless a surviving proposal gives a split that `planPartSplit` accepts. A refused parallel claim
 *      costs time; a false one costs a build, so the doubt goes to building in turn.
 *   3. The proposal whose plan leaves the fewest names unlisted that both its parts mention (`unlistedSharedNames`).
 *   4. The plan with the most falsifiable proofs (`falsifiableProofs`).
 *   5. Still tied: no winner; the writer chooses among the tied proposals.
 * Rules 3 and 4 judge each debater's whole plan, so a debater's three proposals are compared the same way. Pure.
 */
export function settlePoint(point: PointId, boards: readonly DebaterBoard[], attacks: readonly AttackRecord[]): PointSettlement {
  const notes: string[] = [];
  const eliminated: { debater: number; reason: string }[] = [];
  const byDebater = new Map(boards.map((b) => [b.debater, b]));
  let candidates = boards.map((b) => b.debater);
  const decided = (rule: SettleRule, winner: number, extra: Partial<PointSettlement> = {}): PointSettlement => finish(point, byDebater, { point, winner, tied: [], rule, eliminated, notIndependent: null, alsoRaised: [], notes, ...extra });

  if (candidates.length === 1) return decided("only-one", candidates[0] as number);

  // 1. A standing blocker removes the proposal it hit.
  const blocked = candidates.filter((d) => attacks.some((a) => a.to === d && a.point === point && a.severity === "blocker" && !answerStands(a.answer)));
  if (blocked.length > 0 && blocked.length < candidates.length) {
    for (const d of blocked) eliminated.push({ debater: d, reason: "a blocker against it was not answered with evidence" });
    candidates = candidates.filter((d) => !blocked.includes(d));
    if (candidates.length === 1) return decided("blocker", candidates[0] as number);
  } else if (blocked.length === candidates.length) {
    notes.push("Every proposal had a blocker that stood, so none was removed for it.");
  }

  // 2. P1: "not independent" stands unless a concrete split is accepted by planPartSplit.
  if (point === "P1") {
    const says = candidates.filter((d) => byDebater.get(d)?.proposals.P1.notIndependent !== undefined);
    if (says.length > 0) {
      const splits = candidates.filter((d) => splitIsAccepted(byDebater.get(d)?.proposals.P1 as Proposal));
      if (splits.length === 0) {
        const by = says[0] as number;
        const reason = byDebater.get(by)?.proposals.P1.notIndependent?.reason ?? "";
        return decided("not-independent", by, { notIndependent: { by, reason } });
      }
      notes.push(`${says.map(debaterLabel).join(", ")} said the parts are not independent, but ${splits.map(debaterLabel).join(", ")} gave a split that is accepted, so the split is kept.`);
      candidates = splits;
      if (candidates.length === 1) return decided("not-independent", candidates[0] as number);
    }
  }

  // 3. The most complete contract: fewest names both parts mention that the contract does not list.
  const unlisted = new Map(candidates.map((d) => [d, unlistedSharedNames(byDebater.get(d) as DebaterBoard).length]));
  const fewest = Math.min(...unlisted.values());
  candidates = candidates.filter((d) => unlisted.get(d) === fewest);
  if (candidates.length === 1) return decided("complete-contract", candidates[0] as number);

  // 4. More falsifiable proof.
  const proofs = new Map(candidates.map((d) => [d, falsifiableProofs(byDebater.get(d) as DebaterBoard)]));
  const most = Math.max(...proofs.values());
  candidates = candidates.filter((d) => proofs.get(d) === most);
  if (candidates.length === 1) return decided("proof", candidates[0] as number);

  // 5. Tied: the writer chooses among these.
  return finish(point, byDebater, { point, winner: null, tied: candidates, rule: "tie", eliminated, notIndependent: null, alsoRaised: [], notes });
}

/** Adds what only a decided point knows: for P2, the contract items the other proposals had and the winner lacked. */
function finish(point: PointId, byDebater: ReadonlyMap<number, DebaterBoard>, s: PointSettlement): PointSettlement {
  if (point !== "P2" || s.winner === null) return s;
  const winnerNames = contractNames(byDebater.get(s.winner) as DebaterBoard);
  const seen = new Set<string>();
  const raised: ContractItem[] = [];
  for (const d of byDebater.keys()) {
    if (d === s.winner) continue;
    for (const item of byDebater.get(d)?.proposals.P2.contract ?? []) {
      const head = nameHead(item.name);
      if (head === null || winnerNames.has(head) || seen.has(head)) continue;
      seen.add(head);
      raised.push(item);
    }
  }
  return { ...s, alsoRaised: raised };
}

/** All three points settled. Pure. */
export function settleAll(boards: readonly DebaterBoard[], attacks: readonly AttackRecord[]): Record<PointId, PointSettlement> {
  return { P1: settlePoint("P1", boards, attacks), P2: settlePoint("P2", boards, attacks), P3: settlePoint("P3", boards, attacks) };
}

// ---- checking the written spec ---------------------------------------------------------------------------------------------------

const HEADING = /^(#{1,6})\s/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** The text under the first heading whose line matches `heading` (outside code fences), up to the next heading of the same or a higher level. Null when there is none. Pure. */
export function sectionText(specMd: string, heading: RegExp): string | null {
  const lines = specMd.split(/\r?\n/);
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const mark = FENCE.exec(line);
    if (mark !== null) {
      const ticks = mark[1] as string;
      if (fence === null) fence = ticks;
      else if (ticks.startsWith(fence)) fence = null;
      continue;
    }
    if (fence !== null || !heading.test(line.trim())) continue;
    const level = (HEADING.exec(line.trim())?.[1] ?? "").length;
    const body: string[] = [];
    let inner: string | null = null;
    for (const next of lines.slice(i + 1)) {
      const m = FENCE.exec(next);
      if (m !== null) {
        const ticks = m[1] as string;
        if (inner === null) inner = ticks;
        else if (ticks.startsWith(inner)) inner = null;
      } else if (inner === null) {
        const h = HEADING.exec(next);
        if (h !== null && (h[1] ?? "").length <= level) break;
      }
      body.push(next);
    }
    return body.join("\n");
  }
  return null;
}

const CONTRACT_HEADING = /^#{1,6}\s*Contract\s+between\s+parts\s*:?\s*$/i;
const partHeading = (letter: DebatePart): RegExp => new RegExp(`^#{1,6}\\s*Part\\s+${letter}\\b`, "i");

/** What was settled that the written spec is checked against. */
export interface SettledForChecks {
  /** P1: the settled files per part; null when P1 was settled as not independent or left to the writer. */
  readonly files: { readonly A: readonly string[]; readonly B: readonly string[] } | null;
  /** P1: settled as not independent. */
  readonly notIndependent: boolean;
  /** P1 was tied and the writer chose: nothing to compare the spec with. */
  readonly p1Open: boolean;
  /** P2: the settled contract; empty when P2 was tied (the writer chose) or the parts share nothing. */
  readonly contract: readonly ContractItem[];
}

export interface SpecCheck {
  readonly id: "C1" | "C2" | "C3";
  readonly ok: boolean;
  readonly problems: readonly string[];
  /** C1 and C2 can send the spec to repair. C3 is advisory first (the old N1: a text rule with false positives). */
  readonly advisory: boolean;
}

function filesKey(files: readonly string[]): string {
  return files.map((f) => normaliseDeclaredPath(f)?.toLowerCase() ?? `?${f}`).sort().join("\n");
}

/**
 * The checks of the written spec against what was settled (design 4.6). C1: every settled contract item is named, backticked, in the Contract section
 * (anywhere in the spec when parts are not built at once, since no Contract section is then asked for). C2: the `Files:` lines are the settled ones, and a
 * settled "not independent" is what the spec says (only when the parts are declared at all, `requireFiles`). C3 (advisory): each item's name also appears in
 * the section of the part that owns it. A check with nothing settled to compare with passes. Pure.
 */
export function checkWrittenSpec(specMd: string, settled: SettledForChecks, opts: { readonly requireFiles: boolean }): SpecCheck[] {
  const c1: string[] = [];
  const c2: string[] = [];
  const c3: string[] = [];
  const contractBody = opts.requireFiles ? sectionText(specMd, CONTRACT_HEADING) : specMd;
  if (settled.contract.length > 0 && !settled.notIndependent) {
    if (contractBody === null) c1.push("the spec has no 'Contract between parts' section");
    else {
      const named = namesIn(contractBody);
      for (const item of settled.contract) {
        const head = nameHead(item.name);
        if (head !== null && !named.has(head)) c1.push(`the contract item \`${head}\` is not named (in backticks) in the Contract section`);
      }
    }
    for (const item of settled.contract) {
      const head = nameHead(item.name);
      const owner = sectionText(specMd, partHeading(item.owner));
      if (head !== null && owner !== null && !owner.includes(head)) c3.push(`\`${head}\` is in the Contract but Part ${item.owner}, which owns it, does not mention it`);
    }
  }
  if (opts.requireFiles && !settled.p1Open) {
    const plan = planPartSplit(specMd);
    if (settled.notIndependent) {
      if (plan.parallel) c2.push("the parts were settled as not independent, but the spec declares parts that are built at the same time");
    } else if (settled.files !== null) {
      const read = parseDeclaredFiles(specMd);
      if (!read.ok) c2.push(`the spec's Files lines cannot be read: ${read.reason}`);
      else {
        for (const letter of ["A", "B"] as const) {
          const declared = read.parts.find((p) => p.letter === letter);
          if (declared === undefined || filesKey(declared.files) !== filesKey(settled.files[letter])) c2.push(`Part ${letter}'s Files line is not the settled one (${settled.files[letter].join(", ")})`);
        }
        if (read.parts.length > 2) c2.push(`the spec has ${String(read.parts.length)} parts; the settled split has two`);
      }
    }
  }
  return [
    { id: "C1", ok: c1.length === 0, problems: c1, advisory: false },
    { id: "C2", ok: c2.length === 0, problems: c2, advisory: false },
    { id: "C3", ok: c3.length === 0, problems: c3, advisory: true },
  ];
}

/** What the checks need, taken from the settlements. */
export function settledForChecks(s: Record<PointId, PointSettlement>, boards: readonly DebaterBoard[]): SettledForChecks {
  const board = (d: number | null): DebaterBoard | undefined => (d === null ? undefined : boards.find((b) => b.debater === d));
  const p1 = s.P1;
  const files = p1.winner !== null && p1.notIndependent === null ? (board(p1.winner)?.proposals.P1.files ?? null) : null;
  return {
    files,
    notIndependent: p1.notIndependent !== null,
    p1Open: p1.winner === null,
    contract: board(s.P2.winner)?.proposals.P2.contract ?? [],
  };
}

/** The sentence an unmet statement of the contract rule adds to a warning. */
export function describeChecks(checks: readonly SpecCheck[]): string[] {
  return checks.filter((c) => !c.ok).flatMap((c) => c.problems.map((p) => `${c.id}${c.advisory ? " (advisory)" : ""}: ${p}`));
}

// ---- criteria that code adds -----------------------------------------------------------------------------------------------------

/** At most this many criteria come from the discussion (red team F-06: speculative attacks must not become run-failing requirements). */
export const MAX_DISCUSSION_CRITERIA = 5;

/** The first number a discussion criterion takes. The implication agent and the red team number theirs from S1 and R1, so the ids never collide. */
export const DISCUSSION_CRITERION_BASE = 101;

export interface DiscussionCriteria {
  /** The `S<n>.` lines, in order. */
  readonly lines: readonly string[];
  /** The attacks they came from. */
  readonly used: readonly AttackRecord[];
  /** Every other attack, kept in the ledger as an unchecked risk with the reason it is not a criterion. */
  readonly risks: readonly { readonly attack: AttackRecord; readonly why: string }[];
}

/**
 * The criteria code adds from the discussion: only a blocker that the attacked debater ACCEPTED and that comes with a test, at most
 * {@link MAX_DISCUSSION_CRITERIA}, numbered from {@link DISCUSSION_CRITERION_BASE}. A line that holds a directive no legitimate spec holds (see
 * `findSpecDirectives`) is not written. Every other attack goes to `risks`. Pure.
 */
export function discussionCriteria(attacks: readonly AttackRecord[], prdMarkdown: string): DiscussionCriteria {
  const lines: string[] = [];
  const used: AttackRecord[] = [];
  const risks: { attack: AttackRecord; why: string }[] = [];
  const seen = new Set<string>();
  const ordered = [...attacks].sort((a, b) => POINTS.indexOf(a.point) - POINTS.indexOf(b.point) || a.id.localeCompare(b.id));
  for (const a of ordered) {
    if (a.severity !== "blocker") {
      risks.push({ attack: a, why: `${a.severity}, not a blocker` });
      continue;
    }
    if (a.answer?.kind !== "accept") {
      risks.push({ attack: a, why: a.answer === null ? "a blocker nobody answered" : "a blocker that was rebutted, not accepted" });
      continue;
    }
    const key = oneLine(a.test).toLowerCase();
    if (seen.has(key)) {
      risks.push({ attack: a, why: "the same test as an earlier criterion" });
      continue;
    }
    if (used.length >= MAX_DISCUSSION_CRITERIA) {
      risks.push({ attack: a, why: `over the limit of ${String(MAX_DISCUSSION_CRITERIA)} criteria from the discussion` });
      continue;
    }
    const line = `S${String(DISCUSSION_CRITERION_BASE + used.length)}. ${oneLine(a.scenario).replace(/[_]+\(/g, "(")} Check: ${oneLine(a.test).replace(/[_]+\(/g, "(")} _(${a.point}, accepted blocker from ${debaterLabel(a.from)})_`;
    if (findSpecDirectives(line, prdMarkdown).length > 0) {
      risks.push({ attack: a, why: "its text held a directive that no legitimate spec holds" });
      continue;
    }
    seen.add(key);
    used.push(a);
    lines.push(line);
  }
  return { lines, used, risks };
}

/** The section code appends to the spec for these criteria, or null when there are none. Pure. */
export function renderDiscussionCriteria(lines: readonly string[]): string | null {
  if (lines.length === 0) return null;
  return [
    "## Discussion findings",
    "",
    "Found when the debaters attacked each other's plans before this spec was written. This section only adds to the spec; the locked PRD is unchanged.",
    "",
    "### Additional acceptance criteria",
    "",
    ...lines,
  ].join("\n");
}

// ---- risky assumptions: merge and cap (design section 7) -----------------------------------------------------------------------

/** At most this many risky assumptions stay risky, unless they are of the three classes that are never downgraded. */
export const MAX_RISKY = 5;

const CLASS_ORDER: readonly RiskClass[] = RISK_CLASSES;
/** Data loss, security and money are never downgraded: the cap must not hide what they depend on. */
const NEVER_DOWNGRADED: ReadonlySet<RiskClass> = new Set(["data-loss", "security", "money"]);

function normalised(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export interface MergedAssumption {
  readonly text: string;
  readonly tag: "risky" | "safe" | "defaulted";
  readonly riskClass: RiskClass | null;
  /** The debaters who raised it. */
  readonly raisedBy: readonly number[];
}

/** The debaters' assumptions with equal text (case, spacing and punctuation ignored) merged into one: the highest tag, the first class, every raiser. Pure. */
export function mergeDebaterAssumptions(boards: readonly DebaterBoard[]): MergedAssumption[] {
  const rank = { safe: 0, defaulted: 1, risky: 2 } as const;
  const merged = new Map<string, MergedAssumption>();
  for (const b of boards) {
    for (const a of b.assumptions) {
      const key = normalised(a.text);
      if (key === "") continue;
      const was = merged.get(key);
      if (was === undefined) {
        merged.set(key, { text: oneLine(a.text), tag: a.tag, riskClass: a.riskClass ?? null, raisedBy: [b.debater] });
        continue;
      }
      const higher = rank[a.tag] > rank[was.tag];
      merged.set(key, { text: was.text, tag: higher ? a.tag : was.tag, riskClass: was.riskClass ?? (a.riskClass ?? null), raisedBy: was.raisedBy.includes(b.debater) ? was.raisedBy : [...was.raisedBy, b.debater] });
    }
  }
  return [...merged.values()];
}

export interface CappedAssumptions {
  /** The debaters' items to add to the spec's list, in standard form (`[tag] text`), in a fixed order. */
  readonly items: readonly string[];
  /** The items that were risky and are now `[defaulted]`, with their original text. */
  readonly downgraded: readonly string[];
  readonly riskyKept: number;
}

/**
 * The debaters' assumptions, ready to add to the spec's list. At most {@link MAX_RISKY} risky items in all, counting the writer's own: a debater's risky item
 * past that, whose class is not data loss, security or money, becomes `[defaulted]` and keeps its sentence ("was risky (<class>): ..."). Those three classes
 * are never downgraded, so the cap can be exceeded by them. The writer's own items, whose class is unknown, are never changed. Rank: raised by more
 * debaters, then class order (the order of RISK_CLASSES), then text. Items the writer's list already holds (same normalised text) are left out. Pure.
 */
export function capDiscussionAssumptions(merged: readonly MergedAssumption[], writerItems: readonly string[], cap: number = MAX_RISKY): CappedAssumptions {
  const writerTexts = new Set(writerItems.map((raw) => normalised(splitAssumption(raw).text)));
  const writerRisky = writerItems.filter((raw) => splitAssumption(raw).tag !== "safe" && splitAssumption(raw).tag !== "defaulted").length;
  const fresh = merged.filter((m) => !writerTexts.has(normalised(m.text)));
  const classRank = (c: RiskClass | null): number => (c === null ? CLASS_ORDER.length : CLASS_ORDER.indexOf(c));
  const risky = fresh.filter((m) => m.tag === "risky").sort((a, b) => b.raisedBy.length - a.raisedBy.length || classRank(a.riskClass) - classRank(b.riskClass) || a.text.localeCompare(b.text));
  const others = fresh.filter((m) => m.tag !== "risky").sort((a, b) => a.text.localeCompare(b.text));
  let slots = Math.max(0, cap - writerRisky);
  const items: string[] = [];
  const downgraded: string[] = [];
  let kept = 0;
  for (const m of risky) {
    const protectedClass = m.riskClass === null || NEVER_DOWNGRADED.has(m.riskClass);
    if (slots > 0 || protectedClass) {
      items.push(standardAssumption("risky", m.text));
      slots -= 1;
      kept += 1;
    } else {
      items.push(standardAssumption("defaulted", `was risky (${m.riskClass ?? "unclassified"}): ${m.text}`));
      downgraded.push(m.text);
    }
  }
  for (const m of others) items.push(standardAssumption(m.tag, m.text));
  return { items, downgraded, riskyKept: kept };
}

// ---- the paper estimate ----------------------------------------------------------------------------------------------------------

/** The sizes the paper estimate uses, in tokens (characters divided by 4), from the design's own arithmetic (spec-discussion-v2.md section 10). Nothing here was measured. */
export const PAPER = {
  debaterRules: 1500,
  brainstormOut: 3000,
  /** The attacker reads its own plan and the plan it attacks. */
  attackBoards: 6000,
  attackOut: 2000,
  /** The defender reads its own plan and the attacks on it, not the attacker's plan. */
  defendBoard: 3000,
  defendAttacks: 2000,
  defendOut: 3000,
  writerRules: 1900,
  /** What the writer reads for each debater: its settled and final proposals. */
  writerBoardPerDebater: 4000,
  writerOut: 6000,
  /** The writer prompt is sent again on a rejected reply about one run in five. */
  writerRetryFactor: 1.2,
} as const;

export interface TokenEstimate {
  readonly perDebater: number;
  readonly writer: number;
  readonly total: number;
  /** What one more debater adds: its three calls plus the larger writer prompt. */
  readonly perExtraDebater: number;
}

/** The paper estimate of the discussion in tokens, for `debaters` debaters and a shared prefix of `prefixTokens`. Tool use is not in it. Pure. */
export function estimateDiscussionTokens(prefixTokens: number, debaters: number, brainstormExtra = 0): TokenEstimate {
  const brainstorm = prefixTokens + PAPER.debaterRules + PAPER.brainstormOut + brainstormExtra;
  const attack = prefixTokens + PAPER.debaterRules + PAPER.attackBoards + PAPER.attackOut;
  const defend = prefixTokens + PAPER.debaterRules + PAPER.defendBoard + PAPER.defendAttacks + PAPER.defendOut;
  const perDebater = brainstorm + attack + defend;
  const writerFor = (n: number): number => Math.round((prefixTokens + PAPER.writerRules + PAPER.writerBoardPerDebater * n + PAPER.writerOut) * PAPER.writerRetryFactor);
  return {
    perDebater,
    writer: writerFor(debaters),
    total: perDebater * debaters + writerFor(debaters),
    perExtraDebater: perDebater + (writerFor(debaters + 1) - writerFor(debaters)),
  };
}

// ---- seats -----------------------------------------------------------------------------------------------------------------------

export interface DebaterSeats {
  readonly seats: readonly Seat[];
  /** How many different providers the seats sit on. */
  readonly providers: number;
  /** How many different models the seats reach, whichever provider they reach them through. A pair the names cannot tell apart counts as two. */
  readonly models: number;
  /** The second model KStack chose by itself, because the pool offered one provider with one model; null when it chose none. */
  readonly picked: Seat | null;
  /** Whether `picked` costs more per call than every model the run uses on that provider: true, false, or null when the names do not tell (or none was picked). */
  readonly pickedDearer: boolean | null;
  /** Non-null when the discussion must not run: its debaters would all be one and the same model and `allowSingleProvider` is false. */
  readonly refusal: string | null;
  /** Notes for the run's warnings: which model was chosen, how different the debaters are, who waits for whom. */
  readonly warnings: readonly string[];
}

export interface DebaterSeatsInput {
  readonly count: number;
  readonly explicit?: readonly Seat[] | undefined;
  readonly pool: readonly Seat[];
  readonly allowSingleProvider: boolean;
  /** The seats the run already uses outside the pool (the build pair, the planner). They bound the price of a chosen model and are tried first. */
  readonly inUse?: readonly Seat[];
  /** `providers.models`: the models the person listed for a provider. */
  readonly listed?: Readonly<Partial<Record<ProviderId, readonly string[]>>> | undefined;
}

/** How many of the seats are different models: the largest group in which no two are known to be the same. Pure. */
export function countDifferentModels(seats: readonly Seat[]): number {
  let best = 0;
  for (let mask = 1; mask < 1 << seats.length; mask++) {
    const group = seats.filter((_, n) => (mask & (1 << n)) !== 0);
    if (group.length > best && group.every((a, n) => group.slice(n + 1).every((b) => compareModels(a, b) !== "same"))) best = group.length;
  }
  return best;
}

/**
 * A second model for a pool of one provider with one model: first a model the run already uses there, then one the person listed (`providers.models`), then
 * one KStack knows the provider serves, strongest first. One that is not dearer than the dearest in use comes first; a model KStack only knows of must be KNOWN
 * not to be. When every other model may cost more, it is the cheapest of them, because a debate is given up only when there is no second model at all (owner's
 * decision); the person is told ({@link DebaterSeats.pickedDearer}). Null when there is none. Pure.
 */
function secondModel(only: Seat, i: DebaterSeatsInput): { readonly seat: Seat; readonly dearer: boolean | null } | null {
  const { provider } = only;
  const inUse = [only, ...(i.inUse ?? []).filter((s) => s.provider === provider)];
  const other = (model: string | null): model is string => {
    if (model === null) return false;
    const c = compareModels(only, { provider, model });
    return c === "different" || (c === "unknown" && only.model === null);
  };
  const dearer = (model: string): (boolean | null)[] => inUse.map((u) => isDearer(model, u.model));
  const model =
    inUse.map((s) => s.model).find(other) ??
    (i.listed?.[provider] ?? []).find((m) => other(m) && !dearer(m).every((d) => d === true)) ??
    knownModels(provider).find((m) => other(m) && dearer(m).includes(false)) ??
    (i.listed?.[provider] ?? []).find(other) ??
    knownModels(provider).findLast(other);
  if (model === undefined || model === null) return null;
  const costs = dearer(model);
  const used = inUse.some((s) => s.model === model);
  return { seat: { provider, model }, dearer: used || costs.includes(false) ? false : costs.every((d) => d === true) ? true : null };
}

// A model name comes from a config file, which a project can bring along, and these texts are shown as KStack's own words: nothing that could format or end a line.
const plainModel = (model: string): string => model.replace(/[^\w./:@#[\]-]/g, "").slice(0, 80);
const seatName = (s: Seat): string => (s.model === null ? `${s.provider} (its default model)` : `${s.provider} (${plainModel(s.model)})`);
const joined = (names: readonly string[]): string => (names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1) as string}`);
const seatNames = (seats: readonly Seat[]): string => joined([...new Set(seats.map(seatName))]);

/** Who debates, for the one line a person reads: `claude-code (opus) and claude-code (sonnet)`, or `2 x codex-cli (its default model)`. Pure. */
export function describeDebaters(seats: readonly Seat[]): string {
  const names = seats.map(seatName);
  return joined([...new Set(names)].map((n) => (names.filter((x) => x === n).length === 1 ? n : `${String(names.filter((x) => x === n).length)} x ${n}`)));
}

/**
 * The seat of each debater. `explicit` (spec.discussion.seats) as written when it is given, else the seats of the run's pool in order; the list is used again
 * from the start when there are fewer seats than debaters. When the pool offers one provider with one model, KStack adds a second model of that provider
 * ({@link secondModel}). What counts is different MODELS: debaters known to be all one model are refused unless `allowSingleProvider`; the number of
 * providers never is a reason. A repeated provider holds one slot of the scheduler (one per provider unless `providers.pool` says more), so its debaters run
 * one after the other: slower, not wrong. Seats must carry the model they will be asked for (null = the provider's default). Pure.
 */
export function chooseDebaterSeats(i: DebaterSeatsInput): DebaterSeats {
  const written = i.explicit !== undefined && i.explicit.length > 0;
  let source = written ? (i.explicit as readonly Seat[]) : i.pool;
  const first = source[0];
  if (first === undefined) return { seats: [], providers: 0, models: 0, picked: null, pickedDearer: null, refusal: "there is no AI to debate", warnings: [] };
  const second = !written && source.every((s) => s.provider === first.provider) && countDifferentModels(source) < 2 ? secondModel(first, i) : null;
  const picked = second?.seat ?? null;
  if (picked !== null) source = [first, picked];
  const seats = Array.from({ length: i.count }, (_, n) => source[n % source.length] as Seat);
  const providers = new Set(seats.map((s) => s.provider)).size;
  const models = countDifferentModels(seats);
  const warnings: string[] = [];
  const result = { seats, providers, models, picked, pickedDearer: second?.dearer ?? null, warnings };
  if (models < 2 && !i.allowSingleProvider) {
    const why = written
      ? `spec.discussion.seats names only one, ${seatNames(seats)}`
      : providers > 1
        ? `${seatNames(seats)} run the same one`
        : `KStack knows only one here, ${seatNames(seats)}`;
    return { ...result, refusal: `a debate needs two different models, and ${why}` };
  }
  if (picked !== null) warnings.push(`KStack chose ${seatName(picked)} as the second model of the spec discussion, because this run offered only ${seatName(first)}.${second?.dearer === true ? " It costs more per call than that one." : second?.dearer === null ? " KStack cannot tell whether it costs more per call." : ""} To choose yourself, set spec.discussion.seats.`);
  if (models < 2) {
    warnings.push(`The spec discussion's debaters are all the same model, ${seatNames(seats)} (spec.discussion.allowSingleProvider), so they differ only in what each is told to look at first.`);
  } else if (providers < 2) {
    const sure = seats.some((a) => seats.some((b) => compareModels(a, b) === "different"));
    const families = new Set(seats.map((s) => classifyModel(s).family));
    const oneMaker = families.size === 1 && !families.has("unknown");
    warnings.push(
      `The spec discussion's debaters are different models of one provider: ${seatNames(seats)}.` +
        (sure ? "" : " KStack cannot tell from these names whether they really are different models; name a model for each seat to be sure.") +
        (oneMaker ? " Different models of one maker are less different than models of two makers; nobody has measured here by how much." : "") +
        " They run one after the other unless providers.pool lets that provider run more than one call at once.",
    );
  }
  if (providers > 1 && providers < i.count) warnings.push(`The spec discussion has ${String(i.count)} debaters on ${String(providers)} providers. Debaters on the same provider run one after the other unless providers.pool lets that provider run more than one call at once.`);
  return { ...result, refusal: null };
}
