// The entry point. Without --mode real nothing here can call a model; with it, nothing starts without --confirm-spend.
//   node bench/unstated/run.ts --estimate                                     what each stage would cost
//   node bench/unstated/run.ts --stage pilot --fake-profile discussion-wins   the whole path with the fake provider
//   node bench/unstated/run.ts --stage pilot --mode real --confirm-spend      the pilot
// See bench/unstated/README.md for the other commands.
import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { redactText } from "../../src/util/redact.ts";
import { BENCH_DIR } from "../lib/tasks.ts";
import { checklistOf, loadData } from "./lib/data.ts";
import { estimateCells, estimateFromRows, renderEstimate } from "./lib/estimate.ts";
import { PROFILES } from "./lib/fake.ts";
import type { ProfileName } from "./lib/fake.ts";
import { compareHuman, pickHumanItems, readHumanForm, renderHumanForm } from "./lib/human.ts";
import type { HumanItem } from "./lib/human.ts";
import { cellsOf, STAGES } from "./lib/plan.ts";
import type { Stage } from "./lib/plan.ts";
import { loadResults, Paused, runStage, UsageError, writeReport } from "./lib/runner.ts";
import { powerTable } from "./lib/simulate.ts";
import { cellId } from "./lib/types.ts";

const { values: v } = parseArgs({
  options: {
    mode: { type: "string", default: "fake" },
    stage: { type: "string", default: "pilot" },
    out: { type: "string" },
    seed: { type: "string", default: "unstated-1" },
    model: { type: "string", default: "claude-sonnet-5-5" },
    "fake-profile": { type: "string", default: "discussion-wins" },
    "confirm-spend": { type: "boolean", default: false },
    resume: { type: "boolean", default: false },
    "mizan-from": { type: "string" },
    "stop-after-usd": { type: "string" },
    "limit-wait-hours": { type: "string", default: "6" },
    estimate: { type: "boolean", default: false },
    check: { type: "boolean", default: false },
    report: { type: "boolean", default: false },
    simulate: { type: "boolean", default: false },
    "human-form": { type: "boolean", default: false },
    "human-read": { type: "boolean", default: false },
  },
});

function fail(message: string, code = 2): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}
const say = (s: string): void => void process.stdout.write(`${s}\n`);
const number = (name: string, text: string): number => {
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 ? n : fail(`--${name} must be a number of 0 or more`);
};

const mode = v.mode === "fake" || v.mode === "real" ? v.mode : fail("--mode must be fake or real");
const stage = (STAGES as readonly string[]).includes(v.stage) ? (v.stage as Stage) : fail(`--stage must be one of: ${STAGES.join(", ")}`);
const profile = v["fake-profile"] in PROFILES ? (v["fake-profile"] as ProfileName) : fail(`--fake-profile must be one of: ${Object.keys(PROFILES).join(", ")}`);
const out = resolve(v.out ?? join(BENCH_DIR, "results", mode === "real" ? "unstated" : `unstated-fake-${profile}`));
const data = loadData();
const planned = cellsOf(stage, data, v.seed);

/** The first `claude` on the PATH, or null. */
function findClaude(): string | null {
  for (const dir of (process.env["PATH"] ?? "").split(":")) {
    const file = join(dir, "claude");
    try {
      accessSync(file, constants.X_OK);
      return resolve(file);
    } catch {
      continue;
    }
  }
  return null;
}

/** What the machine lacks for a real run. Calls no model. */
function lacking(): string[] {
  const problems: string[] = [];
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 18)) problems.push(`Node ${process.versions.node} cannot run these files directly; Node 22.18 or later is needed`);
  const git = /(\d+)\.(\d+)/.exec(execFileSync("git", ["--version"]).toString());
  if (Number(git?.[1]) < 2 || (Number(git?.[1]) === 2 && Number(git?.[2]) < 40)) problems.push("git 2.40 or later is needed");
  if (findClaude() === null) problems.push("the program `claude` was not found on the PATH");
  if (process.platform === "win32") problems.push("the test runs on Linux (or macOS), not on Windows");
  return problems;
}

function showEstimate(): void {
  const measured = existsSync(out) ? loadResults(out) : null;
  let before = new Set<string>();
  for (const s of STAGES) {
    const cells = cellsOf(s, data, v.seed);
    const fresh = cells.filter((c) => !before.has(cellId(c)));
    const e = (measured === null ? null : estimateFromRows(fresh, measured.rows, measured.grades)) ?? estimateCells(fresh, s === "pilot");
    say(`${s.padEnd(14)} adds ${renderEstimate(e)}`);
    if (s === "pilot" || s === "full") before = new Set(cells.map(cellId));
  }
}

async function main(): Promise<void> {
  if (v.estimate) return showEstimate();
  if (v.simulate) return say(powerTable());
  if (v.check) {
    const problems = lacking();
    say(problems.length === 0 ? `Ready. claude: ${findClaude() ?? ""}. Whether it is signed in shows at the first call.` : problems.map((p) => `MISSING: ${p}`).join("\n"));
    process.exitCode = problems.length === 0 ? 0 : 1;
    return;
  }
  if (v.report) return say(await writeReport(out, data, planned));
  if (v["human-form"]) {
    const { grades, docs } = loadResults(out);
    if (existsSync(join(out, "human-form.md"))) fail(`${join(out, "human-form.md")} is already there; it was not touched.`);
    const requestOf = (key: string): string => key.replace(/-r\d+-[a-z0-9]+$/, "");
    const items = pickHumanItems(grades, docs, (key) => checklistOf(data, requestOf(key)), v.seed);
    if (items.length < 20) fail(`only ${String(items.length)} judged points so far; at least 20 are needed. Finish the pilot first.`);
    writeFileSync(join(out, "human-key.json"), JSON.stringify(items, null, 1));
    writeFileSync(join(out, "human-form.md"), renderHumanForm(items, (key) => data.requests.find((r) => r.id === requestOf(key))?.text ?? ""));
    return say(`Fill in ${join(out, "human-form.md")}, then run the same command with --human-read instead of --human-form.`);
  }
  if (v["human-read"]) {
    const items = JSON.parse(readFileSync(join(out, "human-key.json"), "utf8")) as HumanItem[];
    const result = compareHuman(items, readHumanForm(readFileSync(join(out, "human-form.md"), "utf8")));
    writeFileSync(join(out, "human.json"), JSON.stringify(result, null, 2));
    return say(await writeReport(out, data, planned));
  }

  let claude: string | null = null;
  if (mode === "real") {
    showEstimate();
    if (!v["confirm-spend"]) fail(`\nStage "${stage}" calls ${v.model} through your Claude Code sign-in. Nothing was started. Add --confirm-spend to accept the use.`);
    const problems = lacking();
    if (problems.length > 0) fail(problems.join("\n"));
    if (process.env["NODE_TEST_CONTEXT"] !== undefined) fail("a real run cannot be started from inside a test");
    claude = findClaude();
  }
  try {
    const r = await runStage({
      stage, data, out, seed: v.seed, resume: v.resume,
      engine: { mode, model: v.model, claude, fake: { profile, seed: v.seed } },
      ...(v["mizan-from"] === undefined ? {} : { repoFrom: { mizan: resolve(v["mizan-from"]) } }),
      ...(v["stop-after-usd"] === undefined ? {} : { stopAfterUsd: number("stop-after-usd", v["stop-after-usd"]) }),
      limitWaitHours: number("limit-wait-hours", v["limit-wait-hours"]),
      log: (l) => process.stderr.write(`${new Date().toISOString().slice(0, 19)}  ${redactText(l)}\n`),
    });
    say(r.markdown);
    say(`Written to ${join(out, "report.md")} and report.json`);
  } catch (err) {
    const why = redactText(err instanceof Error ? err.message : String(err));
    if (err instanceof UsageError) fail(why);
    if (err instanceof Paused) fail(`PAUSED: ${why}\nEverything finished is kept in ${out}. Go on with the same command and --resume.`, 75);
    fail(`STOPPED: ${why}\nEverything finished is kept in ${out}. When the cause is gone, go on with the same command and --resume.`, 1);
  }
}

await main();
