// decideParallel (SW5 step 10, section 3): each check fails alone with its own plain reason, in the order of section 3; all checks passing gives parallel.
// Pure: no files, no git, no providers.

import { test } from "node:test";
import assert from "node:assert/strict";
import { decideParallel, waveSlotProblem, type ParallelDecisionInput } from "./parallel-decision.ts";

const SPEC = [
  "# Phase 1",
  "## Contract between parts",
  "Part A exports build(); Part B calls it. Part A owns it.",
  "## Part A (first agent)",
  "Files: src/a.ts, src/a.test.ts",
  "Build A.",
  "## Part B (second agent)",
  "Files: src/b.ts",
  "Build B.",
  "",
].join("\n");

function passing(over: Partial<ParallelDecisionInput> = {}): ParallelDecisionInput {
  return {
    phase: 1,
    setting: true,
    maxParts: 2,
    gate: { allowed: true },
    light: false,
    startedSequentially: false,
    partProviders: ["claude-code", "codex-cli"],
    limits: { "claude-code": 1, "codex-cli": 1 },
    specMd: SPEC,
    submodules: false,
    worktreeRoot: { ok: true },
    suiteGate: true,
    tokenCap: false,
    ...over,
  };
}

function refusedReason(input: ParallelDecisionInput): string {
  const d = decideParallel(input);
  if (d.parallel) throw new Error("expected a sequential decision");
  return d.reason;
}

test("a spec with two parts but no contract section is built one after another, with the reason", () => {
  const reason = refusedReason(passing({ specMd: SPEC.replace(/## Contract between parts\n.*\n/, "") }));
  assert.match(reason, /Contract between parts/);
});

test("with every check passing the phase is built in parts, with each part's declared files", () => {
  const d = decideParallel(passing());
  assert.equal(d.parallel, true);
  if (!d.parallel) throw new Error("expected parallel");
  assert.deepEqual(
    d.parts.map((p) => [p.letter, p.files]),
    [
      ["A", ["src/a.ts", "src/a.test.ts"]],
      ["B", ["src/b.ts"]],
    ],
  );
});

test("the setting off gives a sequential decision with its reason", () => {
  assert.equal(refusedReason(passing({ setting: false })), "Parallel parts are switched off in the configuration.");
});

test("a gate that does not allow parallel building gives its reason", () => {
  const reason = refusedReason(passing({ gate: { allowed: false, reason: "the parallel-parts gate has not been passed (no .osa/parallel-gate.json)" } }));
  assert.equal(reason, "Parallel parts are not used because the parallel-parts gate has not been passed (no .osa/parallel-gate.json).");
});

test("a light run is never built in parts", () => {
  assert.equal(refusedReason(passing({ light: true })), "Parallel parts are not used on a light run.");
});

test("a phase that already started one part at a time stays sequential", () => {
  assert.equal(refusedReason(passing({ startedSequentially: true })), "Phase 1 already started building one part at a time, so it stays sequential.");
});

/** Both parts' first turns on one provider. */
const ONE_PROVIDER: Partial<ParallelDecisionInput> = { partProviders: ["codex-cli", "codex-cli"], limits: { "codex-cli": 1 } };
const QUEUE_REASON = "Parallel parts are not used because parts A and B would queue: their first turns all need codex-cli, which has 1 slot.";

test("two parts that need the same provider with one slot would queue, so the phase stays sequential", () => {
  assert.equal(refusedReason(passing(ONE_PROVIDER)), QUEUE_REASON);
});

test("the same provider with two slots holds both parts at once", () => {
  assert.equal(decideParallel(passing({ ...ONE_PROVIDER, limits: { "codex-cli": 2 } })).parallel, true);
});

test("five parts: on one provider with 4 slots the fifth waits and the run warns; over two providers with 4 slots each all five start (docs/osa/SWARM_STATUS.md section 3)", () => {
  const specMd = `# Phase\n\n## Contract between parts\n\nnone\n\n${["A", "B", "C", "D", "E"].map((x) => `## Part ${x}: ${x}\n\nFiles: src/${x.toLowerCase()}.ts\n\nBuild it.\n`).join("\n")}\nParts are independent.\n`;
  const one = decideParallel(passing({ specMd, maxParts: 5, partProviders: Array.from({ length: 5 }, () => "codex-cli" as const), limits: { "codex-cli": 4 } }));
  assert.ok(one.parallel);
  assert.match(one.warning ?? "", /only 4 can run at once .*Part E starts when an earlier turn ends/);
  const two = decideParallel(passing({ specMd, maxParts: 5, partProviders: ["claude-code", "codex-cli", "claude-code", "codex-cli", "claude-code"], limits: { "claude-code": 4, "codex-cli": 4 } }));
  assert.ok(two.parallel);
  assert.equal(two.parts.length, 5);
  assert.equal(two.warning ?? null, null);
});

test("a provider with no limit entry counts as one slot, and distinct providers need no entry", () => {
  assert.equal(refusedReason(passing({ ...ONE_PROVIDER, limits: {} })), QUEUE_REASON);
  assert.equal(decideParallel(passing({ limits: {} })).parallel, true);
});

test("slots of providers no first turn uses add nothing: a large pool does not help a needed provider at one slot", () => {
  assert.equal(refusedReason(passing({ ...ONE_PROVIDER, limits: { "codex-cli": 1, "claude-code": 8, "copilot-cli": 8 } })), QUEUE_REASON);
});

test("a part that declares no files cannot be built in parts", () => {
  const reason = refusedReason(passing({ specMd: SPEC.replace("Files: src/b.ts", "") }));
  assert.match(reason, /^Parallel parts are not used: Part B has no 'Files:' line/);
});

test("two parts that share a file cannot be built at once", () => {
  const reason = refusedReason(passing({ specMd: SPEC.replace("Files: src/b.ts", "Files: src/a.ts") }));
  assert.match(reason, /^Parallel parts are not used: Parts A and B overlap on src\/a\.ts and src\/a\.ts/);
});

test("a part that names a shared file such as package.json cannot be built at once", () => {
  const reason = refusedReason(passing({ specMd: SPEC.replace("Files: src/b.ts", "Files: package.json") }));
  assert.match(reason, /^Parallel parts are not used: Part B names a shared file \(package\.json\)/);
});

test("a repository with submodules cannot build parts", () => {
  assert.equal(refusedReason(passing({ submodules: true })), "Parallel parts are not used because the repository has submodules.");
});

test("a worktree root that does not pass its check gives the check's reason", () => {
  const reason = refusedReason(passing({ worktreeRoot: { ok: false, reason: "The worktree root /x is inside the main working tree." } }));
  assert.equal(reason, "Parallel parts are not used: The worktree root /x is inside the main working tree.");
});

test("a run with no test-suite gate cannot run the combined review, so it is not built in parts", () => {
  assert.equal(refusedReason(passing({ suiteGate: false })), "Parallel parts are not used because the run has no test-suite gate to check the combined work.");
});

test("a run with a token cap is not built in parts", () => {
  assert.equal(refusedReason(passing({ tokenCap: true })), "Parallel parts are not used on a run with a token cap, because the cap counts each part's turns only.");
});

test("more parts than build.parallel.maxParts gives a sequential decision", () => {
  assert.equal(refusedReason(passing({ maxParts: 1 })), "The phase has 2 parts, more than build.parallel.maxParts (1).");
});

test("the checks run in the order of section 3: the first failing check gives the reason", () => {
  assert.equal(refusedReason(passing({ ...ONE_PROVIDER, setting: false, light: true })), "Parallel parts are switched off in the configuration.");
  assert.equal(refusedReason(passing({ ...ONE_PROVIDER, light: true })), "Parallel parts are not used on a light run.");
  assert.equal(refusedReason(passing({ ...ONE_PROVIDER, submodules: true })), QUEUE_REASON);
});

const NO_FILES_FOR_B = SPEC.replace("Files: src/b.ts", "");
const OVERLAP = SPEC.replace("Files: src/b.ts", "Files: src/a.ts");
const SHARED = SPEC.replace("Files: src/b.ts", "Files: package.json");

/** Each check in the order of section 3, with the input that fails it and the reason it gives. The split checks share one spec, so each names its own. */
const CHECKS: readonly { readonly name: string; readonly fail: Partial<ParallelDecisionInput>; readonly reason: RegExp }[] = [
  { name: "setting", fail: { setting: false }, reason: /^Parallel parts are switched off in the configuration\.$/ },
  { name: "gate", fail: { gate: { allowed: false, reason: "the parallel-parts gate has not been passed" } }, reason: /^Parallel parts are not used because the parallel-parts gate has not been passed\.$/ },
  { name: "light", fail: { light: true }, reason: /^Parallel parts are not used on a light run\.$/ },
  { name: "started sequentially", fail: { startedSequentially: true }, reason: /^Phase 1 already started building one part at a time, so it stays sequential\.$/ },
  { name: "declared files", fail: { specMd: NO_FILES_FOR_B }, reason: /^Parallel parts are not used: Part B has no 'Files:' line/ },
  { name: "overlap", fail: { specMd: OVERLAP }, reason: /^Parallel parts are not used: Parts A and B overlap/ },
  { name: "shared files", fail: { specMd: SHARED }, reason: /^Parallel parts are not used: Part B names a shared file/ },
  { name: "queueing", fail: ONE_PROVIDER, reason: /^Parallel parts are not used because parts A and B would queue/ },
  { name: "submodules", fail: { submodules: true }, reason: /^Parallel parts are not used because the repository has submodules\.$/ },
  { name: "worktree root", fail: { worktreeRoot: { ok: false, reason: "The worktree root /x is inside the main working tree." } }, reason: /^Parallel parts are not used: The worktree root \/x/ },
  { name: "maxParts", fail: { maxParts: 1 }, reason: /^The phase has 2 parts, more than build\.parallel\.maxParts \(1\)\.$/ },
  { name: "test-suite gate", fail: { suiteGate: false }, reason: /^Parallel parts are not used because the run has no test-suite gate/ },
  { name: "token cap", fail: { tokenCap: true }, reason: /^Parallel parts are not used on a run with a token cap/ },
];

test("the order of the checks is the order of section 3: each check fails together with every later check, and the first reason is the one given", () => {
  CHECKS.forEach((check, k) => {
    const later = CHECKS.slice(k).reduce<Partial<ParallelDecisionInput>>((acc, c) => ({ ...acc, ...c.fail }), {});
    const split = check.name === "declared files" || check.name === "overlap" || check.name === "shared files";
    const reason = refusedReason(passing({ ...later, specMd: split ? (check.fail.specMd ?? SPEC) : SPEC }));
    assert.match(reason, check.reason, `${check.name} must give its own reason, not a later one`);
  });
});

test("waves: slots are checked one wave at a time, a one-part wave never queues, and a wave that would run one by one is refused", () => {
  const waves = [["A"], ["B", "C"], ["D"]] as const;
  const on = (providers: ParallelDecisionInput["partProviders"], limits: ParallelDecisionInput["limits"]): string | null => waveSlotProblem(1, waves, { partProviders: providers, limits });
  const one = ["codex-cli", "codex-cli", "codex-cli", "codex-cli"] as const;
  assert.equal(on(one, { "codex-cli": 2 }), null, "two slots are enough for four parts: at most two are in one wave");
  assert.equal(on(one, { "codex-cli": 1 }), "Parallel parts are not used because parts B and C would queue: their first turns all need codex-cli, which has 1 slot.");
  assert.equal(on(["codex-cli", "codex-cli", "claude-code", "codex-cli"], {}), null, "two providers with one slot each");
  assert.match(on(["codex-cli", "codex-cli"], { "codex-cli": 4 }) ?? "", /Part C has no planned provider/);
});
