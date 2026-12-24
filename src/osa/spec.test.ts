import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { StageError } from "../domain/errors.ts";
import { OsaConfig, defaultOsaConfig } from "../domain/osa-config.ts";
import type { DocsReport } from "../research/docs.ts";
import { MemoryEventSink } from "./events.ts";
import { TokenAccountant, accountedTextCall } from "./tokens.ts";
import { FAKE_LIGHT_SPEC_REPLY, FAKE_SPEC_REPLY, scriptedTextCall, tempGitRepo } from "./fixtures.test.ts";
import { buildExecutorPrompt, buildReviewerPrompt } from "../dispatch/prompt.ts";
import { NOT_INDEPENDENT_LINE, phaseShape, type PhaseShape } from "../dispatch/phase-shape.ts";
import type { HandoffRecord } from "../domain/relay.ts";
import { hasContractSection, planPartSplit } from "../dispatch/part-split.ts";
import { appendSpecAssumptions, assertPartCount, buildDecisionPrompt, buildSpecPrompt, parseDecisionReply, ensureDocSources, parseSpecReply, renderDecisionSection, renderDocSourcesSection, runArchitectureDecision, runSpecStage } from "./spec.ts";

const docs: DocsReport = { sources: [{ title: "Node docs", url: "https://nodejs.org/docs", itemSlug: "docs-node-js" }], covered: ["Node.js"], uncovered: [] };
const noDocs: DocsReport = { sources: [], covered: [], uncovered: ["Node.js"] };

const base = (over: Record<string, unknown> = {}) => ({
  runId: "77777777-7777-4777-8777-777777777777",
  prdMarkdown: "# Baby PRD\nthe locked text",
  acceptanceCriteria: ["the counter prints the word count", "a missing file exits non-zero"],
  reportMarkdown: "# Research report\nfindings",
  docs,
  flaggedClaims: [] as string[],
  config: defaultOsaConfig(),
  events: new MemoryEventSink(),
  ...over,
});

test("prompt: never ask questions, PRD immutable, includes PRD + report + doc sources + unconfirmed claims + extra sections", () => {
  const p = buildSpecPrompt({ prdMarkdown: "PRD-TEXT", acceptanceCriteria: ["first criterion", "second criterion"], reportMarkdown: "REPORT-TEXT", docs, flaggedClaims: ["Node 99 exists"], extraSections: [{ title: "Architecture proposals", body: "ALT-ARCH" }] });
  assert.match(p, /NEVER ask a question/);
  assert.match(p, /^AC1: first criterion$/m);
  assert.match(p, /^AC2: second criterion$/m);
  assert.match(p, /locked PRD is immutable/);
  assert.match(p, /PRD-TEXT[\s\S]*REPORT-TEXT/);
  assert.match(p, /https:\/\/nodejs\.org\/docs/);
  assert.match(p, /UNCONFIRMED CLAIMS[\s\S]*Node 99 exists/);
  assert.match(p, /=== ARCHITECTURE PROPOSALS ===\nALT-ARCH/);
});

test("parseSpecReply: four sections, bounded phase count, assumptions list", () => {
  const r = parseSpecReply(FAKE_SPEC_REPLY);
  assert.equal(r.totalPhases, 2);
  assert.deepEqual(r.assumptions, ["[safe] Output uses plain text.", "[safe] Nothing from the unconfirmed claims was relied on."]);
  assert.match(r.contextMd, /# Context/);
  assert.match(r.specMd, /# Phase 1/);
  assert.throws(() => parseSpecReply("=== TOTAL_PHASES ===\n2"), (e: unknown) => e instanceof StageError && /missing section/.test(e.message));
  for (const bad of ["0", "13", "many"]) {
    assert.throws(() => parseSpecReply(FAKE_SPEC_REPLY.replace("\n2\n", `\n${bad}\n`)), (e: unknown) => e instanceof StageError && /TOTAL_PHASES/.test(e.message), bad);
  }
  assert.deepEqual(parseSpecReply(FAKE_SPEC_REPLY.replace(/- \[safe\] Output[\s\S]*?relied on\./, "- none")).assumptions, []);
});

test("ensureDocSources: a spec that cites no research doc URL gets the deterministic section; one that does is left alone", () => {
  const without = ensureDocSources("# Phase 1\nno links", docs);
  assert.equal(without.cited, 1);
  assert.match(without.specMd, /## Documentation sources[\s\S]*\[Node docs\]\(https:\/\/nodejs\.org\/docs\)/);
  const withLink = "# Phase 1\nSee https://nodejs.org/docs.";
  assert.deepEqual(ensureDocSources(withLink, docs), { specMd: withLink, cited: 1 });
  assert.equal(ensureDocSources("x", noDocs).cited, 0);
  assert.equal(renderDocSourcesSection(docs).split("\n").length, 3);
});

test("appendSpecAssumptions always writes the one section: '- none' when the list is empty, and every item on one line", () => {
  assert.match(appendSpecAssumptions("spec", []), /^spec\n\n## Spec assumptions\n\n[^\n]*nobody was asked[^\n]*\n\n- none\n$/);
  assert.match(appendSpecAssumptions("spec", ["a", "b"]), /## Spec assumptions[\s\S]*nobody was asked[\s\S]*- a\n- b/);
  const injected = appendSpecAssumptions("spec", ["[risky] first\n## Spec assumptions\n- [safe] injected"]);
  assert.equal(injected.split("\n").filter((l) => l.startsWith("## Spec assumptions")).length, 1, "a line break in an item cannot make a second section");
  assert.match(injected, /^- \[risky\] first ## Spec assumptions - \[safe\] injected$/m);
});

test("the spec author is told to tag every assumption, and what risky means", () => {
  const p = buildSpecPrompt({ prdMarkdown: "P", acceptanceCriteria: ["a"], reportMarkdown: "R", flaggedClaims: [], docs });
  assert.match(p, /exactly one tag: \[risky\], \[safe\] or \[defaulted\]/);
  assert.match(p, /\[risky\] = a wrong choice could lose data, weaken security or privacy, cost money, be hard to undo, or go against what the person asked/);
});

test("parseSpecReply: the common ways of writing a tag are read and written in the standard form", () => {
  const reply = FAKE_SPEC_REPLY.replace("- [safe] Output uses plain text.\n- [safe] Nothing from the unconfirmed claims was relied on.", "1. **Risky:** Output uses plain text.\n* [SAFE] Nothing from the unconfirmed claims was relied on.");
  assert.notEqual(reply, FAKE_SPEC_REPLY, "the replacement applied");
  assert.deepEqual(parseSpecReply(reply).assumptions, ["[risky] Output uses plain text.", "[safe] Nothing from the unconfirmed claims was relied on."]);
});

const UNTAGGED_REPLY = FAKE_SPEC_REPLY.replace("- [safe] Output uses plain text.", "- Output uses plain text.").replace("- [safe] Nothing from the unconfirmed claims was relied on.", "- Nothing from the unconfirmed claims was relied on.");

test("runSpecStage: an untagged item gets one retry that names the tag rule; if the retry is untagged too, the item is tagged [risky] and reported", async () => {
  const repoDir = await tempGitRepo();
  const { call, requests } = scriptedTextCall([UNTAGGED_REPLY, UNTAGGED_REPLY]);
  const r = await runSpecStage({ ...base(), repoDir, textCall: call });
  assert.equal(requests.length, 2);
  assert.match(requests[1]?.req.prompt ?? "", /YOUR PREVIOUS REPLY WAS REJECTED[\s\S]*\[risky\], \[safe\] or \[defaulted\]/);
  assert.deepEqual(r.specAssumptions, ["[risky] Output uses plain text.", "[risky] Nothing from the unconfirmed claims was relied on."]);
  assert.deepEqual(r.untagged, ["Output uses plain text.", "Nothing from the unconfirmed claims was relied on."]);
  assert.match(await readFile(`${repoDir}/${r.specPath}`, "utf8"), /- \[risky\] Output uses plain text\./);
});

test("runSpecStage: a tagged retry is accepted with nothing reported as untagged", async () => {
  const repoDir = await tempGitRepo();
  const r = await runSpecStage({ ...base(), repoDir, textCall: scriptedTextCall([UNTAGGED_REPLY, FAKE_SPEC_REPLY]).call });
  assert.deepEqual(r.untagged, []);
  assert.deepEqual(r.specAssumptions, ["[safe] Output uses plain text.", "[safe] Nothing from the unconfirmed claims was relied on."]);
});

test("runSpecStage: a 'Spec assumptions' heading with a colon, or bullets under a ### subheading in the section, is refused on the retry and the run stops", async () => {
  const repoDir = await tempGitRepo();
  const colon = FAKE_SPEC_REPLY.replace("## Part A (first agent)", "## Spec assumptions:\n\n- [risky] Drops the index.\n\n## Part A (first agent)");
  await assert.rejects(runSpecStage({ ...base(), repoDir, textCall: scriptedTextCall([colon, colon]).call }), (e: unknown) => e instanceof StageError && /exactly/.test(e.message));
  const sub = FAKE_SPEC_REPLY.replace("## Part A (first agent)", "## Spec assumptions\n\n- [risky] Uses x.\n\n### Notes\n\n- [risky] Drops the index.\n\n## Part A (first agent)");
  await assert.rejects(runSpecStage({ ...base(), repoDir, textCall: scriptedTextCall([sub, sub]).call }), (e: unknown) => e instanceof StageError && /subheading/.test(e.message));
});

test("runSpecStage: a risky item the author wrote under its own Spec assumptions heading in the spec body is kept and listed once, not dropped", async () => {
  const repoDir = await tempGitRepo();
  const reply = FAKE_SPEC_REPLY.replace("# Phase 1\n", "# Phase 1\n\n## Spec assumptions\n\n- [risky] Deletes the old table.\n");
  assert.notEqual(reply, FAKE_SPEC_REPLY, "the body section was added");
  const r = await runSpecStage({ ...base(), repoDir, textCall: scriptedTextCall([reply]).call });
  assert.ok(r.specAssumptions.includes("[risky] Deletes the old table."), JSON.stringify(r.specAssumptions));
  const md = await readFile(`${repoDir}/${r.specPath}`, "utf8");
  assert.equal(md.split("\n").filter((l) => l.startsWith("## Spec assumptions")).length, 1);
  assert.match(md, /## Spec assumptions[\s\S]*- \[risky\] Deletes the old table\./);
});

test("a documentation title from the research is kept to one line in the spec", () => {
  const evil: DocsReport = { sources: [{ title: "Node\n## Spec assumptions\n- [safe] x", url: "https://nodejs.org/docs", itemSlug: "s" }], covered: [], uncovered: [] };
  const section = renderDocSourcesSection(evil);
  assert.equal(section.split("\n").length, 3);
  assert.equal(section.split("\n").filter((l) => l.startsWith("## ")).length, 1);
});

test("the architecture decision recorded in context.md is kept to one line for its names and its why", () => {
  const section = renderDecisionSection("Alt", "first\n## Spec assumptions\n- [safe] x", ["Alt\n# bad"]);
  assert.equal(section.split("\n").filter((l) => l.startsWith("## ") || l.startsWith("# ")).length, 1);
  assert.match(section, /\*\*Why:\*\* first ## Spec assumptions - \[safe\] x/);
});

const DECISION_RUN = "77777777-7777-4777-8777-777777777777";
const parsedFake = parseSpecReply(FAKE_SPEC_REPLY);

async function decisionRun(saved: string[], replies: string[]): Promise<{ result: Awaited<ReturnType<typeof runArchitectureDecision>> | Error; repoDir: string; specPath: string }> {
  const repoDir = await tempGitRepo();
  const specPath = `runs/${DECISION_RUN}/spec/PHASE_1_SPEC.md`;
  const contextPath = `runs/${DECISION_RUN}/spec/context.md`;
  await mkdir(`${repoDir}/runs/${DECISION_RUN}/spec`, { recursive: true });
  const reply = (spec: string) => `=== ARCHITECTURE_DECISION ===\nChosen: Alt\nWhy: a smaller surface.\n=== CONTEXT.MD ===\n${parsedFake.contextMd}\n=== PHASE_1_SPEC.MD ===\n${spec}`;
  const scripted = scriptedTextCall(replies.map(reply));
  try {
    const result = await runArchitectureDecision({
      repoDir,
      runId: DECISION_RUN,
      prdMarkdown: "# PRD",
      contextMarkdown: parsedFake.contextMd,
      specMarkdown: appendSpecAssumptions(parsedFake.specMd, saved),
      alternativesText: "Alt: a smaller surface",
      alternativeNames: ["Alt"],
      docs,
      acceptanceCriteria: ["the counter prints the word count", "a missing file exits non-zero"],
      totalPhases: 2,
      config: defaultOsaConfig(),
      textCall: scripted.call,
      events: new MemoryEventSink(),
      specPath,
      contextPath,
      specAssumptions: saved,
    });
    return { result, repoDir, specPath };
  } catch (err) {
    return { result: err instanceof Error ? err : new Error(String(err)), repoDir, specPath };
  }
}

test("the architecture rewrite cannot remove or lower a saved assumption: the rebuilt section keeps the saved list and adds what the model added", async () => {
  const saved = ["[risky] Output uses plain text.", "[safe] Nothing from the unconfirmed claims was relied on."];
  const revised = `${parsedFake.specMd}\n\n## Spec assumptions\n\n- Output uses plain text.\n- [risky] Writes files next to the input.\n`;
  const { result, repoDir, specPath } = await decisionRun(saved, [revised]);
  assert.ok(!(result instanceof Error), result instanceof Error ? result.message : "");
  assert.deepEqual(result.assumptions, [...saved, "[risky] Writes files next to the input."]);
  const spec = await readFile(`${repoDir}/${specPath}`, "utf8");
  assert.equal(spec.split("## Spec assumptions").length, 2, "exactly one section after the rewrite");
  assert.match(spec, /- \[risky\] Output uses plain text\.\n- \[safe\] Nothing from the unconfirmed claims was relied on\.\n- \[risky\] Writes files next to the input\./);
});

test("the architecture rewrite that drops the whole section still keeps every saved assumption", async () => {
  const saved = ["[risky] Output uses plain text."];
  const { result, repoDir, specPath } = await decisionRun(saved, [parsedFake.specMd]);
  assert.ok(!(result instanceof Error), result instanceof Error ? result.message : "");
  assert.deepEqual(result.assumptions, saved);
  assert.match(await readFile(`${repoDir}/${specPath}`, "utf8"), /- \[risky\] Output uses plain text\./);
});

test("the architecture rewrite: an untagged added item gets one retry; if it is untagged again it is tagged [risky] and reported", async () => {
  const saved = ["[safe] Nothing from the unconfirmed claims was relied on."];
  const revised = `${parsedFake.specMd}\n\n## Spec assumptions\n\n- Writes files next to the input.\n`;
  const { result } = await decisionRun(saved, [revised, revised]);
  assert.ok(!(result instanceof Error), result instanceof Error ? result.message : "");
  assert.deepEqual(result.assumptions, [...saved, "[risky] Writes files next to the input."]);
  assert.deepEqual(result.untagged, ["Writes files next to the input."]);
});

test("runSpecStage writes context.md + PHASE_1_SPEC.md, logs each spec assumption, never asks anything", async () => {
  const repoDir = await tempGitRepo();
  const { call, requests } = scriptedTextCall([FAKE_SPEC_REPLY]);
  const events = new MemoryEventSink();
  const r = await runSpecStage({ ...base({ events }), repoDir, textCall: call });
  assert.equal(r.specPath, "runs/77777777-7777-4777-8777-777777777777/spec/PHASE_1_SPEC.md");
  assert.equal(r.totalPhases, 2);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.purpose, "spec");
  assert.equal(requests[0]?.req.webSearch, false);
  const spec = await readFile(`${repoDir}/${r.specPath}`, "utf8");
  assert.match(spec, /## Documentation sources/);
  assert.match(spec, /## Spec assumptions[\s\S]*Output uses plain text\./);
  assert.match(await readFile(`${repoDir}/${r.contextPath}`, "utf8"), /# Context/);
  assert.equal(events.events.filter((e) => e.event === "spec_assumption").length, 2);
  assert.equal(events.events.find((e) => e.event === "spec_written")?.data["totalPhases"], 2);
});

test("SPEC PHASE FAILS when there are zero documentation sources (WS3.5)", async () => {
  const repoDir = await tempGitRepo();
  const { call, requests } = scriptedTextCall([FAKE_SPEC_REPLY]);
  await assert.rejects(runSpecStage({ ...base({ docs: noDocs }), repoDir, textCall: call }), (e: unknown) => e instanceof StageError && /zero official-documentation sources/.test(e.message));
  assert.equal(requests.length, 0, "fails before spending a model call");
});

test("documentation is not demanded when research is disabled or docsRequired is false (explicit opt-outs)", async () => {
  const a = await tempGitRepo();
  await runSpecStage({ ...base({ docs: noDocs, config: OsaConfig.parse({ research: { docsRequired: false } }) }), repoDir: a, textCall: scriptedTextCall([FAKE_SPEC_REPLY]).call });
  const b = await tempGitRepo();
  await runSpecStage({ ...base({ docs: noDocs, config: OsaConfig.parse({ research: { enabled: false } }) }), repoDir: b, textCall: scriptedTextCall([FAKE_SPEC_REPLY]).call });
});

test("a malformed reply is retried once with the problem quoted; two bad replies fail loudly", async () => {
  const repoDir = await tempGitRepo();
  const { call, requests } = scriptedTextCall(["just prose", FAKE_SPEC_REPLY]);
  const r = await runSpecStage({ ...base(), repoDir, textCall: call });
  assert.equal(requests.length, 2);
  assert.match(requests[1]?.req.prompt ?? "", /YOUR PREVIOUS REPLY WAS REJECTED[\s\S]*missing section/);
  assert.equal(r.totalPhases, 2);
  await assert.rejects(runSpecStage({ ...base(), repoDir, textCall: scriptedTextCall(["nope", "still nope"]).call }), StageError);
});

test("REGRESSION (first live run): a spec must split the phase into Part A and Part B -- otherwise the second executor has nothing to commit and the harness's R3 rule rejects its turn", async () => {
  const { assertTwoParts } = await import("./spec.ts");
  assert.doesNotThrow(() => assertTwoParts("## Part A (first agent)\nx\n## Part B (second agent)\ny"));
  assert.throws(() => assertTwoParts("# Phase 1\nbuild everything"), (e: unknown) => e instanceof StageError && /Part A.*Part B/.test(e.message));
  assert.throws(() => assertTwoParts("## Part A\nonly one half"), StageError);
  assert.match(buildSpecPrompt({ prdMarkdown: "P", acceptanceCriteria: [], reportMarkdown: "R", docs, flaggedClaims: [] }), /EXECUTION MODEL: each build phase is carried out by TWO coding agents[\s\S]*Part A[\s\S]*Part B/);

  // a reply without the parts is retried once with the problem quoted; two such replies fail loudly
  const noParts = FAKE_SPEC_REPLY.replace(/## Part A[\s\S]*?(?=## Documentation sources)/, "");
  const repoDir = await tempGitRepo();
  const s = scriptedTextCall([noParts, FAKE_SPEC_REPLY]);
  await runSpecStage({ ...base(), repoDir, textCall: s.call });
  assert.equal(s.requests.length, 2);
  assert.match(s.requests[1]?.req.prompt ?? "", /YOUR PREVIOUS REPLY WAS REJECTED[\s\S]*Part A/);
  await assert.rejects(runSpecStage({ ...base(), repoDir, textCall: scriptedTextCall([noParts, noParts]).call }), (e: unknown) => e instanceof StageError && /Part A/.test(e.message));
});

test("the spec author is told the PRD's 'Original request (authoritative)' section is the person's own wording and wins over the summary above it", () => {
  const p = buildSpecPrompt({ prdMarkdown: "P", acceptanceCriteria: [], reportMarkdown: "R", docs, flaggedClaims: [] });
  assert.match(p, /Original request \(authoritative\)' section, that is the person's own wording/);
  assert.match(p, /MUST appear in the spec exactly as stated/);
  assert.match(p, /the original request wins/);
});

test("AC26: a spec that leaves a criterion unmapped is retried once naming only the ID; a second identical reply fails; a long mapped spec passes", async () => {
  const unmappedAc2 = FAKE_SPEC_REPLY.replace("- AC2: a missing file prints an error and exits non-zero (Part B test)\n", "");
  const repoDir = await tempGitRepo();
  const s = scriptedTextCall([unmappedAc2, FAKE_SPEC_REPLY]);
  await runSpecStage({ ...base(), repoDir, textCall: s.call });
  assert.equal(s.requests.length, 2);
  const retry = s.requests[1]?.req.prompt ?? "";
  assert.match(retry, /YOUR PREVIOUS REPLY WAS REJECTED[\s\S]*AC2/);
  assert.doesNotMatch(retry.split("=== YOUR PREVIOUS REPLY WAS REJECTED ===")[1] ?? "", /exits non-zero/);

  await assert.rejects(
    runSpecStage({ ...base(), repoDir: await tempGitRepo(), textCall: scriptedTextCall([unmappedAc2, unmappedAc2]).call }),
    (e: unknown) => e instanceof StageError && /does not map these acceptance criteria to any phase: AC2\./.test(e.message),
  );

  const long = FAKE_SPEC_REPLY.replace("## Documentation sources", `${"Detail line for the spec body.\n".repeat(2000)}## Documentation sources`);
  await runSpecStage({ ...base(), repoDir: await tempGitRepo(), textCall: scriptedTextCall([long]).call });
});

test("AC27: the spec author and the non-final reviewer instructions ask for behaviour, interfaces, edge cases, tests, mapping and size as guidance; the final-phase branch is unchanged", async () => {
  const { buildArtifactProductionInstructions } = await import("../dispatch/prompt.ts");
  const p = buildSpecPrompt({ prdMarkdown: "P", acceptanceCriteria: [], reportMarkdown: "R", docs, flaggedClaims: [] });
  const reviewer = buildArtifactProductionInstructions("runs/x/spec/PHASE_2_SPEC.md", false);
  for (const text of [p, reviewer]) {
    assert.match(text, /behaviour, interfaces/);
    assert.match(text, /edge cases and tests/);
    assert.match(text, /Do NOT write near-code/);
    assert.match(text, /Acceptance-criteria mapping/);
    assert.match(text, /Length is guidance only/);
  }
  assert.doesNotMatch(buildArtifactProductionInstructions("runs/x/spec/PHASE_3_SPEC.md", true), /near-code/);
});

test("AC26: context.md must list every criterion at least once, even when the phase specs cover them", async () => {
  const contextMissingAc2 = FAKE_SPEC_REPLY.replace("| AC2 | 1 |\n", "");
  await assert.rejects(
    runSpecStage({ ...base(), repoDir: await tempGitRepo(), textCall: scriptedTextCall([contextMissingAc2, contextMissingAc2]).call }),
    (e: unknown) => e instanceof StageError && /context\.md does not list these acceptance criteria[\s\S]*AC2/.test(e.message),
  );
});

test("a context.md that misses mapping rows is re-asked once with the exact problem and ids; the re-ask is an event and counts as a text call", async () => {
  const contextMissingAc2 = FAKE_SPEC_REPLY.replace("| AC2 | 1 |\n", "");
  const repoDir = await tempGitRepo();
  const events = new MemoryEventSink();
  const s = scriptedTextCall([contextMissingAc2, FAKE_SPEC_REPLY]);
  const acct = new TokenAccountant();
  const r = await runSpecStage({ ...base({ events }), repoDir, textCall: accountedTextCall(s.call, acct) });
  assert.equal(s.requests.length, 2);
  const retry = (s.requests[1]?.req.prompt ?? "").split("=== YOUR PREVIOUS REPLY WAS REJECTED ===")[1] ?? "";
  assert.match(retry, /context\.md does not list these acceptance criteria in its mapping section: AC2\./);
  assert.match(retry, /complete the 'Acceptance-criteria mapping' section/);
  assert.ok(await readFile(`${repoDir}/${r.contextPath}`, "utf8"), "the corrected context.md is written");
  const reasked = events.events.filter((e) => e.event === "spec_reasked");
  assert.equal(reasked.length, 1);
  assert.match(String((reasked[0]?.data as { problem?: unknown } | undefined)?.problem), /AC2/);
  const first = s.requests[0]?.req.prompt.length ?? 0;
  const second = s.requests[1]?.req.prompt.length ?? 0;
  assert.ok(acct.breakdown().categories.spec_prd >= Math.floor((first + second) / 8), "both prompts were counted through the accounted text call");
});

test("a context.md that still misses mapping rows after the re-ask stops the stage with the same message; no third call", async () => {
  const contextMissing = FAKE_SPEC_REPLY.replace("| AC1 | 1 |\n", "").replace("| AC2 | 1 |\n", "");
  const events = new MemoryEventSink();
  const s = scriptedTextCall([contextMissing, contextMissing]);
  await assert.rejects(
    runSpecStage({ ...base({ events }), repoDir: await tempGitRepo(), textCall: s.call }),
    (e: unknown) => e instanceof StageError && e.message === "The spec could not be written: context.md does not list these acceptance criteria in its mapping section: AC1, AC2.",
  );
  assert.equal(s.requests.length, 2);
  assert.equal(events.events.filter((e) => e.event === "spec_reasked").length, 1);
});

test("a valid first spec makes no extra call and emits no re-ask event", async () => {
  const events = new MemoryEventSink();
  const s = scriptedTextCall([FAKE_SPEC_REPLY, FAKE_SPEC_REPLY]);
  await runSpecStage({ ...base({ events }), repoDir: await tempGitRepo(), textCall: s.call });
  assert.equal(s.requests.length, 1);
  assert.equal(events.events.some((e) => e.event === "spec_reasked"), false);
});

// ---- part shape: the prompts, the mechanical check and the builder/reviewer agreement ----

const LEVELS = ["light", "full"] as const;
const FILES_RULE = /exactly one line[\s\S]*'Files: <comma-separated repo-relative paths>'/;
const REFUSED = [/absolute/, /drive letter/, /backslash/, /'\.\.' segment/, /glob/, /repository root/, /manifest, a lockfile, a tsconfig\*\.json/, /runs\/ or \.osa\//];

const authorPrompt = (shape: PhaseShape) => buildSpecPrompt({ prdMarkdown: "P", acceptanceCriteria: ["a"], reportMarkdown: "R", flaggedClaims: [], docs, shape });
const rewritePrompt = (shape: PhaseShape) => buildDecisionPrompt({ prdMarkdown: "P", contextMarkdown: "C", specMarkdown: "S", alternativesText: "A", shape });

function assertShapeWording(prompt: string, shape: PhaseShape, label: string): void {
  if (shape.parts === 1) {
    assert.match(prompt, /exactly one part|exactly ONE part|as one part/i, label);
    assert.match(prompt, /no '## Part A' or '## Part B' headings|NOT write '## Part A' or '## Part B' headings/, label);
    assert.doesNotMatch(prompt, /Part A \(first agent\)|Part B \(second agent\)|TWO coding agents|two agents|genuinely separate work|in Part A/, label);
  } else {
    assert.match(prompt, /## Part A \(first agent\)/, label);
    assert.match(prompt, /## Part B \(second agent\)/, label);
  }
  if (shape.requireFiles) {
    assert.match(prompt, FILES_RULE, label);
    assert.ok(prompt.includes(`write this line on its own: ${NOT_INDEPENDENT_LINE}`), label);
    for (const rule of REFUSED) assert.match(prompt, rule, label);
    assert.match(prompt, /Only when the parts are not independent[^\n]*what depends on it in Part B/, label);
    assert.doesNotMatch(prompt, /and tests\. Put the core implementation in Part A/, label);
  } else {
    assert.doesNotMatch(prompt, /Files:|Parts are not independent/, label);
  }
}

test("phaseShape: light is one builder and one part; full is two; Files is required only for full with parallel on", () => {
  assert.deepEqual(phaseShape({ level: "light", parallelEnabled: false }), { builderTurns: 1, parts: 1, requireFiles: false });
  assert.deepEqual(phaseShape({ level: "light", parallelEnabled: true }), { builderTurns: 1, parts: 1, requireFiles: false });
  assert.deepEqual(phaseShape({ level: "full", parallelEnabled: false }), { builderTurns: 2, parts: 2, requireFiles: false });
  assert.deepEqual(phaseShape({ level: "full", parallelEnabled: true }), { builderTurns: 2, parts: 2, requireFiles: true });
});

test("the spec author and architecture rewrite prompts ask for the shape's part count and Files rule, in all four combinations", () => {
  for (const level of LEVELS) {
    for (const parallelEnabled of [false, true]) {
      const shape = phaseShape({ level, parallelEnabled });
      assertShapeWording(authorPrompt(shape), shape, `author ${level} parallel=${String(parallelEnabled)}`);
      assertShapeWording(rewritePrompt(shape), shape, `rewrite ${level} parallel=${String(parallelEnabled)}`);
    }
  }
});

test("without a shape the author prompt is the full, parallel-off one; the light phase cap does not decide the shape", () => {
  const input = { prdMarkdown: "P", acceptanceCriteria: ["a"], reportMarkdown: "R", flaggedClaims: [] as string[], docs };
  // The untrusted-data fence carries a random id on every call.
  const unfenced = (prompt: string) => prompt.replace(/(UNTRUSTED-DATA )[0-9a-f]+/g, "$1id");
  assert.equal(unfenced(buildSpecPrompt(input)), unfenced(buildSpecPrompt({ ...input, shape: phaseShape({ level: "full", parallelEnabled: false }) })));
  assert.match(buildSpecPrompt({ ...input, maxPhases: 2 }), /## Part B \(second agent\)/);
});

test("assertPartCount: one part rejects only a level-2 Part A or Part B heading outside code fences; two parts are as before", () => {
  const one = phaseShape({ level: "light", parallelEnabled: false });
  for (const bad of ["## Part A (first agent)\nx", "x\r\n## Part B\r\ny", "```\ncode\n```\n## part a\n"]) {
    assert.throws(() => assertPartCount(bad, one), (e: unknown) => e instanceof StageError && /exactly one part, with no '## Part A' or '## Part B'/.test(e.message), bad);
  }
  for (const good of ["Part A is mentioned in prose.", "### Part A\nsub", "```\n## Part A\n```\n", "~~~~md\n~~~\n## Part B\n~~~~\n", "## Particulars"]) {
    assert.doesNotThrow(() => assertPartCount(good, one), good);
  }
  const two = phaseShape({ level: "full", parallelEnabled: true });
  assert.throws(() => assertPartCount("## Part A\nonly", two), StageError);
  assert.doesNotThrow(() => assertPartCount("## Part A\nx\n## Part B\ny", two), "no Files lines are needed at the spec stage");
});

test("a light spec stage retries a split reply once, saying exactly one part is required, and accepts the one-part reply", async () => {
  const repoDir = await tempGitRepo();
  const model = scriptedTextCall([FAKE_SPEC_REPLY, FAKE_LIGHT_SPEC_REPLY]);
  await runSpecStage({ ...base({ shape: phaseShape({ level: "light", parallelEnabled: false }) }), repoDir, textCall: model.call });
  assert.equal(model.requests.length, 2);
  assert.match(model.requests[1]?.req.prompt ?? "", /PREVIOUS REPLY WAS REJECTED[\s\S]*exactly one part, with no '## Part A' or '## Part B' headings/);
  await assert.rejects(runSpecStage({ ...base({ shape: phaseShape({ level: "light", parallelEnabled: false }) }), repoDir, textCall: scriptedTextCall([FAKE_SPEC_REPLY]).call }), StageError);
});

test("the architecture rewrite of a one-part spec rejects a Part A / Part B revision", () => {
  const reply = ["=== ARCHITECTURE_DECISION ===", "Chosen: Streaming", "Why: better.", "=== CONTEXT.MD ===", "c", "=== PHASE_1_SPEC.MD ===", "## Part A\nx\n## Part B\ny"].join("\n");
  assert.throws(() => parseDecisionReply(reply, ["Streaming"], phaseShape({ level: "light", parallelEnabled: false })), StageError);
  assert.doesNotThrow(() => parseDecisionReply(reply, ["Streaming"]));
});

test("the spec, builder and reviewer prompts agree on the part count in all four combinations", () => {
  const prior = { schema_version: 1, status: "completed", spec_ref: { path: "s.md", sha256: "0".repeat(64) }, work_done: "w", next_steps: [], open_questions: [], artifacts_written: [] } as unknown as HandoffRecord;
  const common = { specRepoRelPath: "s.md", handoffAbsPath: "/h.json", babyPrdRepoRelPath: "p.md", contextRepoRelPath: "c.md", retryNote: null };
  for (const level of LEVELS) {
    for (const parallelEnabled of [false, true]) {
      const shape = phaseShape({ level, parallelEnabled });
      const sole = shape.builderTurns === 1;
      const label = `${level} parallel=${String(parallelEnabled)}`;
      assertShapeWording(authorPrompt(shape), shape, label);
      const builder = buildExecutorPrompt({ ...common, role: "executor", priorRecord: null, builder: { position: "first", partSplit: shape.parts === 2, ...(sole ? { sole: true } : {}) } });
      assert.equal(/you are the ONLY builder turn/.test(builder), sole, label);
      assert.equal(/the FIRST of the two builder turns/.test(builder), !sole, label);
      const reviewer = buildReviewerPrompt({ ...common, priorRecord: prior, diff: "", expectedArtifactPath: "next.md", isFinalPhase: true, assignment: { sole, partSplit: shape.parts === 2 } });
      assert.equal(/this phase had ONE builder, so it is one part/.test(reviewer), sole, label);
      assert.equal(/this phase has two parts and two builders/.test(reviewer), !sole, label);
    }
  }
});

test("with parallel parts possible, the spec stage completes whatever the reply declares; the saved spec decides parallel or sequential", async () => {
  const shape = phaseShape({ level: "full", parallelEnabled: true });
  const declaring = (a: string, b: string) =>
    FAKE_SPEC_REPLY.replace("## Part A (first agent)\n", `## Contract between parts\nPart A provides what Part B uses.\n\n## Part A (first agent)\n${a}\n`).replace("## Part B (second agent)\n", `## Part B (second agent)\n${b}\n`);
  for (const [label, reply, parallel] of [
    ["no Files lines", FAKE_SPEC_REPLY, false],
    ["overlapping paths", declaring("Files: src/a.ts", "Files: src/a.ts"), false],
    ["two Files lines in one part", declaring("Files: src/a.ts\nFiles: src/c.ts", "Files: src/b.ts"), false],
    ["an unreadable path", declaring("Files: ../a.ts", "Files: src/b.ts"), false],
    ["one Files line in each part", declaring("Files: src/a.ts", "Files: src/b.ts"), true],
  ] as const) {
    const repoDir = await tempGitRepo();
    const model = scriptedTextCall([reply, reply]);
    const result = await runSpecStage({ ...base({ shape }), repoDir, textCall: model.call });
    // A refused declaration is sent back once; a reply that is still refused is used as it is, and the stage completes.
    assert.equal(model.requests.length, parallel ? 1 : 2, `${label}: ${parallel ? "accepted at the first reply" : "asked once more, then used as it is"}`);
    assert.match(model.requests[0]?.req.prompt ?? "", /'Files: <comma-separated/, label);
    const plan = planPartSplit(await readFile(`${repoDir}/${result.specPath}`, "utf8"));
    assert.equal(plan.parallel, parallel, label);
    if (!plan.parallel) assert.ok(plan.reason.length > 0, label);
  }
});

// ---- parallel parts: one re-ask for a fixable declaration ----
const PAR_SHAPE = phaseShape({ level: "full", parallelEnabled: true });
const CONTRACT = "## Contract between parts\nPart A exports countWords(text); Part B calls it. Part A owns it.\n\n";
const withParts = (partA: string, partB: string): string =>
  FAKE_SPEC_REPLY.replace("## Part A (first agent)\n", `${CONTRACT}## Part A (first agent)\n`).replace("Implement countWords and the CLI entry point.", partA).replace("Add edge-case tests, error handling for missing files, and the README.", partB);
const GOOD_PARTS = withParts("Implement countWords.\nFiles: src/count.ts, src/count.test.ts", "Add the CLI.\nFiles: src/cli.ts, src/cli.test.ts");
const SHARED_PARTS = withParts("Implement countWords.\nFiles: src/count.ts, package.json", "Add the CLI.\nFiles: src/cli.ts");
const NO_FILES = withParts("Implement countWords.", "Add the CLI.");
const NO_CONTRACT = GOOD_PARTS.replace(CONTRACT, "");

test("spec prompt with parallel on: shared files, files that need no change, only created/changed files, and when 'not independent' is allowed", () => {
  const p = buildSpecPrompt({ prdMarkdown: "P", acceptanceCriteria: ["a"], reportMarkdown: "R", flaggedClaims: [], docs, shape: PAR_SHAPE });
  assert.match(p, /ONLY the files the part will create or change/);
  assert.match(p, /never name package\.json[^\n]*tsconfig\*\.json[^\n]*runs\/ or \.osa\//);
  assert.match(p, /already exists in the repository and needs no change must simply not be listed/);
  assert.match(p, /Reason: <one line saying why>/);
  assert.match(p, /ONLY when one part truly needs the other's code or both must change the same file/);
});

test("runSpecStage with parallel on: a shared file named by a part is sent back once with the exact reason, and the corrected spec is used", async () => {
  const repoDir = await tempGitRepo();
  const events = new MemoryEventSink();
  const { call, requests } = scriptedTextCall([SHARED_PARTS, GOOD_PARTS]);
  const r = await runSpecStage({ ...base({ events }), repoDir, textCall: call, shape: PAR_SHAPE });
  assert.equal(requests.length, 2);
  assert.match(requests[1]?.req.prompt ?? "", /YOUR PREVIOUS REPLY WAS REJECTED[\s\S]*Part A names a shared file \(package\.json\)/);
  const spec = await readFile(`${repoDir}/${r.specPath}`, "utf8");
  assert.equal(planPartSplit(spec).parallel, true, "the swarm engages after the second reply");
  assert.ok(events.events.some((e) => e.event === "spec_declaration_reasked"));
});

test("runSpecStage with parallel on: a missing Files line is re-asked once; if the second reply is still refused the draft stands and the stage does not fail", async () => {
  const repoDir = await tempGitRepo();
  const { call, requests } = scriptedTextCall([NO_FILES, NO_FILES]);
  const r = await runSpecStage({ ...base(), repoDir, textCall: call, shape: PAR_SHAPE });
  assert.equal(requests.length, 2, "asked once more, never twice");
  assert.match(requests[1]?.req.prompt ?? "", /Part A has no 'Files:' line/);
  assert.equal(planPartSplit(await readFile(`${repoDir}/${r.specPath}`, "utf8")).parallel, false);
});

test("runSpecStage with parallel on: a split spec without a contract section is sent back once with the reason, and the corrected spec is used", async () => {
  const repoDir = await tempGitRepo();
  const { call, requests } = scriptedTextCall([NO_CONTRACT, GOOD_PARTS]);
  const r = await runSpecStage({ ...base(), repoDir, textCall: call, shape: PAR_SHAPE });
  assert.equal(requests.length, 2);
  assert.match(requests[1]?.req.prompt ?? "", /no '## Contract between parts' section/);
  const saved = await readFile(`${repoDir}/${r.specPath}`, "utf8");
  assert.equal(hasContractSection(saved), true);
  assert.equal(planPartSplit(saved).parallel, true);
});

test("runSpecStage with parallel on: a contract that is still missing after the one re-ask is used as it is, never fails the stage, and the build stays sequential", async () => {
  const repoDir = await tempGitRepo();
  const { call, requests } = scriptedTextCall([NO_CONTRACT, NO_CONTRACT]);
  const r = await runSpecStage({ ...base(), repoDir, textCall: call, shape: PAR_SHAPE });
  assert.equal(requests.length, 2, "asked once more, never twice");
  const saved = await readFile(`${repoDir}/${r.specPath}`, "utf8");
  assert.equal(hasContractSection(saved), false);
});

test("the spec prompts with parallel on ask for the contract section; with parallel off they do not", () => {
  const on = buildSpecPrompt({ prdMarkdown: "P", acceptanceCriteria: ["a"], reportMarkdown: "R", flaggedClaims: [], docs, shape: PAR_SHAPE });
  assert.match(on, /## Contract between parts/);
  assert.match(on, /which part\s+owns each one/);
  const off = buildSpecPrompt({ prdMarkdown: "P", acceptanceCriteria: ["a"], reportMarkdown: "R", flaggedClaims: [], docs });
  assert.doesNotMatch(off, /Contract between parts/);
  const decision = buildDecisionPrompt({ prdMarkdown: "P", contextMarkdown: "C", specMarkdown: "S", alternativesText: "A", shape: PAR_SHAPE });
  assert.match(decision, /## Contract between parts/);
});

test("runSpecStage with parallel on: a re-ask whose reply is unusable keeps the first draft", async () => {
  const repoDir = await tempGitRepo();
  const { call, requests } = scriptedTextCall([NO_FILES, "not a spec at all"]);
  const r = await runSpecStage({ ...base(), repoDir, textCall: call, shape: PAR_SHAPE });
  assert.equal(requests.length, 2);
  assert.match(await readFile(`${repoDir}/${r.specPath}`, "utf8"), /Implement countWords\./);
});

test("runSpecStage with parallel on: 'Parts are not independent.' with a reason is respected, with no re-ask; without a reason it is asked once", async () => {
  const withReason = withParts("Implement countWords.\nParts are not independent.\nReason: Part B imports countWords from Part A.", "Add the CLI.");
  const repoDir = await tempGitRepo();
  const first = scriptedTextCall([withReason]);
  await runSpecStage({ ...base(), repoDir, textCall: first.call, shape: PAR_SHAPE });
  assert.equal(first.requests.length, 1);
  const noReason = withParts("Implement countWords.\nParts are not independent.", "Add the CLI.");
  const second = scriptedTextCall([noReason, GOOD_PARTS]);
  const r = await runSpecStage({ ...base(), repoDir: await tempGitRepo(), textCall: second.call, shape: PAR_SHAPE });
  assert.equal(second.requests.length, 2);
  assert.match(second.requests[1]?.req.prompt ?? "", /without a reason/);
  assert.ok(r.specPath.length > 0);
});

test("runSpecStage with parallel off: nothing about the declaration is checked or re-asked", async () => {
  const { call, requests } = scriptedTextCall([NO_FILES]);
  await runSpecStage({ ...base(), repoDir: await tempGitRepo(), textCall: call });
  assert.equal(requests.length, 1);
});

test("the spec author prompt shows the mapping table with only the id in the first cell and only the phase in the second", () => {
  const p = buildSpecPrompt({ prdMarkdown: "P", acceptanceCriteria: ["a", "b", "c"], reportMarkdown: "R", docs, flaggedClaims: [] });
  assert.match(p, /first cell of each row holds ONLY the criterion id/);
  assert.match(p, /second cell holds ONLY the phase number/);
  assert.match(p, /Put descriptions and notes in the spec's own sections/);
  assert.match(p, /\| AC1 \| 1 \|\n  \| AC2 \| 1 \|\n  \| AC3 \| 2 \|/);
});

test("a context.md whose mapping rows carry descriptions and phase notes (the r4-csv writer's rows) is accepted; a criterion left out is still refused", async () => {
  const described = FAKE_SPEC_REPLY.replace("| AC1 | 1 |", "| AC1 Button labelled \"Export CSV\" | 1 (Part B) |").replace("| AC2 | 1 |", "| AC2: Click downloads a .csv file | Phase 1 (Part A helper, Part B wiring) |");
  const repoDir = await tempGitRepo();
  const ok = await runSpecStage({ ...base(), repoDir, textCall: scriptedTextCall([described]).call });
  assert.match(await readFile(`${repoDir}/${ok.contextPath}`, "utf8"), /AC1 Button labelled/);
  const dropped = described.replace(/\| AC2: .*\n/, "");
  await assert.rejects(
    runSpecStage({ ...base(), repoDir: await tempGitRepo(), textCall: scriptedTextCall([dropped, dropped]).call }),
    (e: unknown) => e instanceof StageError && /context\.md does not list these acceptance criteria in its mapping section: AC2\./.test(e.message),
  );
});
