// One stage of a run, in its own process so it can be killed. node stage.ts <checkout> <repo> <cancel|kill|resume>
// Parts A and B, two seats. A builds; B hangs in `cancel` and `kill`, and builds in `resume`.
import { count, load, runScenario, sleep } from "./clock-lib.ts";
const [root, repo, stage] = process.argv.slice(2) as [string, string, string];
const k = await load(root);
const c = new AbortController();
const r = await runScenario(k, repo, {
  seats: { "claude-code": 2 }, letters: ["A", "B"], signal: c.signal, act: (part) => (stage !== "resume" && part === "p1-b" ? "hang" : "ok"),
  onStart: (n) => { if (n === 2) { if (stage === "cancel") void sleep(1500).then(() => c.abort()); if (stage === "kill") void sleep(1500).then(() => process.kill(process.pid, "SIGKILL")); } },
});
const n = typeof k.phase.partsBalanceData === "function" ? await count(k, repo, r.out, r.baseSha) : null;
console.log(JSON.stringify({ stage, parts: r.out.parts.map((p: any) => ({ part: p.name, state: p.state, reason: p.reason })), clock: n === null ? "none in this version" : n.complete ? n.n : "unknown", turns: n?.rows.map((x: any) => x.builder_turns?.length ?? null) }));
process.exit(0);
