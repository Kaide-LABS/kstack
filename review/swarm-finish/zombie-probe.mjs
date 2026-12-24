// Usage: node review/swarm-finish/zombie-probe.mjs
// Kills a process group holding a spinning grandchild the way the test expects, then prints the grandchild's state over time.
// "Z" = dead but not yet collected by PID 1: process.kill(pid, 0) still says "alive", which is what the test's alive() reads.
import { spawn } from "node:child_process"; import { readFileSync } from "node:fs";
const p = spawn(process.execPath, ["-e", 'const c=require("child_process").spawn(process.execPath,["-e","for(;;){}"],{stdio:"ignore"});console.log(c.pid);setInterval(()=>{},1000)'], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
const pid = Number(await new Promise((r) => p.stdout.once("data", (d) => r(String(d))))); await new Promise((r) => setTimeout(r, 500));
const st = () => { try { return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1][0]; } catch { return "gone"; } }; const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
console.log("before", st(), alive()); process.kill(-p.pid, "SIGKILL"); const t = Date.now();
for (const ms of [50, 300, 1000, 3000, 8000]) { await new Promise((r) => setTimeout(r, Math.max(0, ms - (Date.now() - t)))); console.log(`${ms} ms after SIGKILL: state ${st()}, kill(pid,0) says ${alive() ? "alive" : "dead"}`); }
