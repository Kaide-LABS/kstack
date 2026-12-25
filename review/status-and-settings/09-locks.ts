// The old lock (.osa/run.lock) under every kind of holder I could imitate, and races for a lock left behind.   node 09-locks.ts <repo> [races]
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { hostname, tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const [repo = ".", races = "60", child, at] = process.argv.slice(2);
const L = await import(pathToFileURL(`${repo}/src/util/lock.ts`).href);
if (child !== undefined) {
  // One contender: waits for each start time, tries, says which rounds it won. It never releases.
  const won: number[] = [];
  for (let i = 0; i < Number(races); i++) { while (Date.now() < Number(at) + i * 40); await L.acquireRunLock(`${child}/${String(i)}`, `run-${String(process.pid)}`).then(() => won.push(i), () => undefined); }
  process.stdout.write(JSON.stringify(won)); process.exit(0);
}
const root = mkdtempSync(join(tmpdir(), "lock-"));
const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
const dead = await new Promise<number>((ok) => { const c = spawn("true"); c.on("exit", () => ok(c.pid as number)); });
const base = { pid: 1, runId: "other", host: hostname(), acquiredAt: new Date().toISOString() };
const now = { bootId: boot, uptime: uptime() };
const CASES: [string, unknown][] = [
  ["living holder, same start of the computer", { ...base, ...now }], ["dead holder, same start", { ...base, ...now, pid: dead }], ["lock of an earlier version, living number", base], ["lock of an earlier version, dead number", { ...base, pid: dead }],
  ["restart: other start name, number in use again", { ...base, bootId: "0", uptime: 5 }], ["restart without a name: ran longer then", { ...base, uptime: uptime() + 1e6 }], ["restart without a name: ran shorter then", { ...base, uptime: 1 }],
  ["other computer", { ...base, ...now, host: "elsewhere" }], ["other computer, other start name", { ...base, bootId: "0", uptime: 1e9, host: "elsewhere" }], ["clock was a year ahead", { ...base, ...now, acquiredAt: "2027-12-25T00:00:00.000Z" }], ["clock was years behind", { ...base, ...now, acquiredAt: "1970-01-01T00:00:00.000Z" }],
  ["wrong kinds of values", { ...base, bootId: 7, uptime: "x" }], ["empty start name", { ...base, bootId: "", uptime: 1 }], ["empty file", ""], ["half a file", '{"pid": 1, "runId'],
];
for (const [name, info] of CASES) {
  const d = join(root, name.replace(/\W+/g, "-")); mkdirSync(join(d, ".osa"), { recursive: true }); writeFileSync(join(d, ".osa", "run.lock"), typeof info === "string" ? info : JSON.stringify(info));
  console.log(`${name.padEnd(52)} ${await L.acquireRunLock(d, "me").then(() => "free, taken", (e: Error) => `held (${/host "/.test(e.message) ? "other computer" : "holder alive"})`)}`);
}
for (const [name, info] of [["left by a dead process", { ...base, ...now, pid: dead }], ["left before a restart, number in use again", { ...base, bootId: "0", uptime: 5 }]] as const) {
  const d = mkdtempSync(join(root, "race-")); for (let i = 0; i < Number(races); i++) { mkdirSync(join(d, String(i), ".osa"), { recursive: true }); writeFileSync(join(d, String(i), ".osa", "run.lock"), JSON.stringify(info)); }
  const start = String(Date.now() + 1200);
  const wins = await Promise.all([1, 2, 3].map(() => new Promise<number[]>((ok) => { let o = ""; const c = spawn(process.execPath, [fileURLToPath(import.meta.url), repo, races, d, start], { stdio: ["ignore", "pipe", "ignore"] }); c.stdout.on("data", (x: Buffer) => (o += String(x))); c.on("exit", () => ok(JSON.parse(o || "[]") as number[])); })));
  const per = Array.from({ length: Number(races) }, (_, i) => wins.filter((w) => w.includes(i)).length);
  console.log(`race of 3 for a lock ${name}: ${races} rounds, won by nobody ${String(per.filter((x) => x === 0).length)}, by one ${String(per.filter((x) => x === 1).length)}, BY TWO OR MORE ${String(per.filter((x) => x > 1).length)}`);
}
