// Question 5: time to start a program through runProcess. node speed.mjs <checkout> [starts]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os"; import { delimiter, join, resolve } from "node:path"; import { pathToFileURL } from "node:url";
const { runProcess } = await import(pathToFileURL(join(resolve(process.argv[2]), "src/util/exec.ts")).href);
const N = Number(process.argv[3] ?? 150), T = mkdtempSync(join(tmpdir(), "ks-speed-")), WIN = process.platform === "win32";
const deep = join(T, "a/b/c/d/e/project"); mkdirSync(join(deep, ".git"), { recursive: true });
mkdirSync(join(T, "npm")); writeFileSync(join(T, "npm", WIN ? "kstool.cmd" : "kstool"), WIN ? "@exit /b 0\r\n" : "#!/bin/sh\nexit 0\n"); if (!WIN) chmodSync(join(T, "npm", "kstool"), 0o755);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"));
const long = [...Array.from({ length: 60 }, (_, i) => join(T, `missing${i}`)), process.env.PATH, join(T, "npm")].join(delimiter);
for (const [name, o] of [["git --version", { command: "git", args: ["--version"] }], ["shim, last of a long PATH", { command: "kstool", args: [] }], ["a program that is not there", { command: "ks-none", args: [] }]]) {
  const t = []; let wrong = 0;
  for (let i = 0; i < N; i++) { const a = performance.now(); const r = await runProcess({ ...o, cwd: deep, timeoutMs: 30000, env: { ...env, PATH: long } }); t.push(performance.now() - a); if (r.exitCode !== 0) wrong++; }
  t.sort((a, b) => a - b); console.log(`${name}: middle ${t[N >> 1].toFixed(1)} ms, slowest tenth from ${t[Math.floor(N * 0.9)].toFixed(1)} ms (${N} starts, ${wrong} not ok)`);
}
rmSync(T, { recursive: true, force: true }); process.exit(0);
