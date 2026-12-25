// Question 2: damaged, planted and too many owner files, a clock that is wrong, a touch that fails, a full or read-only disk, two containers with the same host name (needs root, Linux).
// ROOT=<checkout> [ONLY=<part of a name>] node odd-files.ts 2>/dev/null. Under a minute and a half; it mostly waits for the 30 s of silence.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync, utimesSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { check, done, info } from "./kit.ts";
import { brief, decide, did, events, field, lines, pause, start, starts, until } from "./field.ts";
import { mcp } from "./kit2.ts";
const only = process.env["ONLY"]; const pre = join(import.meta.dirname, "preload.mjs"); const owner = (pid: number, host = hostname()): string => JSON.stringify({ pid, host, process: "another", since: "2026-01-01T00:00:00.000Z" });
const cases: Record<string, (d: string) => void> = {
  "empty file": (d) => writeFileSync(join(d, "owner.5.json"), ""), "garbage": (d) => writeFileSync(join(d, "owner.5.json"), "\u0000{{["), "null": (d) => writeFileSync(join(d, "owner.5.json"), "null"),
  "a folder": (d) => mkdirSync(join(d, "owner.5.json")), "a link to nowhere": (d) => symlinkSync("/nowhere", join(d, "owner.5.json")), "a link to itself": (d) => symlinkSync("owner.5.json", join(d, "owner.5.json")),
  "a living process number": (d) => writeFileSync(join(d, "owner.5.json"), owner(1)), "another machine": (d) => writeFileSync(join(d, "owner.5.json"), owner(1, "elsewhere")), "negative number": (d) => writeFileSync(join(d, "owner.5.json"), owner(-1)),
  "date in the future": (d) => { writeFileSync(join(d, "owner.5.json"), owner(1)); utimesSync(join(d, "owner.5.json"), 4e9, 4e9); }, "3000 owner files": (d) => { for (let i = 1; i <= 3000; i++) writeFileSync(join(d, `owner.${String(i)}.json`), '{"released":true}'); },
  "leading zeros": (d) => writeFileSync(join(d, "owner.0005.json"), '{"released":true}'), "highest number possible, free": (d) => writeFileSync(join(d, "owner.999999999.json"), '{"released":true}'),
};
const jobs: Promise<void>[] = []; const add = (n: string, f: () => Promise<void>): void => { if (only === undefined || n.includes(only)) jobs.push(f().catch((e: any) => info(`${n}: SCRIPT FAILED ${String(e?.stack).slice(0, 300)}`))); };
for (const [n, f] of Object.entries(cases)) add(n, async () => {
  const r = await field(); f(r.dir); const t = Date.now(); const a = await mcp.startOsaSpec(r.go, r.tool()); const took = Date.now() - t; const s = await r.settle(); mcp.forgetJobsAsIfRestarted; let second = "";
  if (n.startsWith("highest") && s.state === "awaiting_confirmation") { await mcp.startOsaBuild({ repo_dir: r.repo, run_id: r.id, spec_sha256: s.spec_sha256, decision: "cancel" }, r.tool()); await pause(500); const b = await mcp.startOsaSpec(r.go, r.tool()); second = `; the next carry-on: ${brief(b.refusal ?? b.status, 200)}`; }
  check(`owner file: ${n}: the run is carried on`, a.refusal === undefined && s.state === "awaiting_confirmation" && !/Nothing was changed/.test(second), `${brief(a.refusal ?? a.status, 160)} after ${String(took)} ms${second}`);
});
for (const [n, env] of [["clock of the owner 3 days behind", { SKEW: "-259200000" }], ["clock of the owner a year ahead", { SKEW: "31536000000" }], ["the touch always fails", { NO_TOUCH: "1" }]] as const) add(n, async () => {
  const r = await field(); decide(r, "yes"); const A = start(r, "osa_spec", { textMs: 14_000 }, { PRELOAD: pre, ...env }); await until(() => starts(r, A.pid).length > 0); const t = Date.now(); const a = await mcp.startOsaSpec(r.go, r.tool());
  info(`${n}: a second start after ${String(Date.now() - t)} ms: ${brief(a.refusal ?? a.status, 200)}`); await pause(5_000); info(`   the first one: ${A.over ? "stopped" : "still working"}: ${brief(A.out, 200)}`); A.kill("SIGKILL");
});
add("containers", async () => { // the same host name, another table of process numbers
  const r = await field(); const A = start(r, "osa_spec", { say: r.say, textMs: 4_000 }, {}, ["/usr/bin/unshare", "-pf", "--mount-proc", "--kill-child", "/bin/sh", "-c", 'echo 3000000 > /proc/sys/kernel/ns_last_pid; "$@"; true', "sh"]); await until(() => lines(r).some((l) => l.kind === "S")); const t = Date.now(); const a = await mcp.startOsaSpec(r.go, r.tool()); const t1 = Date.now(), took = t1 - t; await pause(8_000);
  info(`two containers with one host name: second start ${brief(a.refusal ?? a.status, 160)} after ${String(took)} ms; AI tools the first one started after its next beat (2 s): ${lines(r).filter((l) => l.kind === "S" && l.at > t1 + 2_300 && l.pid > 2_900_000).map((l) => l.what).join(",") || "none"}`); A.kill("SIGKILL"); const s = await r.settle(); info(`   second: ${s.state}`); });
for (const kind of ["full", "read-only"]) add(`${kind} disk`, async () => {
  const r = await field(); const mnt = mkdtempSync(join(tmpdir(), "disk-")); execFileSync("mount", ["-t", "tmpfs", "-o", "size=40m", "tmpfs", mnt]);
  try { const repo = join(mnt, "p"); cpSync(r.repo, repo, { recursive: true, verbatimSymlinks: true }); const go = { ...r.go, repo_dir: repo }; if (kind === "full") { try { writeFileSync(join(mnt, "fill"), Buffer.alloc(60_000_000)); } catch { /* full now */ } } else execFileSync("mount", ["-o", "remount,ro", mnt]);
    const n = r.calls(); let said = ""; try { const a = await mcp.startOsaSpec(go, r.tool()); said = a.refusal ?? a.status; await pause(1500); const s = await mcp.osaRunStatus({ repo_dir: repo, run_id: r.id }, r.tool()); said += ` > ${s.state}: ${brief(s.message, 200)}`; } catch (e: any) { said = `threw ${String(e.message)}`; }
    info(`${kind} disk: osa_spec: ${brief(said, 400)}; model calls ${String(r.calls() - n)}`); if (kind === "full") execFileSync("rm", [join(mnt, "fill")]); else execFileSync("mount", ["-o", "remount,rw", mnt]);
    const t = Date.now(); const b = await mcp.startOsaSpec(go, r.tool()); info(`   ${kind} disk repaired: ${brief(b.refusal ?? b.status, 160)} after ${String(Date.now() - t)} ms`); await pause(3000); const s = await mcp.osaRunStatus({ repo_dir: repo, run_id: r.id }, r.tool()); check(`${kind} disk: once repaired the run goes on`, s.state === "awaiting_confirmation", `${s.state} ${brief(s.message, 200)}`);
  } finally { await pause(500); try { execFileSync("umount", ["-l", mnt]); } catch { /* gone */ } } });
await Promise.all(jobs); void did; void events; done();
