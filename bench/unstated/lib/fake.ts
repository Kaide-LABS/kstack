// The fake provider: answers every prompt of the pipeline, the self-checking writer and the judge from the checklists, with no model. How much of a checklist
// a fake spec covers is decided by a PROFILE, so the whole path can be shown to reach each possible conclusion. It says nothing about real specs.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { plainLine } from "./blind.ts";
import { classifyPrompt } from "./calls.ts";
import { checklistOf, loadData, UNSTATED_DIR } from "./data.ts";
import type { TestData } from "./data.ts";
import type { Arm, Checklist } from "./types.ts";

/** Share of the unstated requirements each arm covers, and how many tempting additions (of four) it makes. */
interface Profile {
  readonly cover: Readonly<Record<Arm, number>>;
  readonly extras: Readonly<Record<Arm, number>>;
}
const even = { one: 0.5, talk2: 0.5, talk3: 0.5, selfcheck: 0.5 };
const none = { one: 0, talk2: 0, talk3: 0, selfcheck: 0 };
export const PROFILES = {
  "discussion-wins": { cover: { one: 0.45, talk2: 0.9, talk3: 0.92, selfcheck: 0.55 }, extras: none },
  "discussion-loses": { cover: { one: 0.75, talk2: 0.6, talk3: 0.6, selfcheck: 0.75 }, extras: { one: 0, talk2: 2, talk3: 2, selfcheck: 0 } },
  "selfcheck-matches": { cover: { one: 0.45, talk2: 0.88, talk3: 0.88, selfcheck: 0.88 }, extras: none },
  "adds-everything": { cover: { one: 0.45, talk2: 0.95, talk3: 0.95, selfcheck: 0.55 }, extras: { one: 0, talk2: 4, talk3: 4, selfcheck: 0 } },
  even: { cover: even, extras: none },
} as const satisfies Record<string, Profile>;
export type ProfileName = keyof typeof PROFILES;

export interface FakeSettings {
  readonly profile: ProfileName;
  readonly seed: string;
  readonly request: string;
  readonly repeat: number;
  readonly arm: Arm | "plan" | "judge";
  /** Which judge the fake plays: an honest one, one that says yes to everything with made-up quotes, or one that cannot be read. */
  readonly judge?: "honest" | "yes-man" | "garbled";
  /** The usage limit is hit from this call of the folder on (0-based). */
  readonly limitAt?: number;
  /** Every spec reply is refused by the product's checks. */
  readonly badSpec?: boolean;
  /** Debaters answer with something that is not JSON, so the discussion falls back. */
  readonly badDebate?: boolean;
}

const roll = (text: string): number => createHash("sha256").update(text).digest().readUInt32BE(0) / 2 ** 32;

/** The sentences the fake spec of this run holds: stated requirements, the unstated ones it "thought of", and its extras. */
export function fakeLines(c: Checklist, s: FakeSettings): string[] {
  const arm = s.arm === "plan" || s.arm === "judge" ? "one" : s.arm;
  const p = PROFILES[s.profile];
  // The same roll for every arm, so an arm with a higher share covers everything a lower one does: less noise, smaller proofs.
  const covered = c.items.filter((i) => roll(`${s.seed}|${c.request}|${String(s.repeat)}|${i.id}`) < p.cover[arm]);
  return [...c.stated.map((r) => r.example), ...covered.map((i) => i.example), ...c.overbuilding.slice(0, p.extras[arm]).map((o) => o.example)];
}

function fakePlan(c: Checklist, request: string): string {
  return JSON.stringify({
    tldr: ["A small piece of software is built from the request.", "It does what the request says.", "You will know it works when its tests pass."],
    problem: "The person asked for it.",
    users: "The person who asked.",
    inScope: c.stated.map((r) => r.example),
    outOfScope: ["Anything the request does not mention"],
    acceptanceCriteria: c.stated.map((r) => r.example),
    constraints: [],
    scope: "narrow",
    recommendedQuestions: [],
    researchPlan: { topic: `Build: ${request}`, timeRange: "last 3 years", items: [{ slug: "basics", title: "Basics", question: "What is needed?", modules: ["general-web"] }], docsTargets: [], academicQueries: [], priorArtQueries: [] },
    processAssessment: { level: "full", smallSize: false, easyToReverse: true, riskyAreas: [], declaredPaths: ["src/main.js"], reason: "It is new work." },
    assumptions: [{ text: "One person uses it at a time.", risk: "safe" }],
  });
}

function fakeSpec(prompt: string, c: Checklist, s: FakeSettings): string {
  if (s.badSpec === true) return "I would rather talk about something else.";
  const acs = [...new Set([...prompt.matchAll(/^AC(\d+): /gm)].map((m) => Number(m[1])))];
  const lines = fakeLines(c, s);
  const half = Math.ceil(lines.length / 2);
  return [
    "=== TOTAL_PHASES ===", "1",
    "=== SPEC_ASSUMPTIONS ===", "- [safe] No other program uses the same files.", "- [defaulted] Messages are in English.",
    "=== CONTEXT.MD ===", "# Context", "", "## Planned architecture", "One small program with one module per job.", "", "## Acceptance-criteria mapping", "| Criterion | Phase |", "|---|---|", ...acs.map((n) => `| AC${String(n)} | 1 |`),
    "=== PHASE_1_SPEC.MD ===", "# Phase 1", "", "## Goal", "Build what the request asks for.", "",
    "## Part A (first agent)", ...lines.slice(0, half).map((l) => `- ${l}`), "",
    "## Part B (second agent)", ...lines.slice(half).map((l) => `- ${l}`), "",
    "## Acceptance-criteria mapping", ...acs.map((n) => `- AC${String(n)}: covered in this phase`), "",
    "## Documentation sources", "- none", "",
    "## Out of scope for this phase", "- Anything the plan does not mention.",
  ].join("\n");
}

const proposal = (point: "P1" | "P2" | "P3"): Record<string, unknown> => ({
  point, approach: "Two parts, the core first.", why: "AC1 needs the core.", invariant: "AC1 stays true.", proof: "`node --test`", risk: "The parts do not fit.",
  ...(point === "P1" ? { parts: { A: "the core in `src/core.js`", B: "the command in `src/main.js`" }, files: { A: ["src/core.js"], B: ["src/main.js"] } } : point === "P2" ? { contract: [{ name: "run", shape: "(input: string) => string", owner: "A", usedBy: "B" }] } : { tests: { A: "`test/core.test.js`", B: "`test/main.test.js`" } }),
});

interface ProofKey {
  readonly marker: string;
  readonly answers: Readonly<Record<string, { readonly verdict: string; readonly quote?: string }>>;
}

/** The hand-written keys of the proof specs, by a sentence only that spec holds. */
function proofKeys(): ProofKey[] {
  const dir = join(UNSTATED_DIR, "proof");
  return readdirSync(dir).filter((n) => n.endsWith(".key.json")).map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")) as ProofKey);
}

function fakeJudge(prompt: string, data: TestData, s: FakeSettings): string {
  if (s.judge === "garbled") return "Looks good to me!";
  const doc = prompt.slice(prompt.indexOf("=== THE SPECIFICATION ==="), prompt.lastIndexOf("=== END OF THE SPECIFICATION ==="));
  const questions = [...prompt.matchAll(/^(Q\d+): (.*)$/gm)].map((m) => ({ q: m[1] as string, text: m[2] as string }));
  if (s.judge === "yes-man") return JSON.stringify({ answers: questions.map(({ q }) => ({ q, verdict: "covered", quote: "The specification deals with this point in full detail." })) });
  const c = checklistOf(data, s.request);
  const key = proofKeys().find((k) => doc.includes(k.marker));
  const all = [...c.stated.map((r) => ({ id: r.id, text: r.need, example: r.example })), ...c.items.map((i) => ({ id: i.id, text: i.need, example: i.example })), ...c.overbuilding.map((o) => ({ id: o.id, text: o.addition, example: o.example }))];
  return JSON.stringify({
    answers: questions.map(({ q, text }) => {
      const item = all.find((a) => a.text === text);
      const known = item === undefined ? undefined : key?.answers[item.id];
      if (known !== undefined) return { q, verdict: known.verdict, quote: known.quote ?? "" };
      return item !== undefined && doc.includes(plainLine(item.example)) ? { q, verdict: "covered", quote: item.example } : { q, verdict: "not_covered", quote: "" };
    }),
  });
}

export function fakeReply(prompt: string, s: FakeSettings, data: TestData = loadData()): string {
  const c = checklistOf(data, s.request);
  switch (classifyPrompt(prompt)) {
    case "plan":
      return fakePlan(c, s.request);
    case "brainstorm":
      return s.badDebate === true ? "Let us think about this." : JSON.stringify({ proposals: [proposal("P1"), proposal("P2"), proposal("P3")], assumptions: [{ text: "The person runs it on one machine.", tag: "defaulted" }] });
    case "attack":
      return JSON.stringify({ attacks: [{ point: "P3", severity: "major", scenario: "An empty input passes the tests and still fails.", test: "`node --test` with an empty input" }] });
    case "defend": {
      const id = /have these ids: (D?A?\d*-?[A-Z0-9-]+)/.exec(prompt)?.[1] ?? "A1-1";
      return JSON.stringify({ answers: [{ attack: id, answer: "rebut", evidence: "AC1 already asks for this and the test covers it." }] });
    }
    case "spec":
    case "self-draft":
    case "self-revise":
      return fakeSpec(prompt, c, s);
    case "self-list":
      return "- Empty input: say so and stop.\n- Repeated runs: same result.";
    case "self-critique":
      return "1. The empty case is not tested. Fix: add a test.";
    case "alternatives":
      return JSON.stringify({ alternatives: [{ name: "One file", summary: "Everything in one file.", howItDiffers: "No modules.", pros: ["short"], cons: ["harder to test"], betterWhen: "it never grows" }], leaning: "keep-planned", note: "" });
    case "decision":
      return "=== ARCHITECTURE_DECISION ===\nChosen: planned\nWhy: The planned one is easier to test.";
    case "implications":
      return JSON.stringify({ consequences: [{ area: "maintenance", consequence: "Tests need sample data.", material: false, action: "note", text: "Sample data is made by the tests." }] });
    case "judge":
      return fakeJudge(prompt, data, s);
    default:
      return "{}";
  }
}

/** The fake `claude -p --output-format json`: the reply in the same envelope, with token counts made from the text lengths. */
export function fakeClaude(prompt: string, settings: string, dir: string): { exitCode: number; stdout: string; stderr: string } {
  const s = JSON.parse(settings) as FakeSettings;
  if (s.limitAt !== undefined && readdirSync(dir).filter((n) => /^\d+-.*\.json$/.test(n)).length >= s.limitAt) {
    return { exitCode: 1, stdout: JSON.stringify({ type: "result", is_error: true, result: "You've hit your weekly limit" }), stderr: "" };
  }
  const text = fakeReply(prompt, s);
  const usage = { input_tokens: Math.ceil(prompt.length / 4), output_tokens: Math.ceil(text.length / 4) + 2000, cache_read_input_tokens: 8000, cache_creation_input_tokens: 0 };
  return { exitCode: 0, stdout: JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text, session_id: "00000000-0000-4000-8000-000000000000", usage }), stderr: "" };
}
