// What the chat's last message and the run summary share: both are read by a person who does not program.

import type { FinalTests } from "./tests-passed.ts";

/** What means nothing to the person: a run id, a commit or file hash, a phase's state mark, a function of KStack's own code. */
export const INTERNAL_MARK = /[0-9a-f]{8}-[0-9a-f]{4}-|\b(?=[a-f]*\d)[0-9a-f]{7,64}\b|\b[A-Z]\d+_[A-Z_]{3,}\b|\b[a-z]\w*\(\)/;

/** Whether the finished project's tests passed, in one sentence. The only place that says it to the person. */
export function testsSentence(tests: FinalTests | undefined): string {
  if (tests?.state === "passed") return "Its tests passed: KStack ran them itself on the finished files.";
  const why = tests?.reason == null ? "" : ` (${tests.reason})`;
  if (tests?.state === "failed") return `**Its tests did not pass**${why}, so do not rely on it yet.`;
  return `**KStack cannot say that its tests pass**${why}, so do not treat it as tested.`;
}

const INSTALLS = /^(?:(?:pip3?|npm|pnpm|yarn|brew|apt(?:-get)?|sudo|git|cd|source|export|mkdir|chmod|curl|wget)\b|python3? -m (?:pip|venv)\b)/;

/** The first command of the README's example that runs the thing: not an install step. Null when the README shows none. */
export function exampleOf(readme: string): string | null {
  const blocks = [...readme.matchAll(/^```[ \t]*(\w*)[^\n]*\n([\s\S]*?)^```/gm)];
  const headed = blocks.filter((m) => /^#{1,4}[^\n]*\b(?:use|using|usage|example|run|running|try|quick ?start)\b/im.test(readme.slice(0, m.index).split(/^(?=#{1,4} )/m).at(-1) ?? ""));
  for (const [, language = "", body = ""] of [...headed, ...blocks]) {
    if (!/^(?:|sh|bash|shell|console|text|cmd|powershell)$/i.test(language)) continue;
    const command = body.split("\n").map((l) => l.trim().replace(/^\$ /, "")).find((l) => l !== "" && !l.startsWith("#") && !INSTALLS.test(l));
    if (command !== undefined && command.length <= 200) return command;
  }
  return null;
}
