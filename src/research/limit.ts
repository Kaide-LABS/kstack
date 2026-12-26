// `research.maxItems` covers everything that starts a research run: the plan's free items and its documentation targets together (one AI call or more for
// each). When a plan holds more, plain code chooses, so the same plan always gives the same choice:
//   1. Free items and documentation targets each get half of the places (the odd one goes to documentation). What one side does not need goes to the other.
//      With one place only, documentation has it: a spec without a documentation source is refused (research.docsRequired).
//   2. Free items are taken in the plan's order.
//   3. Documentation targets the plan's own requirements speak of (what the person asked for, the scope, the checks, the constraints) come first, then the
//      others; within each group in the plan's order, which the planner is told to give by how much the project depends on them.
// What an interrupted run had already looked up is always kept: it costs nothing more, and it is not looked up again.

import type { BabyPrd, ResearchItem } from "../domain/intake.ts";
import type { LightLimits } from "../domain/osa-config.ts";

export interface LimitedResearch {
  readonly prd: BabyPrd;
  /** What the plan held and is not read, in plan order; empty when all of it fits. */
  readonly skipped: readonly string[];
  /** How many the plan held before. */
  readonly planned: number;
}

/** What an interrupted run has already looked up. */
export interface AlreadyRead {
  readonly item: (item: ResearchItem) => boolean;
  readonly target: (target: string) => boolean;
}

const NOTHING_READ: AlreadyRead = { item: () => false, target: () => false };
/** Words of a target's name that say nothing about which project it belongs to. */
const COMMON_WORDS = new Set(["api", "apis", "cli", "docs", "documentation", "framework", "library", "module", "official", "package", "reference", "sdk", "the", "and", "for", "with"]);

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether the plan's own requirements name `target`: every telling word of its name is in them. Pure. */
export function namedInRequirements(prd: BabyPrd, target: string): boolean {
  const telling = wordsOf(target).filter((w) => w.length > 1 && !COMMON_WORDS.has(w));
  if (telling.length === 0) return false;
  const said = new Set(wordsOf([prd.request ?? "", prd.problem, ...prd.inScope, ...prd.acceptanceCriteria, ...prd.constraints].join("\n")));
  return telling.every((w) => said.has(w));
}

const sameTopic = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** The first of each name; `Node` and `node ` are one topic, `C#` and `C++` are two. */
function firstOfEach<T>(list: readonly T[], name: (t: T) => string): T[] {
  const seen = new Set<string>();
  return list.filter((t) => !seen.has(sameTopic(name(t))) && seen.add(sameTopic(name(t))) !== undefined);
}

/** The plan with each free item (by title) and each documentation target once. A double would be counted once and could be looked up twice. Pure. */
export function withoutDoubles(prd: BabyPrd): BabyPrd {
  const plan = prd.researchPlan;
  return { ...prd, researchPlan: { ...plan, items: firstOfEach(plan.items, (i) => i.title), docsTargets: firstOfEach(plan.docsTargets, (t) => t) } };
}

/** The plan without doubles, cut to `max` research runs in all, by the rule at the top of this file. Pure. */
export function limitResearch(whole: BabyPrd, max: number, read: AlreadyRead = NOTHING_READ): LimitedResearch {
  const prd = withoutDoubles(whole);
  const { items, docsTargets } = prd.researchPlan;
  const planned = items.length + docsTargets.length;
  if (planned <= max) return { prd, skipped: [], planned };
  const free = new Set([...items.keys()].filter((i) => read.item(items[i] as ResearchItem)));
  const docs = new Set([...docsTargets.keys()].filter((i) => read.target(docsTargets[i] as string)));
  const [freePlaces, docsPlaces] = share(items.length, docsTargets.length, max);
  const inPlay = max - free.size - docs.size;
  const newFree = Math.max(0, Math.min(freePlaces - free.size, inPlay));
  const newDocs = Math.max(0, Math.min(docsPlaces - docs.size, inPlay - newFree));
  for (const i of [...items.keys()].filter((k) => !free.has(k)).slice(0, newFree)) free.add(i);
  const open = [...docsTargets.keys()].filter((k) => !docs.has(k));
  const named = (k: number): boolean => namedInRequirements(prd, docsTargets[k] as string);
  for (const i of [...open.filter(named), ...open.filter((k) => !named(k))].slice(0, newDocs)) docs.add(i);
  const skipped = [...items.filter((_, i) => !free.has(i)).map((i) => i.title), ...docsTargets.filter((_, i) => !docs.has(i)).map(asDocs)];
  return { prd: { ...prd, researchPlan: { ...prd.researchPlan, items: items.filter((_, i) => free.has(i)), docsTargets: docsTargets.filter((_, i) => docs.has(i)) } }, skipped, planned };
}

const asDocs = (target: string): string => `${target} (documentation)`;

/** The places of the two sides when the plan holds more than `max`: half each, the odd one to documentation, and what one side does not need to the other. */
function share(free: number, docs: number, max: number): [number, number] {
  const f = Math.min(free, Math.max(Math.floor(max / 2), max - docs));
  return [f, Math.min(docs, max - f)];
}

const NOTE_START = "Research is limited to ";
/** An assumption holds at most 500 characters. */
const NOTE_MAX = 480;

/** The note a cut plan carries among its assumptions, so that the plan, its approval and the summary all say what is left out. Pure. */
export function limitNote(cut: LimitedResearch, max: number): string {
  const read = cut.planned - cut.skipped.length;
  const head = `${NOTE_START}${String(read)} of ${String(cut.planned)} planned topics (research.maxItems is ${String(max)}). Not read: `;
  const names: string[] = [];
  for (const name of cut.skipped) {
    const rest = cut.skipped.length - names.length - 1;
    if ([...names, name].join("; ").length + head.length + (rest > 0 ? ` and ${String(rest)} more`.length : 0) + 1 > NOTE_MAX) break;
    names.push(name);
  }
  const left = cut.skipped.length - names.length;
  return `${head}${names.join("; ")}${left === 0 ? "" : `${names.length > 0 ? " and " : ""}${String(left)} more`}.`;
}

/** The note of {@link limitNote} a plan carries, or null. Pure. */
export function limitNoteOf(prd: BabyPrd): string | null {
  return prd.assumptions.find((a) => a.text.startsWith(NOTE_START))?.text ?? null;
}

const listed = (names: readonly string[]): string => names.map((n) => n.replace(/\s+/g, " ").trim()).join("; ");

/** What the research of an approved plan will read, and what the limits leave out, for the person who decides. Pure. */
export function researchToApprove(prd: BabyPrd, limits: { readonly enabled: boolean; readonly maxItems: number; readonly light: LightLimits | null }): string[] {
  if (!limits.enabled) return ["Research is switched off (research.enabled), so nothing is looked up."];
  const light = limits.light === null ? null : lightPlan(prd, limits.light);
  const cut = limitResearch(light ?? prd, limits.maxItems);
  const { items, docsTargets } = cut.prd.researchPlan;
  const n = items.length + docsTargets.length;
  const lines = [`Research reads ${String(n)} ${n === 1 ? "topic" : "topics"}, and each one costs money. ${items.length === 1 ? "Question" : "Questions"}: ${items.length === 0 ? "none" : listed(items.map((i) => i.title))}. Documentation: ${docsTargets.length === 0 ? "none" : listed(docsTargets)}.`];
  const note = limitNoteOf(prd);
  if (note !== null) lines.push(note);
  if (cut.skipped.length > 0) lines.push(limitNote(cut, limits.maxItems));
  if (light !== null) {
    const kept = light.researchPlan;
    const left = [...prd.researchPlan.items.slice(kept.items.length).map((i) => i.title), ...prd.researchPlan.docsTargets.slice(kept.docsTargets.length).map(asDocs)];
    if (left.length > 0) lines.push(`Not read because this is a light run (process.light): ${listed(left)}.`);
  }
  return lines;
}

/** The plan as a light run researches it: the first free items and documentation targets (the same as `capLightResearch`). */
function lightPlan(prd: BabyPrd, limits: LightLimits): BabyPrd {
  const plan = prd.researchPlan;
  return { ...prd, researchPlan: { ...plan, items: plan.items.slice(0, limits.maxResearchItems), docsTargets: plan.docsTargets.slice(0, limits.maxDocsTargets) } };
}
