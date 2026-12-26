import { test } from "node:test";
import assert from "node:assert/strict";
import { renderLiveLine } from "./live-view.ts";
import type { LiveTurnView } from "./live-view.ts";
import { nowWords, purposeWords, spell } from "./turn-words.ts";

const T0 = Date.parse("2026-12-09T10:00:00.000Z");
const view = (over: Partial<LiveTurnView> = {}): LiveTurnView => ({
  turn_id: "call/1", role: "call", part: null, provider: "claude-code", started_at: "2026-12-09T10:00:00.000Z", last_activity_at: "2026-12-09T10:00:00.000Z", tool_calls: 0, last_action: null,
  files_touched: [], bytes_received: 0, quiet: false, last_event: null, purpose: "spec", about: null, model: null, doing: null, doing_since: "2026-12-09T10:00:00.000Z", written: 0, steps: [], note: null, ...over,
});
const at = (over: Partial<LiveTurnView>, seconds: number): string => nowWords(view(over), T0 + seconds * 1000);

test("every call of a run has a name in plain words", () => {
  const name = (purpose: string, about: string | null = null): string | null => purposeWords({ purpose, about });
  assert.equal(name("research:node", "Official documentation: Node.js"), "Researching: reads the documentation of Node.js");
  assert.equal(name("research:prior-art", "Prior art"), "Researching: Prior art");
  assert.equal(name("research:prior-art"), "Researching: prior-art");
  assert.equal(name("spec-debate:attack", "D2"), "Debate, AI 2: looks for faults in another plan");
  assert.equal(name("step14-summary-3"), "Summing up phase 3");
  assert.equal(name("tests", "after phase 1"), "Running the tests after phase 1");
  assert.equal(name("something-new"), "Working (something-new)");
  for (const p of ["intake", "spec", "spec-merge", "red-team", "implication", "fidelity", "lateral-architecture", "architecture-decision", "research-crosscheck", "github-lookup-summary", "plain-choices", "application", "premortem", "provider-probe"]) assert.doesNotMatch(name(p) as string, /^Working/, p);
  assert.equal(purposeWords({ purpose: null, about: null }), null);
});

test("what a turn does now; a silence says how long it lasts, in steps that do not flood a chat", () => {
  assert.equal(at({}, 3), "starting");
  assert.equal(at({}, 47), "working for 40 s, no news from the AI tool");
  assert.equal(at({ last_event: "metadata" }, 47), "working for 40 s");
  assert.equal(at({ doing: "tool", last_action: "running npm test" }, 5), "running npm test");
  assert.equal(at({ doing: "tool", last_action: "running npm test" }, 135), "running npm test, for 2 min");
  assert.equal(at({ doing: "thinking" }, 5), "thinking");
  assert.equal(at({ doing: "thinking", steps: ["reading a.ts"], last_action: "reading a.ts" }, 5), "reading a.ts");
  assert.equal(at({ doing: "thinking", steps: ["reading a.ts"] }, 200), "thinking for 3 min");
  assert.equal(at({ doing: "writing", last_action: "writing reply", written: 3456 }, 60), "writing its answer, 3,400 characters so far");
  assert.equal(at({ doing: "writing", last_action: "writing src/a.ts", written: 220 }, 60), "writing src/a.ts, 200 characters so far");
  assert.equal(at({ purpose: "tests", last_action: "running, 3 passed, 0 failed so far" }, 95), "running, 3 passed, 0 failed so far, for 1 min 30 s");
  const said = new Set(Array.from({ length: 1200 }, (_, s) => at({ doing: "thinking" }, s)));
  assert.ok(said.size <= 45, `${String(said.size)} changes in 20 minutes`);
  assert.deepEqual([0, 59, 60, 200, 3600, 3900].map(spell), ["less than 1 s", "59 s", "1 min", "3 min 20 s", "1 h", "1 h 5 min"]);
});

test("`watch` shows the same words", () => {
  assert.equal(renderLiveLine(view({ doing: "thinking", note: "I compare both.", tool_calls: 2, steps: ["reading a.ts"] }), T0 + 42_000), 'claude-code | Writing the spec | 42s | thinking for 40 s | 2 tool calls | "I compare both."');
  assert.equal(renderLiveLine(view({ provider: "", purpose: "tests", about: "after phase 1", last_action: "running, 3 passed, 1 failed so far", doing: "tool" }), T0 + 5_000), "Running the tests after phase 1 | 5s | running, 3 passed, 1 failed so far");
});
