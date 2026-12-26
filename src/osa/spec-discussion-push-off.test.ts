// With the ambition push off, every prompt of the spec discussion is byte for byte what it was before the push's fields were named in the reply format.
// The hash below was taken from the prompts as `main` had them then (b1c4299). A change that means to reword a prompt takes a new one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { PhaseShape } from "../dispatch/phase-shape.ts";
import { BrainstormSchema } from "./spec-discussion-schemas.ts";
import { BRAINSTORM_FORMAT, buildAttackPrompt, buildBrainstormPrompt, buildDebatePrefix, buildDefendPrompt, retryNote, type DebateContext } from "./spec-discussion-prompts.ts";
import type { AttackRecord, DebaterBoard } from "./spec-discussion-rules.ts";

const AS_BEFORE = "d416b773985f60c4be970659df71584253c2927f357bf042db10bf1fb7026ea3";

/** Every debater prompt, from fixed inputs, for three shapes of a phase and four debaters. */
function prompts(): string[] {
  const reply = BrainstormSchema.parse(JSON.parse(BRAINSTORM_FORMAT.at(-1) as string));
  const [P1, P2, P3] = reply.proposals as [never, never, never];
  const board: DebaterBoard = { debater: 0, proposals: { P1, P2, P3 }, assumptions: reply.assumptions };
  const attacks: AttackRecord[] = [{ id: "A2-1", from: 1, to: 0, point: "P2", severity: "blocker", scenario: "s", test: "t" } as AttackRecord];
  const shapes: PhaseShape[] = [{ builderTurns: 2, parts: 2, requireFiles: false }, { builderTurns: 2, parts: 2, requireFiles: true }, { builderTurns: 2, parts: 2, requireFiles: true, maxParts: 3, balanced: true }];
  return shapes.flatMap((shape) => {
    const ctx = { runId: "r1", prdMarkdown: "# PRD\nCount words.", acceptanceCriteria: ["prints the count"], reportMarkdown: "A report.", docs: { sources: [{ title: "Node", url: "https://nodejs.org/api/" }] }, flaggedClaims: ["a claim"], extraSections: [{ title: "Memory", body: "m" }], shape } as unknown as DebateContext;
    const prefix = buildDebatePrefix(ctx);
    return [
      ...[0, 1, 2, 3].flatMap((d) => [buildBrainstormPrompt(prefix, d), buildBrainstormPrompt(prefix, d, false)]),
      buildAttackPrompt(prefix, "r1", board, { ...board, debater: 1 }),
      buildDefendPrompt(prefix, "r1", board, attacks),
      retryNote("why"),
    ];
  });
}

test("with the push off every debater prompt is byte for byte as before", () => {
  assert.equal(createHash("sha256").update(JSON.stringify(prompts())).digest("hex"), AS_BEFORE);
});
