// report.json and report.md: the decision first, in plain words, then the numbers behind it.
import type { Condition, Decision } from "./decide.ts";
import { decide, OUTCOME_TEXT, RULE } from "./decide.ts";
import { checklistOf } from "./data.ts";
import type { TestData } from "./data.ts";
import type { HumanResult } from "./human.ts";
import type { ProofResult } from "./proof.ts";
import type { Agreement, RunScore } from "./score.ts";
import { agreement, mean, scoreAll } from "./score.ts";
import type { Arm, CellKey, CellRow, Grade } from "./types.ts";
import { ARM_NAMES, ARMS, cellId } from "./types.ts";

export interface ReportInput {
  readonly rows: readonly CellRow[];
  readonly grades: readonly Grade[];
  readonly data: TestData;
  readonly planned: readonly CellKey[];
  readonly proof: ProofResult | null;
  readonly human: HumanResult | null;
  readonly mode: "fake" | "real";
  readonly fakeProfile: string | null;
  readonly model: string;
  readonly wastedUsd: number;
  readonly planUsd: number;
}

export interface ReportJson {
  readonly schema_version: 1;
  readonly mode: "fake" | "real";
  readonly complete: boolean;
  readonly runs_done: number;
  readonly runs_planned: number;
  readonly decision: Decision;
  readonly agreement: Agreement;
  readonly human: HumanResult | null;
  readonly proof: ProofResult | null;
  readonly scores: readonly RunScore[];
  readonly rows: readonly CellRow[];
}

const pct = (v: number | null): string => (v === null ? "-" : `${(v * 100).toFixed(0)}%`);
const avg = (v: readonly (number | null)[]): number | null => {
  const real = v.filter((x): x is number => x !== null);
  return real.length === 0 ? null : mean(real);
};
const fixed = (v: number | null, digits = 1): string => (v === null ? "-" : v.toFixed(digits));

function table(head: readonly string[], rows: readonly (readonly string[])[]): string[] {
  return [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)];
}

const conditionRows = (c: readonly Condition[]): string[] => table(["Condition", "Measured", "Needed", "Result"], c.map((x) => [x.name, x.value, x.limit, x.result]));

export function buildReport(i: ReportInput): { json: ReportJson; markdown: string } {
  const checklist = (id: string) => checklistOf(i.data, id);
  const plannedIds = new Set(i.planned.map(cellId));
  const isBig = (id: string): boolean => i.data.requests.find((r) => r.id === id)?.size === "big";
  const scores = scoreAll(i.rows, i.grades, checklist, isBig);
  const agree = agreement(i.grades);
  const done = scores.filter((s) => plannedIds.has(cellId(s))).length;
  const complete = done === i.planned.length;
  // Looking again and again until the numbers happen to please would spoil the test, so a decision is only given when the stage is finished.
  const judged = decide({ scores, judgeAgreement: agree.share, humanAgreement: i.human?.share ?? null });
  const decision: Decision = complete || judged.outcome === "too-early" ? judged : { ...judged, outcome: "too-early", reason: `${String(i.planned.length - done)} run(s) of this stage are still to do. The rule is applied when the stage is finished, not before.` };
  const arms = ARMS.filter((a) => scores.some((s) => s.arm === a));
  const by = (arm: Arm): RunScore[] => scores.filter((s) => s.arm === arm);
  const line = (name: string, f: (s: RunScore[]) => string): string[] => [name, ...arms.map((a) => f(by(a)))];
  const across = (m: (s: RunScore) => number | null, show: (v: number | null) => string) => (s: RunScore[]): string => show(avg(s.map(m)));

  const measures = table(["Average per run", ...arms.map((a) => ARM_NAMES[a])], [
    line("runs judged", (s) => String(s.length)),
    line("**serious unstated requirements covered**", across((s) => s.serious, pct)),
    line("all unstated requirements covered", across((s) => s.all, pct)),
    line("of the serious ones covered, already in the shared plan", across((s) => s.fromPlan, pct)),
    line("unneeded additions (of 4 on the list)", across((s) => s.overbuilt, (v) => fixed(v, 2))),
    line("stated requirements lost", across((s) => s.statedLost, (v) => fixed(v, 2))),
    line("unstated requirements contradicted", across((s) => s.contradicted, (v) => fixed(v, 2))),
    line("questions put to the person", across((s) => s.questions, (v) => fixed(v, 2))),
    line("covered by the spec and shown to the person as an assumption", across((s) => s.marked, pct)),
    line("assumptions marked risky", across((s) => s.risky, (v) => fixed(v))),
    line("length in words", across((s) => s.words, (v) => fixed(v, 0))),
    line("tokens, thousands (re-read ones included)", across((s) => s.tokens / 1000, (v) => fixed(v, 0))),
    line("list price", across((s) => s.usd, (v) => `$${fixed(v, 2)}`)),
    line("of which before the shared reviews", across((s) => s.draftUsd, (v) => `$${fixed(v, 2)}`)),
    line("minutes, as run", across((s) => s.minutes, (v) => fixed(v))),
    line("minutes, debaters side by side", across((s) => s.overlapMinutes, (v) => fixed(v))),
    line("failed runs (counted as covering nothing)", (s) => String(s.filter((x) => x.failed).length)),
    line("discussions that gave up and used one writer", (s) => String(s.filter((x) => x.fellBack).length)),
  ]);

  const requests = i.data.requests.filter((r) => scores.some((s) => s.request === r.id));
  const perRequest = table(["Request", "Size", ...arms.map((a) => ARM_NAMES[a])], requests.map((r) => [r.id, r.size, ...arms.map((a) => pct(avg(by(a).filter((s) => s.request === r.id).map((s) => s.serious))))]));

  // Which points one method finds and another does not: the part of the report a person learns most from.
  const rate = (arm: Arm, request: string, id: string): number | null => {
    const g = i.grades.filter((x) => i.rows.some((r) => r.arm === arm && r.request === request && cellId(r) === x.key));
    return g.length === 0 ? null : mean(g.map((x) => (x.answers.find((a) => a.id === id)?.verdict === "covered" ? 1 : 0)));
  };
  const items = requests.flatMap((r) => checklist(r.id).items.filter((x) => x.severity === "serious").map((x) => ({ request: r.id, need: x.need, one: rate("one", r.id, x.id), talk: rate("talk2", r.id, x.id), self: rate("selfcheck", r.id, x.id) })));
  type Item = (typeof items)[number];
  const list = (title: string, chosen: readonly Item[]): string[] => (chosen.length === 0 ? [] : [`### ${title}`, "", ...table(["Request", "Requirement", "One writer", "2 debaters", "Self-check"], chosen.slice(0, 12).map((x) => [x.request, x.need.replaceAll("|", "/"), pct(x.one), pct(x.talk), pct(x.self)])), ""]);
  const gap = (x: Item): number => (x.talk ?? 0) - Math.max(x.one ?? 0, x.self ?? 0);
  const known = items.filter((x) => x.one !== null && x.talk !== null && x.self !== null);

  const selfUsd = avg(by("selfcheck").filter((s) => !s.failed).map((s) => s.draftUsd));
  const talkUsd = avg(by("talk2").filter((s) => !s.failed && !s.fellBack).map((s) => s.draftUsd));
  const ratio = selfUsd === null || talkUsd === null || talkUsd === 0 ? null : selfUsd / talkUsd;
  const notes: string[] = [];
  if (ratio !== null) notes.push(`The self-checking writer spent ${ratio.toFixed(2)} times what the two debaters spent on the draft (aim: 1.00).${ratio < 0.8 || ratio > 1.25 ? " **That is too far off for a fair comparison; read the second condition with care.**" : ""}`);
  const cut = i.rows.filter((r) => r.stoppedEarly !== null || r.droppedDebaters > 0).length;
  if (cut > 0) notes.push(`${String(cut)} discussion(s) lost a debater or stopped before all their steps.`);
  const changed = i.grades.flatMap((g) => g.answers).filter((a) => a.changed === "the quoted line is not in the document").length;
  notes.push(`The code refused ${String(changed)} "covered" or "contradicted" answer(s) because the quoted line is not in the document.`);
  notes.push(`The two judge passes agree on ${pct(agree.share)} of ${String(agree.answers)} answers${agree.kappa === null ? "" : ` (kappa ${agree.kappa.toFixed(2)})`}; at least ${pct(RULE.minAgreement)} is needed.`);
  notes.push(i.human === null ? "You have not filled in the check of the judge yet. Do it before acting on the decision." : i.human.share === null ? `Your check has only ${String(i.human.answered)} answers; at least 20 are needed.` : `You agree with the judge on ${pct(i.human.share)} of ${String(i.human.answered)} points (you say covered and it does not: ${String(i.human.judgeTooStrict)}; the other way round: ${String(i.human.judgeTooKind)}).`);
  if (i.proof !== null) notes.push(`Proof of the judge on three hand-written specs: ${i.proof.ok ? "passed" : "FAILED"}.`);
  const judgeUsd = i.grades.reduce((n, g) => n + g.usd, 0);
  notes.push(`List price so far: specs $${i.rows.reduce((n, r) => n + r.usd, 0).toFixed(2)}, shared plans $${i.planUsd.toFixed(2)}, judging $${judgeUsd.toFixed(2)}, attempts thrown away $${i.wastedUsd.toFixed(2)}.`);

  const failures = i.rows.filter((r) => r.status === "failed");
  const markdown = [
    `# Does arguing bring out what the person forgot to say? ${i.mode === "fake" ? "(FAKE RUN)" : ""}`.trim(),
    "",
    ...(i.mode === "fake" ? [`**FAKE MODE (${i.fakeProfile ?? ""}): no model was called. These numbers were made up to show that the test works. They say nothing about the discussion.**`, ""] : []),
    ...(complete ? [] : [`**PARTIAL: ${String(done)} of ${String(i.planned.length)} planned runs are done and judged. Continue with the same command and --resume.**`, ""]),
    "## Decision", "",
    `**${OUTCOME_TEXT[decision.outcome]}**`, "",
    decision.reason, "",
    `- ${decision.selfcheckAdvice}`,
    `- ${decision.thirdAdvice}`, "",
    "### Conditions, all requests", "", ...conditionRows(decision.conditions), "",
    "### Conditions, big requests only", "", ...conditionRows(decision.bigConditions), "",
    "## Measures", "", ...measures, "",
    "## Can the numbers be trusted?", "", ...notes.map((n) => `- ${n}`), "",
    "## Serious unstated requirements covered, by request", "", ...perRequest, "",
    "## The requirements themselves", "",
    ...list("Found by the discussion more often than by both single writers", known.filter((x) => gap(x) >= 0.5).sort((a, b) => gap(b) - gap(a))),
    ...list("Found less often by the discussion than by one writer", known.filter((x) => (x.one ?? 0) - (x.talk ?? 0) >= 0.5)),
    ...list("Missed by every method at least half of the time", known.filter((x) => Math.max(x.one ?? 0, x.talk ?? 0, x.self ?? 0) <= 0.5)),
    ...(failures.length === 0 ? [] : ["## Failed runs", "", ...failures.map((r) => `- ${cellId(r)}: ${r.error ?? ""}`), ""]),
  ].join("\n");
  return { json: { schema_version: 1, mode: i.mode, complete, runs_done: done, runs_planned: i.planned.length, decision, agreement: agree, human: i.human, proof: i.proof, scores, rows: i.rows }, markdown };
}
