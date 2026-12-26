import assert from "node:assert/strict";
import { test } from "node:test";
import { namedModel } from "../adapters/model-words.ts";
import { isRemark, parseGateReply, parsePlanReply, speaksOfApproval } from "./prompt.ts";
import { readRoleWords } from "./role-words.ts";

const claude = (model: string): { provider: string; model: string } => ({ provider: "claude-code", model });

test("the words of the first real use name both roles, and what is left says go", () => {
  const w = readRoleWords("use sonnet 5.5 for reviewer and haiku for builder, go!");
  assert.deepEqual(w.roles, { reviewer: claude("claude-sonnet-5-5"), builder: claude("haiku") });
  assert.equal(w.rest, "go!");
  assert.deepEqual([w.unknown, w.unclear], [[], []]);
});

test("the ways to say who does what", () => {
  const cases: readonly (readonly [string, string, string])[] = [
    ["use haiku for the builder", "builder", "haiku"], ["sonnet 5.5 reviews", "reviewer", "claude-sonnet-5-5"], ["opus for planning", "planner", "opus"], ["Opus as the reviewer.", "reviewer", "opus"],
    ["builder: haiku", "builder", "haiku"], ["the reviewer should be opus", "reviewer", "opus"], ["review with opus", "reviewer", "opus"], ["haiku should do the building", "builder", "haiku"],
    ["please use opus for the research too", "researcher", "opus"], ["ok, let haiku build", "builder", "haiku"],
  ];
  for (const [text, role, model] of cases) assert.deepEqual(readRoleWords(text).roles, { [role]: claude(model) }, text);
  assert.deepEqual(readRoleWords("codex builds").roles, { builder: { provider: "codex-cli", model: null } });
});

test("the words are taken out of what is built, and the rest stays as written", () => {
  for (const t of ["make a word counter. use haiku for the builder", "make a word counter and use haiku for the builder", "make a word counter, haiku for the builder", "make a word counter with haiku as builder", "use haiku for the builder. make a word counter"]) {
    assert.equal(readRoleWords(t).rest.replace(/\.$/, ""), "make a word counter", t);
  }
  assert.equal(readRoleWords("Count words.\nuse haiku for the builder\nPrint a total.").rest, "Count words.\nPrint a total.");
});

test("a feature that speaks of models, and quoted or pasted text, name no role", () => {
  for (const t of [
    "make me an app where haiku reviews essays", "compare haiku and sonnet reviews", "use vite for the build", "use it for the build", "write a haiku generator",
    'the text says "use haiku for the builder"', "add the line `opus reviews` to the README", "> use haiku for the builder", "```\nhaiku builds\n```", "the plan says “opus for planning”",
  ]) {
    const w = readRoleWords(t);
    assert.deepEqual([w.roles, w.rest, w.unknown], [{}, t, []], t);
  }
});

test("a name KStack does not know, two names for one job, and a clause it cannot read are never a silent choice", () => {
  for (const t of ["use llama for the reviewer", "opus 9 turbo builds", "use haiku or sonnet for the builder", "haiku builds, opus builds"]) assert.equal(readRoleWords(t).unknown.length, 1, t);
  // A name KStack cannot recognise by its shape is no wish: the words stay, and are pointed out.
  for (const t of ["use zeus for the reviewer", "use hauku for builder"]) {
    const w = readRoleWords(t);
    assert.deepEqual([w.roles, w.unknown, w.rest, w.unclear], [{}, [], t, [t]], t);
  }
  // In the middle of a list of what is built, with or without a comma before "and".
  for (const t of ["compare outputs, review with gemini, export CSV", "compare outputs, review with gemini, and export CSV", "compare outputs, review with gemini and export CSV"]) {
    const w = readRoleWords(t);
    assert.deepEqual([w.roles, w.rest, w.kept], [{}, t, ["review with gemini"]], t);
  }
  for (const t of ["the reviewer is anonymous", "the builder is drag-and-drop", "the planner is optional"]) assert.deepEqual([readRoleWords(t).unknown, readRoleWords(t).unclear], [[], []], t);
  for (const t of ["don't use haiku for the builder", "maybe haiku is good for review?"]) {
    const w = readRoleWords(t);
    assert.deepEqual([w.roles, w.rest], [{}, t], t);
    assert.equal(w.unclear.length, 1, t);
  }
  // A version that may not exist has the shape of a name: it is tried before anything starts (plain-words.test.ts).
  assert.deepEqual(namedModel("sonnet 9"), claude("claude-sonnet-9"));
  assert.equal(namedModel("zeus"), null);
});

test("what means go after a plan, what approves after a spec, and what does neither", () => {
  for (const t of ["go", "go!", "Go.", "yes", "yes go", "Yes, go!", "ok go ahead", "OK, go ahead.", "start", "let's go", "Let’s go!", "yes please", "do it"]) assert.equal(parsePlanReply(t, []).kind, "go", t);
  for (const t of ["looks good", "thanks", "ok", "looks good, thanks"]) {
    assert.equal(parsePlanReply(t, []).kind, "remark", t);
    assert.equal(parseGateReply(t).kind, "unclear", t);
    assert.ok(isRemark(t), t);
  }
  for (const t of ["approve", "yes, approve", "approve and build", "Approve!", "ok approve", "approve please"]) assert.deepEqual(parseGateReply(t), { kind: "approve", code: null, acceptRisks: false, accepted: [], corrections: [] }, t);
  for (const t of ["go", "yes", "start", "approve, but rename it", "yes, approve and add tests", "> approve", '"approve"', "do not approve"]) assert.equal(parseGateReply(t).kind, "unclear", t);
  for (const t of ["> go", '"go"', "`go`", "the plan says go", "go, but add tests", "don't go"]) assert.notEqual(parsePlanReply(t, []).kind, "go", t);
  assert.ok(speaksOfApproval("approve, but rename it") && !speaksOfApproval("rename it"));
});
