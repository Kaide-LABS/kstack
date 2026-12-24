// Deterministic check that every locked acceptance criterion (AC<n>) is mapped to a phase. Pure functions: the spec stage and the
// reviewer-time check both call it, so a criterion lost between phase specs fails the run instead of passing silently.

export type MappingKind = "context" | "phase";

export interface MappingRow {
  readonly ids: number[];
  readonly phases: number[];
}

export interface MappingParse {
  readonly found: boolean;
  readonly rows: MappingRow[];
  readonly malformed: string[];
}

export interface CoverageInput {
  readonly criteriaCount: number;
  readonly totalPhases: number;
  readonly context: string;
  readonly phaseSpecs: readonly { readonly phase: number; readonly text: string }[];
  readonly upTo: number;
}

export type CoverageResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly unmapped: string[];
      readonly unknown: string[];
      readonly badPhases: number[];
      readonly missingSection: ("context" | number)[];
    };

/** The table every prompt shows for a mapping section: one definition, so no prompt can describe a different shape than the others. */
function mappingTable(rows: readonly (readonly [string, number])[]): string[] {
  return ["  | Criterion | Phase |", "  |---|---|", ...rows.map(([id, phase]) => `  | ${id} | ${String(phase)} |`)];
}

/**
 * The exact format of the context.md mapping section, for every prompt that asks a writer for it. The first cell holds only the id and the second only the
 * phase number; descriptions and notes belong in the spec's own sections.
 */
export const MAPPING_FORMAT_LINES: readonly string[] = [
  "context.md's '## Acceptance-criteria mapping' section is a table. The first cell of each row holds ONLY the criterion id (AC1, or a range such as AC1-AC3) and the second cell holds ONLY the phase number. Put descriptions and notes in the spec's own sections, not in this table. Example for a project with 3 criteria and 2 phases:",
  ...mappingTable([["AC1", 1], ["AC2", 1], ["AC3", 2]]),
];

/**
 * The same format for the '## Acceptance-criteria mapping' section of a later phase's own spec (the prompt that asks a reviewer for the next phase's spec). The
 * check reads the id in the first cell of each row of that section (`parseMappingSection(text, "phase")`); the phase cell is not read there, but it is shown in
 * the same shape as above so that the two prompts describe one table. A test parses the example below with the real check.
 */
export const PHASE_MAPPING_FORMAT_LINES: readonly string[] = [
  "The next phase's spec has its own '## Acceptance-criteria mapping' section, as a table in the same format as context.md's: the first cell of each row holds ONLY a criterion id (AC1, or a range such as AC1-AC3) of a criterion that phase covers, and the second cell holds ONLY that phase's number. Put descriptions and notes in the spec's own sections, not in this table. OSA checks that every criterion of the locked PRD is listed by a phase spec already written or mapped to a later phase in context.md. Example for the spec of phase 2, which covers AC3 and AC4:",
  ...mappingTable([["AC3", 2], ["AC4", 2]]),
];

export function criterionIds(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `AC${String(i + 1)}`);
}

const MAX_RANGE = 1000;
const HEADING = /^(#{1,6})\s+(.*\S)\s*$/;
const FENCE = /^\s*(```|~~~)/;
const MAPPING_TITLE = /^acceptance[- ]criteria mapping/i;
const RANGE = /^(?:AC)?(\d+)\s*[-–]\s*(?:AC)?(\d+)$/i;
const SINGLE = /^(?:AC)?(\d+)$/i;

function stripNotes(text: string): string {
  return text.replace(/\([^)]*\)/g, " ").replace(/\[[^\]]*\]/g, " ");
}

/** A cell that begins with one id and then a description: `AC1: text`, `AC1 text`, `AC1 - text`, or just `AC1`. Only the leading id is taken. */
const LEADING_ID = /^AC(\d+)(?=$|[:\s]|[-–—]\s)/i;

function expandIds(text: string, into: number[], malformed: string[]): void {
  for (const raw of stripNotes(text).split(/[,;]|\band\b/i)) {
    const token = raw.trim();
    if (token === "") continue;
    const range = RANGE.exec(token);
    if (range?.[1] !== undefined && range[2] !== undefined) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (a > b || b - a > MAX_RANGE) {
        malformed.push(token);
        continue;
      }
      for (let n = a; n <= b; n++) into.push(n);
      continue;
    }
    const single = SINGLE.exec(token);
    if (single?.[1] !== undefined) {
      into.push(Number(single[1]));
      continue;
    }
    if (/\d/.test(token) || /^AC/i.test(token)) malformed.push(token);
  }
}

/**
 * Reads the id cell of a row. The strict reading (`AC1`, `AC1-AC3`, `AC1, AC2`, `1`, notes in brackets) is tried first and kept when every token in it is
 * readable. Otherwise a cell that begins with `AC<n>` followed by a colon, a dash and a space, whitespace or the end counts as that one id and the rest is
 * a description: the numbers inside the description are never ids. A cell that begins with a range that is the wrong way round or too long (`AC5 - AC2`)
 * is not rescued this way.
 */
function readIdCell(text: string, into: number[], malformed: string[]): void {
  const ids: number[] = [];
  const bad: string[] = [];
  expandIds(text, ids, bad);
  if (bad.length === 0) {
    into.push(...ids);
    return;
  }
  // Only a range at the start of the cell blocks the rescue: a range inside the description (`AC4: port, 1-65535`) is description like any other number.
  const firstToken = stripNotes(text).split(/[,;]|\band\b/i)[0]?.trim() ?? "";
  const lead = RANGE.test(firstToken) ? null : LEADING_ID.exec(text.trim());
  if (lead?.[1] !== undefined) {
    into.push(Number(lead[1]));
    return;
  }
  into.push(...ids);
  malformed.push(...bad);
}

/** Phase cells: a note in brackets after the number (`1 (Part B)`, `Phase 1 (Parts A and B)`) is ignored, commas inside it included. */
function phasesFrom(text: string, into: number[], malformed: string[]): void {
  const plain = stripNotes(text);
  if (plain.trim() === "" && text.trim() !== "") malformed.push(text.trim());
  for (const raw of plain.split(",")) {
    const token = raw.replace(/^\s*phase\s*/i, "").trim();
    if (token === "") continue;
    if (/^\d+$/.test(token)) into.push(Number(token));
    else malformed.push(token);
  }
}

function isSeparatorRow(cells: string[]): boolean {
  return cells.every((c) => /^:?-+:?$/.test(c));
}

function parseTableRow(line: string, kind: MappingKind, rows: MappingRow[], malformed: string[]): void {
  const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  if (cells.length === 0 || isSeparatorRow(cells)) return;
  const ids: number[] = [];
  const phases: number[] = [];
  const idCell = cells[0] ?? "";
  readIdCell(idCell, ids, malformed);
  if (kind === "context" && cells[1] !== undefined) phasesFrom(cells[1], phases, malformed);
  if (ids.length > 0) rows.push({ ids, phases });
}

function parseBullet(line: string, kind: MappingKind, rows: MappingRow[], malformed: string[]): void {
  const body = line.replace(/^\s*[-*+]\s+/, "");
  const cut = body.search(/[:|]/);
  const idText = cut === -1 ? body : body.slice(0, cut);
  const rest = cut === -1 ? "" : body.slice(cut + 1);
  const ids: number[] = [];
  const phases: number[] = [];
  readIdCell(idText, ids, malformed);
  if (kind === "context") phasesFrom(rest, phases, malformed);
  if (ids.length > 0) rows.push({ ids, phases });
}

/** Reads every acceptance-criteria mapping section of a markdown document. Fenced code blocks are skipped. Pure. */
export function parseMappingSection(markdown: string, kind: MappingKind): MappingParse {
  const rows: MappingRow[] = [];
  const malformed: string[] = [];
  let found = false;
  let sectionLevel: number | null = null;
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = HEADING.exec(line);
    if (heading?.[1] !== undefined && heading[2] !== undefined) {
      const level = heading[1].length;
      if (sectionLevel !== null && level <= sectionLevel) sectionLevel = null;
      if (sectionLevel === null && MAPPING_TITLE.test(heading[2].replace(/[*_`]/g, "").trim())) {
        sectionLevel = level;
        found = true;
      }
      continue;
    }
    if (sectionLevel === null) continue;
    if (line.trim().startsWith("|")) parseTableRow(line, kind, rows, malformed);
    else if (/^\s*[-*+]\s+/.test(line)) parseBullet(line, kind, rows, malformed);
  }
  return { found, rows, malformed };
}

/** The criterion IDs context.md lists in its mapping section, in any phase. Pure. */
export function contextListedIds(context: string): Set<number> {
  const listed = new Set<number>();
  for (const row of parseMappingSection(context, "context").rows) for (const id of row.ids) listed.add(id);
  return listed;
}

/**
 * Checks that every criterion AC1..AC<criteriaCount> is covered at `upTo`: by a written phase spec (j <= upTo) that lists it, or by
 * context.md mapping it to a later phase. Ignores malformed lines, so they can only make the result fail. Pure.
 */
export function checkCoverage(input: CoverageInput): CoverageResult {
  const unmapped: string[] = [];
  const unknown: string[] = [];
  const badPhases: number[] = [];
  const missingSection: ("context" | number)[] = [];

  const context = parseMappingSection(input.context, "context");
  if (!context.found) missingSection.push("context");
  const contextPhases = new Map<number, number[]>();
  for (const row of context.rows) {
    for (const id of row.ids) {
      if (id < 1 || id > input.criteriaCount) {
        unknown.push(`AC${String(id)}`);
        continue;
      }
      for (const phase of row.phases) {
        if (phase < 1 || phase > input.totalPhases) {
          if (!badPhases.includes(phase)) badPhases.push(phase);
          continue;
        }
        contextPhases.set(id, [...(contextPhases.get(id) ?? []), phase]);
      }
    }
  }

  const specCovered = new Set<number>();
  for (const spec of input.phaseSpecs) {
    if (spec.phase > input.upTo) continue;
    const parsed = parseMappingSection(spec.text, "phase");
    if (!parsed.found) {
      missingSection.push(spec.phase);
      continue;
    }
    for (const row of parsed.rows) {
      for (const id of row.ids) {
        if (id < 1 || id > input.criteriaCount) {
          unknown.push(`AC${String(id)}`);
          continue;
        }
        specCovered.add(id);
      }
    }
  }

  for (let id = 1; id <= input.criteriaCount; id++) {
    if (specCovered.has(id)) continue;
    const later = contextPhases.get(id)?.some((p) => p > input.upTo) ?? false;
    if (!later) unmapped.push(`AC${String(id)}`);
  }

  const ok = unmapped.length === 0 && unknown.length === 0 && badPhases.length === 0 && missingSection.length === 0;
  return ok ? { ok: true } : { ok: false, unmapped, unknown: [...new Set(unknown)], badPhases, missingSection };
}
