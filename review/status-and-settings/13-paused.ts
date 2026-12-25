// A builder's terminal is stopped with Ctrl+Z (SIGSTOP) in the middle of a build. What does every command say, call after call?   ROOT=<checkout> node paused.ts
import { info, done } from "./kit.ts"; import { brief, decide, did, field, start, until, pause } from "./field.ts"; import { build, mcp, resume, runHarnessify } from "./kit2.ts";
const r = await field("terminal"); const c = start(r, "resume", { say: r.say, textMs: 0, turnMs: 1500 });
await until(() => (did(r, c.pid, "gate", "G") && decide(r, "yes"), did(r, c.pid, "turn"))); await pause(150); c.kill("SIGSTOP");
for (let i = 1; i <= 2; i++) {
  let t = ""; const io = { write: (s: string) => void (t += s) }; const t0 = Date.now(); await runHarnessify(["status", r.id], { runsDir: r.runsDir, now: () => Date.now(), out: io, err: io } as any); info(`${i} harnessify status (${((Date.now() - t0) / 1000).toFixed(0)}s): ${brief(/note: [\s\S]*/.exec(t)?.[0] ?? t, 330)}`);
  const s = await r.status(); info(`${i} osa_status ${s.state}: ${brief(s.message, 700)}`); const b = s.spec_sha256 ? await build(r, s.spec_sha256) : await mcp.startOsaSpec(r.go, r.tool()); info(`${i} osa_build: ${brief(b.refusal ?? b.message ?? b.status, 260)}`); const e = await r.settle(); info(`${i} then osa_status ${e.state}: ${brief(e.message, 900)}`);
}
const x = await resume(r, { answer: true }); info(`harnessify resume: ${brief(x.text, 700)}`); c.kill("SIGCONT"); await Promise.race([c.ended, pause(12000)]); info(`woken: ${brief(c.out, 400)}`); c.kill("SIGKILL"); await pause(200); const s = await r.status(); const b = await build(r, s.spec_sha256); info(`after it is closed: osa_build ${brief(b.refusal ?? b.status, 200)} -> ${(await r.settle()).state}`); done();
