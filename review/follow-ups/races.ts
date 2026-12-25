// Questions 1 and 2: two processes past every check at the same moment (HOLD_TAKE), and at 0, 0.2, 1 and 3 s. Both persons say yes. Counts overlapping work, builds, and starts of the second.
// ROOT=<checkout> [ROUNDS=<n>] [HOGS=<n>] node races.ts 2>/dev/null
import { join } from "node:path"; import { spawn } from "node:child_process";
import { done } from "./kit.ts";
import { brief, decide, events, field, git, lines, start, together } from "./field.ts";
const pre = join(import.meta.dirname, "preload.mjs"); const rounds = Number(process.env["ROUNDS"] ?? 2); const T: Record<string, any> = {}; const said = new Set<string>(); const jobs: (() => Promise<void>)[] = [];
for (const [a, b] of [["resume", "resume"], ["osa_spec", "resume"], ["resume", "osa_spec"], ["osa_spec", "osa_spec"]] as const) for (const gap of ["forced", 0, 200, 1000, 3000] as const) for (const stop of ["MCP", "terminal"] as const) for (let i = 0; i < rounds; i++) jobs.push(async () => {
  if (gap === "forced" && a === "resume" && b === "osa_spec") return; const r = await field(stop); decide(r, "yes"); const env = gap === "forced" ? { PRELOAD: pre, HOLD_TAKE: "1500" } : {}; const at = Date.now() + 1500;
  const A = start(r, a, { say: r.say, textMs: 250, turnMs: 250, startAt: at }, env), B = start(r, b, { say: r.say, textMs: 250, turnMs: 250, startAt: at + (gap === "forced" ? 0 : gap) }, env); await Promise.all([A.ended, B.ended]);
  const k = `${a} + ${b}, gap ${String(gap)}`; const s = (T[k] ??= { trials: 0, bothWorked: 0, twoBuilds: 0, crashed: 0, notFinished: 0 }); s.trials++; if (together(r)) s.bothWorked++; if (events(r).filter((e: string) => e === "build_started").length > 1) s.twoBuilds++;
  const st = await r.status(); const summaries = git(r.repo, "log", "--format=%s").split("\n").filter((l: string) => /run summary/.test(l)).length; if (summaries !== 1) s.notFinished++; void st; void lines;
  for (const c of [A, B]) { if (/THREW|ENOENT/.test(c.out) || c.out === "") { s.crashed++; said.add(`CRASH ${brief(c.out, 300)}`); } const m = /(Run [^ ]+ is already being carried on[^"]*|Nothing was changed by this call[^"]*|error: run [^ ]+ is already[^"]*)/i.exec(c.out); if (m) said.add(brief(m[1], 260).replace(/[0-9a-f-]{36}/g, "<id>").replace(/process \d+ on \S+ since \S+/, "process <n> on <host>, since <time>")); }
});
const hogs = Array.from({ length: Number(process.env["HOGS"] ?? 0) }, () => spawn(process.execPath, ["-e", "for(;;);"], { stdio: "ignore" })); // HOGS=<n>: a busy machine
await Promise.all([0, 1, 2, 3].map(async (k) => { for (let i = k; i < jobs.length; i += 4) await jobs[i]?.(); })); for (const h of hogs) h.kill("SIGKILL"); console.table(T); for (const s of said) console.log(s); done();
