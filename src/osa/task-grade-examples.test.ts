// The task grade's own check: requests written before the rule (src/osa/fixtures/task-grade-examples.json) with the grade expected of each, run through the
// counting part with stand-in replies of a model. It pins what the rule makes of right, wrong and missing grades. It does NOT show how well a real model grades.
// `node scripts/task-grade-table.ts` prints the table.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TASK_GRADES, type TaskGrade, type TaskGradeReply } from "../domain/intake.ts";
import { settleTaskGrade } from "./process-level.ts";

interface Example {
  readonly name: string;
  readonly kind: string;
  readonly expected: TaskGrade;
  readonly request: string;
  readonly counted: { readonly criteria: number; readonly inScope: number; readonly files: number; readonly scope: "narrow" | "broad" };
  readonly facts: Omit<TaskGradeReply, "grade">;
}
const EXAMPLES = JSON.parse(readFileSync(new URL("./fixtures/task-grade-examples.json", import.meta.url), "utf8")) as Example[];

const STAND_INS: Readonly<Record<string, (e: Example) => TaskGradeReply | null>> = {
  "right grade, true facts": (e) => ({ ...e.facts, grade: e.expected }),
  "always large, true facts": (e) => ({ ...e.facts, grade: "large" }),
  "always large, invented facts": () => ({ grade: "large", separateParts: 6, unknowns: 5, outsideServices: 2, code: "new" }),
  "always small, true facts": (e) => ({ ...e.facts, grade: "small" }),
  "right grade, no facts": (e) => ({ grade: e.expected, separateParts: null, unknowns: null, outsideServices: null, code: null }),
  "no grade": () => null,
};

interface Row { readonly standIn: string; readonly total: number; readonly right: number; readonly debates: number; readonly table: Record<string, number>; readonly wrong: string[] }

export function gradeExamples(): Row[] {
  return Object.entries(STAND_INS).map(([standIn, reply]) => {
    const given = EXAMPLES.map((e) => ({ e, grade: settleTaskGrade(reply(e), e.counted).grade }));
    const table: Record<string, number> = {};
    for (const expected of TASK_GRADES) for (const got of TASK_GRADES) table[`${expected} -> ${got}`] = given.filter((g) => g.e.expected === expected && g.grade === got).length;
    const wrong = given.filter((g) => g.grade !== g.e.expected).map((g) => `${g.e.name} (${g.e.expected} -> ${g.grade})`);
    return { standIn, total: given.length, right: given.length - wrong.length, debates: given.filter((g) => g.grade === "large").length, table, wrong };
  });
}
