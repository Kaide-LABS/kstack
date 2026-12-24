// The readable report: the verdict first, then the numbers it rests on.
import { SWARM_WIDTH } from "./arms.ts";
import { RULE, completeBlocks, decide, describe } from "./rule.ts";
import type { ResultsFile } from "./results.ts";
import { addTokens, totalTokens } from "./sessions.ts";
import { ARMS, ARM_NAME, NO_TOKENS } from "./types.ts";
import type { Arm, Row, Task, Tokens } from "./types.ts";

const mean = (xs: readonly number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
const mins = (ms: number): string => (ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${(ms / 60_000).toFixed(1)} min`);
const k = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(0)}k` : String(Math.round(n)));
const usd = (n: number): string => `$${n.toFixed(2)}`;
const table = (head: readonly string[], rows: readonly (readonly string[])[]): string[] => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)];
const cellSafe = (s: string): string => s.replaceAll("|", "\\|").replace(/\s+/g, " ").slice(0, 240);

export function renderReport(file: ResultsFile, tasks: readonly Task[]): string {
  const { rows } = file;
  const d = decide(rows);
  const compared = completeBlocks(rows);
  const of = (arm: Arm, from: readonly Row[] = compared): Row[] => from.filter((r) => r.arm === arm);
  const pretend = file.settings.mode !== "real";
  const out: string[] = ["# Is KStack worth using instead of plain Claude Code?", ""];

  if (pretend) out.push(`**PRETEND RUN (${file.settings.mode}). No model was called. Scores come from prepared solutions, and times and costs are made up. This only shows that the test works.**`, "");
  if (d.verdict !== null) out.push(`## ${d.verdict}`, "");
  else out.push(`## NO FINAL ANSWER YET`, "", `${String(rows.length)} of ${String(file.status.runs_planned)} planned runs are done. A final answer needs ${String(RULE.minTasks)} tasks, each done ${String(RULE.minRepeats)} times by every arm; so far it is ${String(d.tasks)} task(s), at least ${String(d.fewestRepeats)} time(s).${d.leaning === null ? "" : ` If the test ended here, the rule would say: ${d.leaning}.`}`, "");
  if (d.arms.length > 0 && (d.verdict ?? d.leaning) !== null) out.push(...d.arms.map((a) => `- ${describe(a)}`), "");
  if (d.stopEarly !== null) out.push(`**You can stop here.** ${d.stopEarly}`, "");
  for (const r of d.remarks) out.push(`> ${r}`, "");
  if (d.arms.length > 0) {
    const range = (x: { mean: number; low: number; high: number }): string => `${(x.mean * 100).toFixed(1)}${Number.isFinite(x.low) ? ` (${(x.low * 100).toFixed(1)} to ${(x.high * 100).toFixed(1)})` : " (one run each: no range)"}`;
    out.push(...table(["", "points over A", "points over A2", "cost, times A", "cost, times A2", "time, times A"], d.arms.map((a) => [ARM_NAME[a.arm], range(a.overPlain), range(a.overReview), a.costRatio.toFixed(2), a.costRatioReview.toFixed(2), a.wallRatio.toFixed(2)])), "");
    out.push(`A point is one hundredth of the hidden checks. The range in brackets is where the result would probably land if the same tasks were run again (90%); it says nothing about other tasks. Runs of one arm on one task differed by about ${(d.spread * 100).toFixed(0)} points.`, "");
  }

  out.push("## The arms", "", `Only complete comparisons are counted here: ${String(d.blocks)} time(s) that all four arms did the same task. Means per run.`, "");
  out.push(
    ...table(
      ["arm", "checks passed", "fully right", "regressions", "did not finish", "time", "list price", "sessions", "lines added / removed", "KStack papers"],
      ARMS.map((arm) => {
        const r = of(arm);
        return [ARM_NAME[arm], pct(mean(r.map((x) => x.score))), `${String(r.filter((x) => x.score === 1).length)} of ${String(r.length)}`, String(r.reduce((n, x) => n + x.regressions, 0)), String(r.filter((x) => x.outcome !== "finished").length), mins(mean(r.map((x) => x.wall_ms))), `${usd(mean(r.map((x) => x.cost_usd)))}${r.some((x) => x.cost_incomplete) ? " or more" : ""}`, mean(r.map((x) => x.sessions.length)).toFixed(1), `${mean(r.map((x) => x.lines.added)).toFixed(0)} / ${mean(r.map((x) => x.lines.removed)).toFixed(0)}`, mean(r.map((x) => x.lines.paperwork_added)).toFixed(0)];
      }),
    ),
    "",
    "A run that did not finish scores 0. Regressions are checks on behaviour that worked before. The price is the CLI's own report wherever it gave one; with a subscription it is a measure of use, not a bill.",
    "",
  );
  const left = ARMS.map((arm) => ({ arm, score: mean(of(arm).map((r) => r.score)), asLeft: mean(of(arm).map((r) => r.score_as_left)) })).filter((x) => x.asLeft - x.score > 1e-9);
  if (left.length > 0) out.push(`Counting what unfinished runs left behind instead of 0: ${left.map((x) => `${ARM_NAME[x.arm]} ${pct(x.asLeft)} (instead of ${pct(x.score)})`).join("; ")}. The verdict uses 0.`, "");

  const tokens = (arm: Arm): Tokens => of(arm).reduce((t, r) => addTokens(t, r.tokens), NO_TOKENS);
  out.push("### Tokens, all compared runs together", "", ...table(["arm", "input", "written to cache", "read from cache", "output", "all"], ARMS.map((a) => { const t = tokens(a); return [ARM_NAME[a], k(t.input), k(t.cache_write), k(t.cache_read), k(t.output), k(totalTokens(t))]; })), "");

  out.push("## Task by task", "", ...table(["task", "size", ...ARMS.map((a) => ARM_NAME[a])], tasks.filter((t) => file.plan.tasks.includes(t.id)).map((t) => [t.id, `${t.size}, ${t.kind === "new" ? "new" : "change"}`, ...ARMS.map((a) => { const r = of(a).filter((x) => x.task === t.id); return r.length === 0 ? "-" : `${r.map((x) => (x.outcome === "finished" ? pct(x.score) : `0 (${x.outcome})`)).join(", ")} at ${usd(mean(r.map((x) => x.cost_usd)))}, ${mins(mean(r.map((x) => x.wall_ms)))}`; })])), "");

  const failures = new Map<string, Map<Arm, number>>();
  for (const r of compared) if (r.outcome === "finished") for (const c of r.checks) if (!c.pass) { const key = `${r.task}: ${c.name}`; const m = failures.get(key) ?? new Map<Arm, number>(); m.set(r.arm, (m.get(r.arm) ?? 0) + 1); failures.set(key, m); }
  if (failures.size > 0) out.push("## Checks that failed in finished runs", "", ...table(["check", ...ARMS.map((a) => ARM_NAME[a])], [...failures].sort(([a], [b]) => a.localeCompare(b)).map(([name, m]) => [cellSafe(name), ...ARMS.map((a) => String(m.get(a) ?? 0))])), "");

  const kstackRuns = compared.filter((r) => r.kstack !== null);
  if (kstackRuns.length > 0) {
    const roles = new Map<string, { n: number; usd: number }>();
    for (const s of kstackRuns.flatMap((r) => r.sessions)) { const x = roles.get(s.role) ?? { n: 0, usd: 0 }; roles.set(s.role, { n: x.n + 1, usd: x.usd + s.cost_usd }); }
    const all = [...roles.values()].reduce((n, x) => n + x.usd, 0);
    out.push("## Where KStack's sessions go", "", ...table(["stage", "sessions per run", "share of cost"], [...roles].sort(([, a], [, b]) => b.usd - a.usd).map(([role, x]) => [role, (x.n / kstackRuns.length).toFixed(1), all === 0 ? "-" : pct(x.usd / all)])), "");
    const swarm = kstackRuns.filter((r) => r.arm === "kstack-swarm");
    out.push(`KStack chose its light process in ${String(kstackRuns.filter((r) => r.kstack?.level === "light").length)} of ${String(kstackRuns.length)} runs. The swarm split the work in ${String(swarm.filter((r) => (r.kstack?.parts_made ?? 0) >= 2).length)} of ${String(swarm.length)} runs of arm C (up to ${String(SWARM_WIDTH)} parts were allowed), and in ${String(swarm.filter((r) => (r.kstack?.builders_at_once ?? 0) >= 2).length)} of them builders really worked at the same moment.`, "");
  }

  out.push("## Every run", "", ...table(["task", "time", "arm", "ended", "checks", "wall time", "list price", "remark"], rows.map((r) => [r.task, String(r.repeat + 1), ARM_NAME[r.arm], r.outcome, `${String(r.checks.filter((c) => c.pass).length)} of ${String(r.checks.length)}`, mins(r.wall_ms), usd(r.cost_usd), cellSafe([r.note ?? "", ...warnings(r)].filter((s) => s !== "").join("; "))])), "");
  const s = file.settings;
  out.push("## Conditions", "", `Model ${s.model} on every seat; limits ${Object.entries(s.limits_min).map(([a, b]) => `${a} ${String(b)} min`).join(", ")}; Claude Code ${s.claude_version}; KStack build ${s.kstack_build.slice(0, 12)}; tasks ${s.tasks_fingerprint}; seed ${s.seed}.`, "", `The rule was fixed before the runs: ${JSON.stringify(s.rule)}. bench/versus/README.md explains it in words.`, "");
  return out.join("\n");
}

/** Things about one run a reader should know. */
function warnings(r: Row): string[] {
  const w: string[] = [];
  const other = new Set(r.sessions.map((s) => s.asked_model).filter((m): m is string => m !== null && m !== "claude-sonnet-5-5"));
  if (other.size > 0) w.push(`sessions asked for ${[...other].join(", ")} and were given the test's model`);
  const cut = r.sessions.filter((s) => s.token_source !== "cli").length;
  if (cut > 0) w.push(`${String(cut)} session(s) ended without their own report; tokens were read from the session file`);
  if (r.cost_incomplete) w.push("the cost is too low, because some session left no numbers");
  return w;
}
