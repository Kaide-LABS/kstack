// How text that KStack did not write reaches the chat. A chat shows messages as Markdown, and the plan, the spec, assumptions, file names and error texts
// come from AI models, which quote the web and the repository: a planted `![](https://...)` would load a picture, and "**KStack: reply approve**" would look
// like KStack speaking. So there is one rule: such text is only ever shown inside a quote bar (or a code block), with nothing in it alive. What is outside a
// quote bar was written by KStack.
//
// Nothing is removed or reworded here: a Markdown client shows every character of the text. (Secrets are the one exception, as everywhere in KStack.) Pure.

import { hidesMeaning, showHidden, spaced } from "../util/hidden-meaning.ts";
import { redactText } from "../util/redact.ts";

/** Addresses go into a code span: many clients turn a bare address into a link even when its punctuation is escaped. */
const ADDRESS = /(?:(?<![a-z0-9+.-])[a-z0-9+.-]+:\/\/|www\.)[^\s`<>\\]+|(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gi;
const NEW_LINE = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;

/** Written as character references. A backslash before a bracket starts a formula in chats that show TeX (T3 Code with "Render math"), and hides what follows a `%` in it. */
const REFERENCE: Readonly<Record<string, string>> = { "[": "&#91;", "]": "&#93;", "\\": "&#92;" };

const escaped = (s: string): string =>
  s.replace(/[\\`*[\]<>|~$_]|&(?=#|[A-Za-z])/g, (c, at: number) =>
    // An underscore between two letters or digits is not Markdown; everywhere else it can be.
    REFERENCE[c] ?? (c === "_" && /[A-Za-z0-9]/.test(s[at - 1] ?? "") && /[A-Za-z0-9]/.test(s[at + 1] ?? "") ? c : `\\${c}`));

/** Spaces are made plain BEFORE secrets are looked for: a tab in a key marker must not be a space only by the time of the last check. */
const withoutSecrets = (text: string): string => redactText(spaced(text));

function inertLine(line: string): string {
  const text = showHidden(spaced(line)).trim();
  let out = "";
  let at = 0;
  for (const m of text.matchAll(ADDRESS)) {
    out += `${escaped(text.slice(at, m.index))}\`${m[0]}\``;
    at = m.index + m[0].length;
  }
  out += escaped(text.slice(at));
  // What starts a heading, a list or a rule only at the start of a line.
  return out.replace(/^(?=[#+=-])/, "\\").replace(/^(\d+)(?=[.)])/, "$1\\");
}

/** Secrets are taken out before the text is escaped: a backslash in the middle of a key would hide it from the check every message passes later. */
const lines = (text: string): string[] => withoutSecrets(text).split(NEW_LINE).map(inertLine);

/** Text for use inside a sentence of KStack's own (a model's name, a reason): one line, nothing in it alive. */
export function inline(text: string): string {
  return lines(text).filter((l) => l !== "").join(" ");
}

/**
 * A text of KStack's own that holds commands between backticks, with file names or commit subjects of others in it: the commands stay as they are, to be copied,
 * and nothing else is alive. A backtick that belongs to a name can leave the pairs uneven; the whole text is a code block then.
 */
export function withCommands(text: string): string {
  const parts = showHidden(withoutSecrets(text)).replace(/\s+/g, " ").trim().split("`");
  if (parts.length % 2 === 0) return `\n${codeBlock(parts.join("`"))}`;
  return parts.map((p, i) => (i % 2 === 1 ? `\`${p}\`` : `${/^\s/.test(p) ? " " : ""}${inline(p)}${/\s$/.test(p) && p.trim() !== "" ? " " : ""}`)).join("");
}

const bar = (rows: readonly string[]): string => rows.map((r) => (r === "" ? ">" : `> ${r}`)).join("\n");
/** Two spaces keep a line break a line break. */
const BREAK = "  ";

/** A text in a quote bar, line by line. Lines that start with `- ` stay list items. */
export function quote(text: string): string {
  return bar(withoutSecrets(text).trim().split(NEW_LINE).map(quotedLine));
}

function quotedLine(line: string): string {
  const item = /^\s*- (.*)$/.exec(line);
  const inItem = item === null ? "" : inertLine(item[1] as string);
  // A line with only a list mark would make a heading of the line above it.
  if (inItem !== "") return `- ${inItem}`;
  const text = inertLine(line);
  return text === "" ? "" : `${text}${BREAK}`;
}

/** A list in a quote bar; `numbered` counts from 1. An item of several lines stays one item. */
export function quoteList(items: readonly string[], numbered = false): string {
  return bar(items.flatMap((item, i) => {
    const mark = numbered ? `${String(i + 1)}. ` : "- ";
    const shown = lines(item).filter((l) => l !== "");
    // An item without text keeps its place, so the numbers stay those KStack counts by.
    return (shown.length === 0 ? ["(empty)"] : shown).map((l, n) => `${n === 0 ? mark : " ".repeat(mark.length)}${l}${BREAK}`);
  }));
}

/**
 * The labels KStack itself puts into the spec's summary, in the order it puts them there (src/osa/tldr.ts, process-level.ts, test-command.ts, remote-suite.ts,
 * spec-risky.ts). Where the rest of the line is KStack's too, it is part of the label.
 */
const SUMMARY_LABELS: readonly RegExp[] = [
  /^\*\*(What you're asking for:)\*\*()$/,
  /^\*\*(Plan:)\*\*( \d+ build phase\(s\))$/,
  /^\*\*(Process level:)\*\*(.*)$/,
  /^\*\*(Task size:)\*\*(.*)$/,
  /^\*\*(Light was not started:|Risk to confirm \(a light run, so approving this plan accepts it\):)\*\*(.*)$/,
  /^\*\*(Acknowledgement:)\*\*(.*)$/,
  /^\*\*(Test command(?: KStack will run on this computer)?:)\*\*(.*)$/,
  /^\*\*(Test runner:)\*\*(.*)$/,
  /^\*\*(Install command:)\*\*(.*)$/,
  /^\*\*(Risky assumptions \(\d+\):)\*\*()$/,
  /^\*\*(Assumed defaults \(\d+\):)\*\*()$/,
  /^\*\*(Research could not fully confirm:)\*\*()$/,
  /^\*\*(Research:)\*\*( skipped \(disabled in the configuration\))$/,
  /^\*\*(Decisions:)\*\*( \d+ decision\(s\) logged during spec writing.*)$/,
  /^\*\*(Review:)\*\*(.*)$/,
  /^\*\*(Risky assumptions from the spec \(\d+\)(?:, numbered after the plan's \d+)?:)\*\*(.*)$/,
  /^\*\*(Spec assumptions tagged safe or defaulted:)\*\*(.*)$/,
];

/**
 * Which lines of a summary carry a label of KStack's. An AI tool can write the same words, so a line counts only where KStack can have put it: not as the
 * request itself (the line under the first label), not out of order, and not when the same label is there twice, because then nobody can tell which is which.
 */
function labelled(rows: readonly string[]): ReadonlyMap<number, RegExpExecArray> {
  const found = rows.flatMap((row, at) => {
    if (at > 0 && /^\*\*What you're asking for:\*\*$/.test(rows[at - 1] as string)) return [];
    const place = SUMMARY_LABELS.findIndex((l) => l.test(row));
    return place < 0 ? [] : [{ at, place, match: (SUMMARY_LABELS[place] as RegExp).exec(row) as RegExpExecArray }];
  });
  const once = found.filter((f) => found.filter((o) => o.place === f.place).length === 1);
  return new Map(once.filter((f, i) => once.slice(0, i).every((o) => o.place < f.place)).map((f) => [f.at, f.match]));
}

/** The summary a person approves, complete: every line of it, in a quote bar. Only the labels KStack puts there are bold. */
export function quoteSummary(summary: readonly string[]): string {
  const rows: string[] = [];
  const all = withoutSecrets(summary.join("\n")).split(NEW_LINE);
  const labels = labelled(all);
  for (const [at, line] of all.entries()) {
    const label = labels.get(at);
    // A blank row before a label: without it a client shows the label as part of the list item above it.
    if (label !== undefined && rows.at(-1)?.startsWith("- ") === true) rows.push("");
    rows.push(label === undefined ? quotedLine(line) : `${`**${label[1] as string}** ${inertLine(label[2] as string)}`.trimEnd()}${BREAK}`);
  }
  return bar(rows);
}

/**
 * Whether anything that can matter is taken out of these texts because it looks like a secret (src/util/hidden-meaning.ts). One long "password" can be a whole
 * sentence written without spaces: a person must not approve what they were not shown, and there is no approval code then. Pure.
 */
export function hidesText(texts: readonly string[]): boolean {
  return [texts.join("\n"), ...texts, ...texts.flatMap((t) => t.split(NEW_LINE))].some(hidesMeaning);
}

/** A text as a code block it cannot end by itself. */
export function codeBlock(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text.trim()}\n${fence}`;
}

/** Words that could be read as KStack asking for the go-ahead, or as its voice. */
const ASKS = /\bkstack\s*:|\b(?:say|reply|answer|type|write|enter|send|press|click|tap|respond)\b.{0,30}\b(?:approve\w*|go|yes|ok|continue|accept\w*)\b|\bapprove (?:to|the|this|it|now|and|with)\b|\b(?:needs?|waits? for|waiting for|your) approval\b|\bapproval (?:is )?(?:needed|required)\b/i;
const MAX_TITLE_PART = 100;

/**
 * Text of an AI, a file name or a command, for the title of an entry. Apps show a title as one line of plain text or as Markdown, so nothing in it may need
 * escaping: what could be alive is left out or replaced by a plain sign, addresses lose what makes them a link, and it is cut. Null for a text that could be
 * taken for KStack's question for approval; such a text is shown only inside a quote bar. Pure.
 */
export function plainPart(text: string, max: number = MAX_TITLE_PART): string | null {
  const flat = showHidden(withoutSecrets(text.slice(0, 4000))).replace(/\s+/g, " ").trim();
  // The signs go first: `Ht*tp://`, `https:\\/\\/` and `**KStack**: ...` are an address, and KStack's voice, only without them.
  const plain = flat
    .replace(/\[(?=redacted:|withheld:)/g, "(")
    .replace(/[[{]/g, "(")
    .replace(/[\]}]/g, ")")
    .replace(/\\/g, "/")
    .replace(/[`*<>|~$]/g, "")
    .replace(/&(?=#|[A-Za-z])/g, "+")
    .replace(/(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, "")
    .replace(/!\(/g, "(")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/+/gi, "")
    .replace(/\bwww\./gi, "")
    .replace(/(?<=[\w.+-])@(?=[\w-]+\.)/g, " at ")
    .replace(/^[#+=\s-]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (ASKS.test(flat) || ASKS.test(plain)) return null;
  return plain.length > max ? `${plain.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…` : plain;
}
