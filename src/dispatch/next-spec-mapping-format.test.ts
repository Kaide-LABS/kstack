// The prompt that asks a reviewer for the next phase's spec describes the acceptance-criteria mapping table. The example in it must be accepted by the same
// check that reads the spec (parseMappingSection / checkCoverage), and must be the same table the main spec prompt shows.

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCoverage, MAPPING_FORMAT_LINES, parseMappingSection, PHASE_MAPPING_FORMAT_LINES } from "../osa/criteria-map.ts";
import { buildArtifactProductionInstructions, buildHandoverSpecPrompt, nextSpecContentLines } from "./prompt.ts";
import { DEFAULT_PHASE_SHAPE } from "./phase-shape.ts";

const tableRows = (lines: readonly string[]): string[] => lines.filter((l) => /^\s*\|/.test(l)).map((l) => l.trim());

test("the next-phase spec prompt carries the shared mapping format, with its table example", () => {
  const lines = nextSpecContentLines(DEFAULT_PHASE_SHAPE);
  for (const l of PHASE_MAPPING_FORMAT_LINES) assert.ok(lines.includes(l), l);
  const prompt = buildArtifactProductionInstructions("runs/x/spec/PHASE_2_SPEC.md", false);
  assert.ok(prompt.includes("| Criterion | Phase |"));
  assert.ok(!buildArtifactProductionInstructions("runs/x/spec/PHASE_2_SPEC.md", true).includes("| Criterion | Phase |"), "no table on the final phase");
  assert.doesNotMatch(prompt, /lists each AC<n> ID .* with the phase that covers it/, "the old, vague wording is gone");
});

test("the table example in the next-phase prompt is accepted by the checker, and covers the criteria it lists", () => {
  const example = tableRows(nextSpecContentLines(DEFAULT_PHASE_SHAPE));
  assert.deepEqual(example, ["| Criterion | Phase |", "|---|---|", "| AC3 | 2 |", "| AC4 | 2 |"]);
  const spec = ["# Phase 2", "", "## Acceptance-criteria mapping", ...example, ""].join("\n");
  const parsed = parseMappingSection(spec, "phase");
  assert.equal(parsed.found, true);
  assert.deepEqual(parsed.malformed, []);
  assert.deepEqual(parsed.rows.flatMap((r) => r.ids), [3, 4]);
  // as the section of a phase 2 spec, together with a phase 1 spec and context.md written in the main prompt's format, nothing is unmapped
  const context = ["## Acceptance-criteria mapping", ...tableRows(MAPPING_FORMAT_LINES), ""].join("\n");
  const phase1 = ["## Acceptance-criteria mapping", "| AC1 | 1 |", "| AC2 | 1 |", ""].join("\n");
  const result = checkCoverage({ criteriaCount: 4, totalPhases: 2, context, phaseSpecs: [{ phase: 1, text: phase1 }, { phase: 2, text: spec }], upTo: 2 });
  assert.equal(result.ok, true, JSON.stringify(result));
});

test("the main spec prompt's table example is accepted as a context.md mapping section", () => {
  const context = ["## Acceptance-criteria mapping", ...tableRows(MAPPING_FORMAT_LINES), ""].join("\n");
  const parsed = parseMappingSection(context, "context");
  assert.deepEqual(parsed.malformed, []);
  assert.deepEqual(parsed.rows.map((r) => [r.ids, r.phases]), [[[1], [1]], [[2], [1]], [[3], [2]]]);
});

test("both prompts show the same table shape (header and separator), so they cannot drift apart", () => {
  assert.deepEqual(tableRows(MAPPING_FORMAT_LINES).slice(0, 2), tableRows(PHASE_MAPPING_FORMAT_LINES).slice(0, 2));
});

test("the hand-over spec prompt (the swarm path) carries the same shared format", () => {
  const p = buildHandoverSpecPrompt({
    specRepoRelPath: "runs/x/spec/PHASE_1_SPEC.md",
    babyPrdRepoRelPath: "runs/x/baby-prd.md",
    contextRepoRelPath: "runs/x/spec/context.md",
    expectedArtifactPath: "runs/x/spec/PHASE_2_SPEC.md",
    nextPhaseShape: DEFAULT_PHASE_SHAPE,
    seamCheck: { parts: [], verified: [], suiteDeferred: true },
    written: "",
    retryNote: null,
  });
  for (const l of PHASE_MAPPING_FORMAT_LINES) assert.ok(p.includes(l), l);
});
