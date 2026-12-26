// What the chat's last message and the run summary share: both are read by a person who does not program.

import type { FinalTests } from "./tests-passed.ts";

/** What means nothing to the person: a run id, a commit or file hash, a phase's state mark, a function of KStack's own code. */
export const INTERNAL_MARK = /[0-9a-f]{8}-[0-9a-f]{4}-|\b(?=[a-f]*\d)[0-9a-f]{7,64}\b|\b[A-Z]\d+_[A-Z_]{3,}\b|\b[a-z]\w*\(\)/;

const OWN_WORK_NOTE = /^(?:phase \d+: )?(?=A turn was done again, so KStack put the project back|While \S+ worked on turn \d+, files outside the project's folder changed|Commits made while \S+ worked on turn \d+ hold files outside|The install command in the config is not the one that was shown)/;
/** A stop is told inside a sentence of the loop around it ("Phase 1's own ... did not complete successfully: ..."), which means nothing to the person. */
const OWN_WORK_STOP = /^[\s\S]*?(?=The last AI tool's work has to be done again, but |The project was on (?:branch \S+|no branch) when the AI tool started)/;

/**
 * A warning (`note`) or the reason of a stop (`stop`) about the person's own files, commits or approval: what was put away and the line that brings it back,
 * what was left alone, what was not run. Said in full wherever the person reads about the run, with the commit ids and lines in it; null for any other text.
 */
export function aboutOwnWork(kind: "note" | "stop", text: string): string | null {
  const re = kind === "note" ? OWN_WORK_NOTE : OWN_WORK_STOP;
  return re.test(text) ? text.replace(re, "").replace(/\.\.$/, ".") : null;
}

/** Whether the finished project's tests passed, in one sentence. The only place that says it to the person. */
export function testsSentence(tests: FinalTests | undefined): string {
  if (tests?.state === "passed") {
    const skipped = tests.skipped ?? 0;
    if (skipped === 0) return "Its tests passed: KStack ran them itself on the finished files.";
    return `The tests that ran passed: KStack ran them itself on the finished files. **${skipped === 1 ? "1 test was skipped" : `${String(skipped)} tests were skipped`}**, so what ${skipped === 1 ? "it checks" : "they check"} is not tested.`;
  }
  const why = tests?.reason == null ? "" : ` (${tests.reason})`;
  if (tests?.state === "failed") return `**Its tests did not pass**${why}, so do not rely on it yet.`;
  return `**KStack cannot say that its tests pass**${why}, so do not treat it as tested.`;
}
