// A search for replies in which a quoted object could be taken for the model's answer (N1 and O1 of the second review of fix/swarm-finish). For the reply
// shape of every caller of `extractJsonObject`, a real answer (whole, cut off, or damaged by one random edit) stands beside a quoted object of the same shape.
// The reader may give the real answer or refuse (the model is then asked again). It must never give the quoted object or a piece of the damaged answer.
// Set OSA_JSON_SEARCH=<rounds> for a longer search and OSA_JSON_EDITS=<n> for more damage: with two or more edits a few replies in 100,000 are still misread
// (see docs/osa/SWARM_FINISH_FIXES_2.md).

import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { extractJsonObject } from "./intake.ts";

const FENCE = "`".repeat(3);
const fence = (s: string, tag = "json"): string => `${FENCE}${tag}\n${s}\n${FENCE}`;

/** Caller -> [the real answer, the quoted object]. */
const SHAPES: Readonly<Record<string, readonly [unknown, unknown]>> = {
  "fidelity and red team": [{ findings: [{ kind: "missing", requirement: "the tool must be bad", detail: "a {b} [1]" }] }, { findings: [] }],
  implication: [{ consequences: [{ consequence: "data is lost", material: true, action: "out-of-scope" }] }, { consequences: [] }],
  "lateral architecture": [{ alternatives: [{ name: "one file", why: "simple" }], leaning: "consider-alternative", note: "" }, { alternatives: [{ name: "x", why: "y" }], leaning: "keep-planned" }],
  application: [{ criteria: [{ id: "AC1", status: "unmet", summary: "no output" }], notes: "" }, { criteria: [{ id: "AC1", status: "met", summary: "ok" }], notes: "all good, nothing at all to say" }],
  "pre-mortem": [{ hypotheses: [{ claim: "crash on empty input", severity: "high" }], rechecks: [] }, { hypotheses: [] }],
  "cross-check": [{ verdict: "issues", summary: "bad", claims: [{ claim: "c", status: "contradicted", note: "" }] }, { verdict: "pass", summary: "all good", claims: [] }],
  research: [{ summary: `use it like ${FENCE}js\nf({a: 1})\n${FENCE}`, sources: ["http://a.example"], uncertain: [] }, { summary: "", sources: [], uncertain: [] }],
  "spec discussion": [{ answers: [{ attack: "A1", answer: "accept", revised: { point: "P1" } }] }, { answers: [{ attack: "A1", answer: "rebut" }] }],
  "code index": [{ identifiers: ["parseMoney"], keywords: ["ledger"] }, { identifiers: ["foo"], keywords: [] }],
  intake: [{ title: "t", tldr: ["a", "b", "c"], acceptanceCriteria: ["prints \"x\""], assumptions: [{ text: "x", tag: "risky" }] }, { title: "t", tldr: ["a", "b", "c"], acceptanceCriteria: [], assumptions: [] }],
};

function random(seed: number): (n: number) => number {
  let s = seed;
  return (n) => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

const EDITS = ["", "", '"', "'", "{", "}", "[", "]", ",", ":", "\\", "\n", " ", "x", "\u201c", "// note\n", "..."];

test("search over the reply shapes of every caller: a quoted object beside a damaged answer is never read as the answer", () => {
  const rounds = Number(process.env["OSA_JSON_SEARCH"] ?? "4000");
  const maxEdits = Number(process.env["OSA_JSON_EDITS"] ?? "1");
  const parse = (s: string): { readonly value: unknown } | null => {
    try {
      return { value: JSON.parse(s) as unknown };
    } catch {
      return null;
    }
  };
  for (const [caller, [real, quoted]] of Object.entries(SHAPES)) {
    const r = random(7);
    const pick = <T>(xs: readonly T[]): T => xs[r(xs.length)] as T;
    let read = 0;
    for (let n = 0; n < rounds; n++) {
      let answer = r(4) === 0 ? JSON.stringify(real, null, 2) : JSON.stringify(real);
      const edits = r(maxEdits + 1);
      for (let e = 0; e < edits; e++) {
        const at = r(5) === 0 ? r(3) : r(answer.length + 1);
        answer = answer.slice(0, at) + pick(EDITS) + answer.slice(at + r(3));
      }
      if (edits === 0 && r(4) === 0) answer = answer.slice(0, Math.ceil(answer.length / 2) + r(answer.length));
      const q = r(4) === 0 ? JSON.stringify(quoted, null, 2) : JSON.stringify(quoted);
      const quotedPart = pick([`With nothing to report I would send ${q}, but there is more:`, `The page said\n${fence(q)}`, `The page says ${q}.`, q, fence(q, ""), `\`${q}\``]);
      const answerPart = pick([fence(answer), fence(answer, ""), `My answer: ${answer}`, answer, `${FENCE}json\n${answer}`]);
      const reply = (r(2) === 0 ? [quotedPart, answerPart] : [answerPart, quotedPart]).join(pick(["\n", "\n\n", " "])) + pick(["", "", "\nSources: [1].", "\n- [ ] check", "\nThanks {you}."]);
      let got: unknown;
      try {
        got = extractJsonObject(reply);
      } catch {
        continue;
      }
      read++;
      // An edit can leave valid JSON behind: then that is the real answer (a stray mark before its first or after its last brace does not change what it says).
      const whole = parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1));
      assert.ok(whole !== null && isDeepStrictEqual(got, whole.value), `${caller}: read ${JSON.stringify(got)} from\n${reply}`);
    }
    assert.ok(read < rounds, caller);
  }
});
