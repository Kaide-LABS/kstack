// Terminal only: a build is stopped with Ctrl+Z, the person asks `harnessify status`, does what it says, and then goes back to the first window (`fg`).
//   ROOT=<checkout> node ctrl-z.ts
import { info, done } from "./kit.ts"; import { brief, decide, did, field, lines, starts, start, until, pause } from "./field.ts"; import { resume, runHarnessify } from "./kit2.ts";
const r = await field("terminal"); const c = start(r, "resume", { say: r.say, textMs: 0, turnMs: 2500 });
await until(() => (did(r, c.pid, "gate", "G") && decide(r, "yes"), did(r, c.pid, "turn2"))); await pause(150); c.kill("SIGSTOP"); info(`the build is in its ${String(starts(r, c.pid).filter((x: string) => x.startsWith("turn")).length)}nd turn; Ctrl+Z`);
const status = async (): Promise<string> => { let t = ""; const io = { write: (s: string) => void (t += s) }; await runHarnessify(["status", r.id], { runsDir: r.runsDir, now: () => Date.now(), out: io, err: io } as any); return brief(`${/status: .*/.exec(t)?.[0] ?? ""} ${/note: [\s\S]*/.exec(t)?.[0] ?? ""}`, 420); };
info(`harnessify status: ${await status()}`);
for (let i = 1; i <= 3; i++) { const x = await resume(r, { answer: true }); info(`harnessify resume, time ${String(i)}: exit ${String(x.code)} ${brief(x.text, 200)}`); info(`   harnessify status: ${await status()}`); }
c.kill("SIGCONT"); await Promise.race([c.ended, pause(25_000)]); info(`fg: ${c.over ? "ended" : "still runs"}: ${brief(c.out, 330)}`); info(`turns of the first window in all: ${starts(r, c.pid).filter((x: string) => x.startsWith("turn")).join(" ")}`); info(`harnessify status: ${await status()}`); c.kill("SIGKILL"); void lines; done();
