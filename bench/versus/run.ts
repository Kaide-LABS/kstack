// KStack against plain Claude Code. README.md in this folder explains the test; this is its entry point.
//   node bench/versus/run.ts --pilot                    shows the plan and the estimated price, then stops
//   node bench/versus/run.ts --pilot --confirm-spend    runs the pilot with real models
//   node bench/versus/run.ts --full  --confirm-spend    runs the full test; what the pilot did counts if nothing has changed
//   node bench/versus/run.ts --pretend kstack-wins      tries everything with a pretend claude; costs nothing
// The same command again goes on where a stopped one ended.
// Options: --repeats N (full: 3)  --tasks a,b  --out DIR  --work DIR (working folder, outside the repository)  --mizan DIR  --seed TEXT  --keep-folders
//          --real-kstack (with --pretend: run the real KStack program on the pretend claude)
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { redactText } from "../../src/util/redact.ts";
import { estimate, renderEstimate } from "./lib/estimate.ts";
import { planRuns } from "./lib/plan.ts";
import { checkMachine } from "./lib/preflight.ts";
import { PRETEND_CLAUDE, WORLDS } from "./lib/pretend.ts";
import type { World } from "./lib/pretend.ts";
import { RefusedError, loadResults } from "./lib/results.ts";
import { keyOf } from "./lib/plan.ts";
import { VERSUS_DIR, loadTasks } from "./lib/tasks.ts";
import { runVersus } from "./lib/versus.ts";

/** One change to an existing codebase and one new build; one medium and one large; both with files that depend on each other. */
const PILOT_TASKS = ["perf", "sheet"] as const;
const REPO = join(VERSUS_DIR, "..", "..");

const { values: v } = parseArgs({
  options: {
    pilot: { type: "boolean", default: false }, full: { type: "boolean", default: false }, pretend: { type: "string" }, "real-kstack": { type: "boolean", default: false }, "confirm-spend": { type: "boolean", default: false },
    repeats: { type: "string" }, tasks: { type: "string" }, out: { type: "string" }, work: { type: "string" }, mizan: { type: "string", default: join(REPO, "..", "mizan") }, seed: { type: "string", default: "versus-1" }, "keep-folders": { type: "boolean", default: false },
  },
});
const say = (line: string): void => void process.stderr.write(`${line}\n`);
function refuse(message: string): never {
  say(message);
  process.exit(2);
}

if ([v.pilot, v.full, v.pretend !== undefined].filter(Boolean).length !== 1) refuse(`choose one of --pilot, --full and --pretend <${WORLDS.join("|")}>`);
if (v.pretend !== undefined && !(WORLDS as readonly string[]).includes(v.pretend)) refuse(`--pretend must be one of ${WORLDS.join(", ")}`);
const repeats = Number(v.repeats ?? (v.pilot ? "1" : "3"));
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20) refuse("--repeats must be a whole number from 1 to 20");
const all = await loadTasks();
const wanted: readonly string[] = v.tasks?.split(",").map((s) => s.trim()) ?? (v.pilot ? PILOT_TASKS : all.map((t) => t.id));
const unknown = wanted.filter((id) => !all.some((t) => t.id === id));
if (unknown.length > 0) refuse(`unknown task(s) ${unknown.join(", ")}; there are ${all.map((t) => t.id).join(", ")}`);
const tasks = all.filter((t) => wanted.includes(t.id));

const pretend = v.pretend === undefined ? null : { world: v.pretend as World, realKstack: v["real-kstack"] };
const out = resolve(v.out ?? join(VERSUS_DIR, "results", pretend === null ? "real" : `pretend-${pretend.world}`));
const work = resolve(v.work ?? join(homedir(), ".cache", pretend === null ? "work" : "work-pretend"));
if (`${work}/`.startsWith(`${resolve(REPO)}/`)) refuse("--work must lie outside this repository: the hidden checks are in it");

try {
  let claude = PRETEND_CLAUDE;
  let claudeVersion = "pretend";
  if (pretend === null) {
    const done = new Set(((await loadResults(out))?.rows ?? []).map(keyOf));
    const plan = planRuns(tasks.map((t) => t.id), repeats, v.seed);
    process.stdout.write(`${renderEstimate(estimate(tasks, repeats), tasks)}\n\nOrder: ${plan.map((p) => `${keyOf(p)}${done.has(keyOf(p)) ? " (done)" : ""}`).join(", ")}\nResults: ${out}\n`);
    if (!v["confirm-spend"]) refuse("\nNothing was started. This calls a real model and uses up your subscription or your money. Add --confirm-spend to accept that.");
    const m = await checkMachine(homedir());
    if (m.machine === null) refuse(`This machine is not ready:\n${m.problems.map((p) => `  - ${p}`).join("\n")}`);
    ({ claude, claudeVersion } = m.machine);
  } else if (v["confirm-spend"]) say("note: --confirm-spend does nothing with --pretend");
  const r = await runVersus({ out, root: work, tasks, repeats, seed: v.seed, claude, claudeVersion, mizanDir: v.mizan, pretend, keepFolders: v["keep-folders"], say });
  process.stdout.write(`${r.report.split("\n## The arms")[0] ?? ""}\nThe whole report: ${join(out, "report.md")}\n`);
  // 0: all planned runs are done. 3: paused by the account's limit; start the same command again later.
  process.exitCode = r.ended === "complete" ? 0 : 3;
} catch (err) {
  if (err instanceof RefusedError) refuse(err.message);
  say(redactText(`the test stopped: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\nEverything finished before this is saved in ${out}; the same command goes on from there.`));
  process.exitCode = 1;
}
