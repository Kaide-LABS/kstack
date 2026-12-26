// What a person calls a model or an AI tool in the chat ("haiku", "sonnet 5.5", "codex"), as a provider and the name its command line takes. Concrete model
// names may stand only under src/adapters (boundary rule B7). No list of versions is kept here: a name is tried with one tiny call before anything starts.

import type { ProviderId } from "../domain/run.ts";

export interface NamedModel {
  readonly provider: ProviderId;
  /** Null: that provider's own default model. */
  readonly model: string | null;
}

const PROVIDERS: Readonly<Record<string, ProviderId>> = {
  claude: "claude-code", "claude code": "claude-code", "claude-code": "claude-code",
  codex: "codex-cli", "codex cli": "codex-cli", "codex-cli": "codex-cli", gpt: "codex-cli",
  antigravity: "antigravity-cli", "antigravity-cli": "antigravity-cli", gemini: "antigravity-cli",
  opencode: "opencode-cli", "opencode-cli": "opencode-cli",
  copilot: "copilot-cli", "copilot-cli": "copilot-cli",
  kiro: "kiro-cli", "kiro-cli": "kiro-cli",
};

const CLAUDE = /^(?:claude[- ])?(opus|sonnet|haiku|fable)(?:[- ]?(\d{1,2})(?:[.-](\d{1,2}))?)?$/;

/** The model a few words name, or null when they are not such a name. Pure. */
export function namedModel(words: string): NamedModel | null {
  const w = words.trim().toLowerCase().replace(/\s+/g, " ");
  if (Object.hasOwn(PROVIDERS, w)) return { provider: PROVIDERS[w] as ProviderId, model: null };
  const claude = CLAUDE.exec(w);
  if (claude !== null) {
    const [, family, major, minor] = claude;
    return { provider: "claude-code", model: major === undefined ? (family as string) : `claude-${family as string}-${major}${minor === undefined ? "" : `-${minor}`}` };
  }
  const gpt = /^gpt[- ]?(\d[a-z0-9.]*(?:[- ](?:mini|nano|pro|codex|max|terra))*)$/.exec(w);
  if (gpt !== null) return { provider: "codex-cli", model: `gpt-${(gpt[1] as string).replaceAll(" ", "-")}` };
  if (/^o[34](?:-mini)?$/.test(w)) return { provider: "codex-cli", model: w };
  if (/^gemini-\d[a-z0-9.-]*$/.test(w)) return { provider: "antigravity-cli", model: w };
  return null;
}

/** Whether words are meant as a model's name, known or not: they speak of a model family. Pure. */
export function soundsLikeModel(words: string): boolean {
  return /\b(?:claude|opus|sonnet|haiku|fable|gpt|gemini|llama|mistral|deepseek|grok|qwen|codex)/i.test(words);
}

/** A few names to offer when one was not understood. */
export const EXAMPLE_MODELS = "`opus`, `sonnet`, `haiku` (also with a version, such as `sonnet 5.5`), `codex`, or a full `gpt-...` name";
