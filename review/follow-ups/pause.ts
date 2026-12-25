// Question 2: a process that is paused (SIGSTOP: a suspended terminal, a frozen machine) for longer than the 30 s of silence, while another one takes the run, and then wakes up.
// ROOT=<checkout> node pause.ts 2>/dev/null. About a minute; all cases run side by side and mostly sleep.
import { check, done, info } from "./kit.ts";
import { brief, decide, did, events, field, git, lines, pause, rescue, start, starts, text, together, until } from "./field.ts";
import { join } from "node:path";
const only = process.env["ONLY"]; const jobs: [string, () => Promise<void>][] = [];
const add = (n: string, f: () => Promise<void>): void => void (only === undefined || n.includes(only) ? jobs.push([n, f]) : 0);
const wake = (c: any): number => { const t = Date.now(); c.kill("SIGCONT"); return t; };
for (const [a, b] of [["resume", "osa_spec"], ["osa_spec", "resume"], ["osa_spec", "osa_spec"], ["resume", "resume"]] as const) add(`text ${a}/${b}`, async () => {
  const r = await field(); const A = start(r, a, { say: r.say, textMs: 1500 }); await until(() => lines(r).some((l) => l.pid === A.pid)); A.kill("SIGSTOP");
  const t0 = Date.now(); const B = start(r, b, { say: r.say, textMs: 900 }); await until(() => lines(r).some((l) => l.pid === B.pid) || B.over, 60_000); const took = Date.now() - t0;
  const t = wake(A); await Promise.race([A.ended, pause(20_000)]); const late = starts(r, A.pid, t); await until(() => did(r, B.pid, "gate", "G") || B.over, 40_000); decide(r, "yes"); await Promise.race([B.ended, pause(60_000)]);
  check(`paused in the spec stage, ${a} then ${b}: the woken one starts nothing, one build, finished`, late.length === 0 && events(r).filter((e: string) => e === "build_started").length === 1 && /finished|exit 0/.test(B.out), `second started after ${String(took)} ms; woken: ${brief(A.out, 200)}; late starts ${late.join(",")}; second: ${brief(B.out.slice(-160), 160)}; files ${r.names().join(" ")}`); A.kill("SIGKILL"); B.kill("SIGKILL");
});
for (const a of ["osa_spec", "resume"]) add(`gate ${a}`, async () => {
  const r = await field(); const A = start(r, a, { say: r.say, turnMs: 700 }); await until(() => did(r, A.pid, "gate", "G")); A.kill("SIGSTOP");
  const B = start(r, "osa_build", { turnMs: 700 }); await until(() => did(r, B.pid, "turn") || B.over); decide(r, "yes"); const t = wake(A); await Promise.race([A.ended, pause(20_000)]); await Promise.race([B.ended, pause(60_000)]);
  check(`paused at the approval question (${a}), another process builds, then the yes arrives here too: one build`, starts(r, A.pid, t).length === 0 && !together(r) && /finished/.test(B.out), `woken: ${brief(A.out, 260)}; its late starts ${starts(r, A.pid, t).join(",")}; second: ${brief(B.out, 300)}; build_started ${String(events(r).filter((e: string) => e === "build_started").length)}`); A.kill("SIGKILL"); B.kill("SIGKILL");
});
for (const a of ["osa_spec", "resume"]) for (const b of ["osa_build", "resume"]) add(`build ${a}/${b}`, async () => {
  const r = await field(); decide(r, "yes"); const A = start(r, a, { say: r.say, turnMs: 2500 }); await until(() => did(r, A.pid, "turn2")); A.kill("SIGSTOP");
  const B = start(r, b, { turnMs: 300 }); const ended = await Promise.race([B.ended, pause(75_000)]); const lock = text(join(r.repo, ".osa", "run.lock")).slice(0, 120); const t = wake(A); await Promise.race([A.ended, pause(40_000)]);
  const s = await r.status(); info(`paused in a build turn, ${a} then ${b}: second (${String(ended)}): ${brief(B.out, 420)}`); info(`   woken: ${brief(A.out, 300)}; late starts ${starts(r, A.pid, t).join(",")}; lock while paused ${lock}`); info(`   osa_status: ${s.state}: ${brief(s.message, 220)}; files ${r.names().join(" ")}`);
  const how = await rescue(r); check(`   the run can be finished afterwards`, !how.startsWith("LOST"), how); info(`   commits: ${git(r.repo, "log", "--format=%s").replace(/\n/g, " / ").slice(0, 260)}`); check("   never two AI tools at once", !together(r)); A.kill("SIGKILL"); B.kill("SIGKILL");
});
add("asleep both", async () => { // a laptop asleep: the owner and the one that looks stop together, in the middle of the look
  const r = await field(); const A = start(r, "osa_spec", { textMs: 60_000 }); await until(() => lines(r).some((l) => l.pid === A.pid)); await pause(2_100); const B = start(r, "osa_spec"); await pause(Number(process.env["INTO_LOOK"] ?? 900)); const early = B.over; A.kill("SIGSTOP"); B.kill("SIGSTOP"); await pause(40_000); B.kill("SIGCONT"); await pause(300); wake(A); await Promise.race([B.ended, pause(15_000)]);
  check("both asleep for 40 s while one looks: the owner keeps its run", !A.over && /already being carried on/.test(B.out), `answered before the sleep: ${String(early)}; ${brief(B.out, 160)}`); A.kill("SIGKILL"); B.kill("SIGKILL"); });
await Promise.all(jobs.map(async ([n, f]) => { try { await f(); } catch (e: any) { info(`${n}: SCRIPT FAILED ${String(e?.stack).slice(0, 300)}`); } }));
done();
