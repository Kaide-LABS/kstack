// The owner's own check: 30 points, each with a few lines from a spec, to be answered yes or no without knowing the arm or what the judge said.
import type { DocLine, JudgedDocument } from "./blind.ts";
import { shuffled } from "./grade.ts";
import type { Checklist, Grade } from "./types.ts";

export interface HumanItem {
  readonly n: number;
  readonly key: string;
  readonly id: string;
  readonly need: string;
  readonly lines: readonly string[];
  /** The judge's two answers. Kept in the answer file, never in the form. */
  readonly judge: readonly [boolean, boolean];
}

const words = (s: string): Set<string> => new Set((s.toLowerCase().match(/[a-z]{4,}/g) ?? []).map((w) => w.slice(0, 6)));

/** The lines of the document closest to the point by shared words, the quoted ones first in rank but shown in document order. Pure. */
export function closestLines(doc: JudgedDocument, need: string, quotes: readonly string[], count = 4): string[] {
  const want = words(need);
  const rank = (l: DocLine): number => (quotes.includes(l.text) ? 1000 : [...words(l.text)].filter((w) => want.has(w)).length);
  const lines = doc.lines.map((l, at) => ({ l, at })).filter(({ l }) => !l.text.startsWith("## ") && l.text.length > 15);
  return lines.sort((a, b) => rank(b.l) - rank(a.l) || a.at - b.at).slice(0, count).sort((a, b) => a.at - b.at).map(({ l }) => (l.out ? `(under "out of scope") ${l.text}` : l.text));
}

/** Up to 10 points on which the passes disagree, then equal numbers the judge called covered and not covered; serious ones only. Pure for a seed. */
export function pickHumanItems(grades: readonly Grade[], docs: ReadonlyMap<string, JudgedDocument>, checklistFor: (key: string) => Checklist, seed: string, total = 30): HumanItem[] {
  type Pick = Omit<HumanItem, "n" | "lines"> & { readonly quotes: string[] };
  const all: Pick[] = [];
  for (const g of grades.filter((x) => x.pass === 1)) {
    const h = grades.find((x) => x.pass === 2 && x.key === g.key);
    if (h === undefined || !docs.has(g.key)) continue;
    for (const item of checklistFor(g.key).items.filter((i) => i.severity === "serious")) {
      const [a, b] = [g.answers.find((x) => x.id === item.id), h.answers.find((x) => x.id === item.id)];
      if (a === undefined || b === undefined) continue;
      all.push({ key: g.key, id: item.id, need: item.need, judge: [a.verdict === "covered", b.verdict === "covered"], quotes: [a.quote, b.quote].filter((q): q is string => q !== null) });
    }
  }
  const mixed = shuffled(all, seed);
  const split = mixed.filter((p) => p.judge[0] !== p.judge[1]).slice(0, Math.floor(total / 3));
  const yes = mixed.filter((p) => p.judge[0] && p.judge[1]);
  const no = mixed.filter((p) => !p.judge[0] && !p.judge[1]);
  const half = Math.ceil((total - split.length) / 2);
  const chosen = [...split, ...yes.slice(0, half), ...no.slice(0, total - split.length - Math.min(half, yes.length))].slice(0, total);
  return shuffled(chosen, `${seed}|order`).map(({ quotes, ...p }, i) => ({ ...p, n: i + 1, lines: closestLines(docs.get(p.key) as JudgedDocument, p.need, quotes) }));
}

export function renderHumanForm(items: readonly HumanItem[], requestOf: (key: string) => string): string {
  return [
    "# Your check of the judge",
    "",
    `${String(items.length)} points, about 20 minutes. For each: would programmers who follow the lines below build what the point asks for?`,
    "Write `yes` or `no` after `ANSWER:`. If a point is only hinted at, or left open, the answer is no. Leave it empty when you cannot tell.",
    "The lines are the ones of that specification closest to the point. You are not told which method wrote it, nor what the judge said.",
    "",
    ...items.flatMap((i) => [`## ${String(i.n)}`, "", `Request: ${requestOf(i.key)}`, "", `**Point: ${i.need}**`, "", ...i.lines.map((l) => `> ${l.replace(/^- /, "")}\n>`), "", "ANSWER:", ""]),
  ].join("\n");
}

/** Reads a filled-in form: the answer of each numbered point, null when it was left empty. Throws on anything but yes or no. Pure. */
export function readHumanForm(text: string): Map<number, boolean | null> {
  const out = new Map<number, boolean | null>();
  for (const part of text.split(/^## (?=\d+\s*$)/m).slice(1)) {
    const n = Number(/^\d+/.exec(part)?.[0]);
    const raw = (/^ANSWER:[ \t]*(.*)$/m.exec(part)?.[1] ?? "").trim().toLowerCase();
    if (raw !== "" && !/^(y|yes|n|no)\.?$/.test(raw)) throw new Error(`point ${String(n)}: the answer must be yes or no, not "${raw}"`);
    out.set(n, raw === "" ? null : raw.startsWith("y"));
  }
  return out;
}

export interface HumanResult {
  readonly answered: number;
  readonly share: number | null;
  /** Points the owner calls covered and the judge does not, and the other way round (both passes agreeing). */
  readonly judgeTooStrict: number;
  readonly judgeTooKind: number;
}

/** Points on which the judge disagreed with itself count half. Fewer than 20 answers give no share. Pure. */
export function compareHuman(items: readonly HumanItem[], answers: ReadonlyMap<number, boolean | null>): HumanResult {
  let answered = 0, right = 0, strict = 0, kind = 0;
  for (const i of items) {
    const a = answers.get(i.n) ?? null;
    if (a === null) continue;
    answered += 1;
    right += i.judge.filter((j) => j === a).length / 2;
    if (a && !i.judge[0] && !i.judge[1]) strict += 1;
    if (!a && i.judge[0] && i.judge[1]) kind += 1;
  }
  return { answered, share: answered < 20 ? null : right / answered, judgeTooStrict: strict, judgeTooKind: kind };
}
