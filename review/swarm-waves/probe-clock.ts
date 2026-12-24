// The harness clock against the truth, for retries, second passes, fallback, failures, cancel and a missing tool.
// Usage: node probe-clock.ts <checkout of e51ed89>
import { count, drop, load, makeRepo, runScenario, type Scenario } from "./clock-lib.ts";
const k = await load(process.argv[2] ?? ".");
const cancelAt = (n: number): Partial<Scenario> => { const c = new AbortController(); return { signal: c.signal, act: () => "hang", onStart: (i) => { if (i === n) setTimeout(() => c.abort(), 200); } }; };
const two = { "claude-code": 1, "codex-cli": 1 };
const cases: [string, Scenario][] = [
  ["4 seats", { seats: { "claude-code": 4 } }],
  ["3 seats", { seats: { "claude-code": 3 } }],
  ["2 seats", { seats: { "claude-code": 2 } }],
  ["1 seat, first turn leaves no record (retry)", { seats: { "claude-code": 1 }, act: (_p, t) => (t === 0 ? "norecord" : "ok") }],
  ["2 seats, first turn leaves no record (retry)", { seats: { "claude-code": 2 }, act: (_p, t) => (t === 0 ? "norecord" : "ok") }],
  ["1 seat, second pass always", { seats: { "claude-code": 1 }, secondPass: "always" }],
  ["2 seats, second pass when blocked", { seats: { "claude-code": 2 }, secondPass: "when-blocked", act: (_p, t) => (t === 0 ? "blocked" : "ok") }],
  ["fallback to a second provider, 1 seat each", { seats: two, providers: ["claude-code", "codex-cli"], fallback: "auto", act: (_p, _t, pr) => (pr === "claude-code" ? "cli_missing" : "ok") }],
  ["2 seats, the process call throws", { seats: { "claude-code": 2 }, act: () => "throw" }],
  ["cancel with 1 building, 3 waiting for a seat", { seats: { "claude-code": 1 }, ...cancelAt(1) }],
  ["cancel with 2 building, 2 waiting", { seats: { "claude-code": 2 }, ...cancelAt(2) }],
  ["the CLI is not installed (no process ever ran)", { seats: { "claude-code": 4 }, realMissingCli: true }],
];
const peak = (t: { part: string; from: number; to: number }[]): number => k.measure.maxConcurrent(t.map((x) => ({ key: x.part, from: x.from, to: x.to })));
const lines = await Promise.all([0, 1, 2].map(async (lane) => {
  const out: string[] = [];
  for (const [i, [name, sc]] of cases.entries()) {
    if (i % 3 !== lane) continue;
    const repo = await makeRepo(k);
    try {
      const r = await runScenario(k, repo, sc);
      const c = await count(k, repo, r.out, r.baseSha);
      const slack = c.spans.reduce((m, s) => { const t = r.truth.find((x) => x.part === s.part && x.from >= s.from - 5 && x.to <= s.to + 5); return t === undefined ? m : Math.max(m, t.from - s.from, s.to - t.to); }, 0);
      out.push(`${String(i).padStart(2)} ${name.padEnd(48)} truth ${String(peak(r.truth))} (${String(r.truth.length)} processes)  clock ${c.complete ? String(c.n) : "unknown"} (${String(c.spans.length)} turns, largest gap to the truth ${String(slack)} ms)  states ${r.out.parts.map((p: any) => p.state).join(",")}`);
    } catch (e) { out.push(`${String(i)} ${name}: ERROR ${String((e as Error).stack)}`); } finally { await drop(repo); }
  }
  return out;
}));
console.log(lines.flat().sort().join("\n"));
process.exit(0);
