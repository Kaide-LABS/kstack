// Old config files and old saved runs, against the reviewed code. Fake model and fake build only: no provider is ever started.
//   node old-config-and-resume.mjs <old checkout (729d347, npm ci)> <new checkout (5eb15d5, npm ci)>
// 1. A process running the OLD code plans a run, writes its spec, and stops at the approval gate (A) or inside phase 2 of a build (B).
//    The repository's osa.config.json holds the two removed keys.
// 2. Another process running the NEW code reads that run (osa_status), approves or carries on (osa_build), and finishes it.
// 3. The NEW code also takes the same config through the terminal pipeline (runOsaCommand) and a whole MCP run.
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL, fileURLToPath } from "node:url";
import { resolve } from "node:path";

const OLD_CONFIG = { intake: { autoLockWhenNoRisky: false }, index: { embedder: "local" }, providers: { pair: ["claude-code", "codex-cli"] } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function child(root, step, repoDir, runId) {
  const m = (p) => import(pathToFileURL(resolve(root, "src", p)).href);
  const F = await m("osa/fixtures.test.ts");
  const T = await m("mcp/tools/osa.ts");
  const { runOsaCommand } = await m("osa/pipeline.ts");
  const { MinIntervalLimiter } = await m("research/net/http.ts");
  const { NoopTrimmer } = await m("trim/trimmer.ts");
  const { execFileSync } = await import("node:child_process");
  const repo = repoDir === "-" ? await F.tempGitRepo("old-config-") : repoDir;
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
  if (repoDir === "-") {
    await writeFile(`${repo}/osa.config.json`, JSON.stringify(OLD_CONFIG, null, 2));
    git("add", "-A");
    git("commit", "-q", "-m", "config");
  }
  const hang = step === "save-build";
  const phases = [];
  const runDispatchFn = async (rc) => {
    phases.push(rc.phase);
    const dir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
    if (hang && rc.phase === 2) {
      await writeFile(`${repo}/half.txt`, "half\n");
      git("add", "-A");
      git("commit", "-q", "-m", "phase 2 half");
      return new Promise(() => undefined);
    }
    await mkdir(`${repo}/${dir}`, { recursive: true });
    await writeFile(`${repo}/work${rc.phase}.txt`, "done\n");
    await writeFile(rc.is_final_phase ? `${repo}/BUILD_COMPLETE.md` : `${repo}/${dir}PHASE_${rc.phase + 1}_SPEC.md`, "x\n");
    git("add", "-A");
    git("commit", "-q", "-m", `phase ${rc.phase} work`);
    return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
  };
  // No `config` here: the pipeline must read the repository's own file.
  const pipeline = {
    textCall: F.fakeModel({ prd: F.samplePrd({ risky: false }) }).call,
    research: { http: { fetchFn: F.researchFetch, sleepFn: async () => undefined }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop"), note: null },
    drive: { runDispatchFn },
  };
  const deps = { pipeline };
  const out = (o) => new Promise((r) => process.stdout.write(`RESULT ${JSON.stringify(o)}\n`, r));
  const removed = (ws) => (ws ?? []).filter((w) => /no longer a setting/.test(w));
  const status = (id) => T.osaRunStatus({ repo_dir: repo, run_id: id }, deps);
  const gate = async (id) => {
    for (let i = 0; i < 600; i++) {
      const s = await status(id);
      if (s.state === "awaiting_confirmation" && s.stage === "spec") return s;
      if (s.state === "stopped" || s.state === "finished" || s.refusal) throw new Error(`no gate: ${JSON.stringify(s).slice(0, 600)}`);
      await wait(100);
    }
    throw new Error("no gate");
  };
  if (step === "terminal") {
    const report = await runOsaCommand({ prompt: "make a word counter", files: [], repoDir: repo, yes: true, json: false, build: true }, pipeline);
    await out({ repo, ok: report.ok, exit: report.exit_code, problems: report.problems, removed: removed(report.warnings) });
  } else if (step === "resume") {
    const s = await status(runId);
    const b = await T.startOsaBuild({ repo_dir: repo, run_id: runId, spec_sha256: s.spec_sha256, decision: "lock", accept_risky_assumptions: false }, deps);
    await T.waitForJobs();
    const d = await status(runId);
    await out({ read_state: s.state, read_stage: s.stage, build: b.status ?? b.refusal, phases, state: d.state, ok: d.report?.ok, problems: d.report?.problems, removed: removed(d.report?.warnings) });
  } else {
    const plan = await T.planOsaRun({ repo_dir: repo, prompt: "make a word counter", files: [], answers: {} }, deps);
    await T.startOsaSpec({ repo_dir: repo, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" }, deps);
    const g = await gate(plan.run_id);
    if (step !== "save-gate") {
      await T.startOsaBuild({ repo_dir: repo, run_id: plan.run_id, spec_sha256: g.spec_sha256, decision: "lock", accept_risky_assumptions: false }, deps);
      if (step === "save-build") while (phases.length < 2) await wait(100);
      else await T.waitForJobs();
    }
    if (step === "save-build") await wait(500);
    const d = await status(plan.run_id);
    await out({ repo, run: plan.run_id, state: d.state, ok: d.report?.ok, problems: d.report?.problems, planRemoved: removed(plan.warnings), removed: removed(d.report?.warnings) });
  }
  process.exit(0); // the process dies with the run still open, as after a restart
}

function run(root, step, repo = "-", id = "-") {
  return new Promise((ok, bad) => {
    const env = { ...process.env, NODE_TEST_CONTEXT: "review", OSA_USER_CONFIG: "" };
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), "--child", resolve(root), step, repo, id], { env, cwd: resolve(root) });
    let o = "", e = "";
    p.stdout.on("data", (d) => (o += d));
    p.stderr.on("data", (d) => (e += d));
    p.on("close", (c) => {
      const line = o.split("\n").find((l) => l.startsWith("RESULT "));
      line ? ok(JSON.parse(line.slice(7))) : bad(new Error(`${step} (${root}) exit ${c}: ${e.slice(-1500)} ${o.slice(-500)}`));
    });
  });
}

if (process.argv[2] === "--child") {
  await child(...process.argv.slice(3));
} else {
  const [oldRoot, newRoot] = process.argv.slice(2);
  const show = (n, r) => console.log(`\n## ${n}\n${JSON.stringify(r, null, 1)}`);
  await Promise.all([
    run(newRoot, "terminal").then((r) => show("new code, terminal pipeline, old config", r)),
    run(newRoot, "mcp").then((r) => show("new code, whole MCP run, old config", r)),
    run(oldRoot, "save-gate").then(async (s) => show("saved at the gate by OLD code, approved and built by NEW code", { saved: s, resumed: await run(newRoot, "resume", s.repo, s.run) })),
    run(oldRoot, "save-build").then(async (s) => show("lost in phase 2 under OLD code, carried on by NEW code", { saved: s, resumed: await run(newRoot, "resume", s.repo, s.run) })),
  ].map((p) => p.catch((e) => console.log("ERROR", e.message))));
}
