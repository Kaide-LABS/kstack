// The end summary after the first real build (docs/osa/FIRST_BUILD_NOTES.md): short, in the order a person needs it, and nothing lost.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { buildResponseEntry, credentialWarningFor } from "../dispatch/chat-log.ts";
import { samplePrd, tempGitRepo } from "./fixtures.test.ts";
import { MAX_PLAIN_CHOICES } from "./plain-choices.ts";
import { saidOnce } from "./plain-warnings.ts";
import { deterministicSummary, reviewLine, type PhaseFacts } from "./step14.ts";
import { renderRunSummary, writeRunSummary, type RunSummaryInput } from "./summary.ts";

const some = (n: number, what: string): string[] => Array.from({ length: n }, (_, k) => `${what} number ${String(k + 1)}, told in a sentence of about fifteen words so that it is as long as a real one.`);
const note = (n: number): string => `## What was built\n- Part ${String(n)} of the page works.\n\n## What was decided\n${some(6, `Decision of stage ${String(n)}`).map((d) => `- ${d}`).join("\n")}\n\n## What is uncertain\n- Nobody opened part ${String(n)} on a phone.`;

/** As large as the first real build: 27 risky choices, 20 decisions of the spec, two stages. */
const input: RunSummaryInput = {
  prd: samplePrd(), outcome: "finished", stoppedBecause: null, research: null,
  stages: [1, 2].map((phase) => ({ phase, ok: true, summary: note(phase), file: `runs/x/step14/phase-${String(phase)}-summary.md` })),
  lockedRiskyAssumptions: some(15, "Risky plan choice"),
  lockedSpecRiskyAssumptions: some(12, "Risky spec choice"),
  specDecisions: some(8, "Noticeable choice"),
  rawDecisions: some(20, "Raw decision"),
  tests: { state: "passed", reason: null },
  howToTry: { command: "python3 page.py", yourFile: null },
  warnings: ["One research claim was not confirmed."],
  testLines: [{ phase: 1, line: "Tests: passed." }],
  tokens: { total: 1000, sessions: 1, thisSession: 1000, cap: null },
  technicalDetail: ["tokens (estimated): 1000 total over 1 session(s)"],
};

test("the summary of a small build is short and begins with what a person needs, in that order", () => {
  const text = renderRunSummary(input, "runs/x/choices.md");
  const words = text.split(/\s+/).length;
  assert.ok(words < 500, `${String(words)} words`);
  const order = ["counts words", "python3 page.py", "Its tests passed", "## What to look at", "## What is uncertain", "## Choices made for you", "## Stage by stage", "## Tests", "## Cost", "## For engineers"].map((t) => text.indexOf(t));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), text);
  assert.ok(order.every((at) => at >= 0), text);
  assert.match(text, /## What is uncertain\n- Stage 1: Nobody opened part 1 on a phone\.\n- Stage 2: /);
});

test("at most five choices stay, 'you confirmed this risky one' is not repeated, and one sentence names the file with the rest", () => {
  const text = renderRunSummary(input, "runs/x/choices.md");
  const section = text.split("## Choices made for you\n")[1]?.split("\n## ")[0] ?? "";
  assert.equal(section.split("\n").filter((l) => l.startsWith("- ")).length, MAX_PLAIN_CHOICES);
  assert.equal(MAX_PLAIN_CHOICES, 5);
  assert.doesNotMatch(text, /you confirmed this risky one/);
  assert.equal(text.split("runs/x/choices.md").length, 2, "named once");
  assert.match(section, /\nAll the choices, also the 27 risky one\(s\) you confirmed, are in `runs\/x\/choices\.md`\.\n/);
});

test("nothing is lost: every choice is in the choices file, and what a stage decided is in the note that is named", async () => {
  const repoDir = await tempGitRepo();
  const summary = await readFile(`${repoDir}/${await writeRunSummary(repoDir, "x", input)}`, "utf8");
  const choices = await readFile(`${repoDir}/runs/x/choices.md`, "utf8");
  for (const c of [...input.lockedRiskyAssumptions, ...(input.lockedSpecRiskyAssumptions ?? []), ...input.specDecisions, ...(input.rawDecisions ?? [])]) assert.ok(choices.includes(c), c);
  for (const s of input.stages) assert.ok(summary.includes(`\`${s.file ?? ""}\``));
  // A note that is kept nowhere else stays whole.
  assert.match(renderRunSummary({ ...input, stages: [{ phase: 1, ok: false, summary: note(1) }] }), /Decision of stage 1 number 6/);
});

test("what is uncertain: a warning that begins with 'Nothing' or 'None' stays, 'nothing uncertain' and the lines below a kept note do not", () => {
  const uncertain = (...lines: string[]): string[] => {
    const summary = `## What was built\n- The page.\n\n## What was decided\n- Little.\n\n## What is uncertain\n${lines.join("\n")}`;
    const text = renderRunSummary({ ...input, stages: [{ phase: 1, ok: true, summary, file: "runs/x/step14/phase-1-summary.md" }] });
    return (text.split("## What is uncertain\n")[1]?.split("\n\n")[0] ?? "").split("\n").filter((l) => l !== "");
  };
  for (const line of ["Nothing was tested on a phone.", "None of the tests ran.", "Nothing is saved when the page is closed."]) assert.deepEqual(uncertain(`- ${line}`), [`- Stage 1: ${line}`]);
  for (const line of ["Nothing was flagged as uncertain.", "None.", "Nothing uncertain", "Nothing to report."]) assert.deepEqual(uncertain(`- ${line}`), [], line);
  // As a carried-on run reads the note of an earlier stage from its file.
  assert.deepEqual(uncertain("- Nothing was flagged as uncertain.", "", "Tests: passed.", "Review: a different AI reviewed this stage."), []);
});

test("what is uncertain holds no line of the log and no commit number: said in plain words, or under 'For engineers'", () => {
  // The two lines of a real build of 26 December, as the note of its first stage kept them.
  const log = "phase 1: chat log: credential-shaped content detected in phase 1 turn 0 (reviewer/claude-code, response entry). The matching text was replaced with a [redacted:...] marker in the log file.";
  const own = "Turn 0 (reviewer/claude-code) is reviewing its own prior work: the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second model was set).";
  const lines = [log, `Note: ${own}`, "The page was not opened on a phone (3f9c2ab).", "One test failed at commit 3f9c2ab1 and passed later.", "It slows down at 1000000 rows.", "State D1_RUN_ERRORED was seen."];
  const summary = `## What was built\n- The page.\n\n## What is uncertain\n${lines.map((l) => `- ${l}`).join("\n")}`;
  const text = renderRunSummary({ ...input, stages: [{ phase: 1, ok: true, summary, file: "runs/x/step14/phase-1-summary.md" }] });
  const uncertain = text.split("## What is uncertain\n")[1]?.split("\n\n")[0];
  assert.equal(uncertain, "- Stage 1: The page was not opened on a phone.\n- Stage 1: One test failed and passed later.\n- Stage 1: It slows down at 1000000 rows.");
  assert.match(text, /3 technical note\(s\) are under "For engineers"/);
  const engineers = text.split("## For engineers")[1] ?? "";
  for (const raw of ["credential-shaped content", "is reviewing its own prior work", "D1_RUN_ERRORED"]) assert.ok(engineers.includes(raw) && !(text.split("## For engineers")[0] ?? "").includes(raw), raw);
  // The same two as warnings of the run, with the words the loop around the phases puts before them.
  const said = saidOnce([log, log.replace("phase 1: ", ""), `phase 2: ${own}`]);
  assert.equal(said.length, 2, said.join("\n"));
  assert.match(said[0] ?? "", /^Stage 2 was checked by the same AI model that wrote it \(claude-code\), so no second model has looked at it\./);
  assert.match(said[1] ?? "", /^Something that looks like a password or key showed up in what was written by claude-code in phase 1 \(2 times\)\./);
});

test("a stage note KStack writes itself says it in plain words, once, and its review line does not call the same model a different AI", () => {
  const own = "Turn 0 (reviewer/claude-code) is reviewing its own prior work: the same provider and the same model.";
  const facts: PhaseFacts = { phase: 1, ok: true, exitCode: 0, turns: [], work: [], nextSteps: [], openQuestions: [], haltMessage: null, changedFiles: [], commitSubjects: [], problems: [], warnings: [own, own, "The tests were checked at 3f9c2ab1."] };
  const note = deterministicSummary(facts);
  assert.match(note, /- Note: Stage 1 was checked by the same AI model that wrote it \(claude-code\)[^\n]* \(2 times\)/);
  assert.match(note, /1 technical problem\(s\) were recorded/);
  assert.doesNotMatch(note, /prior work|3f9c2ab1/);
  const result = { ok: true, exitCode: 0, halt: null, problems: [], turns: [{ turnIndex: 0, archetype: "reviewer", provider: "claude-code", status: "completed", continuityVerdict: null, retried: false }] } as const;
  assert.equal(reviewLine({ ...result, warnings: [own] } as never), "Review: the same AI model that wrote it reviewed this stage.");
  assert.equal(reviewLine({ ...result, warnings: [] } as never), "Review: a different AI reviewed this stage.");
});

test("with no choices the text is what it was, and no file is named", () => {
  const text = renderRunSummary({ ...input, lockedRiskyAssumptions: [], lockedSpecRiskyAssumptions: [], specDecisions: [], rawDecisions: [] });
  assert.match(text, /## Choices made for you\n- None beyond what was in the plan you locked\.\n/);
  assert.doesNotMatch(text, /choices\.md/);
});

test("a real key that came up in three turns is one plain line: what, where, and that it is hidden in the log", () => {
  const warning = (turn: number): string => {
    const req = { runId: "r", phase: 1, turnIndex: turn, archetype: "executor", provider: "claude-code", tier: "t", modelOverride: null, specRef: null, chatLogId: "c" };
    const raw = { exitCode: 0, signal: null, stdout: `the key is ${"ghp" + "_"}${"aB3d".repeat(9)}`, stderr: "", durationMs: 1, timedOut: false };
    return credentialWarningFor(buildResponseEntry({ req, raw, outcome: { ok: true, record: null, failure: null } } as never), true) ?? "";
  };
  const said = saidOnce([warning(0), warning(1), warning(2)]);
  assert.deepEqual(said, ["Something that looks like a password or key (a GitHub token) showed up in what was written by claude-code in phase 1 (3 times). KStack hid it in its log. If you did not put a real password or key into the project, there is nothing to do."]);
  assert.equal(renderRunSummary({ ...input, warnings: said }).split("password or key").length, 3, "one line, in one place");
});
