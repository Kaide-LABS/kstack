// What each provider's models are, in vendor-neutral terms (family + capability band). Concrete model names are allowed here and only
// here (boundary rule B7): the rest of OSA sees `ModelClass` values and never a model name.
//
// Recognition is by NAME PATTERN, not by a fixed list, so a model released after this file was written is still classified when it
// follows its vendor's naming (a new Claude "opus", a new "gpt-N-mini", a new "gemini-N-flash"). Anything unrecognised is
// `{ family: "unknown", band: "unknown" }` and is treated cautiously by the independence ladder, never as a failure.

import type { ModelClass, PowerBand, Seat } from "../domain/independence.ts";
import type { ProviderId } from "../domain/run.ts";

const UNKNOWN: ModelClass = { family: "unknown", band: "unknown" };

/** Strips a routing prefix such as `anthropic/` or `github-copilot/` and a `#variant` suffix; lower-cases. */
function bareName(model: string): { readonly vendor: string | null; readonly name: string } {
  const noVariant = model.split("#")[0] ?? model;
  const slash = noVariant.lastIndexOf("/");
  return slash < 0 ? { vendor: null, name: noVariant.toLowerCase() } : { vendor: noVariant.slice(0, slash).toLowerCase(), name: noVariant.slice(slash + 1).toLowerCase() };
}

interface FamilyRule {
  readonly family: string;
  /** Matches a bare model name. */
  readonly test: RegExp;
  readonly band: (name: string) => PowerBand;
}

const FAMILIES: readonly FamilyRule[] = [
  {
    family: "claude",
    test: /claude|^(opus|sonnet|haiku|fable)\b/,
    band: (n) => (/opus|fable/.test(n) ? "high" : /sonnet/.test(n) ? "mid" : /haiku/.test(n) ? "low" : "unknown"),
  },
  {
    family: "gpt",
    test: /^gpt|^o[1-9](-|$)|codex|chatgpt/,
    band: (n) => (/mini|nano|lite|flash/.test(n) ? "low" : /pro|^o[1-9]|max|ultra/.test(n) ? "high" : "mid"),
  },
  {
    family: "gemini",
    test: /gemini|gemma/,
    band: (n) => (/lite|nano|flash-8b/.test(n) ? "low" : /flash/.test(n) ? "mid" : /pro|ultra/.test(n) ? "high" : "unknown"),
  },
  { family: "deepseek", test: /deepseek/, band: (n) => (/flash|lite|distill/.test(n) ? "low" : /reasoner|pro|v\d/.test(n) ? "high" : "mid") },
  { family: "glm", test: /^glm|zhipu/, band: (n) => (/flash|lite|air/.test(n) ? "low" : "mid") },
  { family: "qwen", test: /qwen/, band: (n) => (/\b(0\.|1\.|3|4|7)b\b|flash|lite|mini/.test(n) ? "low" : /max|plus/.test(n) ? "high" : "mid") },
  { family: "grok", test: /grok/, band: (n) => (/mini|fast/.test(n) ? "low" : "high") },
  { family: "llama", test: /llama/, band: (n) => (/\b(1|3|7|8)b\b/.test(n) ? "low" : "mid") },
  { family: "mistral", test: /mistral|mixtral|codestral|devstral|magistral/, band: (n) => (/small|tiny|ministral/.test(n) ? "low" : /large|medium/.test(n) ? "high" : "mid") },
  { family: "nemotron", test: /nemotron/, band: (n) => (/lightning|nano|mini/.test(n) ? "low" : /ultra/.test(n) ? "high" : "mid") },
  { family: "minimax", test: /minimax/, band: () => "unknown" },
  { family: "kimi", test: /kimi/, band: () => "unknown" },
];

/**
 * Kiro CLI models Kiro itself marks as Excluded Models (its listing says "Kiro Excluded Model"). The mark is information only: they are chosen
 * automatically like any other Kiro model, and the listing, the doctor and a run with such a seat warn that the AWS output indemnity may not cover
 * them. `parseKiroModelList` flags these, as well as any model whose description carries that marking.
 */
export const KIRO_EXCLUDED_MODELS: readonly string[] = ["kimi-k3"];

/** The run warning for a seat on a Kiro Excluded Model (the model is still used, as chosen). */
export function kiroExcludedWarning(model: string): string {
  return `kiro-cli seat on ${model}: Kiro marks ${model} as an Excluded Model, so the AWS output indemnity may not cover it. The run uses it as chosen.`;
}

/** The family and capability band of a model name, wherever it is reached from. */
export function classifyModelName(model: string): ModelClass {
  const { name } = bareName(model);
  for (const rule of FAMILIES) {
    if (rule.test.test(name)) return { family: rule.family, band: rule.band(name) };
  }
  return UNKNOWN;
}

/**
 * The class of a seat. A seat that names a model is classified by that name. A seat that leaves the model to the CLI's default is
 * classified by what the provider is known to run by default, which is only certain for a provider that serves a single vendor's
 * models; for the others the default is unknown (the independence ladder then says "unverified" rather than guess).
 */
export function classifyModel(seat: Seat): ModelClass {
  if (seat.model !== null) return classifyModelName(seat.model);
  switch (seat.provider) {
    case "claude-code":
      return { family: "claude", band: "unknown" };
    case "codex-cli":
      return { family: "gpt", band: "unknown" };
    case "antigravity-cli":
      return { family: "gemini", band: "unknown" };
    default:
      return UNKNOWN;
  }
}

/**
 * Models OSA can propose for a provider without asking it: short aliases the provider's own CLI accepts. Used so a person with ONE
 * provider still gets an automatically chosen second model of a different capability class. Empty when the provider has no stable
 * aliases (its models are discovered, or named in `osa.config.json`).
 */
export function knownModels(provider: ProviderId): readonly string[] {
  switch (provider) {
    case "claude-code":
      return ["opus", "sonnet", "haiku"];
    case "kiro-cli":
      return ["claude-sonnet-5.5", "gpt-5.6-terra"];
    default:
      return [];
  }
}

/** Claude's model lines, cheapest first. The order is what the vendor charges per token; the amounts are not kept here. */
const CLAUDE_LINES = ["haiku", "sonnet", "opus", "fable"] as const;

/** Words a command line takes as a model but that name none: the provider's own choice. */
const UNNAMED = /^(default|auto)$/i;

function isUnnamed(model: string | null): model is null {
  return model === null || UNNAMED.test(model.trim());
}

/**
 * What a name says about WHICH model it is: its line (`opus`, or the whole name when the vendor has no lines we know) and its version, null when the
 * name is an alias that carries none. A routing prefix, a `#variant`, a `[1m]` suffix, a release date and `4-8` against `4.8` make no difference.
 */
function modelIdentity(model: string): { readonly line: string; readonly version: string | null } {
  const name = bareName(model.trim())
    .name.replace(/\[[^\]]*\]$/, "")
    .replace(/^(?:[a-z-]+\.)*anthropic\./, "")
    .replace(/-v\d+(?::\d+)?$/, "")
    .replace(/[-@](?:\d{8}|\d{4}-\d{2}-\d{2})$/, "")
    .replace(/-latest$/, "")
    .replace(/(\d)-(?=\d)/g, "$1.");
  const line = classifyModelName(name).family === "claude" ? CLAUDE_LINES.find((l) => name.includes(l)) : undefined;
  return line === undefined ? { line: name, version: "" } : { line, version: /\d+(?:\.\d+)*/.exec(name)?.[0] ?? null };
}

/**
 * Whether two seats reach the same model, whichever provider they reach it through. `unknown` when the names cannot tell: a seat on its provider's unnamed
 * default against a seat that may be that very model, or, on ONE provider, an alias beside a dated version of the same line (a person who writes both
 * means two). Across providers such an alias counts as the same model. Two unnamed defaults of one provider are the same model.
 */
export function compareModels(a: Seat, b: Seat): "same" | "different" | "unknown" {
  if (isUnnamed(a.model) || isUnnamed(b.model)) {
    if (isUnnamed(a.model) && isUnnamed(b.model) && a.provider === b.provider) return "same";
    const [fa, fb] = [a, b].map((s) => classifyModel(isUnnamed(s.model) ? { ...s, model: null } : s).family);
    return fa !== "unknown" && fb !== "unknown" && fa !== fb ? "different" : "unknown";
  }
  const x = modelIdentity(a.model);
  const y = modelIdentity(b.model);
  if (x.line !== y.line) return "different";
  if (x.version === y.version) return "same";
  if (x.version === null || y.version === null) return a.provider === b.provider ? "unknown" : "same";
  return "different";
}

/**
 * Whether `model` costs more than `than` (null = a provider's unnamed default), as far as names tell: true, false, or null when they do not. Claude's lines
 * have a known order; in another family a lower capability band is taken as cheaper; two families are never compared.
 */
export function isDearer(model: string, than: string | null): boolean | null {
  const rank = (m: string): number => CLAUDE_LINES.findIndex((l) => l === modelIdentity(m).line);
  const mine = rank(model);
  // The cheapest line cannot cost more than a default nobody named.
  if (isUnnamed(than)) return mine === 0 ? false : null;
  const theirs = rank(than);
  if (mine >= 0 && theirs >= 0) return mine > theirs;
  if (modelIdentity(model).line === modelIdentity(than).line) return false;
  const a = classifyModelName(model);
  const b = classifyModelName(than);
  if (a.family === "unknown" || a.family !== b.family || a.band === "unknown" || b.band === "unknown" || a.band === b.band) return null;
  const order: readonly PowerBand[] = ["low", "mid", "high"];
  return order.indexOf(a.band) > order.indexOf(b.band);
}
