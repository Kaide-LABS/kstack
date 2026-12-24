// The decision rule, the simulation behind it, the order of the runs, the counting of sessions, and what the report says. No processes are started.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode } from "../../../src/domain/errors.ts";
import { MODEL, PLAIN_ARGS, kstackArgs, kstackEnding, kstackSettings, reviewPrompt } from "./arms.ts";
import { estimate } from "./estimate.ts";
import { keyOf, planRuns } from "./plan.ts";
import { renderReport } from "./report.ts";
import { RefusedError, resumable } from "./results.ts";
import type { ResultsFile, Settings } from "./results.ts";
import { RULE, completeBlocks, decide } from "./rule.ts";
import { accountStop, listCost, readSessions, reportedTokens, resultObject, roleOf, transcriptTokens } from "./sessions.ts";
import { chances, detectableGain } from "./simulate.ts";
import { loadTasks } from "./tasks.ts";
import { ARMS, NO_TOKENS } from "./types.ts";
import type { Arm, Row } from "./types.ts";

type Cell = { score: number; cost?: number; wall?: number };
const TASKS = ["a", "b", "c", "d", "e", "f"];
/** Rows in which each arm does the same on every task; `wobble` moves the score of every other repeat up and down. */
function rows(arms: Readonly<Record<Arm, Cell>>, o: { repeats?: number; tasks?: readonly string[]; wobble?: number } = {}): Row[] {
  return (o.tasks ?? TASKS).flatMap((task) =>
    Array.from({ length: o.repeats ?? 3 }, (_, repeat) => repeat).flatMap((repeat) =>
      ARMS.map((arm): Row => {
        const score = arms[arm].score + (repeat % 2 === 0 ? 1 : -1) * (o.wobble ?? 0);
        return { task, arm, repeat, outcome: "finished", note: null, score, score_as_left: score, checks: [], regressions: 0, wall_ms: (arms[arm].wall ?? 1) * 60_000, sessions: [], tokens: NO_TOKENS, cost_usd: arms[arm].cost ?? 1, cost_incomplete: false, lines: { added: 0, removed: 0, files: 0, paperwork_added: 0 }, kstack: null, started_at: "2026-12-24T00:00:00Z" };
      }),
    ),
  );
}
const both = (k: Cell): Pick<Record<Arm, Cell>, "kstack" | "kstack-swarm"> => ({ kstack: k, "kstack-swarm": k });

test("worth it: clearly better than plain and than plain plus review, within the cost limit", () => {
  const d = decide(rows({ plain: { score: 0.7 }, "plain-review": { score: 0.75, cost: 1.6 }, ...both({ score: 0.9, cost: 2.9 }) }));
  assert.equal(d.verdict, "WORTH IT");
  assert.ok(Math.abs((d.arms[0]?.overPlain.mean ?? 0) - 0.2) < 1e-9);
});

test("one KStack arm is enough for worth it, and both must fail for not worth it", () => {
  const plain = { plain: { score: 0.7 }, "plain-review": { score: 0.72, cost: 1.6 } };
  assert.equal(decide(rows({ ...plain, kstack: { score: 0.7, cost: 9 }, "kstack-swarm": { score: 0.9, cost: 2 } })).verdict, "WORTH IT");
  assert.equal(decide(rows({ ...plain, kstack: { score: 0.7, cost: 9 }, "kstack-swarm": { score: 0.7, cost: 2 } })).verdict, "NOT WORTH IT");
});

test("not worth it: too dear, no better, or no better than a simple review", () => {
  const says = (k: Cell, review: number): string => {
    const d = decide(rows({ plain: { score: 0.7 }, "plain-review": { score: review, cost: 1.6 }, ...both(k) }));
    assert.equal(d.verdict, "NOT WORTH IT");
    return d.arms[0]?.why ?? "";
  };
  assert.match(says({ score: 1, cost: 6 }, 0.7), /costs 6\.0 times/);
  assert.match(says({ score: 0.8, cost: 4 }, 0.7), /gain that would justify it/);
  assert.match(says({ score: 0.7, cost: 2 }, 0.7), /ruled out/);
  assert.match(says({ score: 0.9, cost: 2 }, 0.9), /second plain session does as well/);
});

test("a gain of 20 points or more may cost up to five times as much", () => {
  const d = (score: number): string | null => decide(rows({ plain: { score: 0.6 }, "plain-review": { score: 0.62, cost: 1.6 }, ...both({ score, cost: 4.5 }) })).verdict;
  assert.equal(d(0.85), "WORTH IT");
  assert.equal(d(0.72), "NOT WORTH IT");
});

test("equal quality in clearly less time is worth it; a little less time is not", () => {
  const d = (wall: number): string | null => decide(rows({ plain: { score: 0.9 }, "plain-review": { score: 0.9, cost: 1.6 }, ...both({ score: 0.9, cost: 2, wall }) })).verdict;
  assert.equal(d(0.6), "WORTH IT");
  assert.equal(d(0.9), "NOT WORTH IT");
});

test("runs that differ a lot give unclear, not a verdict", () => {
  assert.equal(decide(rows({ plain: { score: 0.6 }, "plain-review": { score: 0.6, cost: 1.6 }, ...both({ score: 0.7, cost: 2 }) }, { wobble: 0.25 })).verdict, "UNCLEAR");
});

test("a pilot never gives a final verdict, and one run per arm not even a leaning", () => {
  const arms = { plain: { score: 0.5 }, "plain-review": { score: 0.5 }, ...both({ score: 1, cost: 2 }) };
  const pilot = decide(rows(arms, { repeats: 1, tasks: ["a", "b"] }));
  assert.equal(pilot.verdict, null);
  assert.equal(pilot.leaning, null);
  assert.equal(pilot.stopEarly, null);
  assert.equal(decide(rows(arms, { repeats: 3, tasks: TASKS.slice(0, 5) })).verdict, null, "five tasks are not six");
  assert.equal(decide(rows(arms, { repeats: 2 })).verdict, null, "two repeats are not three");
  assert.match(decide(rows({ ...arms, ...both({ score: 1, cost: 5.5 }) }, { repeats: 1, tasks: ["a", "b"] })).stopEarly ?? "", /more runs can only confirm/);
});

test("only complete comparisons count", () => {
  const all = rows({ plain: { score: 0.7 }, "plain-review": { score: 0.7 }, ...both({ score: 0.7 }) });
  const cut = all.filter((r) => !(r.task === "f" && r.repeat === 2 && r.arm === "kstack"));
  assert.equal(completeBlocks(cut).length, all.length - 4);
  assert.equal(decide(cut).fewestRepeats, 2);
  assert.equal(decide([]).verdict, null);
});

test("when plain already passes nearly everything the report says so", () => {
  assert.match(decide(rows({ plain: { score: 0.97 }, "plain-review": { score: 0.97 }, ...both({ score: 1, cost: 2 }) })).remarks.join(), /not possible here/);
});

test("simulation: no gain is rarely called worth it, a large one usually is, and more repeats see smaller gains", () => {
  const world = { plain: [0.7, 0.7, 0.6, 0.6, 0.5, 0.5], reviewGain: 0, spread: 0.15, costRatio: 2.5, wallRatio: 1.5 };
  assert.ok(chances({ ...world, kstackGain: 0 }, 3, 600)["WORTH IT"] < 0.05);
  assert.ok(chances({ ...world, kstackGain: 0.25 }, 3, 600)["WORTH IT"] > 0.9);
  assert.ok(chances({ ...world, kstackGain: 0.25, costRatio: 8 }, 3, 600)["NOT WORTH IT"] > 0.95);
  assert.ok((detectableGain(0.15, 8, 150) ?? 1) < (detectableGain(0.15, 2, 150) ?? 1));
});

test("order: whole blocks of four arms, every task once before any twice, and stable when the plan grows", () => {
  const plan = planRuns(["x", "y", "z"], 2, "s");
  assert.equal(new Set(plan.map(keyOf)).size, 24);
  for (let i = 0; i < plan.length; i += 4) {
    const block = plan.slice(i, i + 4);
    assert.equal(new Set(block.map((p) => `${p.task}${String(p.repeat)}`)).size, 1);
    assert.deepEqual(block.map((p) => p.arm).sort(), [...ARMS].sort());
  }
  assert.ok(plan.slice(0, 12).every((p) => p.repeat === 0));
  assert.deepEqual(planRuns(["x", "y", "z"], 5, "s").slice(0, 24), plan);
  const pilot = planRuns(["x"], 1, "s").map(keyOf);
  assert.deepEqual(plan.map(keyOf).filter((k) => pilot.includes(k)), pilot, "the pilot's order survives in the full plan");
  assert.ok(new Set(["1", "2", "3", "4", "5", "6"].map((s) => planRuns(["x"], 1, s)[0]?.arm)).size > 1, "the first arm changes with the seed");
});

test("the arms: one model everywhere, no extra words for KStack, no hint for the reviewer", async () => {
  const b = kstackSettings("kstack");
  assert.deepEqual(b, { providers: { pair: ["claude-code", "claude-code"], seatModels: [MODEL, MODEL], models: { "claude-code": [MODEL] } } });
  assert.deepEqual(kstackSettings("kstack-swarm")["build"], { parallel: { enabled: true, maxParts: 4 } });
  assert.ok(PLAIN_ARGS.includes(MODEL) && !PLAIN_ARGS.join(" ").match(/--allowed|--tools/));
  for (const t of await loadTasks()) {
    assert.deepEqual(kstackArgs("p", t.request), ["p", t.request, "--yes", "--accept-risky", "--json"]);
    assert.equal(reviewPrompt(t.request).replace(t.request, ""), reviewPrompt(""), "the instruction is the same for every task");
  }
});

test("how KStack's endings are read", () => {
  assert.equal(kstackEnding(ExitCode.OK, null).outcome, "finished");
  assert.equal(kstackEnding(ExitCode.APPLICATION_CHECK_FAILED, null).outcome, "finished");
  assert.equal(kstackEnding(ExitCode.TESTS_NOT_PASSED, "red").outcome, "stopped");
  assert.equal(kstackEnding(ExitCode.INTERNAL, null).outcome, "crashed");
  assert.equal(kstackEnding(null, null).outcome, "crashed");
});

test("the tasks are what the test needs", async () => {
  const tasks = await loadTasks();
  const count = (f: (t: (typeof tasks)[number]) => boolean): number => tasks.filter(f).length;
  assert.equal(tasks.length, 6);
  for (const size of ["small", "medium", "large"]) assert.equal(count((t) => t.size === size), 2);
  assert.ok(count((t) => t.base === "mizan") >= 2 && count((t) => t.coupled) >= 2 && count((t) => t.kind === "new") >= 2);
  for (const t of tasks) {
    assert.ok(t.wrong.length >= 2);
    assert.doesNotMatch(t.request, /hidden|benchmark|subagent|in parallel|\bmodules?\b|KStack|Claude/i, t.id);
  }
});

test("sessions: tokens and cost from the CLI's report, helper agents included", () => {
  const one = { type: "result", is_error: false, result: "ok", total_cost_usd: 0.5, usage: { input_tokens: 1, output_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 4 } };
  assert.deepEqual(reportedTokens(one), { input: 1, output: 2, cache_write: 3, cache_read: 4 });
  assert.deepEqual(reportedTokens({ ...one, modelUsage: { a: { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 40, cacheCreationInputTokens: 30 }, b: { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 1, cacheCreationInputTokens: 1 } } }), { input: 11, output: 21, cache_write: 31, cache_read: 41 });
  assert.equal(resultObject(`noise\n${JSON.stringify(one)}\n`)?.["total_cost_usd"], 0.5);
  assert.equal(resultObject(JSON.stringify([{ type: "system" }, one]))?.["result"], "ok");
  assert.equal(resultObject("not json"), null);
  assert.ok(Math.abs(listCost({ input: 1e6, output: 1e6, cache_write: 1e6, cache_read: 1e6 }) - 14.6) < 1e-9);
});

test("sessions: a stopped one is counted from its session file, each answer once", () => {
  const line = (id: string, out: number, at: string): string => JSON.stringify({ timestamp: at, message: { id, usage: { input_tokens: 1, output_tokens: out } } });
  const file = [line("m1", 5, "2026-01-01T00:00:00Z"), line("m1", 5, "2026-01-01T00:00:01Z"), line("m2", 7, "2026-01-02T00:00:00Z"), '{"half'].join("\n");
  assert.equal(transcriptTokens(file)?.output, 12);
  assert.equal(transcriptTokens(file, Date.parse("2026-01-01T12:00:00Z"))?.output, 7, "a resumed session counts only what is new");
  assert.equal(transcriptTokens(""), null);
});

test("sessions: records of a killed process still count", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vs-sess-"));
  try {
    await mkdir(join(dir, "claude", "projects", "p"), { recursive: true });
    await writeFile(join(dir, "s.start.json"), JSON.stringify({ id: "s", session: "abc", asked_model: "opus", started_at: "2026-01-01T00:00:00Z" }));
    await writeFile(join(dir, "s.prompt.txt"), 'For this turn role: exactly "executor" or "reviewer". For this turn it is "executor".');
    await writeFile(join(dir, "claude", "projects", "p", "abc.jsonl"), JSON.stringify({ timestamp: "2026-01-01T00:00:05Z", message: { id: "m", usage: { input_tokens: 0, output_tokens: 1e6 } } }));
    const [s] = await readSessions("kstack", dir, null, join(dir, "claude"));
    assert.deepEqual([s?.role, s?.token_source, s?.cost_source, s?.cost_usd, s?.asked_model, s?.wall_ms], ["build", "transcript", "list", 10, "opus", null]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sessions: the account's limit is told apart from an arm's failure", () => {
  const said = (result: string, is_error = true): boolean => accountStop({ type: "result", is_error, result }, "");
  assert.ok(said("You've hit your weekly limit · resets Dec 28, 9am"));
  assert.ok(said("Claude AI usage limit reached|1766600000"));
  assert.ok(said("Invalid API key · Please run /login"));
  assert.ok(!said("I added a usage limit reached message to the tool", false), "an answer that only talks about limits");
  assert.ok(!said("The tests failed"));
  assert.equal(roleOf("plain-review", 1, reviewPrompt("x")), "review");
});

const SETTINGS: Settings = { mode: "real", model: MODEL, seed: "s", limits_min: { small: 1 }, tasks_fingerprint: "t", kstack_build: "k", claude_version: "2", rule: RULE };
const file = (r: readonly Row[]): ResultsFile => ({ schema_version: 1, settings: SETTINGS, plan: { tasks: TASKS, repeats: 3 }, status: { complete: true, runs_done: r.length, runs_planned: r.length }, rows: r });

test("results from other conditions are refused, a larger plan is not", () => {
  const r = rows({ plain: { score: 1 }, "plain-review": { score: 1 }, ...both({ score: 1 }) });
  assert.equal(resumable(file(r), SETTINGS).length, r.length);
  assert.throws(() => resumable(file(r), { ...SETTINGS, tasks_fingerprint: "other" }), (e: unknown) => e instanceof RefusedError && /tasks_fingerprint/.test(e.message));
  assert.throws(() => resumable(file(r), { ...SETTINGS, rule: { ...RULE, costCap: 9 } as unknown as typeof RULE }), RefusedError, "the rule cannot change halfway");
  assert.throws(() => resumable(file([...r, r[0] as Row]), SETTINGS), RefusedError);
});

test("the report can say either answer, and says when it is not final", async () => {
  const tasks = await loadTasks();
  const say = (k: Cell, repeats = 3): string => renderReport(file(rows({ plain: { score: 0.7 }, "plain-review": { score: 0.72, cost: 1.6 }, ...both(k) }, { repeats })), tasks);
  assert.match(say({ score: 0.95, cost: 2 }), /^## WORTH IT$/m);
  assert.match(say({ score: 0.7, cost: 7 }), /^## NOT WORTH IT$/m);
  assert.match(say({ score: 0.95, cost: 2 }, 1), /^## NO FINAL ANSWER YET$/m);
  assert.doesNotMatch(say({ score: 0.95, cost: 2 }), /PRETEND/);
});

test("the estimate grows with tasks and repeats, and KStack is the larger part of it", async () => {
  const tasks = await loadTasks();
  const full = estimate(tasks, 3);
  assert.equal(full.runs, 72);
  assert.ok(Math.abs(full.usd - 3 * estimate(tasks, 1).usd) < 1e-6);
  assert.ok(full.byArm.kstack.usd > full.byArm["plain-review"].usd && full.byArm["plain-review"].usd > full.byArm.plain.usd);
});
