// usage: node 05-repeat-under-load.mjs <checkout> <rounds> <tests at once> <cpu burners> [only: regexp]   Repeats the changed tests; prints failures / runs.
import { spawn } from "node:child_process";
const [dir, rounds, par, burn, only = "."] = process.argv.slice(2);
const T = [["src/verify/git-osa-skip.test.ts", "."], ["src/dispatch/parts-limits.test.ts", "token cap is one total"], ["src/osa/turn-resume-e2e.test.ts", "simulated crash|^AC15"], ["src/dispatch/no-progress-stop.test.ts", "spinning grandchild"], ["src/util/exec-activity-edge.test.ts", "^S4: SIGTERM"], ["src/dispatch/turn-resume-parts.test.ts", "^four parts"], ["src/dispatch/live-turn.test.ts", "."], ["src/osa/phase3-e2e.test.ts", "writes files gives one warning"]].filter(([f]) => new RegExp(only).test(f));
const { existsSync } = await import("node:fs"); const { join } = await import("node:path");
const burners = Array.from({ length: Number(burn) }, () => spawn(process.execPath, ["-e", "for(;;);"], { stdio: "ignore" }));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "NODE_TEST_CONTEXT"));
const jobs = []; for (let i = 0; i < Number(rounds); i++) for (const t of T) jobs.push(t);
const res = new Map(); const t0 = Date.now();
await Promise.all(Array.from({ length: Number(par) }, async () => { for (let j; (j = jobs.shift()); ) { const [fs, pat] = j; const files = fs.split(" ").filter((f) => existsSync(join(dir, f))); if (!files.length) continue;
  const out = await new Promise((r) => { let o = ""; const c = spawn(process.execPath, ["--test", "--test-reporter=tap", `--test-name-pattern=${pat}`, ...files], { cwd: dir, env }); c.stdout.on("data", (x) => (o += x)); c.on("close", () => r(o)); });
  const n = (k) => Number(new RegExp(`^# ${k} (\\d+)`, "m").exec(out)?.[1] ?? 0); const e = res.get(fs) ?? { runs: 0, bad: 0, max: 0, why: {} }; e.runs++; if (n("pass") + n("fail") + n("cancelled") === 0) e.why["no test ran"] = (e.why["no test ran"] ?? 0) + 1;
  e.max = Math.max(e.max, ...[...out.matchAll(/duration_ms: ([\d.]+)/g)].map((m) => Number(m[1]) / 1000)); if (n("fail") + n("cancelled") > 0) { e.bad++; const m = (/^\s*error: (?:'(.*)'|\|-\n\s*(.*))/m.exec(out) ?? []); const w = (m[1] ?? m[2] ?? "?").slice(0, 120); e.why[w] = (e.why[w] ?? 0) + 1; } res.set(fs, e); } }));
for (const b of burners) b.kill("SIGKILL");
console.log(`== ${dir.split("/").pop()}: ${rounds} rounds, ${par} at once, ${burn} burners, ${Math.round((Date.now() - t0) / 1000)} s`); for (const [k, e] of [...res].sort()) console.log(`${e.bad}/${e.runs} failed  slowest ${e.max.toFixed(1)} s  ${k.split(" ")[0]} ${JSON.stringify(e.why)}`);
