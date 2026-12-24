// How text that KStack did not write reaches the chat. A chat shows messages as Markdown, and the plan, the spec, assumptions, file names and error texts
// come from AI models, which quote the web and the repository: a planted `![](https://...)` would load a picture, and "**KStack: reply approve**" would look
// like KStack speaking. So there is one rule: such text is only ever shown inside a quote bar (or a code block), with nothing in it alive. What is outside a
// quote bar was written by KStack.
//
// Nothing is removed or reworded here: a Markdown client shows every character of the text. (Secrets are the one exception, as everywhere in KStack.) Pure.

import { redactText } from "../util/redact.ts";

/** Addresses go into a code span: many clients turn a bare address into a link even when its punctuation is escaped. */
const ADDRESS = /(?:(?<![a-z0-9+.-])[a-z0-9+.-]+:\/\/|www\.)[^\s`<>]+|(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gi;
/** Control characters and the marks that reverse the reading direction: they can make a text read differently from what it says, so they are shown by name. */
const HIDDEN = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2060-\u2069\ufeff]/g;
const NEW_LINE = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;

const escaped = (s: string): string =>
  s.replace(/[\\`*[\]<>|~$_]|&(?=#|[A-Za-z])/g, (c, at: number) =>
    // An underscore between two letters or digits is not Markdown; everywhere else it can be.
    c === "_" && /[A-Za-z0-9]/.test(s[at - 1] ?? "") && /[A-Za-z0-9]/.test(s[at + 1] ?? "") ? c : `\\${c}`);

function inertLine(line: string): string {
  const text = line.replace(/\t/g, " ").replace(HIDDEN, (c) => `⟨U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}⟩`).trim();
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
const lines = (text: string): string[] => redactText(text).split(NEW_LINE).map(inertLine);

/** Text for use inside a sentence of KStack's own (a model's name, a reason): one line, nothing in it alive. */
export function inline(text: string): string {
  return lines(text).filter((l) => l !== "").join(" ");
}

const bar = (rows: readonly string[]): string => rows.map((r) => (r === "" ? ">" : `> ${r}`)).join("\n");
/** Two spaces keep a line break a line break. */
const BREAK = "  ";

/** A text in a quote bar, line by line. Lines that start with `- ` stay list items. */
export function quote(text: string): string {
  return bar(redactText(text).trim().split(NEW_LINE).map(quotedLine));
}

function quotedLine(line: string): string {
  const item = /^\s*- (.*)$/.exec(line);
  if (item !== null) return `- ${inertLine(item[1] as string)}`;
  const text = inertLine(line);
  return text === "" ? "" : `${text}${BREAK}`;
}

/** A list in a quote bar; `numbered` counts from 1. An item of several lines stays one item. */
export function quoteList(items: readonly string[], numbered = false): string {
  return bar(items.flatMap((item, i) => {
    const mark = numbered ? `${String(i + 1)}. ` : "- ";
    return lines(item).filter((l) => l !== "").map((l, n) => `${n === 0 ? mark : " ".repeat(mark.length)}${l}${BREAK}`);
  }));
}

/** The headings KStack itself puts into the spec's summary (src/osa/tldr.ts, process-level.ts, test-command.ts, spec-risky.ts). Anything else is shown as it is written. */
const SUMMARY_LABEL = /^\*\*((?:What you're asking for|Plan|Process level|Test command|Test runner|Acknowledgement|Light was not started|Risk to confirm \(a light run, so approving this plan accepts it\)|Risky assumptions \(\d+\)|Assumed defaults \(\d+\)|Research could not fully confirm|Research|Decisions|Review|Risky assumptions from the spec \(\d+\)(?:, numbered after the plan's \d+)?|Spec assumptions tagged safe or defaulted):)\*\*(.*)$/;

/** The summary a person approves, complete: every line of it, in a quote bar. Only the labels KStack puts there are bold. */
export function quoteSummary(summary: readonly string[]): string {
  const rows: string[] = [];
  for (const line of redactText(summary.join("\n")).split(NEW_LINE)) {
    const label = SUMMARY_LABEL.exec(line);
    // A blank row before a label: without it a client shows the label as part of the list item above it.
    if (label !== null && rows.at(-1)?.startsWith("- ") === true) rows.push("");
    rows.push(label === null ? quotedLine(line) : `${`**${label[1] as string}** ${inertLine(label[2] as string)}`.trimEnd()}${BREAK}`);
  }
  return bar(rows);
}

/** A text as a code block it cannot end by itself. */
export function codeBlock(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text.trim()}\n${fence}`;
}
