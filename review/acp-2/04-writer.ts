// The background writer for Windows (writeInBackground in src/acp/server.ts), run on Linux: the function's own source is taken from the file, told that it is on
// Windows, and given a pipe (a FIFO opened without O_NONBLOCK, so a write to a full pipe blocks its thread, as on Windows).
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripTypeScriptTypes } from "node:module";

const src = readFileSync(new URL("../../src/acp/server.ts", import.meta.url), "utf8");
const fn = stripTypeScriptTypes(/function writeInBackground[\s\S]*?\n}\n/.exec(src)?.[0] as string).replace("process.platform", '"win32"');
const dir = mkdtempSync(join(tmpdir(), "writer-"));
const child = join(dir, "child.mjs");
writeFileSync(child, `
import { write, openSync } from "node:fs"; import { Writable } from "node:stream"; import { createHash } from "node:crypto";
${fn}
const [fifo, mode] = process.argv.slice(2); const fd = openSync(fifo, "w");
const out = new Writable({ write() { throw new Error("not replaced"); } }); writeInBackground(out, fd);
let beat = 0; setInterval(() => beat++, 10).unref();
const h = createHash("sha256"); const t0 = Date.now();
if (mode === "order") {
  let last;
  for (let i = 0; i < 3000; i++) { const s = JSON.stringify({ i, x: "é".repeat(i % 997) + "y".repeat((i * 37) % 9001) }) + "\\n"; h.update(s); last = new Promise((r, j) => out.write(i % 2 ? s : Buffer.from(s), (e) => e ? j(e) : r())); }
  await last; console.log(JSON.stringify({ sha: h.digest("hex"), ms: Date.now() - t0 })); process.exit(0);
}
out.on("error", (e) => console.log("error event: " + e.code));
out.write("z".repeat(1_000_000), (e) => console.log("the big write ended with " + (e ? e.code : "no error")));
await new Promise((r) => setTimeout(r, 1500));
console.log("event loop beats while the reader is stalled: " + beat + " of about 150; queued bytes " + out.writableLength);
if (mode === "exit") { console.log("calling process.exit"); process.exit(0); }
`);
const fifo = (n: string): string => { const p = join(dir, n); execFileSync("mkfifo", [p]); return p; };
const run = (p: string, mode: string): { out: () => string; ended: Promise<number | null>; kill: () => void } => {
  const c = spawn(process.execPath, [child, p, mode], { stdio: ["ignore", "pipe", "inherit"] }); let o = "";
  c.stdout.on("data", (d: Buffer) => void (o += String(d)));
  return { out: () => o.trim(), ended: new Promise((r) => void c.on("exit", r)), kill: () => void c.kill("SIGKILL") };
};
const wait = (ms: number): Promise<string> => new Promise((r) => setTimeout(() => r("still running"), ms));

{ const p = fifo("order"); const c = run(p, "order"); const h = createHash("sha256"); let n = 0;
  // A slow reader with odd chunk sizes.
  for await (const b of createReadStream(p, { highWaterMark: 7919 })) { h.update(b as Buffer); if (++n % 200 === 0) await new Promise((r) => setTimeout(r, 1)); }
  await c.ended; const o = JSON.parse(c.out()) as { sha: string; ms: number };
  console.log(`3000 messages to a slow reader: ${o.sha === h.digest("hex") ? "all there, in order, once" : "DIFFERENT"} (${o.ms} ms)`); }
{ const p = fifo("stall"); const c = run(p, "stall"); openSync(p, constants.O_RDONLY); await wait(3000); console.log(`reader open but never reads:\n  ${c.out().replace(/\n/g, "\n  ")}`); c.kill(); await c.ended; }
{ const p = fifo("exit"); const c = run(p, "exit"); openSync(p, constants.O_RDONLY); const r = await Promise.race([c.ended, wait(8000)]); console.log(`process.exit with a stalled write: ${r === "still running" ? "the process does NOT end (8 s)" : `ended ${String(r)}`}\n  ${c.out().replace(/\n/g, "\n  ")}`); c.kill(); await c.ended; }
process.exit(0);
