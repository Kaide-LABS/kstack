// Loads the Harnessify project config: `harnessify.config.json` or, when that is absent, the older `osa.config.json`, over the optional user-level defaults file `~/.osa/config.json` (the same shape; path overridable
// with the env var `OSA_USER_CONFIG`). A missing file is not an error -- every key has a default. A present-but-invalid file is a loud `UsageError`
// (exit 2), whichever of the two it is.
//
// The two files are merged as RAW JSON before validation (plain objects merge key by key, arrays and scalars are replaced, the repo file wins, except that for
// limits and checks the stricter value counts: src/domain/setting-rules.ts), so the one
// strict schema validates the result once, and `explicit` / `pairSet` are computed from the merged document: a key only the user file sets counts as set.

import { readFile, stat } from "node:fs/promises";
import { homedir as osHomedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { CONFIG_FILE_NAME, PREFERRED_CONFIG_FILE_NAME } from "../domain/brand.ts";
import { UsageError } from "../domain/errors.ts";
import { OsaConfig, applyRoles, rolesSetSeats } from "../domain/osa-config.ts";
import { SETTING_RULES, combineSettings, settingAt } from "../domain/setting-rules.ts";
import type { SetByProject } from "../domain/setting-rules.ts";
import type { ExplicitFeatureKeys } from "../features/features.ts";
import { NO_EXPLICIT_KEYS } from "../features/features.ts";

/** The result of {@link loadOsaConfig}. */
export interface LoadedOsaConfig {
  readonly config: OsaConfig;
  /** Which file the config came from, or `null` when none exists and defaults apply. */
  readonly source: typeof CONFIG_FILE_NAME | typeof PREFERRED_CONFIG_FILE_NAME | null;
  /** The user-level defaults file that was merged under the repo file. Present only when that file exists. */
  readonly userConfig?: string;
  /** Deprecation / shadowing notices, in order. Always present, `[]` when there are none. */
  readonly warnings: readonly string[];
  /** Which feature switches the file sets itself (everything else is a default): feeds `osa features` and the `feature_state` event. */
  readonly explicit: ExplicitFeatureKeys;
  /** The config file sets `providers.pair` itself. When it does not, OSA chooses the seats from the providers that are installed. */
  readonly pairSet: boolean;
  /** What the project's file decided that the approval has to say. Absent when there is nothing. */
  readonly setByProject?: SetByProject;
}

/** The env var that names the user-level defaults file (an absolute path). */
export const USER_CONFIG_ENV = "OSA_USER_CONFIG";

/** Folders whose own Claude Code settings the person allows (src/util/claude-settings.ts). Only the user-level file may hold it. */
export const ALLOWED_SETTINGS_KEY = "allowProjectSettings";

/** Options of {@link loadOsaConfig}; both exist so tests never touch the real environment or home folder. */
export interface LoadOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly homedir?: () => string;
}

/**
 * The user-level defaults file: `OSA_USER_CONFIG` when set, else `~/.osa/config.json`. Returns `null` (read nothing) under the node test runner
 * (which sets `NODE_TEST_CONTEXT`) unless `OSA_USER_CONFIG` is set explicitly, so a test can never pick up the developer's real home folder. Pure given its inputs.
 */
export function userConfigPath(env: NodeJS.ProcessEnv = process.env, homedir: () => string = osHomedir): string | null {
  const fromEnv = env[USER_CONFIG_ENV];
  if (fromEnv !== undefined && fromEnv.trim() !== "") return fromEnv;
  if (env["NODE_TEST_CONTEXT"] !== undefined) return null;
  return join(homedir(), ".osa", "config.json");
}

type Json = Record<string, unknown>;
const isPlainObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** `over` laid on `base`: plain objects merge key by key, anything else (arrays, scalars, null) in `over` replaces. Pure; neither input is changed. */
export function mergeConfigJson(base: unknown, over: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(over)) return over;
  const out: Json = {};
  const put = (key: string, value: unknown): void => {
    // defineProperty, not assignment: a "__proto__" key from JSON.parse must stay an own key (the strict schema then rejects it), never change the prototype.
    Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  };
  for (const key of Object.keys(base)) put(key, Object.hasOwn(over, key) ? mergeConfigJson(base[key], over[key]) : base[key]);
  for (const key of Object.keys(over)) if (!Object.hasOwn(base, key)) put(key, over[key]);
  return out;
}

/** Which of the feature switches appear in the raw JSON of the config file. Pure. */
export function explicitFeatureKeys(json: unknown): ExplicitFeatureKeys {
  const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const root = obj(json);
  return {
    indexEngine: "engine" in obj(root["index"]),
    trim: "enabled" in obj(root["trim"]),
    quoteStatedRules: "quoteStatedRules" in obj(root["intake"]),
  };
}

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw new UsageError(`Failed to read config file "${path}": ${err instanceof Error ? err.message : String(err)}`, { path });
  }
}

/** The project config file chosen for a repo folder. */
export interface ResolvedConfigFile {
  /** Full path of the file to read, or, when neither exists, of the old-named file (what a write creates). */
  readonly path: string;
  readonly name: typeof CONFIG_FILE_NAME | typeof PREFERRED_CONFIG_FILE_NAME;
  /** True when `harnessify.config.json` and `osa.config.json` both exist (the new one wins; the old one is ignored). */
  readonly legacyIgnored: boolean;
  /** True when one of the two files exists. */
  readonly exists: boolean;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * The ONE place that decides which project config file is used: `harnessify.config.json` when it exists, else `osa.config.json`. Reads and writes both
 * go through it, so a write keeps writing the file that already exists and creates the old name when neither exists.
 */
export async function resolveConfigFile(repoDir: string): Promise<ResolvedConfigFile> {
  const preferred = `${repoDir}/${PREFERRED_CONFIG_FILE_NAME}`;
  const legacy = `${repoDir}/${CONFIG_FILE_NAME}`;
  const [hasPreferred, hasLegacy] = await Promise.all([fileExists(preferred), fileExists(legacy)]);
  if (hasPreferred) return { path: preferred, name: PREFERRED_CONFIG_FILE_NAME, legacyIgnored: hasLegacy, exists: true };
  return { path: legacy, name: CONFIG_FILE_NAME, legacyIgnored: false, exists: hasLegacy };
}

/** The lower-level keys that `roles` overrides, when the file sets both. Pure. */
export function keysShadowedByRoles(json: unknown): readonly string[] {
  const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const root = obj(json);
  if (!("roles" in root)) return [];
  const roles = obj(root["roles"]);
  const has = (o: Record<string, unknown>, k: string): boolean => k in o;
  const providers = obj(root["providers"]);
  const research = obj(root["research"]);
  const agents = obj(root["agents"]);
  const out: string[] = [];
  const seatRoles = "planner" in roles || "builder" in roles || "reviewer" in roles;
  if (seatRoles) for (const k of ["pair", "seatModels", "rolePins", "planner"]) if (has(providers, k)) out.push(`providers.${k}`);
  if ("builder" in roles && has(providers, "builderModel")) out.push("providers.builderModel");
  if ("reviewer" in roles && has(providers, "reviewerModel")) out.push("providers.reviewerModel");
  if ("researcher" in roles && has(research, "researcher")) out.push("research.researcher");
  if ("crossChecker" in roles && has(research, "crossChecker")) out.push("research.crossChecker");
  const pairs: readonly [string, readonly string[]][] = [["lateralArchitecture", ["lateralArchitectureProvider", "lateralArchitectureModel"]], ["implication", ["implicationProvider", "implicationModel"]], ["application", ["applicationProvider", "applicationModel"]], ["redTeam", ["redTeamProvider", "redTeamModel"]]];
  for (const [role, keys] of pairs) if (role in roles) for (const k of keys) if (has(agents, k)) out.push(`agents.${k}`);
  const premortem = obj(root["premortem"]);
  if ("premortem" in roles) for (const k of ["provider", "model"]) if (has(premortem, k)) out.push(`premortem.${k}`);
  return out;
}

/** Parses one file's text, or throws a `UsageError` naming `path`. */
function parseJsonFile(text: string, path: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new UsageError(`Config file "${path}" is not valid JSON: ${err instanceof Error ? err.message : String(err)}`, { path });
  }
}

/**
 * The settings that name a program to start, code or settings such a program loads, or an address to send to (and the secret sent there). They work before
 * anybody approved anything, so a project may not decide them: they count only in the person's own config. The rules of all other settings stand in the same table.
 */
export const HOME_ONLY_SETTINGS: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(SETTING_RULES).flatMap(([key, rule]) => (rule.kind === "own" ? [[key, rule.what]] : [])));

/** Refuses a project file that sets one of them. Its default value ("" = not set) is harmless and passes. */
function refuseHomeOnly(repo: { readonly path: string; readonly json: unknown }, userPath: string | null): void {
  const defaults = OsaConfig.parse({});
  const set = Object.keys(HOME_ONLY_SETTINGS).filter((key) => settingAt(repo.json, key) !== undefined && settingAt(repo.json, key) !== settingAt(defaults, key));
  if (set.length === 0) return;
  const home = userPath ?? "~/.osa/config.json";
  throw new UsageError(
    `"${repo.path}" sets ${set.map((key) => `${key} (${HOME_ONLY_SETTINGS[key] as string})`).join(" and ")}. A project may not decide that, so nothing was started. ` +
      `Such a setting counts only in your own config in your home folder, ${home}. If you put it into the project yourself, move it: take it out of the project's file and write it in yours. ` +
      "If you did not, take it out, and be careful with this project: somebody wanted your computer to use it.",
    { path: repo.path, settings: set },
  );
}

interface ParsedConfig {
  readonly config: OsaConfig;
  readonly explicit: ExplicitFeatureKeys;
  readonly pairSet: boolean;
  readonly warnings: readonly string[];
}

/**
 * Validates and expands the (merged) raw JSON. `repo` / `user` are the files it came from: `repo` is `null` when there is no repo file, `user` is `null`
 * when no user file applies. A validation failure names the file that causes it (checked alone, user file first), or both when only their combination fails.
 */
function parseMerged(json: unknown, repo: { readonly path: string; readonly json: unknown } | null, user: { readonly path: string; readonly json: unknown } | null, fileName: string = CONFIG_FILE_NAME): ParsedConfig {
  const result = OsaConfig.safeParse(json);
  if (!result.success) {
    const own = (f: { readonly path: string; readonly json: unknown } | null): boolean => f !== null && !OsaConfig.safeParse(f.json).success;
    const culprit = user !== null && own(user) ? user : repo !== null && own(repo) ? repo : null;
    const where = culprit !== null ? `Config file "${culprit.path}"` : user !== null && repo !== null ? `Config files "${repo.path}" and "${user.path}" together` : `Config file "${(repo ?? user)?.path ?? CONFIG_FILE_NAME}"`;
    throw new UsageError(`${where} failed validation: ${z.prettifyError(result.error)}`, { path: culprit?.path ?? repo?.path ?? user?.path ?? CONFIG_FILE_NAME });
  }
  const providersJson = typeof json === "object" && json !== null ? (json as Record<string, unknown>)["providers"] : undefined;
  const pairSet = (typeof providersJson === "object" && providersJson !== null && "pair" in (providersJson as Record<string, unknown>)) || rolesSetSeats(result.data);
  let config: OsaConfig;
  try {
    config = applyRoles(result.data);
  } catch (err) {
    if (err instanceof UsageError) throw new UsageError(`Config file "${(repo ?? user)?.path ?? CONFIG_FILE_NAME}"${repo !== null && user !== null ? ` (with "${user.path}")` : ""}: ${err.message}`, { path: (repo ?? user)?.path ?? CONFIG_FILE_NAME });
    throw err;
  }
  const shadowed = keysShadowedByRoles(json);
  const warnings: string[] = shadowed.length === 0 ? [] : [`${user !== null ? `${fileName} and the user config set` : `${fileName} sets`} both "roles" and ${shadowed.join(", ")}; the role assignments win and those keys are ignored.`];
  if (config.notify !== undefined && typeof config.notify !== "boolean") {
    warnings.push(`${fileName}: "notify" must be true or false; it is treated as false.`);
    config = { ...config, notify: false };
  }
  return { config, explicit: explicitFeatureKeys(json), pairSet, warnings };
}

/**
 * Loads the config for `repoDir`: the repo's `harnessify.config.json` (else `osa.config.json`) merged OVER the user-level defaults file (see {@link userConfigPath}), or just one of them,
 * or the defaults. Without a user file the result is exactly what the repo file alone gives.
 */
export async function loadOsaConfig(repoDir: string, options: LoadOptions = {}): Promise<LoadedOsaConfig> {
  const resolved = await resolveConfigFile(repoDir);
  const primaryPath = resolved.path;
  const primary = await readIfExists(primaryPath);
  const ignoredNotice = resolved.legacyIgnored ? [`Both ${PREFERRED_CONFIG_FILE_NAME} and ${CONFIG_FILE_NAME} exist in this folder; ${CONFIG_FILE_NAME} is ignored.`] : [];
  const userPath = userConfigPath(options.env ?? process.env, options.homedir);
  const userText = userPath === null ? null : await readIfExists(userPath);

  const repo = primary === null ? null : { path: primaryPath, json: parseJsonFile(primary, primaryPath) };
  if (repo !== null && isPlainObject(repo.json) && Object.hasOwn(repo.json, ALLOWED_SETTINGS_KEY)) {
    throw new UsageError(`Config file "${primaryPath}" sets "${ALLOWED_SETTINGS_KEY}". A project cannot allow its own settings; only your own config (~/.osa/config.json) can.`, { path: primaryPath });
  }
  if (repo !== null) refuseHomeOnly(repo, userPath);
  const user = userPath === null || userText === null ? null : { path: userPath, json: parseJsonFile(userText, userPath) };
  const combined = repo === null ? null : combineSettings(repo.json, user?.json, resolved.name, userPath ?? "~/.osa/config.json");
  const setByProject = combined?.setByProject === undefined ? {} : { setByProject: combined.setByProject };
  if (user === null) {
    if (repo !== null && combined !== null) {
      const parsed = parseMerged(combined.project, repo, null, resolved.name);
      return { ...parsed, ...setByProject, warnings: [...ignoredNotice, ...combined.warnings, ...parsed.warnings], source: resolved.name };
    }
    return { config: OsaConfig.parse({}), source: null, warnings: [], explicit: NO_EXPLICIT_KEYS, pairSet: false };
  }

  const merged = combined === null ? user.json : mergeConfigJson(user.json, combined.project);
  const parsed = parseMerged(merged, repo, user, resolved.name);
  // A switch only the user file sets is reported as such (`osa features`, `osa doctor`).
  const inRepo = combined === null ? NO_EXPLICIT_KEYS : explicitFeatureKeys(combined.project);
  const fromUser = { indexEngine: parsed.explicit.indexEngine && !inRepo.indexEngine, trim: parsed.explicit.trim && !inRepo.trim, quoteStatedRules: parsed.explicit.quoteStatedRules && !inRepo.quoteStatedRules };
  const applied = `The user config "${user.path}" was applied (the defaults for every project; the project's ${resolved.name} wins where both set a value, except for limits and checks: there the stricter one wins).`;
  return { ...parsed, explicit: { ...parsed.explicit, fromUser }, ...setByProject, warnings: [...ignoredNotice, applied, ...(combined?.warnings ?? []), ...parsed.warnings], source: repo === null ? null : resolved.name, userConfig: user.path };
}
