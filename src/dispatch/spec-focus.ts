// What a part's builder needs of the spec (`build.parallel.partSpecFocus`): the sections every part shares, its own `## Part X` section and the
// `## Contract between parts` section. The other parts' sections belong to other builders in other worktrees. This computes which lines of the spec
// file a builder may skip; the builder is told the line ranges in its prompt. The spec file itself is never changed or replaced: every turn must still
// list the spec's own path and hash in `artifacts_read` (`assertLooprArtifactsReferenced`), so a trimmed copy cannot stand in for it.
//
// Kept visible for the builder, whatever the range: every part's heading and its `Files:` line and `After joining:` line (so it knows which files are not its own) and the whole
// contract section, even when a malformed spec nests the contract inside a part. A spec this cannot read with certainty (a part or the contract missing,
// a part appearing twice) gets no focus, and the builder is told nothing new. Pure.

import { CONTRACT_HEADING } from "./phase-shape.ts";

/** Lines skipped, 1-based and inclusive. */
export interface SkippedRange {
  readonly from: number;
  readonly to: number;
}

export interface SpecFocus {
  /** Lines in the spec file (counting a final line with no newline). */
  readonly totalLines: number;
  readonly skipped: readonly SkippedRange[];
  /** The other parts' letters, in order. */
  readonly otherParts: readonly string[];
  readonly totalBytes: number;
  readonly skippedBytes: number;
}

const PART_HEADING = /^(#{1,6})\s*Part\s+([A-Za-z])\b/i;
const HEADING = /^(#{1,6})\s/;
const FILES_LINE = /^\s*(?:[-*]\s+)?(?:\*\*)?(?:Files|After\s+joining)(?:\*\*)?\s*:(?:\*\*)?(.*)$/i;
const CONTRACT_LINE = new RegExp(`^(#{1,6})\\s*${CONTRACT_HEADING.replace(/^#+\s*/, "").replace(/\s+/g, "\\s+")}\\s*:?\\s*$`, "i");
/** A focus that skips fewer lines than this is not worth a paragraph in the prompt. */
export const MIN_SKIPPED_LINES = 12;

interface Section {
  readonly letter: string;
  /** 0-based index of the heading line, and of the last line of the section. */
  readonly start: number;
  readonly end: number;
}

function sectionEnd(lines: readonly string[], start: number, level: number): number {
  let end = lines.length - 1;
  for (let i = start + 1; i < lines.length; i++) {
    const heading = HEADING.exec(lines[i] ?? "");
    if (heading !== null && (heading[1] ?? "").length <= level) {
      end = i - 1;
      break;
    }
  }
  return end;
}

/** The lines a builder of part `letter` may skip, or null when there is nothing safe and worth skipping. */
export function specFocusFor(specMd: string, letter: string): SpecFocus | null {
  const lines = specMd.split(/\r?\n/);
  const parts: Section[] = [];
  let contract: { readonly start: number; readonly end: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i] ?? "";
    const heading = PART_HEADING.exec(text);
    if (heading !== null) {
      parts.push({ letter: (heading[2] ?? "").toUpperCase(), start: i, end: sectionEnd(lines, i, (heading[1] ?? "").length) });
      continue;
    }
    const c = CONTRACT_LINE.exec(text.trim());
    if (c !== null) {
      if (contract !== null) return null;
      contract = { start: i, end: sectionEnd(lines, i, (c[1] ?? "").length) };
    }
  }
  const own = parts.filter((p) => p.letter === letter.toUpperCase());
  if (own.length !== 1 || contract === null || new Set(parts.map((p) => p.letter)).size !== parts.length) return null;
  const others = parts.filter((p) => p.letter !== letter.toUpperCase());
  if (others.length === 0) return null;

  const skipLine = new Array<boolean>(lines.length).fill(false);
  for (const other of others) {
    for (let i = other.start + 1; i <= other.end; i++) {
      if (FILES_LINE.test(lines[i] ?? "")) continue;
      skipLine[i] = true;
    }
  }
  // Never hide the contract, nor the builder's own section, whatever the nesting.
  for (let i = contract.start; i <= contract.end; i++) skipLine[i] = false;
  const mine = own[0] as Section;
  for (let i = mine.start; i <= mine.end; i++) skipLine[i] = false;

  const skipped: SkippedRange[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!skipLine[i]) continue;
    let j = i;
    while (j + 1 < lines.length && skipLine[j + 1] === true) j++;
    skipped.push({ from: i + 1, to: j + 1 });
    i = j;
  }
  const skippedCount = skipLine.filter(Boolean).length;
  if (skippedCount < MIN_SKIPPED_LINES) return null;
  const skippedBytes = lines.reduce((sum, line, i) => sum + (skipLine[i] === true ? Buffer.byteLength(line, "utf8") + 1 : 0), 0);
  return { totalLines: lines.length, skipped, otherParts: others.map((o) => o.letter), totalBytes: Buffer.byteLength(specMd, "utf8"), skippedBytes };
}

/** The paragraph a focused builder is told, after its own-part paragraph. Pure. */
export function specFocusParagraph(letter: string, focus: SpecFocus): string {
  const ranges = focus.skipped.map((r) => (r.from === r.to ? `line ${String(r.from)}` : `lines ${String(r.from)}-${String(r.to)}`)).join(", ");
  const others = focus.otherParts.length === 1 ? `Part ${focus.otherParts[0] ?? ""}` : `Parts ${focus.otherParts.join(", ")}`;
  return (
    `READING THE SPEC: the spec file has ${String(focus.totalLines)} lines. You do not need ${ranges}: that is the body of ${others}, built by ${focus.otherParts.length === 1 ? "another builder" : "other builders"} in ` +
    `${focus.otherParts.length === 1 ? "another worktree" : "other worktrees"} (each part's heading and its 'Files:' line stay in the text you read, so you know which files are not yours). ` +
    `Read everything else: the shared sections, "## Part ${letter}" and "## Contract between parts". Everything another part provides that you use is in the contract. ` +
    `Read a skipped range only if the contract leaves out a name, signature, file format or flag that Part ${letter} must use, and then put that gap in your hand-over record's open_questions. ` +
    `You must still list the spec's own path in artifacts_read, as above.`
  );
}
