// The MCP way, step by step, on a given checkout: plan, spec, build with a cancel at a chosen moment, and the carry-on. Prints what it did, with ids and
// times taken out, so the output of `main` and of the branch can be compared with `diff`. The fake AI tools are those of the branch, copied beside the checkout's code.
// Usage: node 09-compare-main.ts <checkout> ; the checkout needs src/acp/fakes.test.ts and a stub of src/acp/server.ts when it is `main`.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const root = resolve(process.argv[2] as string), load = async (p: string): Promise<any> => import(pathToFileURL(join(root, p)).href);
const osa = await load("src/mcp/tools/osa.ts"), fakes = await load("src/acp/fakes.test.ts"), fx = await load("src/osa/fixtures.test.ts");
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
for (const [name, scenario, cancelWhen] of [["whole run", {}, null], ["cancel at build_started", {}, "build_started"], ["cancel at the first turn", { hang: "turn-once" }, "phase_started|turn_started|phase_start"], ["several builders", { parts: true }, null]] as const) {
  const dir = await mkdtemp(join(tmpdir(), "kstack-cmp-")), deps = await fakes.fakeToolDeps({ ...scenario, dir }), repo = await fx.tempGitRepo();
  const plan = await osa.planOsaRun(osa.PlanInput.parse({ repo_dir: repo, prompt: "make me a word counter" }), deps), id = plan.run_id, out: string[] = [];
  const clean = (s: string): string => s.replaceAll(repo, "<repo>").replaceAll(dir, "<dir>").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>").replace(/\b[0-9a-f]{40,64}\b/g, "<sha>").replace(/\b[0-9a-f]{8,12}\b/g, "<sha>").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>").replace(/\d+(?:\.\d+)? ?(?:ms|s|MB|min)\b/g, "<n>").replace(/kstack-\S+/g, "<tmp>");
  const status = async (): Promise<any> => osa.osaRunStatus({ repo_dir: repo, run_id: id }, deps);
  const events = async (): Promise<string[]> => (await readFile(join(repo, ".osa", "runs", id, "events.jsonl"), "utf8").catch(() => "")).split("\n").filter((l) => l !== "").map((l) => JSON.parse(l).event);
  await osa.startOsaSpec({ repo_dir: repo, run_id: id, plan_sha256: plan.plan_sha256, decision: "go" }, deps);
  while ((await status()).state !== "awaiting_confirmation") await sleep(50);
  const lock = { repo_dir: repo, run_id: id, spec_sha256: (await status()).spec_sha256, decision: "lock" };
  out.push(`build: ${clean(JSON.stringify(await osa.startOsaBuild(lock, deps)))}`);
  if (cancelWhen !== null) {
    if (cancelWhen === "build_started") while (!(await events()).includes("build_started")) await sleep(1);
    else while ((await readFile(join(dir, "pids.txt"), "utf8").catch(() => "")).split("\n").length < 3) await sleep(20);
    const c = await osa.cancelOsaRun({ repo_dir: repo, run_id: id }); out.push(`cancel: ${clean(c.status)}`);
    out.push(`state: ${(await status()).state}`);
    out.push(`again: ${clean(JSON.stringify(await osa.startOsaBuild(lock, deps)))}`);
  }
  await osa.waitForJobs();
  const s = await status(); out.push(`end: ${s.state} ok=${s.report?.ok}`);
  if (cancelWhen !== "build_started") out.push(`events: ${(await events()).filter((e) => !/activity|live|sample/.test(e)).sort().join(" ")}`);
  out.push(`commits: ${execFileSync("git", ["log", "--format=%s"], { cwd: repo, encoding: "utf8" }).split("\n").map(clean).sort().join(" | ")}`, `files: ${(await readdir(join(repo, ".osa", "runs", id))).map(clean).sort().join(" ")}`);
  console.log(`== ${name}\n${out.join("\n")}`);
}
process.exit(0);
