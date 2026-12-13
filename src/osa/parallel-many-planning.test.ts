// Planning more than two parts (`build.parallel.maxParts` 3 to 5): the shape and the spec prompts, the spec check, the decision with the pool's slots,
// the warnings, and the sequential fallback of a spec with more than two parts. `maxParts: 2` (and absent) must read exactly as before.

import { test } from "node:test";
import assert from "node:assert/strict";
import { declarationRules, FILES_DECLARATION_RULES, manyPartsLines, nextPhasePartLines, phaseShape } from "../dispatch/phase-shape.ts";
import { overlapReason, overlappingPairs, planPartSplit } from "../dispatch/part-split.ts";
import { buildExecutorPrompt, specPartCount } from "../dispatch/prompt.ts";
import { MAX_PARTS } from "../domain/part-limits.ts";
import { assertPartCount, buildSpecPrompt } from "./spec.ts";
import { decideParallel, type ParallelDecisionInput } from "./parallel-decision.ts";
import { maxPartsPoolWarning } from "./pipeline.ts";
import { StageError } from "../domain/errors.ts";

const spec = (letters: string[], extra = ""): string =>
  ["# Phase 1", "## Contract between parts", "Names are in the contract; Part A owns them.", ...letters.flatMap((l) => [`## Part ${l}`, `Files: src/${l.toLowerCase()}.ts`, `Build ${l}.`]), extra].join("\n");

function input(over: Partial<ParallelDecisionInput> = {}): ParallelDecisionInput {
  return {
    phase: 1,
    setting: true,
    maxParts: 5,
    gate: { allowed: true },
    light: false,
    startedSequentially: false,
    partProviders: ["claude-code", "codex-cli", "claude-code", "codex-cli", "claude-code"],
    limits: { "claude-code": 1, "codex-cli": 1 },
    specMd: spec(["A", "B", "C", "D", "E"]),
    submodules: false,
    worktreeRoot: { ok: true },
    suiteGate: true,
    tokenCap: false,
    ...over,
  };
}

test("the limit is five parts, and phaseShape carries maxParts only above two, only for a full parallel run", () => {
  assert.equal(MAX_PARTS, 5);
  assert.deepEqual(phaseShape({ level: "full", parallelEnabled: true }), { builderTurns: 2, parts: 2, requireFiles: true });
  assert.deepEqual(phaseShape({ level: "full", parallelEnabled: true, maxParts: 2 }), { builderTurns: 2, parts: 2, requireFiles: true });
  assert.deepEqual(phaseShape({ level: "full", parallelEnabled: true, maxParts: 4 }), { builderTurns: 2, parts: 2, requireFiles: true, maxParts: 4 });
  assert.deepEqual(phaseShape({ level: "full", parallelEnabled: false, maxParts: 4 }), { builderTurns: 2, parts: 2, requireFiles: false });
  assert.deepEqual(phaseShape({ level: "light", parallelEnabled: true, maxParts: 4 }), { builderTurns: 1, parts: 1, requireFiles: false });
});

test("with two parts the declaration rules are the old constant, unchanged; with more they say 'the parts' and tell the author not to split for its own sake", () => {
  assert.equal(declarationRules({ requireFiles: true }), FILES_DECLARATION_RULES);
  assert.equal(declarationRules({ requireFiles: true, maxParts: 2 }), FILES_DECLARATION_RULES);
  assert.deepEqual(declarationRules({ requireFiles: false, maxParts: 4 }), []);
  assert.deepEqual(manyPartsLines({}), []);
  const many = declarationRules({ requireFiles: true, maxParts: 4 }).join("\n");
  assert.doesNotMatch(many, /the two parts may/);
  assert.match(many, /the parts may be built at the same time/);
  assert.match(many, /up to 4 \(Part A, Part B, Part C and Part D/);
  assert.match(many, /Never write a part for its own sake \(to reach 4 parts/);
  assert.match(many, /ONLY the files the part will create or change/, "the old rules are all still there");
  assert.ok(nextPhasePartLines({ parts: 2, requireFiles: true, maxParts: 3 }).join("\n").includes("2 to 3 parts"));
  assert.deepEqual(nextPhasePartLines({ parts: 2, requireFiles: true }), nextPhasePartLines({ parts: 2, requireFiles: true, maxParts: 2 }));
});

test("with more than two parts the author is told one part per independent unit, and no longer 'two is the normal answer' or 'when in doubt, use fewer'", () => {
  const rules = (max: number): string => declarationRules({ requireFiles: true, maxParts: max, balanced: true }).join("\n");
  for (const max of [3, 4, 5]) {
    const text = rules(max);
    assert.doesNotMatch(text, /Two is the normal answer/);
    assert.doesNotMatch(text, /When in doubt, use fewer parts/);
    assert.doesNotMatch(text, /FEWEST/);
    assert.match(text, new RegExp(`ONE PART PER UNIT, up to ${String(max)}`));
    assert.match(text, /independent units \(modules, services, or files that each have their own tests\) that do not import each other/);
    assert.match(text, /four such modules are four parts, not two/);
    assert.match(text, /depend on one another, that share a file, or that are tiny stay together/);
    assert.match(text, /Never write a part for its own sake/);
    assert.match(text, /Give each part its own files and its own tests/);
    assert.match(text, /index or re-export file[^\n]*belongs to the LAST part and is declared once/);
    assert.match(text, /never lowers the number of parts/, "the equal-size rule does not push four units into two parts");
  }
  assert.doesNotMatch(declarationRules({ requireFiles: true, maxParts: 4 }).join("\n"), /never lowers the number of parts/, "no size rule, no size note");
  // maxParts 2 or lower: nothing changes (the same constant, so the same text, and no part-count rule at all).
  for (const max of [undefined, 1, 2]) {
    const shape = { requireFiles: true, ...(max === undefined ? {} : { maxParts: max }) };
    assert.equal(declarationRules(shape), FILES_DECLARATION_RULES);
    assert.deepEqual(manyPartsLines(shape), []);
    assert.doesNotMatch(declarationRules({ ...shape, balanced: true }).join("\n"), /NUMBER OF PARTS|ONE PART PER UNIT|never lowers the number of parts/);
  }
});

test("the same count rule reaches the spec author and the next-phase spec (the final writer takes the same declarationRules), and neither says two is normal", () => {
  const shape = phaseShape({ level: "full", parallelEnabled: true, maxParts: 4, balanced: true });
  const base = { prdMarkdown: "prd", acceptanceCriteria: ["AC1"], reportMarkdown: "r", flaggedClaims: [], docs: { sources: [] } as never };
  const author = buildSpecPrompt({ ...base, shape });
  assert.match(author, /ONE PART PER UNIT, up to 4/);
  assert.match(author, /one per independent unit the request names, up to 4 parts in all/);
  assert.doesNotMatch(author, /Two is the normal answer|When in doubt, use fewer|only where they are worth it/);
  const next = nextPhasePartLines(shape).join("\n");
  assert.match(next, /ONE PART PER UNIT, up to 4/);
  assert.match(next, /one per independent unit as the rules below say/);
  assert.doesNotMatch(next, /Two is the normal answer|When in doubt, use fewer/);
  const two = buildSpecPrompt({ ...base, shape: phaseShape({ level: "full", parallelEnabled: true, maxParts: 2, balanced: true }) });
  assert.doesNotMatch(two, /ONE PART PER UNIT|NUMBER OF PARTS/);
});

test("the spec author's prompt for up to 3 parts has the count rule, and the one for two parts does not", () => {
  const base = { prdMarkdown: "prd", acceptanceCriteria: ["AC1"], reportMarkdown: "r", flaggedClaims: [], docs: { sources: [] } as never };
  const three = buildSpecPrompt({ ...base, shape: phaseShape({ level: "full", parallelEnabled: true, maxParts: 3 }) });
  const two = buildSpecPrompt({ ...base, shape: phaseShape({ level: "full", parallelEnabled: true, maxParts: 2 }) });
  assert.match(three, /NUMBER OF PARTS/);
  assert.match(three, /at most 3 parts/);
  assert.doesNotMatch(two, /NUMBER OF PARTS/);
  const nonce = (t: string): string => t.replace(/UNTRUSTED-DATA [0-9a-f]{12}/g, "UNTRUSTED-DATA x");
  assert.equal(nonce(two), nonce(buildSpecPrompt({ ...base, shape: phaseShape({ level: "full", parallelEnabled: true }) })));
});

test("assertPartCount: with a maximum above two the parts must be A, B, C... in order and no more than the maximum; with two it is as before", () => {
  const shape3 = phaseShape({ level: "full", parallelEnabled: true, maxParts: 3 });
  assert.doesNotThrow(() => assertPartCount(spec(["A", "B"]), shape3));
  assert.doesNotThrow(() => assertPartCount(spec(["A", "B", "C"]), shape3));
  assert.throws(() => assertPartCount(spec(["A", "B", "C", "D"]), shape3), (e: unknown) => e instanceof StageError && /at most 3 are allowed/.test((e as Error).message));
  assert.throws(() => assertPartCount(spec(["A", "B", "D"]), shape3), /in order from Part A with no gaps/);
  assert.throws(() => assertPartCount(spec(["A"]), shape3), /Part A.*Part B/);
  // maxParts 2 (or absent): exactly the old check, which only needs A and B.
  assert.doesNotThrow(() => assertPartCount(spec(["A", "B", "D"]), phaseShape({ level: "full", parallelEnabled: true, maxParts: 2 })));
  assert.doesNotThrow(() => assertPartCount(spec(["A", "B", "C"])));
});

test("decideParallel: 5 parts on two one-slot providers are built in parts with a warning naming the parts that wait; the old refusal stays for two parts on one slot", () => {
  const d = decideParallel(input());
  assert.equal(d.parallel, true);
  assert.ok(d.parallel && d.parts.length === 5);
  const warning = d.parallel ? d.warning ?? "" : "";
  assert.match(warning, /Phase 1 has 5 parts but only 2 can run at once \(claude-code: 1 slot, codex-cli: 1 slot, from providers\.pool maxConcurrent\)/);
  assert.match(warning, /Parts C, D and E start when an earlier turn ends/);
  assert.match(warning, /Raise maxConcurrent for claude-code or codex-cli/);

  const roomy = decideParallel(input({ limits: { "claude-code": 3, "codex-cli": 2 } }));
  assert.equal(roomy.parallel, true);
  assert.equal(roomy.parallel && roomy.warning, undefined, "no warning when every part can start at once");

  // Everything on one single-slot provider: nothing could overlap, so the phase is built one part after another, with the reason.
  const one = decideParallel(input({ partProviders: Array(5).fill("claude-code") }));
  assert.equal(one.parallel, false);
  assert.match(one.parallel ? "" : one.reason, /parts A, B, C, D and E would queue: their first turns all need claude-code, which has 1 slot\./);
  const two = decideParallel(input({ specMd: spec(["A", "B"]), partProviders: ["claude-code", "claude-code"] }));
  assert.equal(two.parallel ? "" : two.reason, "Parallel parts are not used because parts A and B would queue: their first turns all need claude-code, which has 1 slot.");

  // 3 parts, 1 + 2 slots: B waits for nothing; only the third part waits on the single-slot provider.
  const three = decideParallel(input({ specMd: spec(["A", "B", "C"]), partProviders: ["claude-code", "codex-cli", "claude-code"] }));
  assert.match(three.parallel ? three.warning ?? "" : "", /only 2 can run at once.*Part C starts when an earlier turn ends/);
});

test("decideParallel: more parts than maxParts still refuses, and two parts give no warning", () => {
  const over = decideParallel(input({ maxParts: 3 }));
  assert.equal(over.parallel ? "" : over.reason, "The phase has 5 parts, more than build.parallel.maxParts (3).");
  const two = decideParallel(input({ specMd: spec(["A", "B"]), partProviders: ["claude-code", "codex-cli"], maxParts: 2 }));
  assert.deepEqual(two, { parallel: true, parts: [{ letter: "A", files: ["src/a.ts"] }, { letter: "B", files: ["src/b.ts"] }] });
});

test("planPartSplit names every overlapping pair (2 and 3, and 1 and 5), and one pair reads as it always did", () => {
  const overlapping = ["## Part A", "Files: src/shared", "## Part B", "Files: src/b/x.ts", "## Part C", "Files: src/b", "## Part D", "Files: src/d.ts", "## Part E", "Files: src/shared/e.ts"].join("\n");
  const plan = planPartSplit(overlapping);
  assert.equal(plan.parallel, false);
  const reason = plan.parallel ? "" : plan.reason;
  assert.match(reason, /Parts A and E overlap on src\/shared and src\/shared\/e\.ts/);
  assert.match(reason, /Parts B and C overlap on src\/b\/x\.ts and src\/b/);
  assert.match(reason, /so the parts are built one after another\.$/);
  const one = planPartSplit(["## Part A", "Files: src/a.ts", "## Part B", "Files: src/a.ts"].join("\n"));
  assert.equal(one.parallel ? "" : one.reason, "Parts A and B overlap on src/a.ts and src/a.ts, so the parts are built one after another.");
  assert.deepEqual(overlappingPairs([{ letter: "A", files: ["x"] }, { letter: "B", files: ["y"] }, { letter: "C", files: ["x/z"] }]).map((o) => `${o.first}${o.second}`), ["AC"]);
  assert.equal(overlapReason([], "so").length > 0, true);
});

test("maxPartsPoolWarning: silent for two parts or enough slots, otherwise says how many can run at once and what to raise", () => {
  assert.equal(maxPartsPoolWarning(2, ["claude-code", "codex-cli"], { "claude-code": 1, "codex-cli": 1 }), null);
  assert.equal(maxPartsPoolWarning(4, ["claude-code", "codex-cli"], { "claude-code": 2, "codex-cli": 2 }), null);
  const w = maxPartsPoolWarning(5, ["claude-code", "codex-cli"], { "claude-code": 1, "codex-cli": 1 }) ?? "";
  assert.match(w, /maxParts is 5, but the building providers allow only 2 turns at once \(providers\.pool maxConcurrent: claude-code: 1, codex-cli: 1\)/);
  const same = maxPartsPoolWarning(3, ["kiro-cli", "kiro-cli"], { "kiro-cli": 2 }) ?? "";
  assert.match(same, /allow only 2 turns at once \(providers\.pool maxConcurrent: kiro-cli: 2\)/, "a provider on both seats counts once");
});

test("specPartCount counts the lettered parts from A, and stops at a gap", () => {
  assert.equal(specPartCount("## Part A\n## Part B\n## Part C\n"), 3);
  assert.equal(specPartCount("## Part A\n## Part B\n## Part D\n"), 2);
  assert.equal(specPartCount("no parts"), 0);
});

function builderPrompt(position: "first" | "second", partCount: number | undefined, carriedOver?: string): string {
  return buildExecutorPrompt({
    role: "executor",
    priorRecord: null,
    retryNote: null,
    specRepoRelPath: "PHASE_1_SPEC.md",
    handoffAbsPath: "/tmp/h.json",
    babyPrdRepoRelPath: "baby_prd.md",
    contextRepoRelPath: "context.md",
    builder: { position, partSplit: true, ...(partCount !== undefined ? { partCount } : {}), ...(carriedOver !== undefined ? { carriedOver } : {}) },
  });
}

test("a spec with more than two parts built one builder after another: every part belongs to a builder", () => {
  const first = builderPrompt("first", 5);
  const second = builderPrompt("second", 5);
  assert.match(first, /This spec has 5 parts and two builders\. Your own parts of the spec are Parts A, B and C/);
  assert.match(first, /Parts D and E are the second builder's/);
  assert.match(second, /Your own parts of the spec are Parts D and E/);
  assert.match(second, /Parts A, B and C were the first builder's/);
  assert.match(builderPrompt("first", 3), /Your own parts of the spec are Parts A and B/);
  assert.match(builderPrompt("second", 3), /Your own part of the spec is Part C \(the "## Part C" section\)/);
  assert.match(second, /your own parts, Parts D and E, are done/);
});

test("with two parts, or an unknown count, the builder prompt is the one it always was", () => {
  for (const position of ["first", "second"] as const) {
    assert.equal(builderPrompt(position, undefined), builderPrompt(position, 2));
  }
  assert.match(builderPrompt("first", undefined), /Your own part of the spec is Part A \(the "## Part A \(first agent\)" section\)/);
  assert.match(builderPrompt("second", undefined), /Your own part of the spec is Part B/);
});
