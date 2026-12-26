// Whether the spec discussion (docs/osa/spec-discussion-v2.md) is held in a run, and the one plain line that tells the person before it is paid for.
// The person's word for this run wins over `spec.discussion.enabled`; `auto` holds it when the task is large and the run is full. Pure, no model call.

import type { TaskGrade } from "../domain/intake.ts";
import { specDiscussionOf } from "../domain/osa-config.ts";
import type { OsaConfig } from "../domain/osa-config.ts";
import { GRADE_REASONS } from "./process-level.ts";
import type { DiscussionChoice, ProcessLevelRecord, TaskGradeRecord } from "./process-level.ts";
import { debaterSeatsFor } from "./debater-seats.ts";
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

function sentence(config: OsaConfig, answer: DiscussionPlan["answer"], mode: DiscussionChoice, refusal: string | null): string {
  switch (answer) {
    case "held": {
      const n = specDiscussionOf(config).debaters;
      return `${String(n)} AIs will debate the plan before the spec is written; this costs more (about ${String(3 * n)} more AI calls).`;
    }
    case "off":
      return "The AIs will not debate the plan: you turned that off for this run.";
    case "light":
      return mode === "on" ? "The AIs will not debate the plan: this is a light run, and only the full process has a debate." : "The AIs will not debate the plan: this is a light run.";
    case "not_large":
    case "no_grade":
      return "The AIs will not debate the plan: that costs more and is only done for large tasks.";
    case "no_seats":
      return `A debate about the plan was due, but ${refusal ?? "it has no seats"}, so one AI writes the spec.`;
  }
}

/** Whether the discussion is held in this run. `record` null: an older run, which has no grade and is full. Pure. */
export function planDiscussion(config: OsaConfig, record: Pick<ProcessLevelRecord, "level" | "task_grade" | "discussion_choice"> | null): DiscussionPlan {
  const choice = record?.discussion_choice;
  const grade = record?.task_grade;
  const mode = discussionMode(config, choice);
  const { refusal } = debaterSeats(config);
  const wanted = mode === "on" || (mode === "auto" && grade?.grade === "large");
  const answer: DiscussionPlan["answer"] =
    mode === "off" ? "off" : record?.level === "light" ? "light" : !wanted ? (grade === undefined ? "no_grade" : "not_large") : refusal !== null ? "no_seats" : "held";
  // Off by the config alone, and an older run without a grade: nothing is said, as before the grade existed.
  const silent = (answer === "off" && choice === undefined) || (grade === undefined && choice === undefined && mode === "auto");
  const line = silent ? null : `${grade === undefined ? "" : `**Task size:** ${describeGrade(grade)}. `}${sentence(config, answer, mode, refusal)}`;
  return { mode, answer, grade: grade?.grade ?? null, line, change: answer === "held" ? "off" : answer === "off" || answer === "not_large" || answer === "no_grade" ? "on" : null };
}

/**
 * The config a held discussion runs with. An explicit `enabled: true` is passed on as it is, so its push stays what the config says. Held any other way (auto,
 * or the person's word for this run) the ambition push comes with it, unless the config says `push: false`. Pure.
 */
export function heldDiscussionConfig(config: OsaConfig): OsaConfig {
  const cfg = specDiscussionOf(config);
  return cfg.enabled === true ? config : { ...config, spec: { ...config.spec, discussion: { ...cfg, enabled: true, push: cfg.push ?? true } } };
}

/** The line of the approval summary: the grade, and what became of the debate. Null when nothing is said. Pure. */
export function discussionOutcomeLine(plan: DiscussionPlan, record: Pick<ProcessLevelRecord, "task_grade"> | null, outcome: "written" | "fallback" | null): string | null {
  if (outcome === null || plan.answer !== "held") return plan.line;
  const what = outcome === "written" ? "The AIs debated the plan before the spec was written." : "A debate about the plan was started but gave no spec, so one AI wrote it (see the warnings).";
  return `${record?.task_grade === undefined ? "" : `**Task size:** ${describeGrade(record.task_grade)}. `}${what}`;
}
