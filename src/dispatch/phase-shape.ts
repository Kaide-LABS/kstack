// How many builder turns and parts a phase gets, and the wording every prompt that writes, rewrites or builds a phase takes from that, so the
// counts cannot drift apart. Pure.

import { MAX_PARTS } from "../domain/part-limits.ts";

export interface PhaseShape {
  readonly builderTurns: 1 | 2;
  readonly parts: 1 | 2;
  /**
   * The most parts the spec may have, set only when it is above 2 (`build.parallel.enabled` with `build.parallel.maxParts` 3 to 5, full level). The spec then
   * has 2 to `maxParts` parts, and the author is told to use the fewest parts that stay correct, and more than two only for units that import nothing from each other and need nothing
   * shared (no shared module, no index or integration file over several units). Absent = exactly the `parts` above, as before.
   */
  readonly maxParts?: number;
  /** Parallel parts are enabled and the level is not light: the spec must declare each part's files, or say the parts are not independent. */
  readonly requireFiles: boolean;
  /**
   * `build.parallel.similarSizedParts` (on unless set false), only with `requireFiles`: the author is told to make the parts about the same size and how to
   * judge that (see {@link balanceLines}). Absent = the rules are exactly what they were.
   */
  readonly balanced?: boolean;
  /**
   * Only with `requireFiles`: before giving up, the author looks for one other sound cut into two, and names the file or function that prevents every cut
   * ({@link SECOND_CUT_DECLARATION_RULES}). The pipeline always asks for it. Absent = the rules are exactly what they were.
   */
  readonly secondCut?: boolean;
}

export function phaseShape(input: { level: "light" | "full"; parallelEnabled: boolean; maxParts?: number; balanced?: boolean; secondCut?: boolean }): PhaseShape {
  if (input.level === "light") return { builderTurns: 1, parts: 1, requireFiles: false };
  const many = input.parallelEnabled && input.maxParts !== undefined && input.maxParts > 2 ? Math.min(input.maxParts, MAX_PARTS) : null;
  return {
    builderTurns: 2,
    parts: 2,
    requireFiles: input.parallelEnabled,
    ...(many !== null ? { maxParts: many } : {}),
    ...(input.parallelEnabled && input.balanced === true ? { balanced: true } : {}),
    ...(input.parallelEnabled && input.secondCut === true ? { secondCut: true } : {}),
  };
}

/** The shape a caller that says nothing gets: two parts and no `Files:` requirement. */
export const DEFAULT_PHASE_SHAPE: PhaseShape = phaseShape({ level: "full", parallelEnabled: false });

/** The line a spec writes, on its own, when its parts depend on each other. `planPartSplit` then builds them one after another. */
export const NOT_INDEPENDENT_LINE = "Parts are not independent.";

/**
 * The one-line reason an author gives under {@link NOT_INDEPENDENT_LINE}. A reason that names a file or a function is respected as it is; one that names neither
 * counts as missing, and a missing reason is asked about at most once (`fixableDeclarationProblem`).
 */
export const NOT_INDEPENDENT_REASON_LABEL = "Reason:";

/** The heading of the section where a spec with two parts that are built at once lists what the parts share. */
export const CONTRACT_HEADING = "## Contract between parts";

const RULES_BEFORE: readonly string[] = [
  "- PARTS AND FILES: the two parts may be built at the same time in separate copies of the repository. Do exactly ONE of these:",
  "  (a) independent parts: each part can be built and tested without the other's code (names and shapes they share go in the contract below), each holds its own tests and docs, and each '## Part X' section has exactly one line",
  "      'Files: <comma-separated repo-relative paths>' naming, on that one line, ONLY the files the part will create or change. No path of one part",
  "      may be the same as, contain or sit inside a path of the other part (letter case is ignored). Two modules that call nothing of each other are independent.",
];

/** Rule (b) as it was, for a caller whose shape does not say {@link PhaseShape.secondCut}. */
const GIVE_UP: readonly string[] = [
  `  (b) otherwise, write this line on its own: ${NOT_INDEPENDENT_LINE}  and, on the next line, '${NOT_INDEPENDENT_REASON_LABEL} <one line saying why>'.`,
  "      Use (b) ONLY when one part truly needs the other's code or both must change the same file. Never use it just because the parts belong to one feature.",
];

/** Rule (b) with {@link PhaseShape.secondCut}: look for one other sound cut first, make honest cuts only, and name what prevents every cut. */
const SECOND_CUT: readonly string[] = [
  "  LOOK FOR ANOTHER CUT before you choose (b). When your first cut does not meet (a), try one other cut into two: keep code that calls each other in ONE part, and look for work",
  "      that stands on its own (a separate module, tool or command with its own tests, fixes in other files, tests of what already exists) instead of 'the core first, the rest after it'.",
  "      A name, a data shape or an interface that the contract can describe is no reason for (b) by itself. It is one when a part's own tests must RUN the other part's code. A small first",
  "      piece that both parts need only as a description (a type or interface declaration, a data format) may be written in full in the contract, with one part as its owner. A constant or a",
  "      function that both must import while they run belongs in the part that uses it most; if both still need the file, use (b).",
  "  HONEST CUTS ONLY: (b) is a good answer, not a failure. One builder is better than a cut into two very unequal parts (one more than about three times the other), a cut made only to have",
  "      two, or a cut you are not sure of. In all three cases use (b).",
  `  (b) no sound cut into two exists: write this line on its own: ${NOT_INDEPENDENT_LINE}  and, on the next line, '${NOT_INDEPENDENT_REASON_LABEL} <one line that names the file or function that prevents a sound cut, its name in backticks, and why>'.`,
  "      Use (b) after you looked for one other cut and found no sound one: both parts would have to change the same file, one part cannot run its own tests without the other's code, or one file",
  "      holds nearly all the work. When several files stand in the way, or the work is simply too small, name the most important one. Never invent a name. A reason that names no file and no",
  "      function counts as missing. Never use (b) just because the parts belong to one feature.",
];

/** With {@link PhaseShape.secondCut}: what the halves may not load, and the one line for tests that need both (docs/osa/TWO_BUILDERS_PLAN.md, section 2). */
const MEETING: readonly string[] = [
  "- NEITHER PART LOADS WHAT THE OTHER MAKES: no code or test of one part may import, load or start a file that the other part creates, nor count on a change the other part makes to an existing",
  "  file, also not by way of a third file. In its own copy that file is missing, and then not even the tests that exist today start. The parts meet only at names, shapes and formats that the",
  "  contract describes. Where one part must load the other's code, that work belongs in ONE part; if no sound cut is left, use (b). The one exception is a test file named in an 'After joining:' line.",
  "- TESTS THAT NEED BOTH PARTS: when a few tests can only run with the work of both parts, give them files of their own, and give the part that writes them ONE more line under its 'Files:' line:",
  "      'After joining: <comma-separated test files>'. Each path must also be in that same part's 'Files:' line. Its builder writes these tests but does not run them; they run with the whole test",
  "      suite once the parts are joined. Give them to Part B unless there is a reason not to. A recorded-output file that has to be made anew once both parts are there is named in that line too.",
  "      Every other test of a part must pass in that part's own copy. Leave the line out when no test waits, and never use it to put off a test that could run in its own part: when most tests",
  "      of a part would have to wait, the cut is not sound. So one or a few such tests are no reason for (b): where the rules above speak of a part's own tests that need the other part's code,",
  "      they mean more tests than this line is for.",
];

const RULES_AFTER: readonly string[] = [
  "      A shared setup change is NOT a reason for (b). Keep the module style, test runner and settings the repository already has, so neither part has to edit a manifest",
  "      or config: for example, when package.json has no 'type' of 'module' and the new files need ES modules, name them .mjs instead of changing package.json.",
  "- SHARED FILES: never name package.json (or any manifest or lockfile), a tsconfig*.json, or anything under runs/ or .osa/ in either 'Files:' line. A file that",
  "  already exists in the repository and needs no change must simply not be listed (do not list a file only because the part reads or imports it).",
  "- A 'Files:' path is refused if it is absolute, has a drive letter, a backslash, a '..' segment or a glob, or is the repository root. Naming a",
  "  manifest, a lockfile, a tsconfig*.json or any path under runs/ or .osa/ forces the parts to be built one after another, as does any refusal.",
  "- Only when the parts are not independent, or must be built one after another: put the core implementation in Part A and what depends on it in Part B.",
  `- CONTRACT: when the parts are independent (a), the spec MUST also have a '${CONTRACT_HEADING}' section of its own (not inside a part). It lists EVERY name,`,
  "  function or class signature, module export, file format, CLI flag or data shape that one part provides and the other part uses, and says which part",
  "  owns each one. Each builder works alone in its own copy of the repository and builds against this section exactly, so a name or shape that is not in it will not match.",
];

/** The `Files:` or not-independent requirement, for every prompt that writes or rewrites a spec whose parts may be built at once. */
export const FILES_DECLARATION_RULES: readonly string[] = [...RULES_BEFORE, ...GIVE_UP, ...RULES_AFTER];

/** {@link FILES_DECLARATION_RULES} with the look for a second cut and the rules for tests that need both parts, which every real run with parallel parts gets (docs/osa/BETTER_CUT.md). */
export const SECOND_CUT_DECLARATION_RULES: readonly string[] = [...RULES_BEFORE, ...SECOND_CUT, ...MEETING, ...RULES_AFTER];

/** The letters of the parts a spec of up to `maxParts` parts may use, as a phrase: "Part A, Part B and Part C". */
function partsPhrase(maxParts: number): string {
  const names = ["A", "B", "C", "D", "E"].slice(0, maxParts).map((l) => `Part ${l}`);
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`;
}

/**
 * The part-count rule for a spec that may have 3 to 5 parts. Safety first, split second: the fewest parts that stay correct is still the rule, and many parts are
 * allowed only for units that import nothing from each other AND need nothing shared. A shared module (a store, config, helper or types file that more than one unit
 * reads or writes) or an index/integration file that imports several units keeps the work sequential ('Parts are not independent.'), because
 * `planPartSplit` can only compare file names, never imports, and has no way to mark one part as depending on the others. Empty when the shape allows no more than
 * two parts.
 */
export function manyPartsLines(shape: Pick<PhaseShape, "maxParts">): readonly string[] {
  const max = shape.maxParts;
  if (max === undefined || max <= 2) return [];
  return [
    `- NUMBER OF PARTS: write 2 parts, or up to ${String(max)} (${partsPhrase(max)}, in order from A with no gaps; a part after B is headed '## Part C (third agent)', '## Part D (fourth agent)', and so on).`,
    "  A split into TWO parts is judged by rules (a) and (b) above, exactly as before; nothing below makes a two-part split harder. Use the fewest parts that stay correct; when in doubt use fewer. Two is the normal answer; the only exception is the three-or-more rule in the next sentence.",
    `  Write THREE or more parts (one part per unit, up to ${String(max)}) only when the request names units (modules, services, or files that each have their own tests) that import NOTHING from each other`,
    "  AND share nothing: no module, store, config file or existing helper that you would have to list in more than one part's 'Files:' line or that more than one unit must change, and no index, barrel, re-export or integration file (or test) that",
    `  imports several of the units. Then write one part per such unit, up to ${String(max)} parts. More such units than that are grouped by what they are about; units that are tiny stay together.`,
    "  When the units are not like that, do NOT write three or more parts: write two parts (grouping the units that share something into the same part), or use (b). When units all go through one shared module",
    "  (for example three commands that all read and write through one store), the store and those commands cannot be separated from each other, so the only conforming answers are",
    `  '${NOT_INDEPENDENT_LINE}' with its reason line, so the work is built one part after another, or two parts with the store AND all the commands together in one part and a genuinely separate unit (one that touches none of them) in the other.`,
    `  If there is no genuinely separate unit, answer '${NOT_INDEPENDENT_LINE}'; never invent a part to have something for Part B.`,
    "  When the request has an index or integration file that imports several units, the answer is sequential: a builder cannot write or test a file whose imports are not in its copy of the repository, and",
    "  the 'Files:' lines cannot say that a part depends on the others, so write 'Parts are not independent.' and do not give that file to a parallel part.",
    `  Never write a part for its own sake (to reach ${String(max)} parts or to keep more builders busy): every part is a builder that must read the whole spec, a reviewer and a seam in the`,
    "  contract (every pair of parts that share a name needs it in the contract), so work that is not an independent unit of its own stays with the part it belongs to.",
  ];
}

/**
 * The size rule for the parts of a spec (`build.parallel.similarSizedParts`). The build takes as long as its slowest part, so unequal parts waste the time of
 * the others; the rule says how to judge size, what to move, and when to stop, so that it never makes the author invent work or break independence.
 */
export function balanceLines(maxParts?: number, secondCut = false): readonly string[] {
  const lines = [
    "- PART SIZE: the build takes as long as its slowest part, so make the parts about the same size. Judge a part's size as the number of files it creates or changes plus the lines of code and",
    "  tests it needs (a rough count is enough). When the largest part is more than about 1.3 times the smallest, move a whole file, function or group of tests from the larger part to the smaller",
    "  one, but ONLY if that keeps every part's own 'Files:' and own tests, adds nothing to the contract, and needs no file that both parts change. If it cannot be done that way, keep the uneven split:",
    "  never add a part, split one file in two, or invent work just to even the parts out, and never turn independent parts into 'Parts are not independent.' for this reason.",
    ...(secondCut ? ["  The one exception is a cut into two that is as unequal as HONEST CUTS ONLY describes: that one is not made."] : []),
  ];
  if (maxParts === undefined || maxParts <= 2) return lines;
  return [
    ...lines,
    "  This rule moves work between parts. It never lowers the number of parts: do not merge independent units into one part to even the sizes, and a part that is one whole unit may be smaller than the others.",
  ];
}

/**
 * {@link FILES_DECLARATION_RULES} for a shape: the same rules, worded for "the parts" instead of "the two parts" when the spec may have more than two,
 * followed by {@link manyPartsLines}. For any other shape it is the constant itself. Empty when the shape needs no `Files:` declaration.
 */
export function declarationRules(shape: Pick<PhaseShape, "requireFiles" | "maxParts" | "balanced" | "secondCut">): readonly string[] {
  if (!shape.requireFiles) return [];
  const many = manyPartsLines(shape);
  const rules = shape.secondCut === true ? SECOND_CUT_DECLARATION_RULES : FILES_DECLARATION_RULES;
  const balance = shape.balanced === true ? balanceLines(shape.maxParts, shape.secondCut === true) : [];
  if (many.length === 0) return balance.length === 0 ? rules : [...rules, ...balance];
  const reword = (line: string): string =>
    line
      .replace("the two parts may be built", "the parts may be built")
      .replace("path of the other part (letter case", "path of any other part (letter case")
      .replace("that one part provides and the other part uses", "that one part provides and another part uses");
  return [...rules.map(reword), ...many, ...balance];
}

/** What the reviewer is told about the next phase's spec. */
export function nextPhasePartLines(shape: Pick<PhaseShape, "parts" | "requireFiles" | "maxParts" | "balanced" | "secondCut">): readonly string[] {
  if (shape.parts === 1) {
    return [
      "The next phase is built by ONE builder turn: write its spec as exactly one part that describes the whole phase, with its own deliverables " +
        "and tests, and with no '## Part A' or '## Part B' headings.",
    ];
  }
  return [
    shape.maxParts !== undefined && shape.maxParts > 2
      ? "The next phase is built in 2 to " + String(shape.maxParts) + " parts: split its spec into '## Part A (first agent)' and '## Part B (second agent)' and, only where the rules below allow it, further parts, each with its own " +
        "concrete deliverables and tests."
      : "The next phase is built in two parts: split its spec into '## Part A (first agent)' and '## Part B (second agent)', each with its own " +
        "concrete deliverables and tests.",
    ...declarationRules(shape),
  ];
}
