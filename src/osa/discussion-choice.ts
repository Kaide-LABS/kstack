// Whether the spec discussion (docs/osa/spec-discussion-v2.md) is held in a run, and the one plain line that tells the person before it is paid for.
// The person's word for this run wins over `spec.discussion.enabled`; `auto` holds it when the task is large and the run is full. Pure, no model call.

import type { TaskGrade } from "../domain/intake.ts";
import { specDiscussionOf } from "../domain/osa-config.ts";
import type { OsaConfig } from "../domain/osa-config.ts";
import { GRADE_REASONS } from "./process-level.ts";
import type { DiscussionChoice, ProcessLevelRecord, TaskGradeRecord } from "./process-level.ts";
import { debaterSeatsFor } from "./debater-seats.ts";
import { describeDebaters } from "./spec-discussion-rules.ts";
import type { DebaterSeats } from "./spec-discussion-rules.ts";

/** `auto`, `on` or `off` for this run: the person's word, else the config. */
export function discussionMode(config: OsaConfig, choice: DiscussionChoice | undefined): DiscussionChoice {
  if (choice !== undefined) return choice;
  const { enabled } = specDiscussionOf(config);
  return enabled === "auto" ? "auto" : enabled ? "on" : "off";
}

/** The seats the debaters would get. `refusal` is set when they must not be used, because all of them are one and the same model. */
export function debaterSeats(config: OsaConfig): DebaterSeats {
  return debaterSeatsFor(config, specDiscussionOf(config));
}

export interface DiscussionPlan {
  readonly mode: DiscussionChoice;
  /** `no_seats`: the seats may not be used (see {@link debaterSeats}). */
  readonly answer: "held" | "off" | "light" | "not_large" | "no_grade" | "no_seats";
  readonly grade: TaskGrade | null;
  /** The one line for the person; null when there is nothing to say (off by the config, or an older run without a grade). */
  readonly line: string | null;
  /** The word that would change it, for the hint each surface adds in its own way; null when no word would. */
  readonly change: "on" | "off" | null;
  /** The AI calls a debate adds when every plan is attacked and every answer is usable the first time; 0 when none is held. */
  readonly calls: number;
}

const count = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

/** The grade and why, for example `large (7 separate parts, 3 open questions; 24 acceptance criteria, 13 things in scope, 30 files)`. Pure. */
export function describeGrade(g: TaskGradeRecord): string {
  const f = g.facts;
  const told = f === null ? [] : [
    ...(f.separate_parts !== null ? [count(f.separate_parts, "separate part", "separate parts")] : []),
    ...(f.unknowns !== null ? [count(f.unknowns, "open question", "open questions")] : []),
    ...(f.outside_services !== null ? [count(f.outside_services, "outside service", "outside services")] : []),
    ...(f.code !== null ? [`${f.code} code`] : []),
  ];
  const counted = [
    count(g.counted.criteria, "acceptance criterion", "acceptance criteria"),
    count(g.counted.in_scope, "thing in scope", "things in scope"),
    ...(g.counted.files > 0 ? [count(g.counted.files, "file", "files")] : []),
    ...(g.counted.scope === "broad" ? ["an open request"] : []),
  ];
  const why = GRADE_REASONS[g.reason];
  return `${g.grade} (${[...(told.length > 0 ? [told.join(", ")] : []), counted.join(", "), ...(why !== "" ? [why] : [])].join("; ")})`;
}

/** Every call of one debater: its own plan, its attack on the next one, its defence. The writer's call is not one more: it takes the place of the one-agent spec's. */
const CALLS_PER_DEBATER = 3;

function sentence(answer: DiscussionPlan["answer"], mode: DiscussionChoice, chosen: DebaterSeats, finished: number): string {
  switch (answer) {
    case "held": {
      const n = chosen.seats.length;
      const dearer = chosen.picked === null || chosen.pickedDearer === false ? "" : chosen.pickedDearer === true ? " The second one costs more per call than the one you use." : " KStack cannot tell whether the second one costs more per call than the one you use.";
      const kept = finished === 0 ? "" : ` This run has ${finished === 1 ? "1 of them" : `${String(finished)} of them`} already; what still fits is not asked again.`;
      return `${String(n)} AIs will debate the plan before the spec is written: ${describeDebaters(chosen.seats)}.${dearer} The debate costs more: usually ${String(CALLS_PER_DEBATER * n)} more AI calls, ${String(CALLS_PER_DEBATER)} for each AI, and one more for each answer that cannot be used as it came.${kept}`;
    }
    case "off":
      return "The AIs will not debate the plan: you turned that off for this run.";
    case "light":
      return mode === "on" ? "The AIs will not debate the plan: this is a light run, and only the full process has a debate." : "The AIs will not debate the plan: this is a light run.";
    case "not_large":
    case "no_grade":
      return "The AIs will not debate the plan: that costs more and is only done for large tasks.";
    case "no_seats":
      return `One AI writes the spec, without a debate: ${chosen.refusal ?? "there is no AI to debate"}.`;
  }
}

/**
 * Whether the discussion is held in this run. `record` null: an older run, which has no grade and is full. `finished`: how many calls of its debate the run
 * already has on file, for a run that is carried on. Pure.
 */
export function planDiscussion(config: OsaConfig, record: Pick<ProcessLevelRecord, "level" | "task_grade" | "discussion_choice"> | null, finished = 0): DiscussionPlan {
  const choice = record?.discussion_choice;
  const grade = record?.task_grade;
  const mode = discussionMode(config, choice);
  const chosen = debaterSeats(config);
  const { refusal } = chosen;
  const wanted = mode === "on" || (mode === "auto" && grade?.grade === "large");
  const answer: DiscussionPlan["answer"] =
    mode === "off" ? "off" : record?.level === "light" ? "light" : !wanted ? (grade === undefined ? "no_grade" : "not_large") : refusal !== null ? "no_seats" : "held";
  // Off by the config alone, and an older run without a grade: nothing is said, as before the grade existed.
  const silent = (answer === "off" && choice === undefined) || (grade === undefined && choice === undefined && mode === "auto");
  const line = silent ? null : `${grade === undefined ? "" : `**Task size:** ${describeGrade(grade)}. `}${sentence(answer, mode, chosen, finished)}`;
  return { mode, answer, grade: grade?.grade ?? null, line, change: answer === "held" ? "off" : refusal !== null ? null : answer === "off" || answer === "not_large" || answer === "no_grade" ? "on" : null, calls: answer === "held" ? CALLS_PER_DEBATER * chosen.seats.length : 0 };
}

/** The config a held discussion runs with: whoever decided it (auto, an explicit `true`, the person's word for this run), the ambition push comes with it, unless the config says `push: false`. Pure. */
export function heldDiscussionConfig(config: OsaConfig): OsaConfig {
  const cfg = specDiscussionOf(config);
  return { ...config, spec: { ...config.spec, discussion: { ...cfg, enabled: true, push: cfg.push ?? true } } };
}

/** The reason in one line of at most 300 characters. It can hold the words of an AI tool, such as those about a used-up limit. Pure. */
function shortReason(reason: string): string {
  const line = reason.replace(/\s+/g, " ").trim();
  return line.length > 300 ? `${line.slice(0, 300)}...` : `${line.replace(/[.]+$/, "")}.`;
}

/** The line of the approval summary: the grade, and what became of the debate. Null when nothing is said. Pure. */
export function discussionOutcomeLine(plan: DiscussionPlan, record: Pick<ProcessLevelRecord, "task_grade"> | null, outcome: "written" | "fallback" | null, reason = ""): string | null {
  if (outcome === null || plan.answer !== "held") return plan.line;
  const what = outcome === "written" ? "The AIs debated the plan before the spec was written." : `A debate about the plan was started but gave no spec, so one AI wrote it.${reason === "" ? "" : ` The reason: ${shortReason(reason)}`}`;
  return `${record?.task_grade === undefined ? "" : `**Task size:** ${describeGrade(record.task_grade)}. `}${what}`;
}
