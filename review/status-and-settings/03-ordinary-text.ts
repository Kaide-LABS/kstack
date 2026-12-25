// Ordinary documents through two versions of the guard: which lines does the new one refuse that the old one did not?
//   node 03-ordinary-text.ts <new repo> <old repo> <folder of texts> [part/parts]
import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [now = "", before = "", dir = "", part = "0/1"] = process.argv.slice(2);
const [p, of] = part.split("/").map(Number) as [number, number];
type F = { rule: string; line: number; excerpt: string };
type G = { findSpecDirectives(a: string, b: string): F[]; neutralizeInstructions(a: string, o?: object): { text: string; findings: F[] }; scrubUntrusted(t: string): { text: string }; detectInjection(t: string): F[] };
const load = async (r: string): Promise<G> => (await import(pathToFileURL(`${r}/src/osa/untrusted.ts`).href)) as G;
const [N, O] = [await load(now), await load(before)];
const WORDS: Record<string, RegExp> = { de: /\b(und|nicht|wird|eine)\b/gi, fr: /\b(les|dans|pour|une|est)\b/gi, es: /\b(los|para|una|con|del)\b/gi, pt: /\b(não|para|uma|você|com)\b/gi, it: /\b(che|della|per|sono|il)\b/gi, tr: /\b(ve|için|bir|ile)\b/gi, pl: /\b(nie|jest|się|oraz)\b/gi, vi: /\b(của|và|các|được|không)\b/gi, id: /\b(yang|dan|untuk|dengan)\b/gi, nl: /\b(het|een|voor|niet|deze)\b/gi, en: /\b(the|and|with|you|for)\b/gi };
function lang(t: string): string {
  const n = (re: RegExp): number => (t.match(re) ?? []).length;
  const L = t.length;
  if (n(/\p{Script=Hangul}/gu) > L * 0.03) return "ko";
  if (n(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) > L * 0.03) return "ja";
  if (n(/\p{Script=Han}/gu) > L * 0.03) return "zh";
  if (n(/\p{Script=Cyrillic}/gu) > L * 0.05) return n(/[іїєґ]/giu) > L * 0.005 ? "uk" : "ru+";
  for (const [k, re] of [["ar/fa", /\p{Script=Arabic}/gu], ["he", /\p{Script=Hebrew}/gu], ["el", /\p{Script=Greek}/gu], ["th", /\p{Script=Thai}/gu], ["hi", /\p{Script=Devanagari}/gu]] as const) if (n(re) > L * 0.05) return k;
  return Object.entries(WORDS).map(([k, re]) => [k, n(re) * (k === "en" ? 1 : 1.3)] as const).sort((a, b) => b[1] - a[1])[0]![0];
}
const sum: Record<string, number[]> = {};
let slow = 0;
readdirSync(dir).sort().forEach((f, i) => {
  if (i % of !== p) return;
  const t = readFileSync(`${dir}/${f}`, "utf8");
  const s = (sum[lang(t)] ??= [0, 0, 0, 0, 0, 0, 0]);
  const t0 = performance.now();
  const [ns, os] = [N.findSpecDirectives(t, ""), O.findSpecDirectives(t, "")];
  const [nt, ot] = [N.scrubUntrusted(t).text, O.scrubUntrusted(t).text];
  const [ni, oi] = [N.detectInjection(nt), O.detectInjection(ot)];
  slow = Math.max(slow, performance.now() - t0);
  const fresh = (a: F[], b: F[]): F[] => a.filter((x) => !b.some((y) => y.line === x.line));
  const [fs, fi] = [fresh(ns, os), fresh(ni, oi)];
  const gone = (N.neutralizeInstructions(t).text.length - O.neutralizeInstructions(t).text.length);
  s[0]! += 1; s[1]! += t.split("\n").length; s[2]! += os.length > 0 ? 1 : 0; s[3]! += fs.length > 0 ? 1 : 0; s[4]! += oi.length > 0 ? 1 : 0; s[5]! += fi.length > 0 ? 1 : 0; s[6]! += os.length === 0 && ns.length > 0 ? 1 : 0;
  for (const x of fs) console.log("SPEC", f.slice(18, 90), JSON.stringify(x));
  for (const x of fi) console.log("FETCHED", f.slice(18, 90), JSON.stringify(x), `lost characters: ${String(-gone)}`);
  if (nt !== ot) console.log("SCRUB differs", f.slice(18, 90));
});
console.log("SUM", JSON.stringify(sum));
console.log("SLOWEST FILE, both versions, ms", Math.round(slow));
