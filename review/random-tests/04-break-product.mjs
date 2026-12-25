// usage: node 04-break-product.mjs <main checkout> <branch checkout> [parallel] [only: regexp]
// Breaks the product on purpose (one change at a time, in throw-away copies) and runs the test that should notice, as it is on each checkout.
import { spawn } from "node:child_process"; import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { basename, join, resolve } from "node:path";
const [mainDir, branchDir, par = "2", only = "."] = process.argv.slice(2);
const T = { skip: ["src/verify/git-osa-skip.test.ts", "."], git: ["src/verify/git.test.ts src/verify/continuity.test.ts", "."], live: ["src/dispatch/live-turn.test.ts", "."], spin: ["src/dispatch/no-progress-stop.test.ts", "spinning grandchild"], s4: ["src/util/exec-activity-edge.test.ts", "^S4: SIGTERM"], cap: ["src/dispatch/parts-limits.test.ts", "token cap is one total"], four: ["src/dispatch/turn-resume-parts.test.ts", "^four parts"], crash: ["src/osa/turn-resume-e2e.test.ts", "simulated crash"], ac15: ["src/osa/turn-resume-e2e.test.ts", "^AC15"], stall: ["src/osa/turn-resume-e2e.test.ts", "^AC12/AC13"] };
const G = "src/verify/git.ts", L = "src/dispatch/live-turn.ts", E = "src/util/exec.ts", R = "src/dispatch/run-loop.ts", C = "src/dispatch/scheduler.ts", U = "src/dispatch/turn-resume.ts";
const groupKill = (code) => [E, `      process.kill(-pid, sig);\n`, code];
const M = [
  ["commit step reads .osa/ again", "skip", [[G, `":(top)", SKIP_OSA_PATHSPEC]`, `":(top)"]`]]],
  ["list step reads .osa/ again", "skip", [[G, `...(excludeDirs.includes(OSA_DIR_NAME) ? [SKIP_OSA_PATHSPEC] : [])`, ``]]],
  ["skip pattern too wide: .osa-notes/ is left out", "skip", [[G, `glob).os[a]/**`, `glob).os[a]*/**`]]],
  ["same, seen by the older git tests", "git", [[G, `glob).os[a]/**`, `glob).os[a]*/**`]]],
  ["skip pattern matches .osa at any depth", "git skip", [[G, `glob).os[a]/**`, `glob)**/.os[a]/**`]]],
  ["the reset of .osa/ is gone (staged .osa files get in)", "git skip", [[G, `new Set([OSA_DIR_NAME, ...excludeDirs])`, `new Set(["no-such", ...excludeDirs.filter((d) => d !== OSA_DIR_NAME)])`]]],
  ["live file is never written", "live", [[L, `    await writeFile(tmp, body, "utf8");`, `    return;`]]],
  ["live file counts no tool calls", "live", [[L, `tool_calls: counters.toolCalls,\n    last_action: counters.lastAction,\n    files`, `tool_calls: 0,\n    last_action: counters.lastAction,\n    files`]]],
  ["an ended turn stays in the live file", "live", [[L, `registry.turns.delete(info.turnId);`, ``]]],
  ["no redaction in the live file", "live", [[L, `JSON.stringify(redactJson({`, `JSON.stringify(((x: unknown) => x)({`]]],
  ["live file written on every line (no throttle)", "live", [[L, `if (immediate || now`, `if (true || now`]]],
  ["stop kills only the provider, not its group", "spin", [groupKill(`      child.kill(sig);\n`), [E, `.then(() => killTrackedPids(a.probes))`, ``]]],
  ["stop kills nothing", "spin", [groupKill(`      return;\n`), [E, `.then(() => killTrackedPids(a.probes))`, ``]]],
  ["stop kills the group 4 s late", "spin", [groupKill(`      setTimeout(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } }, 4000);\n      child.kill("SIGKILL");\n`), [E, `.then(() => killTrackedPids(a.probes))`, ``]]],
  ["SIGTERM to OSA kills no group", "s4", [[E, `          process.kill(-groupPid, "SIGKILL");`, `          return;`]]],
  ["SIGTERM to OSA kills only the provider", "s4", [[E, `          process.kill(-groupPid, "SIGKILL");`, `          process.kill(groupPid, "SIGKILL");`]]],
  ["no cap check once the slot is granted", "cap", [[R, `        input.refuseAfterAcquire();`, `        void 0;`]]],
  ["cap never reached", "cap", [[C, `tokenCap !== undefined && used >= tokenCap`, `false`]]],
  ["cap counted at twice its size", "cap", [[C, `tokenCap !== undefined && used >= tokenCap`, `tokenCap !== undefined && used >= 2 * tokenCap`]]],
  ["slots granted without a limit", "cap", [[C, `limit: limits[provider] ?? 1`, `limit: 99`]]],
  ["resume starts at the first slot always", "four", [[U, `slotIndex: unfinishedSlot,\n        lastAttempt,`, `slotIndex: 0,\n        lastAttempt,`]]],
  ["a finished part is planned again", "four", [[U, `completed.push({ slotIndex, turnIndex:`, `if (slotIndex === 1) { unfinishedSlot = 1; break; }\n    completed.push({ slotIndex, turnIndex:`]]],
  ["unproven commits are taken as the turn's own", "crash", [["src/dispatch/cut-off-work.ts", `const unproven = tail.filter((c) => !own.has(c));`, `const unproven = tail.filter((c) => !own.has(c) && false);`]]],
  ["a finished turn runs again after a run without a ledger", "ac15", [[U, `    completed.push({ slotIndex: completed.length, turnIndex: found.nnn, record: found.record });`, `    break;`]]],
  ["the recorded conversation is not reopened", "stall crash", [[U, `slotIndex: unfinishedSlot,\n        lastAttempt,\n        reopen,`, `slotIndex: unfinishedSlot,\n        lastAttempt,\n        reopen: null,`]]],
];
const root = mkdtempSync(join(tmpdir(), "rv-mut-")); let id = 0;
async function one(dir, edits, t) {
  const [files, pat] = T[t]; const d = join(root, String(id++));
  cpSync(resolve(dir), d, { recursive: true, filter: (p) => !["node_modules", ".git", "docs", "runs", "bench"].includes(basename(p)) || p.includes("/src/") }); symlinkSync(resolve(dir, "node_modules"), join(d, "node_modules"));
  for (const [f, a, b] of edits) { const s = readFileSync(join(d, f), "utf8"); if (s.split(a).length !== 2) { rmSync(d, { recursive: true }); return `n/a (text found ${s.split(a).length - 1} times)`; } writeFileSync(join(d, f), s.replace(a, () => b)); }
  const out = await new Promise((r) => { let o = ""; const c = spawn(process.execPath, ["--test", "--test-reporter=tap", `--test-name-pattern=${pat}`, ...files.split(" ")], { cwd: d, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "NODE_TEST_CONTEXT")) }); c.stdout.on("data", (x) => (o += x)); c.stderr.on("data", (x) => (o += x)); c.on("close", () => r(o)); });
  rmSync(d, { recursive: true, force: true });
  const n = (k) => Number(new RegExp(`^# ${k} (\\d+)`, "m").exec(out)?.[1] ?? -1); const why = [...out.matchAll(/^\s*error: (?:'(.*)'|\|-\n\s*(.*))/gm)].map((m) => (m[1] ?? m[2]).slice(0, 110)).slice(0, 2);
  return `${n("fail") > 0 ? "CAUGHT" : n("pass") > 0 ? "not noticed" : "NO TEST RAN"} (${n("pass")} pass, ${n("fail")} fail) ${why.join(" / ")}`;
}
const jobs = [["(product unbroken)", Object.keys(T).join(" "), []], ...M].filter(([n]) => new RegExp(only).test(n)).flatMap(([name, ts, ed]) => ts.split(" ").map((t) => [name, t, ed]));
await Promise.all(Array.from({ length: Number(par) }, async () => { for (let j; (j = jobs.shift()); ) { const [name, t, ed] = j; const b = await one(branchDir, ed, t); const m = t === "skip" ? "no such test" : await one(mainDir, ed, t); console.log(`[${t}] ${name}\n    branch: ${b}\n    main:   ${m}`); } }));
rmSync(root, { recursive: true, force: true });
