// Check 1: kill -9 in the middle of carrying on, at spread moments; then the other calls. Is the run lost? What do the tools say?
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, done, info } from "./kit.ts";
import { HUGE, brief, capped, events, build, mcp, pause, resume, setCap, used } from "./kit2.ts";
const read = (p: string): string => (existsSync(p) ? readFileSync(p, "utf8") : "");
async function one(way: "osa_spec" | "resume", killAfter: number | "gate"): Promise<void> {
  const r = await capped(); setCap(r.repo, HUGE);
  const log = join(r.repo, ".osa", "calls.log");
  const base = r.m.total;
  const c = spawn(process.execPath, [join(import.meta.dirname, "child.ts"), r.repo, r.id, r.go.plan_sha256, way, "hang", "60", "0", log], { stdio: "ignore", env: process.env });
  const gone = new Promise((z) => c.on("exit", z));
  for (let i = 0; i < 1500 && c.exitCode === null; i++) { const n = read(log).split("\n").filter((l) => l.startsWith("S")).length; if (killAfter === "gate" ? /^G/m.test(read(log)) : n >= killAfter) break; await pause(10); }
  c.kill("SIGKILL"); await gone;
  const spent = read(log).split("\n").filter((l) => l.startsWith("E")).reduce((n, l) => n + Number(l.split(" ")[2]), 0);
  const kept = used(r);
  const st = await r.status();
  const again = await resume(r, { answer: false });
  const went = !/never started|only a failed/.test(again.text);
  info(`${way}, killed ${killAfter === "gate" ? "at the approval question" : `at call ${killAfter}`}: count saved ${kept} of ${base + spent}; files ${r.names().join(" ")}; osa_status ${st.state}: ${brief(st.message, 170)}`);
  info(`   resume -> ${again.code} ${brief(again.text, 170)}`);
  check("   no token of a finished call is missing", kept === base + spent, `${kept - base - spent}`);
  if (!went) { const n = r.calls(); const a = await mcp.startOsaSpec(r.go, r.tool()); const s = await r.settle(); check("   osa_spec carries it on to the gate", a.refusal === undefined && s.state === "awaiting_confirmation", `${a.refusal ?? s.state}; calls ${r.m.purposes.slice(n).join(",").slice(0, 120)}`); if (s.spec_sha256) { await build(r, s.spec_sha256, "cancel"); await r.settle(); } }
  check("   nothing was built", !events(r).includes("build_started"));
}
for (const k of [[1, 3], [5, "gate"]] as const) await Promise.all(k.map((x) => one("resume", x)));
await Promise.all([one("osa_spec", 2), one("osa_spec", 5)]);
done();
