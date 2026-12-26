// Who decides each setting when a project's config file and the person's own (home folder) both speak about it: for limits and checks the stricter one wins.
// SETTING_RULES is the one table. It must name every setting; src/util/project-settings.test.ts fails for a new one. Pure, no I/O. See docs/osa/STRICTER_LIMIT_WINS.md.

import { OsaConfig, ProviderRefSchema } from "./osa-config.ts";

export type SettingRule =
  /** Only the person's own config may set it. */
  | { readonly kind: "own"; readonly what: string }
  /**
   * A number: the lower (`higher`: the higher) one wins. A project may not pass the default (`usual` where the schema has none). `zeroIsOff`: 0 means no limit.
   * `check`: a check gets weaker with it, so the approval says when a project set it stricter than the default.
   */
  | { readonly kind: "lower" | "higher"; readonly usual?: number; readonly zeroIsOff?: true; readonly check?: string }
  /** A check or a mode, its values from weak to strict. A project may weaken it only where the person set nothing, and the approval then says so. */
  | { readonly kind: "check"; readonly what: string; readonly order: readonly (string | boolean)[]; readonly usual?: string | boolean }
  /** A list that adds protection: both lists count. */
  | { readonly kind: "join" }
  /** `providers.pool`: the project chooses the tools; for each, how many run at once is a limit (usual: 1). */
  | { readonly kind: "pool" }
  /** The project may set it; the approval says that it did. */
  | { readonly kind: "ai" | "command" }
  /** The project may set it. No limit, no check. */
  | { readonly kind: "free" };

const own = (what: string): SettingRule => ({ kind: "own", what });
const on = (what: string): SettingRule => ({ kind: "check", what, order: [false, true], usual: false });
const off = (what: string): SettingRule => ({ kind: "check", what, order: [true, false], usual: false });
const modes = (what: string, ...order: string[]): SettingRule => ({ kind: "check", what, order });
const lower: SettingRule = { kind: "lower" };
const join: SettingRule = { kind: "join" };
const ai: SettingRule = { kind: "ai" };
const command: SettingRule = { kind: "command" };
const free: SettingRule = { kind: "free" };

/** Every setting and its rule. A name also covers everything below it (`roles` is `roles.builder.model` too). */
export const SETTING_RULES: Readonly<Record<string, SettingRule>> = {
  "intake.autoLockWhenNoRisky": off("approval by itself with --yes"),
  "intake.quoteStatedRules": on("your own rules as acceptance criteria"),
  "research.enabled": on("research"),
  "research.docsRequired": on("documentation required for the spec"),
  "research.crossProviderCheck": on("the check of the research"),
  "research.academic": free,
  "research.openalexMailto": free,
  "research.semanticScholar": free,
  "research.githubLookup": free,
  "research.maxItems": lower,
  "research.batchSize": lower,
  "research.researcher": ai,
  "research.crossChecker": ai,
  "trim.enabled": free,
  "trim.engine": free,
  "trim.binaryPath": own("a program to start"),
  "trim.point": free,
  "trim.budgetTokens": lower,
  "agents.implication": on("the review of the spec's consequences"),
  "agents.implicationProvider": ai,
  "agents.implicationModel": ai,
  "agents.redTeam": on("the red team"),
  "agents.redTeamProvider": ai,
  "agents.redTeamModel": ai,
  "agents.redTeamPrompt": ai,
  "agents.lateralArchitecture": free,
  "agents.lateralArchitectureProvider": ai,
  "agents.lateralArchitectureModel": ai,
  "agents.application": on("the final check of the finished project"),
  "agents.applicationProvider": ai,
  "agents.applicationModel": ai,
  "agents.reviewer.style": modes("how hard the reviewers look", "standard", "adversarial"),
  "index.enabled": free,
  "index.embedder": free,
  "index.topK": lower,
  "index.engine": free,
  "index.semantic.baseUrl": own("an address to send your code to"),
  "index.semantic.model": ai,
  "index.semantic.apiKeyEnv": own("the secret to send to an address"),
  "index.semantic.candidateLimit": lower,
  "index.semantic.batchSize": free,
  "index.semantic.timeoutMs": lower,
  "index.rewrite.enabled": free,
  "index.rewrite.provider": ai,
  "index.rewrite.model": ai,
  "index.rewrite.timeoutMs": lower,
  "index.cbm.binaryPath": own("a program to start"),
  "index.cbm.workDir": own("the folder a program loads its settings from"),
  "index.cbm.indexMode": free,
  "index.cbm.abstain": free,
  "memory.enabled": free,
  "memory.maxFactsPerFile": free,
  "memory.readBudgetChars": lower,
  // Off is the careful side: these share facts between your projects.
  "memory.global.capture": off("saving facts for your other projects"),
  "memory.global.reuse.enabled": off("using facts from your other projects"),
  "memory.global.reuse.maxAgeDays": lower,
  "providers.pair": ai,
  "providers.seatModels": ai,
  "providers.models": ai,
  "providers.independence": modes("a reviewer of another kind than the builder", "off", "auto"),
  "providers.planner": ai,
  "providers.rolePins": ai,
  "providers.modelOverrides": ai,
  "providers.builderModel": ai,
  "providers.reviewerModel": ai,
  "providers.turnTimeoutMs": lower,
  "providers.turnStallMs": lower,
  "providers.turnBusyChildMs": { kind: "lower", zeroIsOff: true },
  "providers.turnChildChurnMs": { kind: "lower", zeroIsOff: true },
  "providers.textTimeoutMs": lower,
  "providers.pool": { kind: "pool" },
  "providers.fallback": modes("a failed turn runs again on another AI tool", "auto", "off"),
  "providers.maxRunTokens": lower,
  "premortem.mode": modes("the pre-mortem", "off", "on"),
  "premortem.maxHypotheses": { kind: "lower", check: "a smaller pre-mortem" },
  "premortem.fixPhases": { kind: "lower", check: "fewer repairs after the pre-mortem" },
  "premortem.timeoutMs": { kind: "lower", check: "less time for the pre-mortem" },
  "premortem.provider": ai,
  "premortem.model": ai,
  "tests.command": command,
  "tests.timeoutMs": { kind: "lower", usual: 1_800_000 },
  "tests.baseline": on("the test run before the build"),
  "tests.detect": on("finding the test command"),
  "tests.queueWaitMs": lower,
  "tests.runner": modes("where the tests run", "github-actions", "local"),
  "tests.remote.remote": command,
  "tests.remote.branchPrefix": command,
  "tests.remote.workflow": command,
  "tests.remote.waitMs": lower,
  // Seconds between two questions to GitHub: more is gentler.
  "tests.remote.pollSeconds": { kind: "higher" },
  "process.level": modes("the process level", "light", "auto", "full"),
  "process.riskyPaths": join,
  "process.light": lower,
  "level.lightRisk": modes("risk on a light run", "warn", "refuse"),
  "level.hardPaths": join,
  "level.hardKeywords": join,
  "build.testScope": modes("the tests a builder runs itself", "touched", "full"),
  "build.reviewDuringSuite": off("the review before the test result is known"),
  "build.parallel.enabled": off("building parts side by side"),
  "build.parallel.maxParts": lower,
  "build.parallel.secondPass": modes("a second turn for a part", "always", "when-blocked", "never"),
  "build.parallel.worktreeRoot": own("a folder of your computer to build in"),
  "build.parallel.installCommand": command,
  "build.parallel.overlapReview": on("an early review of each part"),
  "build.parallel.partReviewers": on("a reviewer for each part"),
  "build.parallel.seamCheck": { kind: "check", what: "the check of how parts fit together", order: ["deterministic", "model"], usual: "deterministic" },
  "build.parallel.tailOverlap": free,
  "build.parallel.handover": free,
  "build.parallel.similarSizedParts": free,
  "build.parallel.concurrentWorktrees": free,
  "build.parallel.sharedInstall": free,
  "build.parallel.partSpecFocus": free,
  "spec.discussion.enabled": { kind: "check", what: "the spec discussion on every full run, which costs more", order: [true, "auto", false], usual: "auto" },
  "spec.discussion.push": off("the spec discussion's ambition push, which costs more"),
  "spec.discussion.debaters": lower,
  "spec.discussion.seats": ai,
  "spec.discussion.writer": ai,
  "spec.discussion.allowSingleProvider": off("a spec discussion between debaters of the same model"),
  "spec.discussion.maxTokens": lower,
  "spec.discussion.maxStageMs": lower,
  "spec.discussion.callTimeoutMs": lower,
  roles: ai,
  "monitor.stallSeconds": free,
  notify: free,
  allowProjectSettings: own("a permission for the project's own Claude Code settings"),
};

/** The name in the table that covers `key`, or null. */
export function ruleName(key: string): string | null {
  for (let name = key; name !== ""; name = name.slice(0, Math.max(0, name.lastIndexOf(".")))) if (Object.hasOwn(SETTING_RULES, name)) return name;
  return null;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const settingAt = (json: unknown, key: string): unknown => key.split(".").reduce<unknown>((v, k) => (isObject(v) && Object.hasOwn(v, k) ? v[k] : undefined), json);
const nested = (key: string, value: unknown): Json => key.split(".").reduceRight<unknown>((v, k) => ({ [k]: v }), value) as Json;
const leaves = (v: unknown, path = ""): string[] => (isObject(v) ? Object.keys(v).flatMap((k) => leaves(v[k], path === "" ? k : `${path}.${k}`)) : [path]);
const DEFAULTS: unknown = OsaConfig.parse({ spec: {} });

/** How strict a value is under its rule (more = stricter), or null when it is not a value of this setting: the schema then refuses it. */
function strictness(rule: SettingRule, v: unknown): number | null {
  if (rule.kind === "check") return rule.order.includes(v as string | boolean) ? rule.order.indexOf(v as string | boolean) : null;
  if ((rule.kind !== "lower" && rule.kind !== "higher") || typeof v !== "number") return null;
  return rule.kind === "higher" ? v : rule.zeroIsOff === true && v === 0 ? -Infinity : -v;
}

const MAX_NAMED = 4;
const some = (all: readonly string[]): string => [...all.slice(0, MAX_NAMED), ...(all.length > MAX_NAMED ? [`${String(all.length - MAX_NAMED)} more`] : [])].join(", ");

/** What a project's config decided that the person should see before approving. */
export interface SetByProject {
  readonly commands: readonly string[];
  readonly ai: readonly string[];
  /** Checks that are off or weaker, and modes that cost more, than by default. */
  readonly weaker: readonly { readonly key: string; readonly text: string }[];
}

/** One line for the approval, or none. `decided`: settings that the person decided for this run by a flag. */
export function describeSetByProject(set: SetByProject | undefined, decided: readonly string[] = []): string[] {
  if (set === undefined) return [];
  const weaker = set.weaker.filter((w) => !decided.includes(w.key)).map((w) => w.text);
  const parts = [
    ...(set.commands.length > 0 ? [`commands: ${some(set.commands)}`] : []),
    ...(set.ai.length > 0 ? [`AI tools and models: ${some(set.ai)}`] : []),
    ...(weaker.length > 0 ? [`less strict or costlier than usual: ${weaker.join(", ")}`] : []),
  ];
  return parts.length > 0 ? [`**Set by the project's config, not by you:** ${parts.join("; ")}.`] : [];
}

export interface CombinedSettings {
  /** The project's JSON without what the person's config or the default overrules, to be laid over the person's. */
  readonly project: unknown;
  /** One short line for each reason why a stricter value counts. */
  readonly warnings: readonly string[];
  /** Absent when there is nothing to say. */
  readonly setByProject?: SetByProject;
}

/** Applies {@link SETTING_RULES} to the raw JSON of the two files. Neither is changed. `mine` is undefined without a config of the person's own. */
export function combineSettings(theirs: unknown, mine: unknown, projectFile: string, ownFile: string): CombinedSettings {
  const project: unknown = structuredClone(theirs);
  const overruled: string[] = [];
  const capped: string[] = [];
  const said = { command: new Set<string>(), ai: new Set<string>() };
  const weaker: { key: string; text: string }[] = [];
  let line: Json = {};
  const change = (key: string, value?: unknown): void => {
    const path = key.split(".");
    const last = path.pop() as string;
    const parent = (path.length === 0 ? project : settingAt(project, path.join("."))) as Json;
    if (value === undefined) delete parent[last];
    else parent[last] = value;
  };
  /** Adds to the line for the person's own config; a value the schema refuses is left out. */
  const offer = (key: string, value: unknown): void => {
    const add = (a: Json, b: Json): Json => ({ ...a, ...Object.fromEntries(Object.entries(b).map(([k, v]) => [k, isObject(v) && isObject(a[k]) ? add(a[k], v) : v])) });
    if (capped.length <= MAX_NAMED && OsaConfig.safeParse(nested(key, value)).success) line = add(line, nested(key, value));
  };

  for (const key of leaves(theirs)) {
    const name = ruleName(key);
    if (name === null) continue;
    const rule = SETTING_RULES[name] as SettingRule;
    const [wanted, held] = [settingAt(theirs, key), settingAt(mine, key)];
    // A default written out says nothing, except the pair: without one KStack chooses the tools itself.
    const same = held === undefined && key !== "providers.pair" ? settingAt(DEFAULTS, key) : held;
    if (JSON.stringify(wanted) === JSON.stringify(same)) continue;
    if (rule.kind === "ai" || rule.kind === "command") said[rule.kind].add(name === "roles" ? key.split(".").slice(0, 2).join(".") : name);
    else if (rule.kind === "join" && held !== undefined && Array.isArray(wanted)) change(key, Array.isArray(held) ? [...new Set<unknown>([...held, ...(wanted as unknown[])])] : held);
    else if (rule.kind === "pool" && Array.isArray(wanted)) {
      said.ai.add(key);
      const id = (e: unknown): string | undefined => ProviderRefSchema.safeParse(settingAt(e, "provider")).data;
      const entries = (wanted as unknown[]).map((entry) => {
        const [tool, asked] = [id(entry), settingAt(entry, "maxConcurrent")];
        const own = Array.isArray(held) ? (held as unknown[]).find((e) => tool !== undefined && id(e) === tool) : undefined;
        const set = settingAt(own, "maxConcurrent");
        const limit = typeof set === "number" ? set : 1;
        if (tool === undefined || typeof asked !== "number" || asked <= limit) return entry;
        (typeof set === "number" ? overruled : capped).push(`${key} ${tool} ${String(limit)} at a time (not ${String(asked)})`);
        return { ...(entry as Json), maxConcurrent: limit };
      });
      change(key, entries);
      // Only the names and numbers: a model name is the project's text and is not repeated.
      if (capped.some((c) => c.startsWith(key))) offer(key, (wanted as unknown[]).map((e) => ({ provider: id(e), maxConcurrent: settingAt(e, "maxConcurrent") ?? 1 })));
    } else {
      const asked = strictness(rule, wanted);
      if (asked === null || (rule.kind !== "check" && rule.kind !== "lower" && rule.kind !== "higher")) continue;
      const usual = settingAt(DEFAULTS, key) ?? rule.usual;
      const limit = strictness(rule, held ?? usual);
      if (held !== undefined && (limit === null || limit > asked)) {
        change(key);
        overruled.push(`${key} ${String(held)} (not ${String(wanted)})`);
      } else if (held === undefined && limit !== null && limit > asked) {
        if (rule.kind === "check") weaker.push({ key, text: `${rule.what} (${key} = ${String(wanted)})` });
        else {
          change(key);
          capped.push(`${key} ${String(usual)} (not ${String(wanted)})`);
          offer(key, wanted);
        }
      } else if (rule.kind !== "check" && rule.check !== undefined && asked > (strictness(rule, usual) ?? asked)) weaker.push({ key, text: `${rule.check} (${key} = ${String(wanted)})` });
    }
  }
  return {
    project,
    warnings: [
      ...(overruled.length > 0 ? [`${projectFile} asks for less strict values than your own config. Yours count: ${some(overruled)}.`] : []),
      ...(capped.length > 0 ? [`${projectFile} asks for more than the default. The default counts: ${some(capped)}.${Object.keys(line).length > 0 ? ` If you want more, put this into your own config, ${ownFile}: ${JSON.stringify(line)}` : ""}`] : []),
    ],
    ...(said.command.size + said.ai.size + weaker.length > 0 ? { setByProject: { commands: [...said.command], ai: [...said.ai], weaker } } : {}),
  };
}
