// Runs the counting part of the task grade (settleTaskGrade) over the made-up requests in src/osa/fixtures/task-grade-examples.json with stand-in replies
// of a model, right and wrong ones, and prints the table of docs/osa/TASK_GRADE.md. No model is called: it does NOT show how well a real model grades.

import { gradeExamples } from "../src/osa/task-grade-examples.test.ts";

for (const r of gradeExamples()) {
  console.log(`${r.standIn}: ${String(r.right)} of ${String(r.total)} as expected; debates: ${String(r.debates)}`);
  for (const [cell, n] of Object.entries(r.table)) console.log(`   ${cell}: ${String(n)}`);
  if (r.wrong.length > 0) console.log(`   wrong: ${r.wrong.join(", ")}`);
}
