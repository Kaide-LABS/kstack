// The ambition push's words (docs/osa/spec-discussion-v2.md section 5; setting `spec.discussion.push`, off by default). ONE module imports this file:
// spec-discussion-prompts.ts, whose brainstorm prompt builder adds it. A test fails if any other module imports it or if a line of it reaches another
// prompt. Every debater pays for its length, so keep it short. No worked example on purpose: an example becomes the next obvious answer.
// The ideas are from antialgorithm (MIT, mankidev) and from move-37, be-delusional and be-ambitious (MIT, Dan McAteer), in our own words:
// docs/osa/ATTRIBUTION.md.

import { PUSH_AXES, PUSH_LIMITS, type PushFields } from "./spec-discussion-push-reply.ts";

const lim = (n: number): string => `at most ${String(n)} characters`;

export const PUSH_BLOCK: readonly string[] = [
  "=== AMBITION (this step only. Nothing here is a requirement of the build: the locked PRD and its acceptance criteria win over all of it) ===",
  "Do not settle for the first design. For each point:",
  "1. Name the design most people would write here first, and rule out the three obvious answers. The well-known opposite of one is not a different design. Use one of them only if a fact of this project forces it.",
  "2. Aim about 10 times better on ONE thing the locked PRD already cares about, counted: shared names, files, lines, or behaviour covered by one check. Never add scope: no new feature, option or deliverable.",
  "3. Try one candidate on each axis: binding-time (do the work earlier or later), representation (another data shape or file format), initiative (another side starts, or holds the state),",
  "   remove-seam (split so that the shared thing is gone, instead of specifying it harder), borrowed (a proven mechanism from another field). Drop one that is a cliche, adds scope, or cannot be tested by one command. Keep the sharpest.",
  '4. It must beat the obvious design on the counted thing. If none does, the plain design wins: axis "none" is a good answer, not a failure.',
  'Your proposal is what you kept (the obvious design when the axis is "none"): approach, parts, files, contract and tests describe it. Keep every name a criterion gives.',
  "",
  'And in the fields you already have: "invariant" keeps the acceptance criteria and the contract names unchanged, "proof" is a count, test or command, "risk" is the sharpest way it fails.',
];

/** The six further fields, as lines of the reply format: the format lists them with the usual ones, so the prompt asks for one shape. */
export const PUSH_FIELD_LINES: readonly string[] = [
  `  "default": the design most people would write first, one line (${lim(PUSH_LIMITS.default)})`,
  `  "banned": the three obvious answers you ruled out (${lim(PUSH_LIMITS.banned)})`,
  `  "axis": one of ${PUSH_AXES.map((a) => `"${a}"`).join(", ")}`,
  `  "move": what you kept and the count it wins on; for "none", why the plain design wins (${lim(PUSH_LIMITS.move)})`,
  `  "floor": where the target meets a real limit, and the best you can show there (${lim(PUSH_LIMITS.floor)})`,
  `  "firstCheck": the cheapest check that would show the choice is wrong (${lim(PUSH_LIMITS.firstCheck)})`,
];

/** The same fields in the format's example. Placeholders on purpose: a worked value becomes the next obvious answer. */
export const PUSH_EXAMPLE_FIELDS: Readonly<Record<keyof PushFields, string>> = {
  default: "<the obvious design>",
  banned: "<three obvious answers>",
  axis: "<one of the axis values>",
  move: "<what you kept and its count>",
  floor: "<the real limit>",
  firstCheck: "<the cheapest check>",
};
