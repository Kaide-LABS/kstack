// `build.parallel.similarSizedParts`: the planner is asked for parts of similar size, and how to judge it, in the spec author's prompt and in the prompt of the
// reviewer that writes each next spec; the setting is carried to every phase's run config. With the setting off, or with parallel parts off, every prompt reads
// exactly as before.

import { test } from "node:test";
import assert from "node:assert/strict";
import { balanceLines, declarationRules, FILES_DECLARATION_RULES, nextPhasePartLines, phaseShape } from "../dispatch/phase-shape.ts";
import { buildArtifactProductionInstructions } from "../dispatch/prompt.ts";
import { buildPhaseRunConfig } from "../dispatch/driver-loop.ts";
import { DriveConfig } from "../domain/driver.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import { buildSpecPrompt } from "./spec.ts";

const base = { prdMarkdown: "prd", acceptanceCriteria: ["AC1"], reportMarkdown: "r", flaggedClaims: [], docs: { sources: [] } as never };
const nonce = (t: string): string => t.replace(/UNTRUSTED-DATA [0-9a-f]{12}/g, "UNTRUSTED-DATA x");

test("the shape carries balanced only for a full parallel run that asks for it", () => {
  assert.deepEqual(phaseShape({ level: "full", parallelEnabled: true, balanced: true }), { builderTurns: 2, parts: 2, requireFiles: true, balanced: true });
  assert.deepEqual(phaseShape({ level: "full", parallelEnabled: true, maxParts: 3, balanced: true }), { builderTurns: 2, parts: 2, requireFiles: true, maxParts: 3, balanced: true });
  assert.deepEqual(phaseShape({ level: "full", parallelEnabled: true, balanced: false }), phaseShape({ level: "full", parallelEnabled: true }));
  assert.deepEqual(phaseShape({ level: "full", parallelEnabled: false, balanced: true }), phaseShape({ level: "full", parallelEnabled: false }), "no parallel parts, no size rule");
  assert.deepEqual(phaseShape({ level: "light", parallelEnabled: true, balanced: true }), phaseShape({ level: "light", parallelEnabled: true }));
});

test("the size rule says how to judge size, what to move, and when to stop; it is added after the existing rules, which are unchanged", () => {
  const text = balanceLines().join("\n");
  assert.match(text, /number of files it creates or changes plus the lines of code and\s+tests/);
  assert.match(text, /more than about 1\.3 times the smallest/);
  assert.match(text, /keeps every part's own 'Files:' and own tests, adds nothing to the contract/);
  assert.match(text, /never add a part, split one file in two, or invent work just to even the parts out/);
  assert.match(text, /never turn independent parts into 'Parts are not independent\.'/);
  const two = declarationRules({ requireFiles: true, balanced: true });
  assert.deepEqual(two.slice(0, FILES_DECLARATION_RULES.length), FILES_DECLARATION_RULES);
  assert.deepEqual(two.slice(FILES_DECLARATION_RULES.length), balanceLines());
  assert.deepEqual(balanceLines(2), balanceLines(), "with two parts at most, the size rule is the old text");
  assert.deepEqual(balanceLines(4).slice(0, balanceLines().length), balanceLines());
  assert.match(balanceLines(4).join("\n"), /never lowers the number of parts: do not merge independent units into one part to even the sizes/);
  const many = declarationRules({ requireFiles: true, maxParts: 4, balanced: true });
  assert.equal(many.at(-1), balanceLines(4).at(-1));
  assert.deepEqual(many.slice(-balanceLines(4).length), balanceLines(4));
  assert.ok(many.join("\n").includes("NUMBER OF PARTS"));
});

test("without the setting, the rules are the same constant as before (also for maxParts 2), and a spec that needs no Files: lines gets none", () => {
  assert.equal(declarationRules({ requireFiles: true }), FILES_DECLARATION_RULES);
  assert.equal(declarationRules({ requireFiles: true, balanced: false }), FILES_DECLARATION_RULES);
  assert.equal(declarationRules({ requireFiles: true, maxParts: 2 }), FILES_DECLARATION_RULES);
  assert.deepEqual(declarationRules({ requireFiles: false, balanced: true }), []);
});

test("the spec author's prompt has the size rule with the setting on and is byte for byte the old prompt with it off or parallel off", () => {
  const on = buildSpecPrompt({ ...base, shape: phaseShape({ level: "full", parallelEnabled: true, balanced: true }) });
  const off = buildSpecPrompt({ ...base, shape: phaseShape({ level: "full", parallelEnabled: true, balanced: false }) });
  const plain = buildSpecPrompt({ ...base, shape: phaseShape({ level: "full", parallelEnabled: true }) });
  assert.match(on, /PART SIZE/);
  assert.doesNotMatch(off, /PART SIZE/);
  assert.equal(nonce(off), nonce(plain));
  const parallelOff = buildSpecPrompt({ ...base, shape: phaseShape({ level: "full", parallelEnabled: false, balanced: true }) });
  assert.equal(nonce(parallelOff), nonce(buildSpecPrompt({ ...base })));
  assert.doesNotMatch(parallelOff, /PART SIZE/);
});

test("the reviewer that writes the next spec gets the size rule only when the shape says so", () => {
  const on = buildArtifactProductionInstructions("PHASE_2_SPEC.md", false, { parts: 2, requireFiles: true, balanced: true });
  const off = buildArtifactProductionInstructions("PHASE_2_SPEC.md", false, { parts: 2, requireFiles: true });
  assert.match(on, /PART SIZE/);
  assert.doesNotMatch(off, /PART SIZE/);
  assert.deepEqual(nextPhasePartLines({ parts: 2, requireFiles: true, balanced: true }).slice(0, -balanceLines().length), nextPhasePartLines({ parts: 2, requireFiles: true }));
  assert.doesNotMatch(buildArtifactProductionInstructions("BUILD_COMPLETE.md", true, { parts: 2, requireFiles: true, balanced: true }), /PART SIZE/, "the last phase writes no next spec");
  assert.doesNotMatch(buildArtifactProductionInstructions("PHASE_2_SPEC.md", false, { parts: 1, requireFiles: false, balanced: true }), /PART SIZE/, "a one-part next phase has nothing to balance");
});

test("every phase's run config carries next_phase_balanced from the drive config, and the key is absent otherwise", () => {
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
  const withIt = buildPhaseRunConfig(drive({ next_phase_files_required: true, next_phase_balanced: true }), 1, "PHASE_1_SPEC.md", false);
  assert.equal(withIt.next_phase_balanced, true);
  const without = buildPhaseRunConfig(drive({ next_phase_files_required: true }), 1, "PHASE_1_SPEC.md", false);
  assert.equal("next_phase_balanced" in without, false);
});

test("the setting names are optional keys of build.parallel, so a default config gains none, and each takes a boolean", () => {
  const parsed = OsaConfig.parse({});
  for (const key of ["tailOverlap", "similarSizedParts", "concurrentWorktrees", "sharedInstall", "partSpecFocus"]) {
    assert.equal(key in parsed.build.parallel, false, `${key} is absent by default`);
  }
  const set = OsaConfig.parse({ build: { parallel: { enabled: true, tailOverlap: false, similarSizedParts: false, concurrentWorktrees: false, sharedInstall: false, partSpecFocus: true } } });
  assert.equal(set.build.parallel.tailOverlap, false);
  assert.equal(set.build.parallel.partSpecFocus, true);
  assert.throws(() => OsaConfig.parse({ build: { parallel: { tailOverlap: "yes" } } }));
});
