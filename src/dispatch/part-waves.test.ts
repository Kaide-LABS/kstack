// The `Needs:` line of a part, the waves it gives, and every plan that is refused (SWARM_SCALE_DESIGN.md, section 2.5). Pure functions: no model, no git.

import { test } from "node:test";
import assert from "node:assert/strict";
import { planPartSplit } from "./part-split.ts";
import { findCycle, planPartWaves } from "./part-waves.ts";

interface P {
  readonly files?: string;
  /** Written as it stands after `Needs:`; an array gives one line each. Absent = no line. */
  readonly needs?: string | readonly string[];
}

/** A spec with one section per entry, lettered from A. */
function spec(...parts: readonly P[]): string {
  const sections = parts.flatMap((p, i) => {
    const letter = String.fromCharCode(65 + i);
    const needs = p.needs === undefined ? [] : typeof p.needs === "string" ? [p.needs] : p.needs;
    return [`## Part ${letter} (agent ${String(i + 1)})`, "", `Files: ${p.files ?? `src/${letter.toLowerCase()}.ts`}`, ...needs.map((n) => `Needs: ${n}`), "Build it.", ""];
  });
  return ["# Phase 1 spec", "", "## Goal", "Build it.", "", ...sections, "## Contract between parts", "- `load` is owned by Part A."].join("\n");
}

function wavesOf(specMd: string): string {
  const plan = planPartWaves(specMd);
  assert.ok(plan.parallel, plan.parallel ? "" : plan.reason);
  for (const p of plan.parts) assert.ok(plan.waves[p.wave - 1]?.includes(p.letter), `Part ${p.letter} is in the wave it says`);
  return plan.waves.map((w) => w.join("")).join(" ");
}

function reasonOf(specMd: string): string {
  const plan = planPartWaves(specMd);
  assert.equal(plan.parallel, false, "the plan must be refused");
  return plan.parallel ? "" : plan.reason;
}

const A = { needs: "Part A" };

test("allowed plans: the shared piece first, its users at once, and one part that joins them", () => {
  const cases: readonly [string, string, string][] = [
    ["foundation and two users", spec({}, A, A), "A BC"],
    ["foundation, three users, index", spec({}, A, A, A, { needs: "Part B, Part C and Part D" }), "A BCD E"],
    ["units and an index over them", spec({}, {}, {}, { needs: "Parts A, B, and C" }), "ABC D"],
    ["the foundation need not be Part A", spec({ needs: "Part C" }, { needs: "Part C" }, {}), "C AB"],
    ["a wave is the longest chain, not the shortest", spec({}, A, A, { needs: "Part A, Part B, Part C" }), "A BC D"],
  ];
  for (const [name, specMd, waves] of cases) assert.equal(wavesOf(specMd), waves, name);
});

test("the plan keeps each part's files, needs and wave", () => {
  assert.deepEqual(planPartWaves(spec({}, A, { needs: "A" })), {
    parallel: true,
    parts: [
      { letter: "A", files: ["src/a.ts"], needs: [], wave: 1 },
      { letter: "B", files: ["src/b.ts"], needs: ["A"], wave: 2 },
      { letter: "C", files: ["src/c.ts"], needs: ["A"], wave: 2 },
    ],
    waves: [["A"], ["B", "C"]],
  });
});

test("the ways a Needs: line may be written", () => {
  for (const line of ["Part A", "part a", "A", "Part A.", "`Part A`", "Part A, Part A"]) assert.equal(wavesOf(spec({}, { needs: line }, A)), "A BC", line);
  for (const line of ["Part A, Part B", "Part A; Part B", "Part A and Part B", "Parts A and B", "Parts A & B", "A, B"]) assert.equal(wavesOf(spec({}, {}, { needs: line })), "AB C", line);
  for (const bullet of ["- Needs: Part A", "* **Needs:** Part A", "**Needs**: Part A", "needs: Part A"]) {
    assert.equal(wavesOf(spec({}, A, A).replace("Needs: Part A", bullet)), "A BC", bullet);
  }
  for (const none of ["none", "None.", "nothing"]) assert.equal(wavesOf(spec({ needs: none }, A, A)), "A BC", none);
  assert.equal(wavesOf(spec({}, A, A).replaceAll("\n", "\r\n")), "A BC", "Windows line ends");
});

test("refused plans: each has its own plain reason", () => {
  const cases: readonly [string, string, RegExp][] = [
    ["an undeclared part", spec({}, { needs: "Part D" }, A), /^Part B needs Part D, which the spec does not declare\.$/],
    ["a letter no phase can have", spec({}, { needs: "Part A, Part Z" }), /^Part B needs Part Z, which the spec does not declare\.$/],
    ["itself", spec({}, { needs: "Part B" }), /^Part B says it needs itself\.$/],
    ["a loop of two", spec({ needs: "Part B" }, A), /in a loop \(Part A -> Part B -> Part A,/],
    ["a loop of three behind a foundation", spec({}, { needs: "Parts A and D" }, { needs: "Part B" }, { needs: "Part C" }), /in a loop \(Part B -> Part C -> Part D -> Part B,/],
    ["four waves", spec({}, A, A, { needs: "Part B" }, { needs: "Part D" }), /make 4 waves \(wave 1: Part A; wave 2: Parts B and C; wave 3: Part D; wave 4: Part E\) and at most 3/],
    ["a chain of two", spec({}, A), /nothing could be built at the same time/],
    ["a chain of three: the middle wave has one part", spec({}, A, { needs: "Part B" }), /nothing could be built at the same time/],
    ["three waves, two parts first", spec({}, {}, A, { needs: "Part C" }), /first and the last must hold one part each \(wave 1: Parts A and B; wave 2: Part C; wave 3: Part D\)/],
    ["three waves, two parts last", spec({}, A, { needs: "Part B" }, { needs: "Part B" }), /first and the last must hold one part each/],
    ["two waves of two", spec({}, {}, A, A), /Only one wave may hold more than one part \(wave 1: Parts A and B; wave 2: Parts C and D\)/],
    ["two Needs: lines", spec({}, { needs: ["Part A", "Part A"] }), /^Part B has 2 'Needs:' lines; it may have at most one\.$/],
    ["an empty Needs: line", spec({}, { needs: "" }), /^Part B's 'Needs:' line names no part\.$/],
    ["a Needs: line that is not a list of parts", spec({}, { needs: "the store from Part A" }), /^Part B's 'Needs:' line cannot be read \("the store from Part A"\)/],
    ["none beside a part", spec({}, { needs: "none, Part A" }), /cannot be read/],
    ["a trailing comma", spec({}, { needs: "Part A," }), /cannot be read/],
    ["the same file in one wave", spec({}, { ...A, files: "src/x.ts" }, { ...A, files: "src/x.ts" }), /^Parts B and C overlap on src\/x\.ts/],
    ["the same file in two waves", spec({}, { ...A, files: "src/a.ts" }, A), /^Parts A and B overlap on src\/a\.ts/],
    ["a shared file in a part with others in its wave", spec({}, { ...A, files: "src/b.ts, package.json" }, A), /^Part B names a shared file \(package\.json\)/],
    ["a folder of Harnessify's own, even alone", spec({ files: "src/a.ts, .osa/x.json" }, A, A), /^Part A names a shared file \(\.osa\/x\.json\)/],
    ["a runs/ folder, even alone", spec({ files: "runs/x.json" }, A, A), /^Part A names a shared file/],
    ["no Files: line", spec({}, A, A).replace("Files: src/c.ts\n", ""), /^Part C has no 'Files:' line/],
    ["the not-independent statement wins over any needs", `${spec({ needs: "Part B" }, A)}\n\nParts are not independent.`, /^The spec says the parts are not independent/],
  ];
  for (const [name, specMd, reason] of cases) assert.match(reasonOf(specMd), reason, name);
});

test("a shared file is allowed for a part that is alone in its wave: the first, or the last", () => {
  assert.equal(wavesOf(spec({ files: "package.json, tsconfig.json, src/a.ts" }, A, A)), "A BC");
  assert.equal(wavesOf(spec({}, {}, { needs: "Parts A and B", files: "src/index.ts, package.json" })), "AB C");
  assert.match(reasonOf(spec({ files: "package.json" }, A, A, { needs: "Parts B and C", files: "package.json" })), /Parts A and D overlap on package\.json/, "never by two parts, even when each is alone");
});

test("without a Needs: line a plan is read exactly as planPartSplit reads it, refusals included", () => {
  const specs: readonly string[] = [
    spec({}, {}),
    spec({}, {}, {}, {}, {}),
    spec({}),
    spec({ files: "package.json" }, {}),
    spec({ files: "src/x.ts" }, { files: "src/x.ts" }),
    spec({ files: "" }, {}),
    spec({}, {}).replace("Files: src/b.ts\n", ""),
    `${spec({}, {})}\nParts are not independent.\nReason: B tests A.`,
    "# No parts here\n",
    `Needs: Node 22\n\n${spec({}, {})}`,
  ];
  for (const specMd of specs) {
    const before = planPartSplit(specMd);
    const plan = planPartWaves(specMd);
    if (!before.parallel || !plan.parallel) {
      assert.deepEqual(plan, before);
      continue;
    }
    assert.deepEqual(plan.parts.map((p) => ({ letter: p.letter, files: p.files })), before.parts);
    assert.deepEqual(plan.waves, [before.parts.map((p) => p.letter)], "one wave, so every part starts at once as today");
  }
});

test("planPartSplit itself does not know the Needs: line, and refuses a shared file unless it is told the part is alone", () => {
  const specMd = spec({ files: "package.json, src/a.ts" }, A, A);
  assert.match((planPartSplit(specMd) as { reason?: string }).reason ?? "", /Part A names a shared file \(package\.json\)/);
  assert.deepEqual(planPartSplit(specMd, {}), planPartSplit(specMd));
  assert.equal(planPartSplit(specMd, { aloneInWave: new Set(["B"]) }).parallel, false, "another part being alone does not help Part A");
  assert.equal(planPartSplit(specMd, { aloneInWave: new Set(["A"]) }).parallel, true);
});

test("findCycle: the loop as a path, and a diamond is not a loop", () => {
  const edge = (provider: string, consumer: string) => ({ provider, consumer });
  assert.deepEqual(findCycle([edge("A", "B"), edge("B", "C"), edge("C", "A")]), ["A", "B", "C", "A"]);
  assert.equal(findCycle([edge("A", "B"), edge("B", "C"), edge("A", "C")]), null);
});
