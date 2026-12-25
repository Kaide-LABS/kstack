// A machine whose `ps` does not answer, or has none: does a Stop still end the AI tool? Runs one text call's process wrapper only. Also run against `main`.
// Usage: node 05-ps.ts <path of a checkout>
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const { runProcess, runCancelScope } = (await import(pathToFileURL(join(process.argv[2] as string, "src/util/exec.ts")).href)) as typeof import("../../src/util/exec.ts");
const path = process.env["PATH"] as string;
for (const [name, script] of [["ps works", null], ["ps fails", "#!/bin/sh\nexit 1\n"], ["ps hangs", "#!/bin/sh\nexec sleep 300\n"]] as const) {
  const bin = await mkdtemp(join(tmpdir(), "kstack-ps-"));
  if (script !== null) { await writeFile(join(bin, "ps"), script); await chmod(join(bin, "ps"), 0o755); }
  process.env["PATH"] = script === null ? path : `${bin}:${path}`;
  const abort = new AbortController(), t = Date.now();
  const run = runCancelScope(abort.signal, () => runProcess({ command: "/bin/sleep", args: ["120"], cwd: tmpdir(), timeoutMs: 100_000 })).then(() => "ended", () => "ended");
  setTimeout(() => abort.abort(), 300);
  const r = await Promise.race([run, new Promise((f) => setTimeout(() => f("STILL RUNNING after 35 s"), 35_000))]);
  console.log(name.padEnd(10), r, r === "ended" ? `${Date.now() - t - 300} ms after the Stop` : "");
}
process.exit(0);
