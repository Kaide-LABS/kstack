// Question 1: which of these programs does KStack start, in the environment it is run in? node probe-install.mjs <checkout> <names...>; run it in a project.
import { join, resolve } from "node:path"; import { pathToFileURL } from "node:url";
const { runProcess } = await import(pathToFileURL(join(resolve(process.argv[2]), "src/util/exec.ts")).href);
const out = []; for (const name of process.argv.slice(3)) { const r = await runProcess({ command: name, args: ["--version"], cwd: process.cwd(), timeoutMs: 60_000 }); out.push(`${name}: ${r.exitCode === 0 ? `ok ${r.stdout.trim().split("\n")[0]}` : `FAILS (${r.exitCode}) ${(r.stderr || r.stdout).trim().split("\n")[0]}`}`); }
console.log(out.join("\n"));
