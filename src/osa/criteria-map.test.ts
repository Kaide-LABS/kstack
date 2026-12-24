import assert from "node:assert/strict";
import { test } from "node:test";
import { checkCoverage, contextListedIds, criterionIds, parseMappingSection } from "./criteria-map.ts";

const CONTEXT_TABLE = `# Context

## Acceptance-criteria mapping

| Criterion | Phase |
|---|---|
| AC1 | 1 |
| AC2-AC3 | Phase 2 |
| 4–5 | 2, 3 |
`;

test("criterionIds numbers AC1..AC<count> from the locked list", () => {
  assert.deepEqual(criterionIds(3), ["AC1", "AC2", "AC3"]);
  assert.deepEqual(criterionIds(0), []);
});

test("parser reads table rows: ids and context phases, header and separator rows ignored", () => {
  const parsed = parseMappingSection(CONTEXT_TABLE, "context");
  assert.equal(parsed.found, true);
  assert.deepEqual(parsed.malformed, []);
  assert.deepEqual(parsed.rows, [
    { ids: [1], phases: [1] },
    { ids: [2, 3], phases: [2] },
    { ids: [4, 5], phases: [2, 3] },
  ]);
});

test("parser reads bullets and the accepted reference forms", () => {
  const spec = `## Acceptance-criteria mapping

- AC3: Part A test 2
- 36, 37, 38 | Part B
- AC1, AC2 and AC4 (suite part): notes
- AC7-AC9: tests
- 10–12: range with an en dash
`;
  const parsed = parseMappingSection(spec, "phase");
  assert.equal(parsed.found, true);
  assert.deepEqual(parsed.malformed, []);
  assert.deepEqual(
    parsed.rows.map((r) => r.ids),
    [[3], [36, 37, 38], [1, 2, 4], [7, 8, 9], [10, 11, 12]],
  );
});

test("a header row and a separator row yield nothing; a deeper heading stays inside the section", () => {
  const spec = `## Acceptance-criteria mapping

| AC | Check |
|---|---|
| AC5 | test |

### Notes
- AC6: kept, the heading is deeper

## Next section
- AC9: outside the section
`;
  const parsed = parseMappingSection(spec, "phase");
  assert.deepEqual(parsed.rows.map((r) => r.ids), [[5], [6]]);
});

test("no mapping section gives found false; a fenced block is not a section", () => {
  assert.equal(parseMappingSection("# Spec\n\nno mapping here", "phase").found, false);
  const fenced = "```\n## Acceptance-criteria mapping\n- AC1: x\n```\n";
  assert.equal(parseMappingSection(fenced, "phase").found, false);
});

test("CRLF line endings are read", () => {
  const spec = "## Acceptance criteria mapping\r\n\r\n- AC2: test\r\n";
  assert.deepEqual(parseMappingSection(spec, "phase").rows, [{ ids: [2], phases: [] }]);
});

test("coverage passes when everything is mapped by the spec or a later context phase", () => {
  const context = `## Acceptance-criteria mapping\n| Criterion | Phase |\n|---|---|\n| AC2 | 2 |\n`;
  const spec1 = `## Acceptance-criteria mapping\n- AC1: x\n- AC3: y\n`;
  const result = checkCoverage({
    criteriaCount: 3,
    totalPhases: 2,
    context,
    phaseSpecs: [{ phase: 1, text: spec1 }],
    upTo: 1,
  });
  assert.deepEqual(result, { ok: true });
});

test("one missing id is reported exactly", () => {
  const context = `## Acceptance-criteria mapping\n| AC | Phase |\n|---|---|\n| AC1 | 1 |\n| AC2 | 1 |\n`;
  const spec = `## Acceptance-criteria mapping\n- AC1: x\n- AC2: y\n`;
  const result = checkCoverage({ criteriaCount: 3, totalPhases: 1, context, phaseSpecs: [{ phase: 1, text: spec }], upTo: 1 });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.unmapped, ["AC3"]);
  assert.deepEqual(result.unknown, []);
});

test("AC0 and an id above the count are unknown; a context phase past the total is a bad phase", () => {
  const context = `## Acceptance-criteria mapping\n| AC | Phase |\n|---|---|\n| AC1 | 9 |\n| AC39 | 1 |\n`;
  const spec = `## Acceptance-criteria mapping\n- AC0: x\n- AC1: y\n- AC2: z\n`;
  const result = checkCoverage({ criteriaCount: 38, totalPhases: 7, context, phaseSpecs: [{ phase: 1, text: spec }], upTo: 1 });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.unknown.sort(), ["AC0", "AC39"]);
  assert.deepEqual(result.badPhases, [9]);
});

test("an id planned for phase 2 is covered at upTo 1 and unmapped at upTo 2 when the phase 2 spec drops it", () => {
  const context = `## Acceptance-criteria mapping\n| AC | Phase |\n|---|---|\n| AC2 | 2 |\n| AC1 | 1 |\n`;
  const spec1 = `## Acceptance-criteria mapping\n- AC1: x\n`;
  const spec2 = `## Acceptance-criteria mapping\n- AC1: x\n`;
  const at1 = checkCoverage({ criteriaCount: 2, totalPhases: 2, context, phaseSpecs: [{ phase: 1, text: spec1 }], upTo: 1 });
  assert.deepEqual(at1, { ok: true });
  const at2 = checkCoverage({
    criteriaCount: 2,
    totalPhases: 2,
    context,
    phaseSpecs: [
      { phase: 1, text: spec1 },
      { phase: 2, text: spec2 },
    ],
    upTo: 2,
  });
  assert.equal(at2.ok, false);
  if (at2.ok) return;
  assert.deepEqual(at2.unmapped, ["AC2"]);
});

test("an id moved to a later phase in context stays covered", () => {
  const context = `## Acceptance-criteria mapping\n| AC | Phase |\n|---|---|\n| AC1 | 1 |\n| AC2 | 3 |\n`;
  const spec1 = `## Acceptance-criteria mapping\n- AC1: x\n`;
  const result = checkCoverage({ criteriaCount: 2, totalPhases: 3, context, phaseSpecs: [{ phase: 1, text: spec1 }], upTo: 1 });
  assert.deepEqual(result, { ok: true });
});

test("a missing section is reported, and a malformed line never makes a failing input pass", () => {
  const noContext = checkCoverage({ criteriaCount: 1, totalPhases: 1, context: "# no mapping", phaseSpecs: [{ phase: 1, text: "## Acceptance-criteria mapping\n- AC1: x\n" }], upTo: 1 });
  assert.equal(noContext.ok, false);
  if (noContext.ok) return;
  assert.deepEqual(noContext.missingSection, ["context"]);

  const garbled = `## Acceptance-criteria mapping\n| AC | Phase |\n|---|---|\n| AC1 | first |\n`;
  const result = checkCoverage({ criteriaCount: 1, totalPhases: 1, context: garbled, phaseSpecs: [{ phase: 1, text: "# nothing" }], upTo: 1 });
  assert.equal(result.ok, false);
});

// Rows trimmed from the real writer replies of the trial run r4-csv (sdtrial2/out/r4-csv-on/spec-discussion/step-4-write.*.json).
const R4_COLON_ROWS = `## Acceptance-criteria mapping
| Criterion | Phase |
|---|---|
| AC1: The invoice list view shows a button labelled "Export CSV" | Phase 1 |
| AC2: Clicking the button downloads a file with a .csv extension | Phase 1 |
| AC6: Comma, double quote or line break is quoted and escaped, reads back as one cell | Phase 1 |
| AC11: No existing tests fail after the change | Phase 1 |
`;
const R4_PART_ROWS = `## Acceptance-criteria mapping
| Criterion | Phase |
|---|---|
| AC1 Button labelled "Export CSV" | 1 (Part B) |
| AC2 Click downloads a .csv file | 1 (Part A helper, Part B wiring) |
| AC10 Automated tests for generation and button pass | 1 (Parts A and B) |
| AC11 No existing tests fail | 1 (Part B, shown by OSA's full-suite run) |
`;

test("real r4-csv rows: an id followed by a colon and a description is that id", () => {
  const parsed = parseMappingSection(R4_COLON_ROWS, "context");
  assert.deepEqual(parsed.rows, [
    { ids: [1], phases: [1] },
    { ids: [2], phases: [1] },
    { ids: [6], phases: [1] },
    { ids: [11], phases: [1] },
  ]);
  assert.deepEqual(parsed.malformed, []);
});

test("real r4-csv rows: an id followed by a space and a description, and a phase with a note", () => {
  const parsed = parseMappingSection(R4_PART_ROWS, "context");
  assert.deepEqual(parsed.rows, [
    { ids: [1], phases: [1] },
    { ids: [2], phases: [1] },
    { ids: [10], phases: [1] },
    { ids: [11], phases: [1] },
  ]);
  assert.deepEqual(parsed.malformed, []);
});

test("only the leading id of a description is taken: numbers inside the description are not ids", () => {
  const spec = `## Acceptance-criteria mapping
| Criterion | Phase |
|---|---|
| AC3: handles section 2 and AC9 rows | 1 |
| AC4 covers 7, AC8 and 12 | 1 |
| AC5 - checks AC6-AC7 | 1 |
- AC20 handles AC21 and 22
`;
  const parsed = parseMappingSection(spec, "context");
  assert.deepEqual(parsed.rows.map((r) => r.ids), [[3], [4], [5], [20]]);
});

test("a range inside the description does not hide the leading id", () => {
  const spec = `## Acceptance-criteria mapping
| Criterion | Phase |
|---|---|
| AC4: Valid port range, 1-65535 | 1 |
| AC2: rejects a reversed range, 5-2 | 1 |
`;
  const parsed = parseMappingSection(spec, "context");
  assert.deepEqual(parsed.rows.map((r) => r.ids), [[4], [2]]);
  assert.equal(contextListedIds(spec).has(4), true);
});

test("the forms that read before still read the same", () => {
  const spec = `## Acceptance-criteria mapping
| Criterion | Phase |
|---|---|
| AC1 | 1 |
| ac2 | Phase 1 |
| AC3-AC5 | 1 |
| AC6, AC7 | 2 |
| AC8 and AC9 | 2 |
| 10 | 1 |
| AC11 (see note, with comma) | 1 |
| AC12 [note] | 1 |
`;
  const parsed = parseMappingSection(spec, "context");
  assert.deepEqual(parsed.malformed, []);
  assert.deepEqual(parsed.rows.map((r) => r.ids), [[1], [2], [3, 4, 5], [6, 7], [8, 9], [10], [11], [12]]);
});

test("a range the wrong way round or without a leading AC<n> is still malformed, not rescued", () => {
  const spec = `## Acceptance-criteria mapping
| Criterion | Phase |
|---|---|
| AC5-AC2 | 1 |
| AC5 - AC2 | 1 |
| ACx: nothing | 1 |
| Criterion one | 1 |
`;
  const parsed = parseMappingSection(spec, "context");
  assert.deepEqual(parsed.rows, []);
  assert.equal(parsed.malformed.length >= 2, true);
});

test("a phase cell reads its number and ignores a note: '1 (Part B)' is phase 1", () => {
  const spec = `## Acceptance-criteria mapping
| Criterion | Phase |
|---|---|
| AC1 | 1 (Part B) |
| AC2 | Phase 1 (Parts A and B) |
| AC3 | 1 [Part A, Part B] |
| AC4 | 2 (later), 3 |
| AC5 | Phase one |
| AC6 | (Part B) |
`;
  const parsed = parseMappingSection(spec, "context");
  assert.deepEqual(parsed.rows.map((r) => r.phases), [[1], [1], [1], [2, 3], [], []]);
  assert.deepEqual(parsed.malformed, ["one", "(Part B)"]);
});

test("a criterion missing from the mapping is still refused with the real r4 rows around it", () => {
  const withoutAc2 = R4_PART_ROWS.replace(/^\| AC2 .*\n/m, "");
  const context = `${withoutAc2}\n`;
  const result = checkCoverage({ criteriaCount: 2, totalPhases: 1, context, phaseSpecs: [{ phase: 1, text: "## Acceptance-criteria mapping\n- AC1: x\n" }], upTo: 1 });
  assert.equal(result.ok, false);
  if (!result.ok) assert.deepEqual(result.unmapped, ["AC2"]);
  assert.equal(contextListedIds(context).has(2), false);
  assert.equal(contextListedIds(R4_PART_ROWS).has(2), true);
});

test("coverage: ids out of range and phases outside the plan still fail with the tolerant rows", () => {
  const spec = "## Acceptance-criteria mapping\n- AC1: x\n";
  const outOfRange = checkCoverage({ criteriaCount: 1, totalPhases: 1, context: R4_PART_ROWS, phaseSpecs: [{ phase: 1, text: spec }], upTo: 1 });
  assert.equal(outOfRange.ok, false);
  if (!outOfRange.ok) assert.deepEqual(outOfRange.unknown, ["AC2", "AC10", "AC11"]);
  const badPhase = checkCoverage({ criteriaCount: 11, totalPhases: 1, context: R4_PART_ROWS.replace("| 1 (Part B) |", "| 4 (Part B) |"), phaseSpecs: [{ phase: 1, text: spec }], upTo: 1 });
  assert.equal(badPhase.ok, false);
  if (!badPhase.ok) assert.deepEqual(badPhase.badPhases, [4]);
});
