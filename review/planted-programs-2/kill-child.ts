// One KStack session of kill-and-carry-on.mjs: runs the steps named on the command line in the project <dir>, with fake AI tools and real git.
// ROOT=<throwaway checkout> (this writes src/acp/fakes-review.test.ts into it: the fakes of the ACP tests, made to commit by file name and to know parts in a subfolder).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const ROOT = process.env["ROOT"] as string;
const [dir, home, parts, ...steps] = process.argv.slice(2) as [string, string, string, ...string[]];
const load = (p: string): Promise<any> => import(pathToFileURL(join(ROOT, "src", p)).href);
const src = readFileSync(join(ROOT, "src/acp/fakes.test.ts"), "utf8");
const patched = src
  .replace('"commit", "-q", "--allow-empty", "-m", `write ${rel}`', '"commit", "-q", "--allow-empty", "--only", "-m", `write ${rel}`, "--", rel')
  .replace("env: { ...(process.env as Record<string, string>), ...GIT_ENV }, timeoutMs: 60_000 }", "env: { ...(process.env as Record<string, string>), ...GIT_ENV }, timeoutMs: 60_000, keepProjectPath: true }") // as the commands of a builder have it
  .replace("!/p1-[ab]$/.test(dir)", "!/p1-[ab](?=[\\\\/]|$)/.test(dir)")
  .replace('dir.slice(-1);', '(/p1-([ab])(?=[\\\\/]|$)/.exec(dir) as RegExpExecArray)[1];');
if (patched.split("p1-").length !== src.split("p1-").length + 1 && !patched.includes("--only")) throw new Error("the fakes changed; look at this script");
const file = join(ROOT, "src/acp/fakes-review.test.ts");
let old = ""; try { old = readFileSync(file, "utf8"); } catch { /* first use */ }
if (old !== patched) writeFileSync(file, patched);
const { fakeToolDeps } = await load("acp/fakes-review.test.ts");
const { runOsaCommand } = await load("osa/pipeline.ts");
const { runCancelScope } = await load("util/exec.ts");
const RUN = "7c7c7c7c-7c7c-4c7c-8c7c-7c7c7c7c7c7c";
const STEPS: Record<string, any> = { plan: { stopAfterPlan: true }, spec: { fromDraft: true, stopAfterSpec: true }, build: { fromDraft: true, fromSpec: true }, resume: { fromDraft: true, fromSpec: true, resumeBuild: true } };
const deps = await fakeToolDeps({ dir: home, parts: parts === "parts" });
const stop = new AbortController();
process.on("SIGUSR2", () => stop.abort());
for (const s of steps) {
  if (s === "build" || s === "resume") console.log("READY");
  try {
    const r: any = await runCancelScope(stop.signal, () => runOsaCommand({ prompt: "make a word counter", files: [], repoDir: dir, yes: false, json: false, ...STEPS[s] }, { ...deps.pipeline, interactive: true, runId: RUN, gateIo: { show: () => undefined, confirm: () => Promise.resolve(true) } }));
    console.log(`END ${s} ${JSON.stringify({ ok: r.ok, stage: r.stage, problems: r.problems, warnings: r.warnings })}`);
    if (!r.ok && s !== "plan" && s !== "spec") process.exit(3);
  } catch (e: any) { console.log(`END ${s} ${JSON.stringify({ ok: false, threw: String(e.message) })}`); process.exit(4); }
}
process.exit(0);
