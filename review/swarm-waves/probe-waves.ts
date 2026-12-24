// Tries to get a bad plan accepted, or a good plan refused, by the wave reader. Pure functions only: no model, no git.
// Usage: node probe-waves.ts <checkout of e51ed89>
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const root = resolve(process.argv[2] ?? ".");
const { planPartWaves } = await import(pathToFileURL(`${root}/src/dispatch/part-waves.ts`).href);
type P = { files?: string; needs?: string; raw?: string };
const spec = (...ps: P[]): string => ["# Phase 1", "", ...ps.flatMap((p, i) => { const l = String.fromCharCode(65 + i); return [`## Part ${l}`, `Files: ${p.files ?? `src/${l.toLowerCase()}.ts`}`, ...(p.needs !== undefined ? [`Needs: ${p.needs}`] : []), ...(p.raw !== undefined ? [p.raw] : []), "Build it.", ""]; }), "## Contract between parts", "- load"].join("\n");
const A = { needs: "Part A" };
const show = (s: string): string => { try { const p = planPartWaves(s); return p.parallel ? `ACCEPTED ${p.waves.map((w: string[]) => w.join("")).join(" > ")}` : `refused: ${p.reason}`; } catch (e) { return `THROWS ${String(e)}`; } };
const fence = "```";
const groups: Record<string, [string, string, string][]> = {
  "Overlap by another spelling (must be refused)": [
    ["letter case", spec({ files: "src/Store.ts" }, { ...A, files: "SRC/store.ts" }, A), "refused"],
    ["./ and //", spec({ files: "./src//a.ts" }, { ...A, files: "src/a.ts" }, A), "refused"],
    ["..", spec({}, { ...A, files: "src/x/../a.ts" }, A), "refused"],
    ["folder against file, two waves", spec({ files: "src/" }, { ...A, files: "src/b.ts" }, A), "refused"],
    ["file against folder, other case", spec({ files: "SRC/lib/a.ts" }, { ...A, files: "src/lib" }, A), "refused"],
    ["unicode forms", spec({ files: "src/caf\u00e9.ts" }, { ...A, files: "src/cafe\u0301.ts" }, A), "refused"],
    ["backslash", spec({}, { ...A, files: "src\\a.ts" }, A), "refused"],
    ["short name", spec({}, { ...A, files: "SRC~1/a.ts" }, A), "refused"],
    ["trailing dot", spec({}, { ...A, files: "src/a.ts." }, A), "refused"],
    ["glob", spec({}, { ...A, files: "src/*" }, A), "refused"],
    ["repo root", spec({ files: "." }, A, A), "refused"],
    ["absolute", spec({ files: "/src/a.ts" }, A, A), "refused"],
    ["backticks and space", spec({ files: "` src/a.ts `" }, { ...A, files: "src/a.ts" }, A), "refused"],
    ["percent escape (two real files)", spec({ files: "src/a%2Ets" }, { ...A, files: "src/b.ts" }, A), "accepted"],
  ],
  "Shared files": [
    ["package.json alone in first wave", spec({ files: "package.json, src/a.ts" }, A, A), "accepted"],
    ["PACKAGE.JSON in a middle part", spec({}, { ...A, files: "PACKAGE.JSON" }, A), "refused"],
    ["nested tsconfig in a middle part", spec({}, { ...A, files: "pkg/tsconfig.build.json" }, A), "refused"],
    ["package.json alone, index too", spec({ files: "package.json" }, A, A, { needs: "B, C", files: "./PACKAGE.json" }), "refused"],
    ["package.json as a folder prefix", spec({ files: "package.json" }, { ...A, files: "package.json/x" }, A), "refused"],
    [".OSA alone", spec({ files: ".OSA/x" }, A, A), "refused"],
    ["src/runs alone", spec({ files: "src/runs/x.ts" }, A, A), "refused"],
    [".git alone", spec({ files: ".git/config" }, A, A), "?"],
    ["folder that holds package.json, middle part", spec({}, { ...A, files: "packages/b" }, { ...A, files: "packages/c" }), "accepted"],
  ],
  "Loops, missing parts, shapes": [
    ["loop beside a good wave", spec({}, { needs: "C" }, { needs: "B" }, A, A), "refused"],
    ["self in a list", spec({}, { needs: "A, B" }, A), "refused"],
    ["part not declared", spec({}, { needs: "A, E" }, A), "refused"],
    ["gap in the letters", spec({}, A, A).replace("## Part B", "## Part D"), "refused"],
    ["part twice", spec({}, A, A).replace("## Part C", "## Part B"), "refused"],
    ["needs of Part F", spec({}, { needs: "Part F" }, A), "refused"],
    ["cyrillic A", spec({}, { needs: "Part \u0410" }, A), "refused"],
    ["full diamond", spec({}, A, A, { needs: "B, C" }, { needs: "B, C" }), "refused"],
    ["unrelated part D beside a foundation", spec({}, A, A, {}), "refused"],
  ],
  "A dependency is written, but not in the one accepted form (accepting it as ONE wave is a bad plan)": [
    ["quoted > Needs:", spec({}, { raw: "> Needs: Part A" }, {}), "refused"],
    ["`Needs:` in backticks", spec({}, { raw: "`Needs:` Part A" }, {}), "refused"],
    ["whole line in backticks", spec({}, { raw: "`Needs: Part A`" }, {}), "refused"],
    ["*Needs:* one star", spec({}, { raw: "*Needs:* Part A" }, {}), "refused"],
    ["__Needs:__", spec({}, { raw: "__Needs:__ Part A" }, {}), "refused"],
    ["+ Needs: bullet", spec({}, { raw: "+ Needs: Part A" }, {}), "refused"],
    ["1. Needs: bullet", spec({}, { raw: "1. Needs: Part A" }, {}), "refused"],
    ["### Needs: heading", spec({}, { raw: "### Needs: Part A" }, {}), "refused"],
    ["### Needs heading, list below", spec({}, { raw: "### Needs\n- Part A" }, {}), "refused"],
    ["Need: (singular)", spec({}, { raw: "Need: Part A" }, {}), "refused"],
    ["Needs Part A (no colon)", spec({}, { raw: "Needs Part A" }, {}), "refused"],
    ["Depends on: Part A", spec({}, { raw: "Depends on: Part A" }, {}), "refused"],
    ["full-width colon", spec({}, { raw: "Needs\uff1a Part A" }, {}), "refused"],
    ["same line as Files:", spec({}, { files: "src/b.ts", raw: "Tests: x. Needs: Part A" }, {}), "refused"],
    ["after a code block with a # comment", spec({}, { raw: `${fence}sh\n# install\nnpm ci\n${fence}\nNeeds: Part A` }, {}), "refused"],
    ["Needs: above the first part", `Needs: Part A\n\n${spec({}, {}, {})}`, "?"],
    ["two of three users written wrongly", spec({}, A, { raw: "`Needs:` Part A" }, A), "refused"],
  ],
  "Examples and quoted text": [
    ["Needs: only inside a code fence", spec({}, { raw: `${fence}\nNeeds: Part A\n${fence}` }, {}), "not read"],
    ["real line plus the same in a fence", spec({}, { ...A, raw: `${fence}\nNeeds: Part A\n${fence}` }, A), "accepted"],
    ["prose line: Needs: Node 22", spec({}, { raw: "Needs: Node 22" }, {}), "refused (safe)"],
    ["Needs: inside an HTML comment", spec({}, { raw: "<!--\nNeeds: Part A\n-->" }, {}), "not read"],
  ],
  "Good plans in likely wording (a refusal is safe, but costs the swarm)": [
    ["Part A (the store)", spec({}, { needs: "Part A (the store)" }, A), "accepted"],
    ["Part A / Part B", spec({}, {}, { needs: "Part A / Part B" }), "accepted"],
    ["Part A and Part B.", spec({}, {}, { needs: "Part A and Part B." }), "accepted"],
    ["A + B", spec({}, {}, { needs: "A + B" }), "accepted"],
    ["- / n/a / no other part", spec({ needs: "n/a" }, A, A), "accepted"],
    ["none (foundation)", spec({ needs: "none (foundation)" }, A, A), "accepted"],
    ["Parts A, B, and C", spec({}, {}, {}, { needs: "Parts A, B, and C" }), "accepted"],
    ["bold value", spec({}, { needs: "**Part A**" }, A), "accepted"],
    ["[Part A]", spec({}, { needs: "[Part A]" }, A), "accepted"],
    ["transitive list left short", spec({}, A, A, { needs: "B, C" }), "accepted"],
  ],
};
for (const [g, cases] of Object.entries(groups)) { console.log(`\n== ${g}`); for (const [n, s, want] of cases) console.log(`${n.padEnd(42)} want ${want.padEnd(15)} got ${show(s)}`); }

// Every graph over 2 to 5 parts, against an independent reading of the rules (own reachability and own longest path).
let graphs = 0, accepted = 0, wrong = 0;
const shapes = new Map<string, number>();
for (let n = 2; n <= 5; n++) for (let bits = 0; bits < 2 ** (n * (n - 1)); bits++) {
  const needs: number[][] = []; let b = bits;
  for (let i = 0; i < n; i++) { needs.push([]); for (let j = 0; j < n; j++) if (j !== i) { if (b & 1) needs[i]!.push(j); b = Math.floor(b / 2); } }
  // Kahn: peel parts whose needs are all done; what is left is a loop.
  const wave = Array(n).fill(0); let left = n, w = 0;
  while (left > 0) { w++; const now = [...Array(n).keys()].filter((i) => wave[i] === 0 && needs[i]!.every((j) => wave[j] > 0 && wave[j] < w)); if (now.length === 0) break; for (const i of now) wave[i] = w; left -= now.length; }
  const counts = left > 0 ? [] : Array.from({ length: w }, (_, k) => wave.filter((x) => x === k + 1).length);
  const ok = left === 0 && w <= 3 && counts.filter((c) => c > 1).length === 1 && (w < 3 || (counts[0] === 1 && counts[2] === 1));
  const plan = planPartWaves(spec(...needs.map((l) => (l.length === 0 ? {} : { needs: l.map((j) => `Part ${String.fromCharCode(65 + j)}`).join(", ") }))));
  graphs++;
  const same = plan.parallel === ok && (!ok || plan.parts.every((p: { wave: number }, i: number) => p.wave === wave[i]));
  if (!same) wrong++;
  if (plan.parallel) { accepted++; const k = counts.join("-"); shapes.set(k, (shapes.get(k) ?? 0) + 1); }
}
console.log(`\n== Every graph of 2 to 5 parts: ${graphs}, accepted ${accepted}, different from the independent reading ${wrong}`);
console.log([...shapes].map(([k, v]) => `${k}: ${v}`).join("; "));
