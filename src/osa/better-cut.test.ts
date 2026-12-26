// The planner looks for one other sound cut into two before it gives up, and a reason for giving up names a file or a function (docs/osa/BETTER_CUT.md).
// All fakes: these tests show what the planner is told and what plain code does with its answer, never how a real model reacts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fixableDeclarationProblem, nameInReason, notIndependentStatement, planPartSplit } from "../dispatch/part-split.ts";
import { declarationRules, FILES_DECLARATION_RULES, manyPartsLines, nextPhasePartLines, phaseShape } from "../dispatch/phase-shape.ts";
import { buildPhaseRunConfig } from "../dispatch/driver-loop.ts";
import { buildArtifactProductionInstructions } from "../dispatch/prompt.ts";
import { nextPhaseShapeOf } from "../dispatch/run-loop.ts";
import { DriveConfig } from "../domain/driver.ts";
import { defaultOsaConfig } from "../domain/osa-config.ts";
import type { DocsReport } from "../research/docs.ts";
import { MemoryEventSink } from "./events.ts";
import { FAKE_SPEC_REPLY, scriptedTextCall, tempGitRepo } from "./fixtures.test.ts";
import { decideParallel } from "./parallel-decision.ts";
import { buildDecisionPrompt, buildSpecPrompt, runSpecStage, type SpecStageInput } from "./spec.ts";

const ON = phaseShape({ level: "full", parallelEnabled: true, balanced: true, secondCut: true });
const docs: DocsReport = { sources: [{ title: "Node docs", url: "https://nodejs.org/docs", itemSlug: "docs-node-js" }], covered: ["Node.js"], uncovered: [] };
const author = (shape = ON): string => buildSpecPrompt({ prdMarkdown: "P", acceptanceCriteria: ["a"], reportMarkdown: "R", flaggedClaims: [], docs, shape });
const flat = (text: string): string => text.replace(/\s+/g, " ");
const NEW_WORDS = /LOOK FOR ANOTHER CUT|HONEST CUTS ONLY|no sound cut into two exists/;

// ---- the instruction ----

test("every prompt that writes a phase spec asks for another cut before giving up, says what is no reason, and wants the file or function named", () => {
  const rewrite = buildDecisionPrompt({ prdMarkdown: "P", contextMarkdown: "C", specMarkdown: "S", alternativesText: "A", shape: ON });
  for (const [label, text] of [["author", author()], ["architecture rewrite", rewrite], ["next phase", nextPhasePartLines(ON).join("\n")]] as const) {
    const t = flat(text);
    assert.match(t, /LOOK FOR ANOTHER CUT before you choose \(b\)\. When your first cut does not meet \(a\), try one other cut into two: keep code that calls each other in ONE part/, label);
    assert.match(t, /A name, a data shape or an interface that the contract can describe is no reason for \(b\) by itself\. It is one when a part's own tests must RUN the other part's code/, label);
    assert.match(t, /small first piece that both parts need only as a description[^.]*may be written in full in the contract, with one part as its owner/, label);
    assert.match(t, /Reason: <one line that names the file or function that prevents a sound cut, its name in backticks, and why>/, label);
    assert.match(t, /names no file and no function counts as missing/, label);
    assert.doesNotMatch(t, /ONLY when one part truly needs the other's code/, `${label}: the old line that pulled the other way is gone`);
  }
});

test("a very unequal cut, or one made only to have two, is called worse than one builder, and the size rule no longer says the opposite", () => {
  const t = flat(author());
  assert.match(t, /\(b\) is a good answer, not a failure\. One builder is better than a cut into two very unequal parts \(one more than about three times the other\), a cut made only to have two, or a cut you are not sure of/);
  assert.match(t, /for this reason\. The one exception is a cut into two that is as unequal as HONEST CUTS ONLY describes: that one is not made\./);
});

test("with parallel off, or on a light run, no prompt has any of the new words", () => {
  for (const shape of [phaseShape({ level: "full", parallelEnabled: false, balanced: true, secondCut: true }), phaseShape({ level: "light", parallelEnabled: true, balanced: true, secondCut: true })]) {
    assert.deepEqual(shape, phaseShape({ level: shape.parts === 1 ? "light" : "full", parallelEnabled: false }));
    assert.deepEqual(declarationRules(shape), []);
    assert.doesNotMatch(author(shape), NEW_WORDS);
    assert.doesNotMatch(nextPhasePartLines(shape).join("\n"), NEW_WORDS);
  }
});

test("the rules for three or more parts are not touched by the new words", () => {
  assert.doesNotMatch(manyPartsLines({ maxParts: 4 }).join("\n"), NEW_WORDS);
  const four = declarationRules({ requireFiles: true, maxParts: 4, secondCut: true });
  assert.deepEqual(four.slice(-manyPartsLines({ maxParts: 4 }).length), manyPartsLines({ maxParts: 4 }));
});

test("a shape that does not ask for the second cut gets the old rules, the same constant", () => {
  assert.equal(declarationRules({ requireFiles: true }), FILES_DECLARATION_RULES);
  assert.doesNotMatch(FILES_DECLARATION_RULES.join("\n"), NEW_WORDS);
});

test("the request for a second cut travels from the drive config to every phase, and into the prompt of the reviewer that writes the next spec", () => {
  const drive = (extra: object): DriveConfig =>
    DriveConfig.parse({
      repo_dir: "/repo",
      driver_run_id: "3fa85f64-5717-4562-b3fc-2c963f66afa6",
      starting_spec_path: "PHASE_1_SPEC.md",
      baby_prd_path: "baby_prd.md",
      context_path: "context.md",
      target_total_phases: 2,
      executor_providers: ["claude-code", "codex-cli"],
      turn_timeout_ms: 60_000,
      ledger_run_id: "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e",
      ...extra,
    });
  assert.equal(buildPhaseRunConfig(drive({ next_phase_files_required: true, next_phase_second_cut: true }), 1, "PHASE_1_SPEC.md", false).next_phase_second_cut, true);
  assert.equal("next_phase_second_cut" in buildPhaseRunConfig(drive({}), 1, "PHASE_1_SPEC.md", false), false);
  const run = buildPhaseRunConfig(drive({ next_phase_files_required: true, next_phase_second_cut: true }), 1, "PHASE_1_SPEC.md", false);
  assert.match(buildArtifactProductionInstructions("PHASE_2_SPEC.md", false, nextPhaseShapeOf(run)), NEW_WORDS);
  assert.equal(nextPhaseShapeOf(buildPhaseRunConfig(drive({ next_phase_second_cut: true }), 1, "PHASE_1_SPEC.md", false)).secondCut, undefined, "never without the Files: rule");
});

// ---- the check of the reason ----

test("the planner is told that not cutting is a good answer, and never to invent a name", () => {
  const t = flat(author());
  assert.match(t, /When several files stand in the way, or the work is simply too small, name the most important one\. Never invent a name\./);
});

test("a product name is not taken for a file or a function", () => {
  for (const reason of ["It is all TypeScript", "OpenCode and GitHub are used by both", "built on .NET and PowerShell", "both are .ts work"]) assert.equal(nameInReason(reason), null, reason);
});

test("a reason counts only when it names a file or a function", () => {
  for (const [reason, name] of [
    ["both parts must change src/dispatch/prompt.ts.", "src/dispatch/prompt.ts"],
    ["everything goes through pipeline.ts, which imports both", "pipeline.ts"],
    ["Part B's tests call `save` from the store", "save"],
    ["Part B needs the file `bin/tool` to run", "bin/tool"],
    ["Part B calls load() at start-up", "load()"],
    ["Part B imports countWords from Part A", "countWords"],
    ["parse_row holds nearly all the work", "parse_row"],
    ["every target is in the Makefile", "Makefile"],
    ["both change src\\store\\index.ts", "src\\store\\index.ts"],
    ["the SessionStore class holds nearly all the work", "SessionStore"],
    ["both parts change .gitignore", ".gitignore"],
    ["the RunLoop holds it", "RunLoop"],
    ["both add a gem to the Gemfile", "Gemfile"],
    ["xValue is set by both", "xValue"],
  ] as const) assert.equal(nameInReason(reason), name, reason);
  for (const reason of [
    "Part B depends on Part A",
    "the part(s) belong to one feature",
    "the work is small, e.g. one screen, i.e. not worth it",
    "it all runs on Node.js 22.4 and macOS",
    "OpenCode 1.x and v2.0 differ",
    "see https://example.com/why.html",
    "tests/docs and/or code belong together",
    "`Part` B needs it",
    "<file or function>",
  ]) assert.equal(nameInReason(reason), null, reason);
});

const spec = (line: string): string => `# Phase 1\n\n${line}\n\n## Part A (first agent)\nCore.\n\n## Part B (second agent)\nThe rest.\n`;
const NAMED = spec("Parts are not independent.\nReason: both parts must change src/store.ts.");
const VAGUE = spec("Parts are not independent.\nReason: Part B depends on Part A.");
const BARE = spec("Parts are not independent.");

test("a named reason is respected; a vague or missing one is a problem the author is told about; the parts are sequential in all three", () => {
  assert.deepEqual(notIndependentStatement(NAMED), { reason: "both parts must change src/store.ts.", named: "src/store.ts" });
  assert.deepEqual(notIndependentStatement(VAGUE), { reason: "Part B depends on Part A.", named: null });
  assert.deepEqual(notIndependentStatement(BARE), { reason: null, named: null });
  assert.equal(notIndependentStatement("## Part A\nFiles: a.ts"), null);
  assert.equal(notIndependentStatement(`${BARE}\n${NAMED}`)?.named, "src/store.ts", "a second statement that names something counts");
  assert.equal(fixableDeclarationProblem(NAMED), null);
  assert.match(fixableDeclarationProblem(VAGUE) ?? "", /names no file and no function, so it counts as missing\. Look once more for one other sound cut/);
  assert.match(fixableDeclarationProblem(BARE) ?? "", /without a reason\. Look once more/);
  for (const s of [NAMED, VAGUE, BARE]) assert.equal(planPartSplit(s).parallel, false);
});

// ---- at most one repeat, inside the stage's one retry ----

const reply = (partA: string): string => FAKE_SPEC_REPLY.replace("## Part A (first agent)\n", `## Part A (first agent)\n${partA}\n`);
const VAGUE_REPLY = reply("Parts are not independent.\nReason: Part B depends on Part A.");
const NAMED_REPLY = reply("Parts are not independent.\nReason: both parts must change src/store.ts.");
const SPLIT_REPLY = FAKE_SPEC_REPLY.replace("## Part A (first agent)\n", "## Contract between parts\n`countWords(text)` is owned by Part A.\n\n## Part A (first agent)\nFiles: src/count.ts\n").replace(
  "## Part B (second agent)\n",
  "## Part B (second agent)\nFiles: src/cli.ts\n",
);

async function stage(replies: string[]): Promise<{ calls: number; last: string; spec: string; events: MemoryEventSink }> {
  const repoDir = await tempGitRepo();
  const events = new MemoryEventSink();
  const { call, requests } = scriptedTextCall(replies);
  const config = defaultOsaConfig();
  const input: SpecStageInput = { repoDir, runId: "11111111-1111-4111-8111-111111111111", prdMarkdown: "P", acceptanceCriteria: ["a", "b"], reportMarkdown: "R", docs, flaggedClaims: [], config, textCall: call, events, shape: ON };
  const r = await runSpecStage(input);
  return { calls: requests.length, last: requests.at(-1)?.req.prompt ?? "", spec: await readFile(`${repoDir}/${r.specPath}`, "utf8"), events };
}

test("a vague reason is sent back once, and a sound cut in the second reply is used", async () => {
  const r = await stage([VAGUE_REPLY, SPLIT_REPLY]);
  assert.equal(r.calls, 2);
  assert.match(r.last, /YOUR PREVIOUS REPLY WAS REJECTED[\s\S]*names no file and no function[\s\S]*Change the parts only if you found a sound cut/);
  assert.equal(planPartSplit(r.spec).parallel, true);
  assert.equal(r.events.names().filter((n) => n === "spec_declaration_reasked").length, 1);
});

test("a vague reason that stays vague is asked about once, never twice, and never stops the stage", async () => {
  const r = await stage([VAGUE_REPLY, VAGUE_REPLY]);
  assert.equal(r.calls, 2);
  assert.equal(planPartSplit(r.spec).parallel, false);
});

test("when the stage already used its one retry, a missing reason costs no further call", async () => {
  const r = await stage(["not a spec at all", VAGUE_REPLY]);
  assert.equal(r.calls, 2, "the retry was spent on the unusable first reply");
  assert.match(r.spec, /Part B depends on Part A/);
  assert.equal(r.events.names().includes("spec_declaration_reasked"), false);
});

test("a named reason costs no repeat", async () => {
  assert.equal((await stage([NAMED_REPLY])).calls, 1);
});

// ---- the sentence for the person ----

function decide(specMd: string, over: { setting?: boolean } = {}) {
  return decideParallel({
    phase: 1,
    setting: over.setting ?? true,
    maxParts: 2,
    gate: { allowed: true },
    light: false,
    startedSequentially: false,
    partProviders: ["claude-code", "codex-cli"],
    limits: {},
    specMd,
    submodules: false,
    worktreeRoot: { ok: true },
    suiteGate: true,
    tokenCap: false,
  });
}

test("a build that is not split gives the person one plain sentence with the named reason, or says that none was named", () => {
  const named = decide(NAMED);
  assert.equal(named.parallel, false);
  assert.equal(
    named.parallel ? "" : named.toPerson,
    'Phase 1 is built one part after the other, not two parts at the same time, because the plan found no sound way to cut the work in two: "both parts must change src/store.ts".',
  );
  for (const s of [VAGUE, BARE]) {
    const d = decide(s);
    assert.match(d.parallel ? "" : (d.toPerson ?? ""), /^Phase 1 is built one part after the other[^.]*does not name the file or function that prevents a cut\.$/);
  }
  for (const [reason, shown] of [
    ["/home/jane/secret-client/src/a.ts must change in both", "a.ts"],
    ["both change C:\\Users\\Jane Doe\\p\\a.ts", "a.ts"],
    ["src/a.ts serves /api/users \u001b[31mfor both", "src/a.ts serves /api/users for both"],
  ] as const) {
    const d = decide(spec(`Parts are not independent.\nReason: ${reason}`));
    assert.ok((d.parallel ? "" : (d.toPerson ?? "")).endsWith(`: "${shown}".`), reason);
    assert.equal(d.parallel ? "" : /jane|\u001b/i.test(d.reason), false);
  }
  // Every kind of private path: only the file's or function's own name is left, or nothing of the reason at all.
  for (const [reason, shown] of [
    ["\u001b[31m/home/jane/secret-client/a.ts\u001b[0m must change in both", "a.ts"],
    ["both change /ho\u200bme/jane/secret-client/a.ts", "a.ts"],
    ["both change /data/secret-client/a.ts", "a.ts"],
    ["both change `/Users/jane/Secret Client/a.ts`", "a.ts"],
    ["both change ~jane/secret-client/a.ts", "a.ts"],
    ["both change \\\\jane-pc\\secret-client\\a.ts", "a.ts"],
    ["`a.ts` is shared at //jane-pc/secret-client", "a.ts"],
    ["both change file:///C:/jane/a.ts", "a.ts"],
    ["both change $HOME/secret-client/a.ts", "a.ts"],
    ["both change %USERPROFILE%\\secret-client\\a.ts", "a.ts"],
    ["both change ../../secret-client/a.ts", "a.ts"],
    ["both change \\Users\\jane\\a.ts", "a.ts"],
    ["save() in /home/jane/secret-client", "save()"],
    ["SessionStore under /home/jane/secret-client", "SessionStore"],
    ["both write to /Users/john.smith", null],
  ] as const) {
    const d = decide(spec(`Parts are not independent.\nReason: ${reason}`));
    const person = d.parallel ? "" : (d.toPerson ?? "");
    assert.ok(person.endsWith(shown === null ? "names a place outside the project, so it is not shown." : `: "${shown}".`), `${reason} -> ${person}`);
    assert.doesNotMatch(d.parallel ? "" : `${d.reason} ${person}`, /jane|john|secret.client|\u001b/i, reason);
  }
  // Paths inside the project and web routes are quoted whole.
  for (const reason of ["src/a.ts and/or ./lib/b.ts hold it", "src/a.ts answers /api/users/list", "see https://example.com/x/y about src/a.ts"]) {
    const d = decide(spec(`Parts are not independent.\nReason: ${reason}`));
    assert.ok((d.parallel ? "" : (d.toPerson ?? "")).includes("src/a.ts"), reason);
    assert.ok((d.parallel ? "" : (d.toPerson ?? "")).includes(reason.replace(/https:\S+/, "[url]")), reason);
  }
  const off = decide(NAMED, { setting: false });
  assert.equal(off.parallel ? "" : off.toPerson, undefined, "with parallel parts off nothing is said about cuts");
  const long = decide(spec(`Parts are not independent.\nReason: src/store.ts ${"x".repeat(5000)}`));
  assert.ok((long.parallel ? "" : (long.toPerson ?? "")).length < 520, "a plan's text cannot flood the message");
});
