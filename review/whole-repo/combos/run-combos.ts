// The feature-combination matrix. Every scenario runs the real pipeline with fake providers and prints one row.
// Usage: node review/whole-repo/combos/run-combos.ts [filter-substring]
// Output is also written to review/whole-repo/combos/results.md (the raw table the review quotes).

import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runCancelScope } from "../../../src/util/exec.ts";
import { RESUME, count, describe, eventNames, fakeSuite, fixSuite, git, newSession, run, turnsOf } from "./harness.ts";
import type { RunResult, Session } from "./harness.ts";

const SWARM = { build: { parallel: { enabled: true } } };
const filter = process.argv[2] ?? "";
const rows: string[] = [];

function warn(r: RunResult, re: RegExp): string[] {
  return (r.report?.warnings ?? []).filter((w) => re.test(w)).map((w) => w.slice(0, 220));
}
function purposes(s: Session, from = 0): string {
  const c = new Map<string, number>();
  for (const t of s.textLog.slice(from)) c.set(t.purpose.replace(/:.*/, ":*"), (c.get(t.purpose.replace(/:.*/, ":*")) ?? 0) + 1);
  return [...c].map(([k, v]) => (v === 1 ? k : `${k}x${String(v)}`)).join(" ");
}
function decided(r: RunResult): string {
  return r.events.events.filter((e) => e.event === "parallel_decided").map((e) => `p${String(e.data["phase"])}:${e.data["parallel"] === true ? "PARTS" : `seq(${String(e.data["reason"]).slice(0, 110)})`}`).join(" | ");
}
function dirty(repo: string): string {
  return git(repo, "status", "--porcelain").split("\n").filter((l) => l !== "").join("; ");
}
async function worktreesLeft(s: Session): Promise<string> {
  const listed = git(s.repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length - 1;
  let dirs = 0;
  try {
    dirs = (await readdir(s.worktreeRoot, { recursive: true })).filter((d) => /p\d+-[a-d]$/.test(String(d))).length;
  } catch {
    dirs = 0;
  }
  return `git worktrees=${String(listed)} dirs=${String(dirs)}`;
}

async function scenario(id: string, title: string, body: () => Promise<string[]>): Promise<void> {
  if (filter !== "" && !id.includes(filter) && !title.includes(filter)) return;
  const started = Date.now();
  let lines: string[];
  try {
    lines = await body();
  } catch (err) {
    lines = [`HARNESS ERROR: ${err instanceof Error ? (err.stack ?? err.message).slice(0, 600) : String(err)}`];
  }
  const text = `### ${id} ${title}\n${lines.map((l) => `- ${l}`).join("\n")}\n(${String(Math.round((Date.now() - started) / 100) / 10)} s)\n`;
  rows.push(text);
  console.log(text);
}

await scenario("C01", "defaults, sequential, one phase", async () => {
  const s = await newSession();
  const r = await run(s);
  return [describe(r), `turns: ${turnsOf(s).join(", ")}`, `text calls: ${purposes(s)}`, `warnings: ${JSON.stringify(r.report?.warnings)}`, `tree: ${dirty(s.repo) || "clean"}`];
});

await scenario("C02", "swarm, one phase", async () => {
  const s = await newSession();
  const r = await run(s, { config: SWARM });
  return [describe(r), decided(r), `turns: ${turnsOf(s).join(", ")}`, `warnings: ${JSON.stringify(r.report?.warnings)}`, `review_independence: ${JSON.stringify(r.events.events.find((e) => e.event === "review_independence")?.data)}`, await worktreesLeft(s), `tree: ${dirty(s.repo) || "clean"}`];
});

await scenario("C03", "swarm, two phases (phase 2 spec written by the reviewer has Files lines)", async () => {
  const s = await newSession();
  const r = await run(s, { config: SWARM, phases: 2 });
  return [describe(r), decided(r), `turns: ${turnsOf(s).join(", ")}`, `premortem checks: ${String(count(r, "premortem_check"))}`, `warnings: ${JSON.stringify(warn(r, /./))}`];
});

const FINDING = JSON.stringify({ hypotheses: [{ claim: "the counter drops the last word", severity: "high", status: "confirmed", location: null, evidence: { command: "node repro.mjs", output: "got 4, wanted 5" }, regression_test: null }], rechecks: [] });

await scenario("C04", "swarm + pre-mortem with a confirmed finding (fixPhases default 2)", async () => {
  const s = await newSession();
  const r = await run(s, { config: SWARM, premortemReply: FINDING });
  return [describe(r), decided(r), `turns: ${turnsOf(s).join(", ")}`, `premortem checks: ${String(count(r, "premortem_check"))}, fix phases: ${String(count(r, "premortem_fix_phase"))}`, `build: ${JSON.stringify(r.report?.build)}`, `warnings: ${JSON.stringify(warn(r, /./))}`];
});

await scenario("C04s", "sequential + pre-mortem with a confirmed finding (for comparison with C04)", async () => {
  const s = await newSession();
  const r = await run(s, { premortemReply: FINDING });
  return [describe(r), `turns: ${turnsOf(s).join(", ")}`, `premortem checks: ${String(count(r, "premortem_check"))}, fix phases: ${String(count(r, "premortem_fix_phase"))}`, `build: ${JSON.stringify(r.report?.build)}`, `warnings: ${JSON.stringify(warn(r, /./))}`];
});

await scenario("C05", "swarm + memory + pre-mortem + stop (part A halts) + resume  [the example named in the brief]", async () => {
  // Run 1 in this repo finishes and leaves project memory; run 2 (a new run id, same repo) is the swarm run that stops and is carried on.
  const first = await newSession();
  const r0 = await run(first);
  const memFiles = existsSync(join(first.repo, ".osa", "memory")) ? (await readdir(join(first.repo, ".osa", "memory"))).join(",") : "none";
  const s = await newSession(first.repo);
  s.world.haltPart = "a";
  const r1 = await run(s, { config: SWARM, premortemReply: FINDING });
  const intake = s.textLog.find((t) => t.purpose === "intake")?.prompt ?? "";
  const spec = s.textLog.find((t) => t.purpose === "spec")?.prompt ?? "";
  // A distinctive line of the memory the earlier run wrote, looked for verbatim in the prompts of the next run.
  const memText = (await Promise.all(["conventions.md", "decisions.md"].map((f) => readFile(join(first.repo, ".osa", "memory", f), "utf8").catch(() => "")))).join("\n");
  const memLine = memText.split("\n").find((l) => l.startsWith("- ") && l.length > 20) ?? "(no fact line)";
  const builderPrompt = s.world.calls[0]?.prompt ?? "";
  const mark = s.textLog.length;
  const turnsBefore = s.world.calls.length;
  s.world.haltPart = null;
  const r2 = await run(s, { config: SWARM, premortemReply: FINDING, command: RESUME });
  return [
    `earlier run in the repo: ${describe(r0)}; memory files: ${memFiles}`,
    `first swarm run: ${describe(r1)}; ${decided(r1)}`,
    `a memory fact ("${memLine.slice(0, 80)}") reached: intake prompt ${String(intake.includes(memLine.slice(2, 60)))}; spec prompt ${String(spec.includes(memLine.slice(2, 60)))}; first builder prompt ${String(builderPrompt.includes(memLine.slice(2, 60)))}`,
    `stale BUILD_COMPLETE.md archived: ${String(count(r1, "stale_build_marker_archived"))}`,
    `carry-on: ${describe(r2)}; ${decided(r2)}`,
    `carry-on turns: ${turnsOf(s, turnsBefore).join(", ")}`,
    `carry-on text calls: ${purposes(s, mark)}`,
    `premortem checks first/carry-on: ${String(count(r1, "premortem_check"))}/${String(count(r2, "premortem_check"))}; fix phases: ${String(count(r2, "premortem_fix_phase"))}`,
    `memory_written first/carry-on: ${String(count(r1, "memory_written"))}/${String(count(r2, "memory_written"))}`,
    `carry-on warnings: ${JSON.stringify(warn(r2, /./))}`,
    await worktreesLeft(s),
    `tree: ${dirty(s.repo) || "clean"}`,
  ];
});

await scenario("C06", "second run in a repo with a finished run (stale marker + memory + swarm)", async () => {
  const first = await newSession();
  await run(first, { config: SWARM });
  const s = await newSession(first.repo);
  const r = await run(s, { config: SWARM });
  return [describe(r), decided(r), `turns: ${turnsOf(s).join(", ")}`, `stale marker archived: ${String(count(r, "stale_build_marker_archived"))}`, `warnings: ${JSON.stringify(warn(r, /./))}`, `tree: ${dirty(s.repo) || "clean"}`];
});

await scenario("C07", "swarm + token cap (providers.maxRunTokens generous: 5,000,000)", async () => {
  const s = await newSession();
  const r = await run(s, { config: { ...SWARM, providers: { maxRunTokens: 5_000_000 } } });
  return [describe(r), decided(r), `turns: ${turnsOf(s).join(", ")}`, `warnings: ${JSON.stringify(warn(r, /cap|parallel|sequential/i))}`];
});

await scenario("C08", "sequential + tiny token cap (1000): where does the run stop, and what still runs after?", async () => {
  const s = await newSession();
  const r = await run(s, { config: { providers: { maxRunTokens: 1000 } } });
  return [describe(r), `turns: ${turnsOf(s).join(", ") || "none"}`, `text calls made: ${purposes(s)}`, `warnings: ${JSON.stringify(warn(r, /cap|token/i))}`];
});

await scenario("C08b", "sequential + cap that is reached during the build (cap 12,000)", async () => {
  const s = await newSession();
  const r = await run(s, { config: { providers: { maxRunTokens: 12_000 } }, phases: 2 });
  const tb = r.events.events.filter((e) => e.event === "token_breakdown").at(-1)?.data;
  return [describe(r), `turns: ${turnsOf(s).join(", ") || "none"}`, `text calls made: ${purposes(s)}`, `last token_breakdown total: ${JSON.stringify((tb as { total?: unknown } | undefined)?.total)}`, `warnings: ${JSON.stringify(warn(r, /cap|token/i))}`];
});

await scenario("C09", "swarm + light level", async () => {
  const s = await newSession();
  const r = await run(s, { config: SWARM, light: true });
  return [describe(r), decided(r), `turns: ${turnsOf(s).join(", ")}`, `text calls: ${purposes(s)}`, `premortem checks: ${String(count(r, "premortem_check"))}`, `warnings: ${JSON.stringify(warn(r, /./))}`];
});

const POOL = { providers: { pool: [{ provider: "codex-cli", maxConcurrent: 2 }, { provider: "claude-code", maxConcurrent: 2 }] } };

await scenario("C10", "providers.pool set, swarm build OFF: does anything else change? (spec swarm switch)", async () => {
  const s = await newSession();
  const r = await run(s, { config: POOL });
  return [describe(r), `text calls: ${purposes(s)}`, `events: ${[...new Set(eventNames(r))].filter((n) => /swarm|lateral|implication|red/.test(n)).join(",")}`, `agents: ${JSON.stringify(r.report?.agents)}`, `warnings: ${JSON.stringify(warn(r, /./))}`];
});

await scenario("C11", "spec discussion ON + pool + swarm build (fake debaters answer '{}')", async () => {
  const s = await newSession();
  const r = await run(s, { config: { ...SWARM, ...POOL, spec: { discussion: { enabled: true } } } });
  return [describe(r), decided(r), `text calls: ${purposes(s)}`, `events: ${[...new Set(eventNames(r))].filter((n) => /swarm|discussion|lateral|implication/.test(n)).join(",")}`, `warnings: ${JSON.stringify(warn(r, /./))}`];
});

async function cancelled(s: Session, o: Parameters<typeof run>[1]): Promise<RunResult> {
  const abort = new AbortController();
  s.world.onHang = () => setTimeout(() => abort.abort(), 200);
  return runCancelScope(abort.signal, () => run(s, o));
}

await scenario("C12", "swarm + cancel while part B is building + resume", async () => {
  const s = await newSession();
  s.world.hang = "part";
  const r1 = await cancelled(s, { config: SWARM });
  const left = await worktreesLeft(s);
  const lock = existsSync(join(s.repo, ".osa", "run.lock"));
  const before = s.world.calls.length;
  s.world.hang = null;
  const r2 = await run(s, { config: SWARM, command: RESUME });
  return [`cancelled run: ${describe(r1)}`, `after cancel: ${left}; run.lock present: ${String(lock)}; tree: ${dirty(s.repo) || "clean"}`, `carry-on: ${describe(r2)}; ${decided(r2)}`, `carry-on turns: ${turnsOf(s, before).join(", ")}`, `carry-on warnings: ${JSON.stringify(warn(r2, /./))}`, `after carry-on: ${await worktreesLeft(s)}`];
});

await scenario("C13", "sequential + cancel during the second builder turn + resume (pre-mortem on)", async () => {
  const s = await newSession();
  let n = 0;
  s.world.hang = "main-executor";
  const origOnHang = (abort: AbortController) => () => {
    n += 1;
    setTimeout(() => abort.abort(), 200);
  };
  const abort = new AbortController();
  s.world.onHang = origOnHang(abort);
  const r1 = await runCancelScope(abort.signal, () => run(s));
  const lock = existsSync(join(s.repo, ".osa", "run.lock"));
  const before = s.world.calls.length;
  const mark = s.textLog.length;
  s.world.hang = null;
  const r2 = await run(s, { command: RESUME });
  return [`cancelled run: ${describe(r1)} (hung turns: ${String(n)})`, `after cancel: run.lock present: ${String(lock)}; tree: ${dirty(s.repo) || "clean"}`, `carry-on: ${describe(r2)}`, `carry-on turns: ${turnsOf(s, before).join(", ")}`, `carry-on text calls: ${purposes(s, mark)}`, `carry-on warnings: ${JSON.stringify(warn(r2, /./))}`];
});

await scenario("C14", "swarm run stops (part A halts), then carried on with build.parallel.enabled switched OFF", async () => {
  const s = await newSession();
  s.world.haltPart = "a";
  const r1 = await run(s, { config: SWARM });
  s.world.haltPart = null;
  const before = s.world.calls.length;
  const r2 = await run(s, { command: RESUME });
  return [`first: ${describe(r1)}`, `carry-on (parallel off): ${describe(r2)}; ${decided(r2)}`, `carry-on turns: ${turnsOf(s, before).join(", ") || "none"}`, `carry-on warnings: ${JSON.stringify(warn(r2, /./))}`, await worktreesLeft(s)];
});

await scenario("C15", "sequential run stops at the reviewer, then carried on with the swarm switched ON", async () => {
  const s = await newSession();
  s.world.failReviewer = true;
  const r1 = await run(s);
  s.world.failReviewer = false;
  const before = s.world.calls.length;
  const r2 = await run(s, { config: SWARM, command: RESUME });
  return [`first: ${describe(r1)}`, `carry-on (swarm on): ${describe(r2)}; ${decided(r2)}`, `carry-on turns: ${turnsOf(s, before).join(", ") || "none"}`, `carry-on warnings: ${JSON.stringify(warn(r2, /./))}`];
});

await scenario("C16", "swarm, two phases, pause after phase 1 (stopAfterPhase) + resume", async () => {
  const s = await newSession();
  const r1 = await run(s, { config: SWARM, phases: 2, command: { stopAfterPhase: 1 } });
  const before = s.world.calls.length;
  const mark = s.textLog.length;
  const r2 = await run(s, { config: SWARM, phases: 2, command: RESUME });
  return [`first: ${describe(r1)}; paused_after_phase=${String(r1.report?.paused_after_phase)}; memory_written=${String(count(r1, "memory_written"))}`, `carry-on: ${describe(r2)}; ${decided(r2)}`, `carry-on turns: ${turnsOf(s, before).join(", ")}`, `carry-on text calls: ${purposes(s, mark)}`, `premortem checks first/carry-on: ${String(count(r1, "premortem_check"))}/${String(count(r2, "premortem_check"))}`, `carry-on warnings: ${JSON.stringify(warn(r2, /./))}`];
});

await scenario("C17", "swarm + partReviewers + pool(maxConcurrent 2)", async () => {
  const s = await newSession();
  const r = await run(s, { config: { ...POOL, build: { parallel: { enabled: true, partReviewers: true } } } });
  return [describe(r), decided(r), `turns: ${turnsOf(s).join(", ")}`, `events: ${[...new Set(eventNames(r))].filter((n) => /part|seam|combine|review/.test(n)).join(",")}`, `warnings: ${JSON.stringify(warn(r, /./))}`];
});

await scenario("C18", "swarm + a test suite that fails", async () => {
  const s = await newSession();
  const failing = await fakeSuite(1);
  const r = await run(s, { config: { ...SWARM, tests: { command: failing } } });
  const before = s.world.calls.length;
  // The person fixes the tests (the suite now passes) and carries the build on.
  await fixSuite(failing);
  const r2 = await run(s, { config: { ...SWARM, tests: { command: failing } }, command: RESUME });
  return [describe(r), decided(r), `turns: ${turnsOf(s).slice(0, before).join(", ")}`, `suite runs: ${r.events.events.filter((e) => e.event === "test_suite_run").map((e) => `${String(e.data["kind"])}:${String(e.data["result"])}`).join(",")}`, `warnings: ${JSON.stringify(warn(r, /test|suite/i))}`, `carry-on (suite now passes): ${describe(r2)}; turns: ${turnsOf(s, before).join(", ") || "none"}`];
});

await scenario("C18s", "sequential + a test suite that fails (for comparison with C18)", async () => {
  const s = await newSession();
  const failing = await fakeSuite(1);
  const r = await run(s, { config: { tests: { command: failing } } });
  const before = s.world.calls.length;
  await fixSuite(failing);
  const r2 = await run(s, { config: { tests: { command: failing } }, command: RESUME });
  return [describe(r), `carry-on (suite now passes): ${describe(r2)}; turns: ${turnsOf(s, before).join(", ") || "none"}; warnings ${JSON.stringify(warn(r2, /./)).slice(0, 500)}`, `turns: ${turnsOf(s).slice(0, before).join(", ")}`, `suite runs: ${r.events.events.filter((e) => e.event === "test_suite_run").map((e) => `${String(e.data["kind"])}:${String(e.data["result"])}`).join(",")}`, `warnings: ${JSON.stringify(warn(r, /test|suite/i))}`];
});

await scenario("C19", "sequential + cancel during the reviewer + resume: is the pre-mortem run exactly once?", async () => {
  const s = await newSession();
  s.world.hang = "reviewer";
  const r1 = await cancelled(s, {});
  const before = s.world.calls.length;
  s.world.hang = null;
  const r2 = await run(s, { command: RESUME });
  return [`cancelled run: ${describe(r1)}; premortem checks: ${String(count(r1, "premortem_check"))}; memory_written: ${String(count(r1, "memory_written"))}`, `carry-on: ${describe(r2)}; premortem checks: ${String(count(r2, "premortem_check"))}`, `carry-on turns: ${turnsOf(s, before).join(", ")}`, `carry-on warnings: ${JSON.stringify(warn(r2, /./))}`];
});

await scenario("C20", "swarm + fallback auto + pool", async () => {
  const s = await newSession();
  const r = await run(s, { config: { ...SWARM, providers: { ...POOL.providers, fallback: "auto" } } });
  return [describe(r), decided(r), `turns: ${turnsOf(s).join(", ")}`, `warnings: ${JSON.stringify(warn(r, /./))}`];
});

await scenario("C21", "swarm + index.enabled false + memory.enabled false + premortem off + application off (everything optional off)", async () => {
  const s = await newSession();
  const r = await run(s, { config: { ...SWARM, index: { enabled: false }, memory: { enabled: false }, premortem: { mode: "off" }, agents: { application: false, lateralArchitecture: false, implication: false }, research: { enabled: false } } });
  return [describe(r), decided(r), `text calls: ${purposes(s)}`, `warnings: ${JSON.stringify(warn(r, /./))}`];
});

await scenario("C22", "resume a FINISHED run (resumeBuild on a run that already ended ok)", async () => {
  const s = await newSession();
  const r1 = await run(s, { config: SWARM });
  const before = s.world.calls.length;
  const mark = s.textLog.length;
  const r2 = await run(s, { config: SWARM, command: RESUME });
  return [`first: ${describe(r1)}`, `carry-on: ${describe(r2)}`, `carry-on turns: ${turnsOf(s, before).join(", ") || "none"}`, `carry-on text calls: ${purposes(s, mark)}`, `memory_written first/carry-on: ${String(count(r1, "memory_written"))}/${String(count(r2, "memory_written"))}`, `application checks first/carry-on: ${String(count(r1, "application_check"))}/${String(count(r2, "application_check"))}`, `carry-on warnings: ${JSON.stringify(warn(r2, /./))}`, `summary commits: ${git(s.repo, "log", "--format=%s").split("\n").filter((l) => l.includes("run summary")).length}`];
});

await scenario("C16s", "sequential, two phases, pause after phase 1 + resume (for comparison with C16)", async () => {
  const s = await newSession();
  const r1 = await run(s, { phases: 2, command: { stopAfterPhase: 1 } });
  const before = s.world.calls.length;
  const r2 = await run(s, { phases: 2, command: RESUME });
  return [`first: ${describe(r1)}; paused_after_phase=${String(r1.report?.paused_after_phase)}`, `carry-on: ${describe(r2)}`, `carry-on turns: ${turnsOf(s, before).join(", ")}`, `premortem checks first/carry-on: ${String(count(r1, "premortem_check"))}/${String(count(r2, "premortem_check"))}`, `carry-on warnings: ${JSON.stringify(warn(r2, /./))}`];
});

await scenario("C23", "token cap reached by the LAST turn of the phase: what still calls a model afterwards?", async () => {
  // First an uncapped run, to learn the totals; then the same run with the cap set just under the total at the end of phase 1's turns.
  const probe = await newSession();
  const p = await run(probe);
  const phase1 = p.events.events.find((e) => e.event === "token_breakdown" && e.data["phase"] === 1)?.data as { total?: number } | undefined;
  const all = p.events.events.filter((e) => e.event === "token_breakdown").at(-1)?.data as { total?: number; categories?: unknown } | undefined;
  const preBuild = (all?.total ?? 0) - (phase1?.total ?? 0);
  const out = [`uncapped: run total ${String(all?.total)}, phase 1 ${String(phase1?.total)}; categories ${JSON.stringify(all?.categories)}`];
  for (const cap of [Math.round((all?.total ?? 0) * 0.6), Math.round((all?.total ?? 0) * 0.8), Math.round((all?.total ?? 0) * 0.95)]) {
    const s = await newSession();
    const r = await run(s, { config: { providers: { maxRunTokens: cap } } });
    const afterBuild = s.textLog.map((t) => t.purpose).filter((x) => /premortem|step14|application|plain/.test(x));
    out.push(`cap ${String(cap)}: ${describe(r).slice(0, 160)}; turns ${String(s.world.calls.length)}; model calls after the cap could apply: ${afterBuild.join(",") || "none"}; premortem_check ${String(count(r, "premortem_check"))} skipped ${String(count(r, "premortem_skipped"))}; cap warnings ${JSON.stringify(warn(r, /cap/i)).slice(0, 400)}`);
  }
  void preBuild;
  return out;
});

await scenario("C24", "swarm, second run in the same repository (first run finished sequentially): does the swarm still engage?", async () => {
  const first = await newSession();
  const r0 = await run(first);
  const s = await newSession(first.repo);
  const r = await run(s, { config: SWARM });
  const log = git(s.repo, "log", "--format=%s", "-6").split("\n");
  return [`first run: ${describe(r0)}`, `second run: ${describe(r)}`, decided(r), `turns: ${turnsOf(s).join(", ")}`, `last commits before the build: ${log.filter((l) => /chore|previous/.test(l)).slice(0, 4).join(" <- ")}`, `warnings: ${JSON.stringify(warn(r, /parallel|sequential|earlier build/i))}`];
});

if (filter === "") await writeFile(new URL("./results.md", import.meta.url), `# Combination runs (fake providers) at 729d347\n\nProduced by \`node review/whole-repo/combos/run-combos.ts\`.\n\n${rows.join("\n")}`, "utf8");
void readFile;
