// Runs one idea twice, push off and on, in an order drawn by lot. Prints nothing that says which run is which.
//   ABT_DIR=<private folder> node docs/osa/ambition-test/run.mjs <idea number>
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { defaultOsaConfig, OsaConfig } from "../../../src/domain/osa-config.ts";
import { phaseShape } from "../../../src/dispatch/phase-shape.ts";
import { createScheduler } from "../../../src/dispatch/scheduler.ts";
import { makeTextCall } from "../../../src/dispatch/text-call.ts";
import { MemoryEventSink } from "../../../src/osa/events.ts";
import { runSpecDiscussion } from "../../../src/osa/spec-discussion.ts";
import { TokenAccountant, accountedRunProcess, accountedTextCall } from "../../../src/osa/tokens.ts";
import { MODEL, booked, meteredRunProcess, readJson, work, writeJson } from "./lib.mjs";

const ideas = JSON.parse(await readFile(new URL("ideas.json", import.meta.url), "utf8"));
const idea = ideas.find((i) => i.id === Number(process.argv[2]));
if (idea === undefined) throw new Error("no such idea");
const key = await readJson(`${work}/key.json`, {});
if (key[idea.id] !== undefined) throw new Error("this idea was already started; a run is never repeated");

const prd = [`# Baby PRD: ${idea.title}`, "", "## What to build", idea.idea, "", "## Acceptance criteria", ...idea.criteria.map((c) => `- ${c}`), "", "## Original request (authoritative)", idea.idea, ""].join("\n");
const arms = randomInt(2) === 0 ? [false, true] : [true, false];
key[idea.id] = arms.map((push) => ({ run: `r-${randomBytes(4).toString("hex")}`, push }));
await writeJson(`${work}/key.json`, key);

const before = await booked();
for (const { run, push } of key[idea.id]) {
  const out = `${work}/runs/${run}`;
  await mkdir(`${out}/calls`, { recursive: true });
  await writeJson(`${out}/result.json`, { idea: idea.id, status: "interrupted" });
  const repoDir = await mkdtemp("/tmp/project-");
  const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args], { cwd: repoDir });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "empty project");

  const base = defaultOsaConfig();
  const seat = { provider: "claude-code", model: MODEL };
  const config = OsaConfig.parse({
    ...base,
    // As the input says. With it left on, the spec writer refuses to write without documentation sources (found on idea 1).
    research: { ...base.research, enabled: false },
    providers: { ...base.providers, pair: ["claude-code", "claude-code"], seatModels: [MODEL, MODEL], modelOverrides: { "claude-code": MODEL } },
    spec: { discussion: { enabled: true, push, debaters: 2, seats: [seat, seat], writer: seat, allowSingleProvider: true } },
  });
  const acct = new TokenAccountant();
  const events = new MemoryEventSink(randomUUID());
  const inner = accountedTextCall(makeTextCall({ runProcessFn: accountedRunProcess(meteredRunProcess(run), acct), modelOverrides: config.providers.modelOverrides }), acct);
  let n = 0;
  const clean = (s) => s.replaceAll(repoDir, "<project>").replaceAll(homedir(), "<home>");
  const textCall = async (provider, req, purpose) => {
    const number = String(++n).padStart(2, "0");
    const result = await inner(provider, req, purpose);
    await writeFile(`${out}/calls/${number}-${purpose.replace(":", "-")}.txt`, clean(result.outcome.text ?? `(no reply: ${result.outcome.failure?.message ?? "unknown"})`));
    return result;
  };

  let status = "failed";
  let detail = "";
  const started = Date.now();
  try {
    const outcome = await runSpecDiscussion({
      repoDir,
      runId: events.runId,
      prdMarkdown: prd,
      acceptanceCriteria: idea.criteria,
      reportMarkdown: "# Research report\n\n_Research was disabled (research.enabled is false); no research was done._\n",
      docs: { sources: [], covered: [], uncovered: [] },
      flaggedClaims: [],
      shape: phaseShape({ level: "full", parallelEnabled: config.build.parallel.enabled, maxParts: config.build.parallel.maxParts, balanced: config.build.parallel.similarSizedParts !== false }),
      config,
      textCall,
      events,
      scheduler: createScheduler({ limits: {} }),
      usageTotal: () => acct.breakdown(null).total,
    });
    if (outcome.kind === "written") {
      status = "written";
      await writeJson(`${out}/spec.json`, { spec: clean(await readFile(`${repoDir}/${outcome.spec.specPath}`, "utf8")), prd });
    } else detail = outcome.reason;
  } catch (err) {
    detail = err instanceof Error ? err.message : String(err);
  }
  const ledger = await readFile(`${repoDir}/runs/${events.runId}/spec-discussion/ledger.json`, "utf8").catch(() => null);
  await writeJson(`${out}/result.json`, { idea: idea.id, status, detail: clean(detail), ms: Date.now() - started, pushDropped: events.events.filter((e) => e.event === "spec_discussion_push_dropped").length, ledger: ledger === null ? null : JSON.parse(clean(ledger)) });
  console.log(`${run}: ${status}`);
}
console.log(`pair cost $${((await booked()) - before).toFixed(2)}, booked in all $${(await booked()).toFixed(2)}`);
