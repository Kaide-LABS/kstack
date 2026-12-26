// Decides, for one phase, whether its parts may be built at once (SW5 build plan, section 3, step 10). Pure: the caller reads the spec, the ledger,
// the submodules, the worktree root and the pool, and passes the results in. The checks run in the order of section 3; the first one that fails gives
// the reason, as one plain sentence. Nothing is decided here that a later check would have to undo.

import { CONTRACT_MISSING_REASON, hasContractSection, nameInReason, notIndependentStatement, planPartSplit, type PartDeclaration } from "../dispatch/part-split.ts";
import { PART_LETTERS, type PartLetter } from "../dispatch/parts-index.ts";
import type { ProviderId } from "../domain/run.ts";
import type { ParallelGateCheck } from "./parallel-gate.ts";
import { safeExcerpt } from "./untrusted.ts";

/** "A", "A and B", "A, B and C". */
function joinLetters(letters: readonly string[]): string {
  if (letters.length <= 2) return letters.join(" and ");
  return `${letters.slice(0, -1).join(", ")} and ${letters[letters.length - 1] ?? ""}`;
}

/**
 * Whether the parts' first turns can run at once. Each part's first builder turn needs a slot of its provider (`providers.pool` `maxConcurrent`; no entry
 * means 1). No lease is held when a phase is decided (phases run one at a time), so each provider's limit is free; extra pool providers and fallbacks add nothing.
 * Fewer than two parts able to start together is a refusal: nothing would overlap. Otherwise the phase is built in parts, and when more parts are planned
 * than can start together, `warning` names the parts that wait for a free slot (the scheduler queues them; no limit is ever exceeded).
 */
function queueDecision(phase: number, parts: readonly Pick<PartDeclaration, "letter">[], input: Pick<ParallelDecisionInput, "partProviders" | "limits">): { readonly reason: string | null; readonly warning: string | null } {
  const demand = new Map<ProviderId, string[]>();
  for (const part of parts) {
    const provider = input.partProviders[PART_LETTERS.indexOf(part.letter)];
    if (provider === undefined) return { reason: `Parallel parts are not used because Part ${part.letter} has no planned provider.`, warning: null };
    demand.set(provider, [...(demand.get(provider) ?? []), part.letter]);
  }
  let startable = 0;
  for (const [provider, letters] of demand) startable += Math.min(letters.length, input.limits[provider] ?? 1);
  const queued = [...demand].filter(([provider, letters]) => letters.length > (input.limits[provider] ?? 1));
  if (queued.length === 0) return { reason: null, warning: null };
  if (startable < 2) {
    const [provider, letters] = queued[0] as [ProviderId, string[]];
    const slots = input.limits[provider] ?? 1;
    return { reason: `Parallel parts are not used because parts ${joinLetters(letters)} would queue: their first turns all need ${provider}, which has ${String(slots)} slot${slots === 1 ? "" : "s"}.`, warning: null };
  }
  const waiting = [...demand].flatMap(([provider, letters]) => letters.slice(input.limits[provider] ?? 1)).sort();
  const slotText = [...demand.keys()].map((provider) => `${provider}: ${String(input.limits[provider] ?? 1)} slot${(input.limits[provider] ?? 1) === 1 ? "" : "s"}`).join(", ");
  const raise = queued.map(([provider]) => provider).join(" or ");
  return {
    reason: null,
    warning: `Phase ${String(phase)} has ${String(parts.length)} parts but only ${String(startable)} can run at once (${slotText}, from providers.pool maxConcurrent). Part${waiting.length === 1 ? "" : "s"} ${joinLetters(waiting)} ${waiting.length === 1 ? "starts" : "start"} when an earlier turn ends. Raise maxConcurrent for ${raise} in providers.pool to run more at once.`,
  };
}

/**
 * The slot check for a phase built in waves (docs/osa/SWARM_SCALE_DESIGN.md on branch docs/swarm-scale, section 2.5): each wave starts on its own, so the
 * same check is made for one wave at a time. The first wave whose parts could not start together gives the reason; null when every wave can. A wave of one
 * part never queues. Pure, and not called yet.
 */
export function waveSlotProblem(phase: number, waves: readonly (readonly PartLetter[])[], input: Pick<ParallelDecisionInput, "partProviders" | "limits">): string | null {
  for (const wave of waves) {
    const { reason } = queueDecision(phase, wave.map((letter) => ({ letter })), input);
    if (reason !== null) return reason;
  }
  return null;
}

export interface ParallelDecisionInput {
  readonly phase: number;
  /** `build.parallel.enabled`. */
  readonly setting: boolean;
  /** `build.parallel.maxParts`. */
  readonly maxParts: number;
  readonly gate: ParallelGateCheck;
  /** True for a light run (or a phase carried on light). */
  readonly light: boolean;
  /** True when the phase already has a turn that was built one part at a time (a sequential ledger entry). */
  readonly startedSequentially: boolean;
  /** The provider of each part's first turn, by letter index (A = 0), as `partTurnPlan` plans it. */
  readonly partProviders: readonly ProviderId[];
  /** The per-provider slot limits the parts scheduler is built with. A provider with no entry has 1, as in the scheduler. */
  readonly limits: Partial<Record<ProviderId, number>>;
  /** The phase spec's text, which declares each part's files. */
  readonly specMd: string;
  readonly submodules: boolean;
  readonly worktreeRoot: { readonly ok: true } | { readonly ok: false; readonly reason: string };
  /** True when the run has a test-suite gate, which the combined review needs. */
  readonly suiteGate: boolean;
  /**
   * Why no approved test command would really run once the parts are joined, as the end of "... because"; null when one does. The tests that wait for the
   * joining (`After joining:`) would otherwise never run, and nothing would test the joined work. Absent = not looked at.
   */
  readonly testsWouldNotRun?: string | null;
  /** True when the run has a token cap. The cap counts only the turns of one part run, so parts are not used with it. */
  readonly tokenCap: boolean;
}

export type ParallelDecision = { readonly parallel: true; readonly parts: readonly PartDeclaration[]; /** Set when the pool limits stop some parts running at once (they wait for a slot). */ readonly warning?: string } | {
      readonly parallel: false;
      readonly reason: string;
      /** The whole sentence for the person, when the plan itself said that its parts cannot be built at the same time. Absent = the caller words it from `reason`. */
      readonly toPerson?: string;
    };

/** The longest reason of a plan that is shown to the person. */
const SHOWN_REASON_CHARS = 300;

/**
 * What marks a path that can lie outside the project: `~`, a drive letter, a network path, `file://`, a home variable, `../`, or a path from the root with two
 * parts or more (a web route that starts with `/api/` or `/v1/` is not one).
 */
const PRIVATE_PATH: readonly RegExp[] = [
  /(?<![\w~])~(?:[A-Za-z_][\w.-]*)?[\\/]/,
  /(?<![A-Za-z])[A-Za-z]:[\\/]/,
  /\\\\[^\\\s]/,
  /(?<![\w:/\\])\/\/[\w$.-]+\/[\w$.-]/,
  /file:\/\//i,
  /\$(?:\{?HOME\b|env:[A-Za-z_])|%(?:USERPROFILE|HOMEPATH|HOMEDRIVE|APPDATA|LOCALAPPDATA)%/i,
  /\.\.[\\/]/,
  /(?<![\w.\\/<-])[\\/](?!api\/|v\d+\/)[^\s\\/"'()<>]+[\\/]/,
];

/** File names that are safe to show without their folder. A name with another ending can be a person or a server (`john.smith`). */
const PLAIN_FILE = /(?:\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|ps1|md|json|ya?ml|toml|html|css|scss|sql|vue|svelte|txt|xml|proto|lock|gradle)|^\.git[a-z]+|^[A-Z][a-z]+file)$/;

/**
 * The plan's reason (already without control characters, see `notIndependentStatement`) as it may be shown. A reason with a path that can name a person or a client is not quoted (the sentence also
 * goes into the committed summary): only the file or function it names is given, without its folder. Null when not even that is safe to show. Pure.
 */
function shownReason(reason: string, named: string): string | null {
  // Only the start of a long reason is shown, so only that is looked at.
  const seen = reason.slice(0, 2000).replace(/https?:\/\/\S+/gi, "[url]").replace(/`/g, "");
  if (!PRIVATE_PATH.some((re) => re.test(seen))) return safeExcerpt(reason, SHOWN_REASON_CHARS).replace(/[.\s]+$/, "");
  const name = named.split(/[\\/]/).at(-1) ?? "";
  const bare = !/[\\/~:]/.test(named) && nameInReason(named) === named;
  return PLAIN_FILE.test(name) || /^[\w$.]+\(\)$/.test(name) || bare ? safeExcerpt(name, SHOWN_REASON_CHARS) : null;
}

/**
 * The refusal for a spec that says its parts are not independent, with the reason the plan names; null when the spec does not say so. The reason is model text, so it
 * is cut to one line of plain text. Pure.
 */
function notSplitByPlan(phase: number, specMd: string, splitReason: string): ParallelDecision | null {
  const said = notIndependentStatement(specMd);
  if (said === null) return null;
  const sequential = `Phase ${String(phase)} is built one part after the other, not two parts at the same time, because`;
  if (said.reason === null || said.named === null) {
    return {
      parallel: false,
      reason: `Parallel parts are not used: ${splitReason} The plan names no file or function that prevents a cut.`,
      toPerson: `${sequential} the plan says its parts depend on each other, but it does not name the file or function that prevents a cut.`,
    };
  }
  const shown = shownReason(said.reason, said.named);
  if (shown === null) {
    return {
      parallel: false,
      reason: `Parallel parts are not used: ${splitReason} The plan's reason names a place outside the project, so it is not shown.`,
      toPerson: `${sequential} the plan found no sound way to cut the work in two. Its reason names a place outside the project, so it is not shown.`,
    };
  }
  return { parallel: false, reason: `Parallel parts are not used: ${splitReason} The plan's reason: "${shown}".`, toPerson: `${sequential} the plan found no sound way to cut the work in two: "${shown}".` };
}

/** Why a phase is not built by two builders at once, as one sentence for the person. Pure. */
export function oneAfterTheOther(phase: number, decision: Extract<ParallelDecision, { parallel: false }>): string {
  if (decision.toPerson !== undefined) return decision.toPerson;
  const start = `Phase ${String(phase)} is built one part after the other, not two parts at the same time`;
  // The "gate" is a word of KStack's own code: the person knows it as the safety check.
  const reason = decision.reason.replace("the parallel-parts gate record", "the record of the safety check for two builders").replaceAll("the parallel-parts gate", "the safety check for two builders");
  const m = /^Parallel parts are not used(?: (because|on)|:) ([\s\S]*)$/.exec(reason);
  if (m === null) return `${start}. ${reason}`;
  const why = m[2] as string;
  return m[1] === "because" ? `${start}, because ${why}` : m[1] === "on" ? `${start}, because this is ${why}` : `${start}. ${why}`;
}

/** The decision for one phase. Pure. */
export function decideParallel(input: ParallelDecisionInput): ParallelDecision {
  const no = (reason: string): ParallelDecision => ({ parallel: false, reason });
  if (!input.setting) return no("Parallel parts are switched off in the configuration.");
  if (!input.gate.allowed) return no(`Parallel parts are not used because ${input.gate.reason}.`);
  if (input.light) return no("Parallel parts are not used on a light run.");
  if (input.startedSequentially) return no(`Phase ${String(input.phase)} already started building one part at a time, so it stays sequential.`);
  const split = planPartSplit(input.specMd);
  if (!split.parallel) return notSplitByPlan(input.phase, input.specMd, split.reason) ?? no(`Parallel parts are not used: ${split.reason}`);
  // Two parts built at once work from the spec's contract between parts alone; without one they are built one after another.
  if (!hasContractSection(input.specMd)) return no(`Parallel parts are not used: ${CONTRACT_MISSING_REASON}`);
  const queue = queueDecision(input.phase, split.parts, input);
  if (queue.reason !== null) return no(queue.reason);
  if (input.submodules) return no("Parallel parts are not used because the repository has submodules.");
  if (!input.worktreeRoot.ok) return no(`Parallel parts are not used: ${input.worktreeRoot.reason}`);
  if (split.parts.length > input.maxParts) return no(`The phase has ${String(split.parts.length)} parts, more than build.parallel.maxParts (${String(input.maxParts)}).`);
  if (!input.suiteGate) return no("Parallel parts are not used because the run has no test-suite gate to check the combined work.");
  const why = input.testsWouldNotRun ?? null;
  if (why !== null) {
    return {
      parallel: false,
      reason: `Parallel parts are not used because ${why}, so nothing would test the joined work.`,
      toPerson: `Phase ${String(input.phase)} is built one part after the other, not two parts at the same time, because ${why}, so nothing would test the joined work.`,
    };
  }
  if (input.tokenCap) {
    return {
      parallel: false,
      reason: "Parallel parts are not used on a run with a token cap, because the cap counts each part's turns only.",
      toPerson: `Phase ${String(input.phase)} is built one part after the other, not two parts at the same time, because a token limit is set, and it cannot be kept over two builders at once.`,
    };
  }
  return { parallel: true, parts: split.parts, ...(queue.warning !== null ? { warning: queue.warning } : {}) };
}
