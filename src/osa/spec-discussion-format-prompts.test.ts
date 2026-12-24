// The prompt of each spec discussion step names the reply format field by field, and the example in it is a reply the check accepts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { BrainstormSchema, AttackSchema, DefendSchema, LIMITS, parseReply } from "./spec-discussion-schemas.ts";
import { ATTACK_FORMAT, BRAINSTORM_FORMAT, DEFEND_FORMAT, buildAttackPrompt, buildBrainstormPrompt, buildDebatePrefix, buildDefendPrompt } from "./spec-discussion-prompts.ts";
import { DOCS, PARALLEL_SHAPE, brainstormJson } from "./spec-discussion-fixtures.test.ts";
import type { DebaterBoard } from "./spec-discussion-rules.ts";

test("every step's prompt carries its reply format, and the example in it passes the check", () => {
  const prefix = buildDebatePrefix({ runId: "r1", prdMarkdown: "# PRD", acceptanceCriteria: ["a"], reportMarkdown: "r", docs: DOCS, flaggedClaims: [], extraSections: [], shape: PARALLEL_SHAPE });
  const board: DebaterBoard = (() => {
    const b = BrainstormSchema.parse(JSON.parse(brainstormJson()));
    return { debater: 0, proposals: { P1: b.proposals[0] as never, P2: b.proposals[1] as never, P3: b.proposals[2] as never }, assumptions: b.assumptions };
  })();
  const prompts = { brainstorm: buildBrainstormPrompt(prefix, 0), attack: buildAttackPrompt(prefix, "r1", board, { ...board, debater: 1 }), defend: buildDefendPrompt(prefix, "r1", board, []) };
  const formats = { brainstorm: BRAINSTORM_FORMAT, attack: ATTACK_FORMAT, defend: DEFEND_FORMAT };
  const schemas = { brainstorm: BrainstormSchema, attack: AttackSchema, defend: DefendSchema };
  for (const step of ["brainstorm", "attack", "defend"] as const) {
    assert.ok(prompts[step].includes(formats[step].join("\n")), `${step}: the format is in the prompt`);
    assert.match(prompts[step], /REPLY FORMAT \(exact\)/);
    assert.match(prompts[step], /no field that the format does not list/);
    const example = formats[step][formats[step].length - 1] as string;
    const r = parseReply(example, schemas[step] as never, { trustedText: "" });
    assert.equal(r.ok, true, `${step}: ${r.ok ? "" : r.error}`);
    assert.deepEqual(r.ok ? r.ignored : null, [], `${step}: the example has no extra field`);
  }
  assert.doesNotMatch(prompts.brainstorm, /Start every assumption with exactly one tag/, "the old rule that put the tag in the text is gone");
  for (const limit of [LIMITS.approach, LIMITS.proof, LIMITS.tests, LIMITS.contractShape, LIMITS.assumption]) assert.ok(prompts.brainstorm.includes(`at most ${String(limit)} characters`), `the limit ${String(limit)} is printed`);
});
