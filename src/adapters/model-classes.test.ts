import assert from "node:assert/strict";
import { test } from "node:test";
import { cheapestModel } from "../code-index/rewrite-seat.ts";
import { chooseReviewerSeat, independenceOf } from "../domain/independence.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import { planSeats } from "../osa/seats.ts";
import { classifyModel, classifyModelName, knownModels, compareModels, isDearer } from "./model-classes.ts";

test("classifyModelName: family and capability band from the model's own name, wherever it is reached from", () => {
  assert.deepEqual(classifyModelName("claude-opus-4-8"), { family: "claude", band: "high" });
  assert.deepEqual(classifyModelName("anthropic/claude-sonnet-5-5"), { family: "claude", band: "mid" });
  assert.deepEqual(classifyModelName("claude-haiku-5-5"), { family: "claude", band: "low" });
  assert.deepEqual(classifyModelName("claude-fable-5-1"), { family: "claude", band: "high" });
  assert.deepEqual(classifyModelName("opus"), { family: "claude", band: "high" }, "the CLI's short alias");
  assert.deepEqual(classifyModelName("sonnet"), { family: "claude", band: "mid" });
  assert.deepEqual(classifyModelName("gpt-6-luna"), { family: "gpt", band: "mid" });
  assert.deepEqual(classifyModelName("openai/gpt-5.5-mini"), { family: "gpt", band: "low" });
  assert.deepEqual(classifyModelName("gpt-5-pro"), { family: "gpt", band: "high" });
  assert.deepEqual(classifyModelName("o3"), { family: "gpt", band: "high" });
  assert.deepEqual(classifyModelName("google/gemini-3-pro"), { family: "gemini", band: "high" });
  assert.deepEqual(classifyModelName("gemini-3-flash"), { family: "gemini", band: "mid" });
  assert.deepEqual(classifyModelName("opencode/deepseek-v4.1-flash-free"), { family: "deepseek", band: "low" });
  assert.deepEqual(classifyModelName("opencode/nemotron-3.5-lightning-free"), { family: "nemotron", band: "low" });
  assert.deepEqual(classifyModelName("opencode/big-pickle"), { family: "unknown", band: "unknown" }, "an unrecognised name is unknown, never an error");
  assert.deepEqual(classifyModelName("anthropic/claude-opus-5#high"), { family: "claude", band: "high" }, "a #variant suffix is ignored");
});

test("classifyModel: an explicit model is classified by name; a default model only by what the provider is known to serve", () => {
  assert.deepEqual(classifyModel({ provider: "opencode-cli", model: "anthropic/claude-opus-4-8" }), { family: "claude", band: "high" });
  assert.deepEqual(classifyModel({ provider: "claude-code", model: null }), { family: "claude", band: "unknown" });
  assert.deepEqual(classifyModel({ provider: "codex-cli", model: null }), { family: "gpt", band: "unknown" });
  assert.deepEqual(classifyModel({ provider: "opencode-cli", model: null }), { family: "unknown", band: "unknown" }, "a router serves any vendor");
});

test("a person with ONE provider still gets a more independent reviewer: Claude Code alone offers a different capability class", () => {
  const seats = knownModels("claude-code").map((model) => ({ provider: "claude-code" as const, model }));
  assert.ok(seats.length >= 2, "Claude Code's own aliases give more than one model");
  const author = { provider: "claude-code" as const, model: "sonnet" };
  const pick = chooseReviewerSeat(author, seats, classifyModel);
  assert.deepEqual(pick, { seat: { provider: "claude-code", model: "opus" }, level: "different-class" });
  assert.equal(independenceOf(author, { provider: "codex-cli", model: null }, classifyModel), "different-family");
  assert.deepEqual(knownModels("codex-cli"), [], "no stable aliases: its models are named in the config");
});

test("Kiro CLI model ids are recognised by their vendor's name", () => {
  assert.deepEqual(classifyModelName("claude-opus-5.5"), { family: "claude", band: "high" });
  assert.deepEqual(classifyModelName("claude-sonnet-5.5"), { family: "claude", band: "mid" });
  assert.deepEqual(classifyModelName("claude-haiku-5.5"), { family: "claude", band: "low" });
  assert.equal(classifyModelName("gpt-5.6-sol").family, "gpt");
  assert.equal(classifyModelName("gpt-5.6-luna").family, "gpt");
  assert.deepEqual(classifyModelName("grok-4.7"), { family: "grok", band: "high" });
  assert.equal(classifyModelName("deepseek-3.2").family, "deepseek");
  assert.equal(classifyModelName("glm-5").family, "glm");
  assert.equal(classifyModelName("qwen3-coder-next").family, "qwen");
  assert.equal(classifyModelName("minimax-m2.5").family, "minimax");
  assert.equal(classifyModelName("kimi-k3").family, "kimi");
  assert.deepEqual(classifyModelName("auto"), { family: "unknown", band: "unknown" }, "Kiro's own chooser is not a model family");
});

test("knownModels('kiro-cli') is a small list of stable models from two families, and never kimi-k3", () => {
  const known = knownModels("kiro-cli");
  assert.deepEqual(known, ["claude-sonnet-5.5", "gpt-5.6-terra"]);
  assert.ok(!known.includes("kimi-k3"));
  assert.ok(!known.includes("auto"));
});

test("a Claude model reached through Kiro CLI is the same family as Claude Code: never a different-family reviewer", () => {
  const kiroClaude = { provider: "kiro-cli" as const, model: "claude-sonnet-5.5" };
  const claudeCodeDefault = { provider: "claude-code" as const, model: null };
  const claudeCodeOpus = { provider: "claude-code" as const, model: "opus" };
  const kiroClaudeOpus = { provider: "kiro-cli" as const, model: "claude-opus-5.5" };
  assert.notEqual(independenceOf(claudeCodeDefault, kiroClaude, classifyModel), "different-family");
  assert.notEqual(independenceOf(claudeCodeDefault, kiroClaude, classifyModel), "different-provider");
  assert.notEqual(independenceOf(claudeCodeOpus, kiroClaudeOpus, classifyModel), "different-family");
  assert.equal(independenceOf(kiroClaude, claudeCodeOpus, classifyModel), independenceOf(claudeCodeOpus, kiroClaude, classifyModel), "symmetric");
  assert.equal(independenceOf({ provider: "kiro-cli", model: "gpt-5.6-terra" }, claudeCodeOpus, classifyModel), "different-family", "a GPT model through Kiro is a different family from Claude");
});

test("a Kiro seat on its default model is unclassified, so the ladder says so rather than guessing a family", () => {
  assert.deepEqual(classifyModel({ provider: "kiro-cli", model: null }), { family: "unknown", band: "unknown" });
});

test("kimi-k3 stays eligible for automatic choice on Kiro: its Excluded Model flag does not remove it", () => {
  const config = OsaConfig.parse({});
  const plan = planSeats({ config, pairSet: false, healthy: ["kiro-cli"], discovered: { "kiro-cli": ["kimi-k3"] } });
  assert.ok(plan.candidates.some((s) => s.model === "kimi-k3"), JSON.stringify(plan.candidates));
  assert.ok(plan.seatModels.includes("kimi-k3"), JSON.stringify(plan.seatModels));
});

test("automatic selection among Kiro's models offers kimi-k3 alongside the others and still picks a different model for the reviewer", () => {
  const config = OsaConfig.parse({});
  const plan = planSeats({ config, pairSet: false, healthy: ["kiro-cli"], discovered: { "kiro-cli": ["kimi-k3", "claude-opus-5.5", "claude-haiku-5.5"] } });
  assert.ok(plan.candidates.some((s) => s.model === "kimi-k3"), JSON.stringify(plan.candidates));
  assert.ok(plan.candidates.some((s) => s.model === "claude-opus-5.5"));
});

test("automatic rewrite model picks the cheapest KNOWN band: kimi-k3 has no known band, so it is not the cheapest", () => {
  assert.equal(cheapestModel("kiro-cli", ["kimi-k3"]), null);
  assert.equal(cheapestModel("kiro-cli", ["kimi-k3", "claude-haiku-5.5"]), "claude-haiku-5.5");
});

test("an explicitly named kimi-k3 still works: a seat that names it in osa.config.json keeps it", () => {
  const config = OsaConfig.parse({ providers: { pair: ["kiro-cli", "kiro-cli"], seatModels: ["kimi-k3", null] } });
  const plan = planSeats({ config, pairSet: true, healthy: ["kiro-cli"] });
  assert.equal(plan.seatModels[0], "kimi-k3");
});

test("compareModels tells which seats reach the same model, whichever provider they go through, and says when names cannot tell", () => {
  const seat = (provider: "claude-code" | "kiro-cli" | "codex-cli" | "opencode-cli", model: string | null) => ({ provider, model });
  const cases: [ReturnType<typeof seat>, ReturnType<typeof seat>, string][] = [
    [seat("claude-code", "opus"), seat("claude-code", "sonnet"), "different"],
    [seat("claude-code", "opus"), seat("claude-code", "Opus"), "same"],
    [seat("claude-code", "claude-opus-4-8[1m]"), seat("kiro-cli", "claude-opus-4.8"), "same"],
    [seat("claude-code", "claude-sonnet-4-5-20250929"), seat("opencode-cli", "anthropic/claude-sonnet-4.5#high"), "same"],
    [seat("claude-code", "claude-opus-4-8"), seat("claude-code", "claude-opus-5-5"), "different"],
    [seat("claude-code", "sonnet"), seat("kiro-cli", "claude-sonnet-5.5"), "same"],
    [seat("claude-code", "opus"), seat("claude-code", "claude-opus-4-8"), "unknown"],
    [seat("codex-cli", "gpt-5.6"), seat("codex-cli", "gpt-5.6-mini"), "different"],
    [seat("codex-cli", "gpt-5.6"), seat("opencode-cli", "openai/gpt-5.6"), "same"],
    [seat("claude-code", null), seat("claude-code", null), "same"],
    [seat("claude-code", null), seat("claude-code", "default"), "same"],
    [seat("claude-code", null), seat("claude-code", "opus"), "unknown"],
    [seat("claude-code", null), seat("codex-cli", null), "different"],
    [seat("claude-code", null), seat("kiro-cli", null), "unknown"],
  ];
  for (const [a, b, want] of cases) {
    assert.equal(compareModels(a, b), want, JSON.stringify([a, b]));
    assert.equal(compareModels(b, a), want, `symmetric: ${JSON.stringify([a, b])}`);
  }
});

test("isDearer knows the order of Claude's lines and of the bands inside one family, and does not guess across families", () => {
  assert.equal(isDearer("fable", "opus"), true, "both are in the top band, but not at one price");
  assert.equal(isDearer("opus", "claude-fable-5"), false);
  assert.equal(isDearer("sonnet", "sonnet"), false);
  assert.equal(isDearer("haiku", null), false);
  assert.equal(isDearer("sonnet", null), null);
  assert.equal(isDearer("gpt-9-mini", "gpt-9"), false);
  assert.equal(isDearer("gpt-9-pro", "gpt-9"), true);
  assert.equal(isDearer("gpt-9", "gpt-8"), null);
  assert.equal(isDearer("gpt-5.6-terra", "claude-sonnet-5.5"), null);
});
