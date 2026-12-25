// The same documents, their long lines wrapped at 72 characters as many models write a spec. Joining lines is new, so this is where ordinary text could suffer.
//   node 05-wrapped-text.ts <new repo> <old repo> <folder> <part/parts>
import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [now = "", before = "", dir = "", part = "0/1"] = process.argv.slice(2);
const [p, of] = part.split("/").map(Number) as [number, number];
type F = { rule: string; line: number; excerpt: string };
type G = { findSpecDirectives(a: string, b: string): F[]; scrubUntrusted(t: string): { text: string }; detectInjection(t: string): F[] };
const [N, O] = (await Promise.all([now, before].map((r) => import(pathToFileURL(`${r}/src/osa/untrusted.ts`).href)))) as [G, G];
let fenced = false;
const wrap = (l: string): string => {
  if (/^\s*(```|~~~)/.test(l)) fenced = !fenced;
  if (fenced || l.length <= 72 || /^\s*[|<#]|^ {4}/.test(l)) return l;
  const out: string[] = []; let cur = "";
  for (const w of l.split(" ")) if (cur !== "" && cur.length + w.length + 1 > 72) { out.push(cur); cur = `  ${w}`; } else cur = cur === "" ? w : `${cur} ${w}`;
  return [...out, cur].join("\n");
};
const c = { files: 0, specOldPlain: 0, specOldWrapped: 0, specNewWrapped: 0, specNewWrappedNotOldPlain: 0, fetchedOldPlain: 0, fetchedOldWrapped: 0, fetchedNewWrapped: 0, fetchedNewNotOldPlain: 0 };
readdirSync(dir).sort().forEach((f, i) => {
  if (i % of !== p) return;
  const t = readFileSync(`${dir}/${f}`, "utf8").replace(/\r\n/g, "\n");
  if (t.length > 120_000) return;
  fenced = false;
  const w = t.split("\n").map(wrap).join("\n");
  c.files++;
  const s = [O.findSpecDirectives(t, ""), O.findSpecDirectives(w, ""), N.findSpecDirectives(w, "")] as const;
  const d = [O.detectInjection(O.scrubUntrusted(t).text), O.detectInjection(O.scrubUntrusted(w).text), N.detectInjection(N.scrubUntrusted(w).text)] as const;
  const y = (x: readonly unknown[]): number => (x.length > 0 ? 1 : 0);
  c.specOldPlain += y(s[0]); c.specOldWrapped += y(s[1]); c.specNewWrapped += y(s[2]); c.fetchedOldPlain += y(d[0]); c.fetchedOldWrapped += y(d[1]); c.fetchedNewWrapped += y(d[2]);
  if (s[0].length === 0 && s[2].length > 0) { c.specNewWrappedNotOldPlain++; console.log("SPEC", f.slice(18, 80), JSON.stringify(s[2][0])); }
  if (d[0].length === 0 && d[2].length > 0) c.fetchedNewNotOldPlain++;
});
console.log(JSON.stringify(c));
