// The fairness arm: ONE writer that gets about the money a two-debater discussion spends. It lists what the request leaves unstated and settles it, writes the
// spec, then criticises and revises its own spec until the money is spent. The product has no such mode, so this wraps the one call that writes the spec;
// the prompt the product built is passed on whole, and everything before and after that call is the product's.
import type { TextCall, TextRequest } from "../../../src/ports/text-provider.ts";
import { parseSpecReply } from "../../../src/osa/spec.ts";
import { SELF_MARK } from "./calls.ts";

export const MAX_ROUNDS = 6;

export const listPrompt = (base: string): string =>
  [base, "", SELF_MARK.list,
    "Do NOT write the spec yet, and ignore the four-section reply format above for this step.",
    "Think about what this person would expect to just work without having said so: the obvious requirements that people forget to write down.",
    "Go through first use, repeated use, nothing there, a lot there, the same thing twice, two at once, wrong input, interruption, other people's access, and what the person sees when something fails.",
    "Reply with a plain list: one line per unstated requirement, each with the decision you take for it. Only what an experienced engineer would expect here; do not add features the person did not ask for."].join("\n");

export const draftPrompt = (base: string, list: string): string =>
  [base, "", "=== THE UNSTATED REQUIREMENTS YOU LISTED AND SETTLED ===", list, "", SELF_MARK.draft,
    "Write the spec now, in the four sections described above. Build each decision of your list into it as concrete behaviour or a test in the right part; what you only assumed goes into SPEC_ASSUMPTIONS with its tag."].join("\n");

export const critiquePrompt = (base: string, draft: string): string =>
  [base, "", "=== YOUR SPEC ===", draft, "", SELF_MARK.critique,
    "Do NOT write the spec again in this step, and ignore the four-section reply format above. Attack the spec as a hostile reviewer would.",
    "Name concrete inputs, orders of events and situations in which software built exactly from it would disappoint or harm the person; places where a builder would have to guess; stated requirements that got lost; and things in it that nobody asked for.",
    "Reply with a numbered list: the problem, and the fix in one line. If nothing is left, reply NOTHING LEFT."].join("\n");

export const revisePrompt = (base: string, draft: string, problems: string): string =>
  [base, "", "=== YOUR SPEC ===", draft, "", "=== THE PROBLEMS YOU FOUND ===", problems, "", SELF_MARK.revise,
    "Fix the problems that are real and leave out what nobody asked for. Reply with the whole revised spec in the four sections described above."].join("\n");

export interface SelfcheckOptions {
  /** List price already spent on the draft in this run. */
  readonly spentUsd: () => number;
  /** What the draft may cost: the discussion's own draft cost on the same plan. */
  readonly targetUsd: number;
}

const usable = (text: string): boolean => {
  try {
    parseSpecReply(text);
    return true;
  } catch {
    return false;
  }
};

/** Wraps the text call of a run: the call that writes the spec becomes list, draft, then rounds of critique and revision. Every other call is untouched. */
export function selfcheckingWriter(inner: TextCall, o: SelfcheckOptions): TextCall {
  let best: string | null = null;
  return async (provider, req, purpose) => {
    if (purpose !== "spec") return inner(provider, req, purpose);
    const ask = (prompt: string): ReturnType<TextCall> => inner(provider, { ...req, prompt } satisfies TextRequest, purpose);
    // The product sends a refused reply back once, with the reason. Answer that with one call that sees the refused spec.
    if (best !== null) return ask([req.prompt, "", "=== THE SPEC THAT WAS REFUSED ===", best].join("\n"));
    const started = Date.now();
    const list = await ask(listPrompt(req.prompt));
    if (list.outcome.text === null) return list;
    const first = await ask(draftPrompt(req.prompt, list.outcome.text));
    if (first.outcome.text === null) return first;
    best = first.outcome.text;
    let lastRound = 0;
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      const before = o.spentUsd();
      // Another round starts while at least half of it still fits, so the arm ends close to the target on either side. One round is always made.
      if (round > 1 && before + lastRound / 2 >= o.targetUsd) break;
      const problems = await ask(critiquePrompt(req.prompt, best));
      if (problems.outcome.text === null) break;
      const revised = await ask(revisePrompt(req.prompt, best, problems.outcome.text));
      // A revision that lost a section is not used; the draft before it stands.
      if (revised.outcome.text !== null && usable(revised.outcome.text)) best = revised.outcome.text;
      lastRound = o.spentUsd() - before;
    }
    return { provider, outcome: { ok: true, text: best, failure: null }, durationMs: Date.now() - started };
  };
}
