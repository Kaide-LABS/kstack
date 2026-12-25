// Reads which parts of a phase need which others, and in what order they could be built (SWARM_SCALE_DESIGN.md on branch docs/swarm-scale, section 2.5).
//
// A part's section may carry one line `Needs: Part A` (or several parts: `Needs: Part B, Part C and Part D`), beside its `Files:` line. A part's wave is
// the length of its longest chain of needs: a part that needs nothing is in wave 1, a part that needs a wave 1 part is in wave 2, and so on. The parts of
// one wave are built at once, from a base that already holds every earlier wave.
//
// The shape is kept small on purpose: at most three waves, exactly one of them with two or more parts, and with three waves that is the middle one. So a
// plan is one shared piece and then its users, or units and then the part that joins them, or both. Everything else is refused with a plain reason, and
// the phase is then built one part after another.
//
// Pure functions, and nothing calls them yet. A spec with no `Needs:` line is read by `planPartSplit` alone, exactly as before.

import { NOT_INDEPENDENT_REASON, PART_HEADING, parseDeclaredFiles, planPartSplit, saysNotIndependent, sectionBody, type PartDeclaration } from "./part-split.ts";
import type { PartLetter } from "./parts-index.ts";

/** The most waves one phase may have: the shared piece, its users, and the part that joins them. */
export const MAX_WAVES = 3;

export interface WavePart extends PartDeclaration {
  /** The parts this one names in its `Needs:` line, in letter order. Empty when it needs nothing. */
  readonly needs: readonly PartLetter[];
  /** From 1. */
  readonly wave: number;
}

export type PartWavePlan =
  | { readonly parallel: true; readonly parts: readonly WavePart[]; /** The letters of each wave, in the order the waves are built. */ readonly waves: readonly (readonly PartLetter[])[] }
  | { readonly parallel: false; readonly reason: string };

const NEEDS_LINE = /^\s*(?:[-*]\s+)?(?:\*\*)?Needs(?:\*\*)?\s*:(?:\*\*)?(.*)$/i;
const NEEDS_NOTHING = /^(?:none|nothing)$/i;
const NEEDED_PART = /^(?:parts?\s+)?([A-Za-z])$/i;

type NeedsReading = { readonly ok: true; readonly needs: ReadonlyMap<string, readonly string[]> } | { readonly ok: false; readonly reason: string };

function refuse(reason: string): { readonly ok: false; readonly reason: string } {
  return { ok: false, reason };
}

/** "Part A", "Parts A and B", "Parts A, B and C". */
function partsText(letters: readonly string[]): string {
  if (letters.length === 1) return `Part ${letters[0] ?? ""}`;
  return `Parts ${letters.slice(0, -1).join(", ")} and ${letters[letters.length - 1] ?? ""}`;
}

/** The `Needs:` line of every part section, as written: a letter may name a part the spec does not have. Pure. */
function readNeeds(specMd: string): NeedsReading {
  const lines = specMd.split(/\r?\n/);
  const needs = new Map<string, readonly string[]>();
  for (let i = 0; i < lines.length; i++) {
    const heading = PART_HEADING.exec(lines[i] ?? "");
    if (heading === null) continue;
    const part = (heading[2] ?? "").toUpperCase();
    const values = sectionBody(lines, i, (heading[1] ?? "").length)
      .map((line) => NEEDS_LINE.exec(line)?.[1])
      .filter((v): v is string => v !== undefined);
    if (values.length > 1) return refuse(`Part ${part} has ${String(values.length)} 'Needs:' lines; it may have at most one.`);
    if (values.length === 0) {
      needs.set(part, []);
      continue;
    }
    const text = (values[0] ?? "").replace(/[*_`]/g, "").trim().replace(/\.$/, "").trim();
    if (text === "") return refuse(`Part ${part}'s 'Needs:' line names no part.`);
    if (NEEDS_NOTHING.test(text)) {
      needs.set(part, []);
      continue;
    }
    const letters = new Set<string>();
    for (const token of text.split(/\s*[,;&]\s*(?:and\s+)?|\s+and\s+/i)) {
      const letter = NEEDED_PART.exec(token.trim())?.[1];
      if (letter === undefined) return refuse(`Part ${part}'s 'Needs:' line cannot be read ("${text}"): it must name parts only, for example 'Needs: Part A'.`);
      letters.add(letter.toUpperCase());
    }
    needs.set(part, [...letters].sort());
  }
  return { ok: true, needs };
}

/** The cycle among `edges` (provider to consumer), as a path that ends where it starts, or null. */
export function findCycle(edges: readonly { readonly provider: string; readonly consumer: string }[]): string[] | null {
  const next = new Map<string, string[]>();
  for (const e of edges) {
    const list = next.get(e.provider);
    if (list === undefined) next.set(e.provider, [e.consumer]);
    else list.push(e.consumer);
  }
  const state = new Map<string, 1 | 2>();
  const path: string[] = [];
  const visit = (node: string): string[] | null => {
    state.set(node, 1);
    path.push(node);
    for (const to of next.get(node) ?? []) {
      if (state.get(to) === 1) return [...path.slice(path.indexOf(to)), to];
      if (state.get(to) === undefined) {
        const found = visit(to);
        if (found !== null) return found;
      }
    }
    path.pop();
    state.set(node, 2);
    return null;
  };
  for (const start of [...next.keys()].sort()) {
    if (state.get(start) === undefined) {
      const found = visit(start);
      if (found !== null) return found;
    }
  }
  return null;
}

/** Why waves of this shape are not built, or null. Pure. */
function shapeProblem(waves: readonly (readonly PartLetter[])[]): string | null {
  const ending = "so the parts are built one after another.";
  const shape = waves.map((letters, i) => `wave ${String(i + 1)}: ${partsText(letters)}`).join("; ");
  if (waves.length > MAX_WAVES) return `The parts' 'Needs:' lines make ${String(waves.length)} waves (${shape}) and at most ${String(MAX_WAVES)} are allowed, ${ending}`;
  const wide = waves.filter((letters) => letters.length > 1);
  if (wide.length === 0) return `Each part waits for another one (${shape}), so nothing could be built at the same time and the parts are built one after another.`;
  if (waves.length === MAX_WAVES && ((waves[0]?.length ?? 0) > 1 || (waves[MAX_WAVES - 1]?.length ?? 0) > 1)) {
    return `With three waves the first and the last must hold one part each (${shape}), ${ending}`;
  }
  if (waves.length > 1 && wide.length > 1) return `Only one wave may hold more than one part (${shape}), ${ending}`;
  return null;
}

/**
 * Reads a spec's parts into waves, or says why they are built one after another. Without a `Needs:` line this is `planPartSplit`: the same parts in one
 * wave, or the same reason. With one, every needed part must be declared, no part may need itself, there may be no loop, the waves must have an allowed
 * shape, and the declared files must pass `planPartSplit`, where only a part that is alone in its wave may name a shared file such as package.json.
 * Whether the waves' parts have provider slots is a separate check (`waveSlotProblem` in `src/osa/parallel-decision.ts`). Pure.
 */
export function planPartWaves(specMd: string): PartWavePlan {
  // The statement wins over any `Needs:` line, as it wins over the declared files.
  if (specMd.split(/\r?\n/).some(saysNotIndependent)) return { parallel: false, reason: NOT_INDEPENDENT_REASON };
  const declared = parseDeclaredFiles(specMd);
  if (!declared.ok) return { parallel: false, reason: declared.reason };
  const reading = readNeeds(specMd);
  if (!reading.ok) return { parallel: false, reason: reading.reason };
  const needsOf = (letter: string): readonly string[] => reading.needs.get(letter) ?? [];
  const letters = declared.parts.map((p) => p.letter);
  if (letters.every((letter) => needsOf(letter).length === 0)) {
    const split = planPartSplit(specMd);
    return split.parallel ? { parallel: true, parts: split.parts.map((p) => ({ ...p, needs: [], wave: 1 })), waves: [letters] } : split;
  }

  for (const letter of letters) {
    if (needsOf(letter).includes(letter)) return { parallel: false, reason: `Part ${letter} says it needs itself.` };
    const unknown = needsOf(letter).filter((n) => !(letters as readonly string[]).includes(n));
    if (unknown.length > 0) return { parallel: false, reason: `Part ${letter} needs ${partsText(unknown)}, which the spec does not declare.` };
  }
  const cycle = findCycle(letters.flatMap((consumer) => needsOf(consumer).map((provider) => ({ provider, consumer }))));
  if (cycle !== null) {
    return { parallel: false, reason: `The parts need each other in a loop (${cycle.map((l) => `Part ${l}`).join(" -> ")}, each needed by the next), so none of them can be built first.` };
  }

  const waveOf = (letter: string): number => 1 + Math.max(0, ...needsOf(letter).map(waveOf));
  const parts = declared.parts.map((p): WavePart => ({ ...p, needs: needsOf(p.letter) as readonly PartLetter[], wave: waveOf(p.letter) }));
  const waves = Array.from({ length: Math.max(...parts.map((p) => p.wave)) }, (_, i) => parts.filter((p) => p.wave === i + 1).map((p) => p.letter));
  const problem = shapeProblem(waves);
  if (problem !== null) return { parallel: false, reason: problem };

  // The rest is the check every split gets (the not-independent line, overlaps between any two parts, shared files).
  const split = planPartSplit(specMd, { aloneInWave: new Set(waves.filter((w) => w.length === 1).flat()) });
  return split.parallel ? { parallel: true, parts, waves } : split;
}
