// The declared file sets of a phase's parts, and whether they may be built at once (SW5 build plan, step 2).
//
// Each `## Part X` section of a spec carries one `Files:` line listing the repo-relative paths that part may write, comma or semicolon separated.
// The reading is refused, and the phase is then built one part after another, when a part has no such line or two, an empty one, a path OSA
// cannot read (absolute, a drive letter, a backslash, a `..` segment, a glob, or the repo root), a part letter is missing, repeated or beyond D.
// Two parts overlap when they name the same file, or one names a folder containing the other's file. Comparison ignores case on every platform,
// which can only add overlaps. A manifest or lockfile named by any part forces sequential building, and so does a tsconfig*.json or any path under
// runs/ or .osa/. A Windows short name (`SLUG~1.TS`), a segment ending in a dot or a space, and a name that differs only in Unicode normal form
// are refused or compared after NFC normalisation. A spec that says "Parts are not independent." on its own line is sequential whatever it declares.
//
// The merge of the parts (SW5 build plan, step 5) must read the changes with `git diff --no-renames`, since a rename shows only the new name and
// hides the deleted path. It must also check on disk that no declared folder is a symlink to another (a link `lib` -> `src` is not a textual overlap).

import { isSafeRepoRelPath } from "../util/paths.ts";
import { PART_LETTERS, type PartLetter } from "./parts-index.ts";
import { CONTRACT_HEADING, NOT_INDEPENDENT_LINE, NOT_INDEPENDENT_REASON_LABEL } from "./phase-shape.ts";

export interface PartDeclaration {
  readonly letter: PartLetter;
  /** Normalised repo-relative paths: no `./`, no trailing slash. A folder is a path that other paths may sit under. */
  readonly files: readonly string[];
  /**
   * The part's `After joining:` line: test files (or recorded output that has to be made anew) that need the work of both parts. The part's builder writes
   * them and does not run them; they run in the test run after the parts are joined. Each is one of `files` or inside one. Absent = no such line.
   */
  readonly afterJoining?: readonly string[];
}

export type DeclaredFilesReading = { readonly ok: true; readonly parts: readonly PartDeclaration[] } | { readonly ok: false; readonly reason: string };

export type PartSplitPlan = { readonly parallel: true; readonly parts: readonly PartDeclaration[] } | { readonly parallel: false; readonly reason: string };

/** Manifests and lockfiles, compared by file name in any folder. A part that names one of these cannot be built beside another. */
export const SHARED_FILE_NAMES: readonly string[] = [
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "bun.lock",
  "bun.lockb",
  "cargo.toml",
  "cargo.lock",
  "go.mod",
  "go.sum",
  "pyproject.toml",
  "poetry.lock",
  "pipfile",
  "pipfile.lock",
  "requirements.txt",
  "gemfile",
  "gemfile.lock",
  "composer.json",
  "composer.lock",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  "gradle.lockfile",
  "packages.lock.json",
  "mix.exs",
  "mix.lock",
  "package.swift",
  "package.resolved",
  "podfile.lock",
];

/** The heading of one part's section: its level, then its letter. */
export const PART_HEADING = /^(#{1,6})\s*Part\s+([A-Za-z])\b/i;
const HEADING = /^(#{1,6})\s/;
const FILES_LINE = /^\s*(?:[-*]\s+)?(?:\*\*)?Files(?:\*\*)?\s*:(?:\*\*)?(.*)$/i;
const AFTER_JOINING_LINE = /^\s*(?:[-*]\s+)?(?:\*\*)?After\s+joining(?:\*\*)?\s*:(?:\*\*)?(.*)$/i;
const NOTHING_WAITS = /^(?:none|nothing)\.?$/i;
const GLOB_CHARS = /[*?[\]{}]/;
/** A Windows 8.3 short name such as `SLUG~1.TS`: a ~ followed by a digit. */
const SHORT_NAME = /~\d/;
const TRAILING_DOT_OR_SPACE = /[. ]$/;
const SHARED_FOLDER_NAMES: readonly string[] = ["runs", ".osa"];
const SHARED_CONFIG_NAME = /^tsconfig.*\.json$/;

/** The normalised form of one declared path, or null when OSA cannot read it as a repo-relative path. Pure. */
export function normaliseDeclaredPath(raw: string): string | null {
  const trimmed = raw.trim().replace(/^`+|`+$/g, "").trim();
  if (trimmed === "" || GLOB_CHARS.test(trimmed) || !isSafeRepoRelPath(trimmed)) return null;
  const segments = trimmed.split("/").filter((s) => s !== "" && s !== ".");
  if (segments.length === 0) return null;
  if (segments.some((s) => SHORT_NAME.test(s) || TRAILING_DOT_OR_SPACE.test(s))) return null;
  return segments.join("/").normalize("NFC");
}

function refuse(reason: string): { readonly ok: false; readonly reason: string } {
  return { ok: false, reason };
}

/** The lines under the heading at `start`, up to the next heading of the same or a higher level. Pure. */
export function sectionBody(lines: readonly string[], start: number, level: number): string[] {
  const body: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const heading = HEADING.exec(line);
    if (heading !== null && (heading[1] ?? "").length <= level) break;
    body.push(line);
  }
  return body;
}

/** Reads the declared file set of every part in a spec. Refuses the whole reading on any part it cannot read. Pure. */
export function parseDeclaredFiles(specMd: string): DeclaredFilesReading {
  const lines = specMd.split(/\r?\n/);
  const seen = new Map<PartLetter, Omit<PartDeclaration, "letter">>();
  for (let i = 0; i < lines.length; i++) {
    const heading = PART_HEADING.exec(lines[i] ?? "");
    if (heading === null) continue;
    const letter = (heading[2] ?? "").toUpperCase();
    if (!(PART_LETTERS as readonly string[]).includes(letter)) return refuse(`Part ${letter} is beyond Part ${PART_LETTERS[PART_LETTERS.length - 1] ?? ""}: a phase has at most ${String(PART_LETTERS.length)} parts.`);
    const part = letter as PartLetter;
    if (seen.has(part)) return refuse(`Part ${part} appears twice in the spec.`);
    const body = sectionBody(lines, i, (heading[1] ?? "").length);
    const files = sectionFiles(body, part);
    if (!files.ok) return files;
    const waiting = sectionAfterJoining(body, part, files.files);
    if (!waiting.ok) return waiting;
    seen.set(part, { files: files.files, ...(waiting.files.length > 0 ? { afterJoining: waiting.files } : {}) });
  }
  const letters = [...seen.keys()].sort();
  if (letters.length === 0) return refuse("The spec has no '## Part X' sections.");
  if (letters.some((letter, i) => letter !== PART_LETTERS[i])) return refuse(`The parts must be lettered in order from A with no gaps; found ${letters.join(", ")}.`);
  return { ok: true, parts: letters.map((letter) => ({ letter, ...(seen.get(letter) ?? { files: [] }) })) };
}

/** The entries of a comma or semicolon separated line. */
function listed(value: string | undefined): string[] {
  return (value ?? "").split(/[,;]/).map((t) => t.trim()).filter((t) => t !== "");
}

/**
 * The part's `After joining:` line: at most one, read by the rules of the `Files:` line, and only with paths of the part itself, because the part's builder
 * writes them. "none" is the same as no line.
 */
function sectionAfterJoining(body: readonly string[], part: PartLetter, own: readonly string[]): { ok: true; files: string[] } | { ok: false; reason: string } {
  const values = body.map((line) => AFTER_JOINING_LINE.exec(line)?.[1]).filter((v): v is string => v !== undefined);
  if (values.length === 0) return { ok: true, files: [] };
  if (values.length > 1) return refuse(`Part ${part} has ${String(values.length)} 'After joining:' lines; it may have at most one.`);
  const tokens = listed(values[0]);
  if (tokens.length === 1 && NOTHING_WAITS.test(tokens[0] as string)) return { ok: true, files: [] };
  if (tokens.length === 0) return refuse(`Part ${part}'s 'After joining:' line lists no files.`);
  const files: string[] = [];
  for (const token of tokens) {
    const normalised = normaliseDeclaredPath(token);
    if (normalised === null) return refuse(`Part ${part}'s 'After joining:' line names a path KStack cannot read: "${token}".`);
    if (!own.some((f) => isInside(normalised, f))) return refuse(`Part ${part}'s 'After joining:' line names ${normalised}, which is not in that part's own 'Files:' line.`);
    files.push(normalised);
  }
  return { ok: true, files: [...new Set(files)] };
}

/** True when `path` is `declared` or lies in it. Letter case is ignored, as everywhere declarations are compared. Both are normalised paths. */
function isInside(path: string, declared: string): boolean {
  const [p, d] = [path.toLowerCase(), declared.toLowerCase()];
  return p === d || p.startsWith(`${d}/`);
}

function sectionFiles(body: readonly string[], part: PartLetter): { ok: true; files: string[] } | { ok: false; reason: string } {
  const values = body.map((line) => FILES_LINE.exec(line)?.[1]).filter((v): v is string => v !== undefined);
  if (values.length === 0) return refuse(`Part ${part} has no 'Files:' line, so its files are not declared.`);
  if (values.length > 1) return refuse(`Part ${part} has ${String(values.length)} 'Files:' lines; it needs exactly one.`);
  const tokens = listed(values[0]);
  if (tokens.length === 0) return refuse(`Part ${part}'s 'Files:' line lists no files.`);
  const files: string[] = [];
  for (const token of tokens) {
    const normalised = normaliseDeclaredPath(token);
    if (normalised === null) return refuse(`Part ${part} declares a path Harnessify cannot read: "${token}".`);
    files.push(normalised);
  }
  return { ok: true, files };
}

/** True when two declared paths name the same file, or one is a folder containing the other. An unreadable path overlaps everything. Pure. */
export function pathsOverlap(a: string, b: string): boolean {
  const x = normaliseDeclaredPath(a)?.toLowerCase();
  const y = normaliseDeclaredPath(b)?.toLowerCase();
  if (x === undefined || y === undefined) return true;
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
}

/**
 * True for a manifest, lockfile or tsconfig by its file name, in any folder, and for any path under a `runs` or `.osa` folder. An unreadable path
 * counts as shared. Pure.
 */
export function isSharedFile(path: string): boolean {
  const normalised = normaliseDeclaredPath(path);
  if (normalised === null) return true;
  const segments = normalised.toLowerCase().split("/");
  const name = segments[segments.length - 1] ?? "";
  if (SHARED_FILE_NAMES.includes(name) || SHARED_CONFIG_NAME.test(name)) return true;
  return segments.some((s) => SHARED_FOLDER_NAMES.includes(s));
}

/** True for a path under a `runs` or `.osa` folder (Harnessify's own files), and for an unreadable path. No part may ever declare one. */
function isHarnessPath(path: string): boolean {
  const normalised = normaliseDeclaredPath(path);
  return normalised === null || normalised.toLowerCase().split("/").some((s) => SHARED_FOLDER_NAMES.includes(s));
}

/** True for the not-independent statement on its own line, also when wrapped in emphasis or written as a list item. */
export function saysNotIndependent(line: string): boolean {
  return line.replace(/[*_]/g, "").trim().replace(/^[-+]\s+/, "") === NOT_INDEPENDENT_LINE;
}

const CONTRACT_HEADING_LINE = /^(#{1,6})\s*Contract\s+between\s+parts\s*:?\s*$/i;

/**
 * True when the spec has a '## Contract between parts' section with at least one line of text under it (before the next heading of the same or a higher
 * level). A heading inside a code fence does not count. Pure.
 */
export function hasContractSection(specMd: string): boolean {
  const lines = specMd.split(/\r?\n/);
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (mark !== null) {
      const ticks = mark[1] as string;
      if (fence === null) fence = ticks;
      else if (ticks.startsWith(fence)) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const heading = CONTRACT_HEADING_LINE.exec(line.trim());
    if (heading === null) continue;
    const level = (heading[1] ?? "").length;
    for (const next of lines.slice(i + 1)) {
      const nextHeading = /^(#{1,6})\s/.exec(next);
      if (nextHeading !== null && (nextHeading[1] ?? "").length <= level) break;
      if (next.trim() !== "") return true;
    }
  }
  return false;
}

/** The reason a parallel spec without a contract section cannot be built at once. */
export const CONTRACT_MISSING_REASON = `The spec has no '${CONTRACT_HEADING}' section that says what the parts share, so the parts are built one after another.`;

/** One pair of parts that declare overlapping paths, with the first overlapping path of each. */
export interface PartOverlap {
  readonly first: PartLetter;
  readonly second: PartLetter;
  readonly a: string;
  readonly b: string;
}

/** Every pair of parts (in letter order) whose declared paths overlap, one entry per pair. Pure. */
export function overlappingPairs(parts: readonly { readonly letter: PartLetter; readonly files: readonly string[] }[]): readonly PartOverlap[] {
  const found: PartOverlap[] = [];
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const first = parts[i];
      const second = parts[j];
      if (first === undefined || second === undefined) continue;
      const hit = first.files.flatMap((a) => second.files.filter((b) => pathsOverlap(a, b)).map((b) => ({ a, b }))).at(0);
      if (hit !== undefined) found.push({ first: first.letter, second: second.letter, ...hit });
    }
  }
  return found;
}

/** The sentence for the overlaps found: one pair reads as it always did; several name every pair. `ending` follows the last pair, for example "so the parts are built one after another". Pure. */
export function overlapReason(overlaps: readonly PartOverlap[], ending: string): string {
  const pairs = overlaps.map((o) => `Parts ${o.first} and ${o.second} overlap on ${o.a} and ${o.b}`);
  return pairs.length === 1 ? `${pairs[0] ?? ""}, ${ending}.` : `${pairs.join("; ")}, ${ending}.`;
}

/** The reason for a spec that says its parts are not independent. */
export const NOT_INDEPENDENT_REASON = "The spec says the parts are not independent, so they are built one after another.";

export interface PartSplitOptions {
  /**
   * Parts that are alone in their wave (`./part-waves.ts`): no other part is built beside them, so they may name a manifest, a lockfile or a tsconfig.
   * Paths under `runs/` and `.osa/` stay refused. Absent = no part may, as before.
   */
  readonly aloneInWave?: ReadonlySet<PartLetter>;
}

/**
 * Decides whether a spec's parts may be built at once. Any refusal, overlap or shared file gives a sequential plan with the reason.
 * It never gives a parallel plan that a later check would have to undo. Pure.
 */
export function planPartSplit(specMd: string, options: PartSplitOptions = {}): PartSplitPlan {
  if (specMd.split(/\r?\n/).some(saysNotIndependent)) return { parallel: false, reason: NOT_INDEPENDENT_REASON };
  const reading = parseDeclaredFiles(specMd);
  if (!reading.ok) return { parallel: false, reason: reading.reason };
  const { parts } = reading;
  if (parts.length < 2) return { parallel: false, reason: "The spec has fewer than two parts, so there is nothing to build at once." };
  for (const part of parts) {
    const shared = part.files.find(options.aloneInWave?.has(part.letter) === true ? isHarnessPath : isSharedFile);
    if (shared !== undefined) return { parallel: false, reason: `Part ${part.letter} names a shared file (${shared}), so the parts are built one after another.` };
  }
  const overlaps = overlappingPairs(parts);
  if (overlaps.length > 0) return { parallel: false, reason: overlapReason(overlaps, "so the parts are built one after another") };
  return { parallel: true, parts };
}

const REASON_LINE = new RegExp(`^\\s*(?:[-*]\\s+)?(?:\\*\\*)?${NOT_INDEPENDENT_REASON_LABEL.replace(":", "")}(?:\\*\\*)?\\s*:(?:\\*\\*)?\\s*(\\S.*)$`, "i");

/** Words that look like a file or a function name but are products or abbreviations. Compared in lower case. */
const NOT_A_NAME: readonly string[] = ["node.js", "next.js", "vue.js", "nuxt.js", "react.js", "express.js", "three.js", "d3.js", "macos", "ios", "ipados", "iphone", "ipad", "opencode", "github", "gitlab", "javascript", "typescript", "postgresql", "mysql", "graphql", "mongodb", "youtube", "nodejs", "websocket", "webassembly", "powershell", "openai", "devops", "numpy", "pytorch", "wordpress", "linkedin", "vscode", ".net", ".js", ".ts", ".py"];
const FILES_WITHOUT_EXTENSION: readonly string[] = ["makefile", "dockerfile", "gemfile", "rakefile", "procfile", "podfile", "brewfile", "vagrantfile", "jenkinsfile", "justfile"];

/** True for a word such as `src/store.ts` or `README.md`; false for `e.g`, `1.x`, `v2.0`, `Node.js` and a web address. */
function isFileWord(word: string): boolean {
  if (word.startsWith("//") || NOT_A_NAME.includes(word.toLowerCase())) return false;
  const name = word.split(/[\\/]/).at(-1) ?? "";
  if (FILES_WITHOUT_EXTENSION.includes(name.toLowerCase()) || /^\.[a-z][\w-]+$/.test(name)) return true;
  const m = /^(.*[\w-])\.([a-z][a-z0-9]{0,9})$/.exec(name);
  if (m === null) return false;
  const [stem, extension] = [m[1] as string, m[2] as string];
  return /[A-Za-z_]/.test(stem) && !/^v?[\d.]+$/.test(stem) && !(stem.length === 1 && extension.length === 1);
}

/** True for a word only code is written like: `addNote`, `SessionStore`, `add_note`. */
function isCodeWord(word: string): boolean {
  return !NOT_A_NAME.includes(word.toLowerCase()) && (/^(?:[a-z][a-z0-9]*|[A-Z][a-z0-9]+)[A-Z][A-Za-z0-9]*$/.test(word) || /^[A-Za-z0-9$]+_[A-Za-z0-9_$]+$/.test(word));
}

/**
 * The first file or function that a reason names, or null when it names neither. A file is a word with a file extension (or Makefile, Gemfile and the like, or a name such as .gitignore); a function is a call
 * such as `save()`, a camelCase or snake_case word, or one word or path in backticks. It reads the wording only: it does not know whether the file exists, nor whether it
 * really prevents a cut. Pure.
 */
export function nameInReason(reason: string): string | null {
  const text = reason.slice(0, 2000);
  for (const m of text.matchAll(/`([^`\s]+)`/g)) {
    const quoted = m[1] as string;
    if (/^[A-Za-z_$.@][\w$.@\\/#-]+(?:\([^()]*\))?$/.test(quoted) && !/^parts?$/i.test(quoted)) return quoted;
  }
  // "part(s)" and "file(s)" are plain words, not calls.
  const call = /\b([A-Za-z_$][\w$.]+)\((?!(?:e?s|ies|ly|e?d|ing)\))(?:[^()\s]*|[^()]*[,:=][^()]*)\)/.exec(text);
  if (call !== null) return `${call[1] as string}()`;
  const words = text.split(/[\s"'`,;:()[\]<>]+/).map((w) => w.replace(/^[*]+|[.!?*]+$/g, ""));
  return words.find((w) => isFileWord(w) || isCodeWord(w)) ?? null;
}

/** What a spec says when it says that its parts are not independent. */
export interface NotIndependentStatement {
  /** The text of the reason line, or null when there is none. */
  readonly reason: string | null;
  /** The file or function the reason names. Null = the reason counts as missing. */
  readonly named: string | null;
}

/** Terminal control sequences: colours and the like, and window titles and links. */
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?)/g;

/** A reason without control characters and invisible ones: they are not part of what it says, and they must not reach a terminal. */
const plainText = (reason: string): string => reason.replace(ANSI, "").replace(/\p{Cf}+/gu, "").replace(/\p{Cc}+/gu, " ").trim();

/** The not-independent statement of a spec, or null when it makes none. Of several statements, the first whose reason names a file or a function counts. Pure. */
export function notIndependentStatement(specMd: string): NotIndependentStatement | null {
  const lines = specMd.split(/\r?\n/);
  let found: NotIndependentStatement | null = null;
  for (let at = 0; at < lines.length; at++) {
    if (!saysNotIndependent(lines[at] ?? "")) continue;
    const written = lines.slice(at, at + 4).map((line) => REASON_LINE.exec(line)?.[1]).find((r) => r !== undefined);
    const reason = written === undefined ? null : plainText(written);
    const named = reason === null ? null : nameInReason(reason);
    if (named !== null) return { reason, named };
    if (found === null || (found.reason === null && reason !== null)) found = { reason, named };
  }
  return found;
}

/**
 * Why a parallel spec's declaration was refused for a reason the author can fix by rewriting it, or null. Fixable: a missing, empty, repeated or unreadable
 * 'Files:' line, an 'After joining:' line that names a path KStack cannot read or that is not the part's own, an overlap between parts, a shared file named by a part, a split spec with no '## Contract between parts' section, or 'Parts are not independent.' with no reason under it that names a file or a function. Not fixable (null):
 * a spec whose reason for not being independent names one (it is respected), or a spec that is split and passes. Pure; it asks nothing new of
 * `planPartSplit`, whose rules are unchanged (the contract section is checked beside it, by `decideParallel`).
 */
export function fixableDeclarationProblem(specMd: string): string | null {
  const statement = notIndependentStatement(specMd);
  if (statement !== null) {
    if (statement.named !== null) return null;
    const what = statement.reason === null ? "without a reason" : "with a reason that names no file and no function, so it counts as missing";
    return `The spec says "${NOT_INDEPENDENT_LINE}" ${what}. Look once more for one other sound cut into two, by the rules above. If there is one, declare each part's own 'Files:' line and the contract instead. If there is none, keep that line and write '${NOT_INDEPENDENT_REASON_LABEL} <the file or function that prevents a sound cut, its name in backticks, and why>' directly under it.`;
  }
  const plan = planPartSplit(specMd);
  if (!plan.parallel) return plan.reason;
  return hasContractSection(specMd)
    ? null
    : `The parts are declared, but the spec has no '${CONTRACT_HEADING}' section. Add it: list every name, signature, export, file format, CLI flag or data shape that one part provides and the other uses, and say which part owns each one.`;
}
