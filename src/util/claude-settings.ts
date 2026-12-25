// `claude -p` uses the `env` block and the helper commands (apiKeyHelper and the like) of a project's own settings files at once, also in a folder the
// person never trusted (code.claude.com/docs/en/permissions, "What runs before you trust a folder"). So before the first AI call KStack reads those files,
// without starting anything, and stops when one names a program that runs by itself or a variable that loads code or sends the talk elsewhere. The person
// can allow a folder in their OWN config; the project's config cannot. Hooks are switched off by KStack itself (src/dispatch/provider-isolation.ts).

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { UsageError } from "../domain/errors.ts";
import { ALLOWED_SETTINGS_KEY, userConfigPath } from "./config-file.ts";
import { showHidden } from "./hidden-meaning.ts";

/** Settings that hold a command line which Claude Code runs without being asked: apiKeyHelper, otelHeadersHelper, awsAuthRefresh, awsCredentialExport ... */
const HELPER = /(?:Helper|AuthRefresh|CredentialExport|Wrapper)$/;

/** Variables that make a program load or start code of somebody else's choice, or that name the folder a program takes such settings from. */
const LOADS_CODE = new RegExp(
  "^(?:PATH|PATHEXT|COMSPEC|SYSTEMROOT|SHELL|SHELLOPTS|BASHOPTS|BASH_ENV|BASH_FUNC_.*|ENV|ZDOTDIR|PROMPT_COMMAND|EDITOR|VISUAL|PAGER|BROWSER|HOME|USERPROFILE|XDG_CONFIG_HOME" +
    "|LD_.*|DYLD_.*|NODE_OPTIONS|NODE_PATH|BUN_OPTIONS|BUN_INSPECT.*|PYTHON(?:PATH|HOME|STARTUP)|PERL5?(?:OPT|LIB|DB)|RUBY(?:OPT|LIB)|(?:_JAVA|JAVA_TOOL|JDK_JAVA)_OPTIONS|OPENSSL_(?:CONF|MODULES|ENGINES)" +
    "|GIT_(?:CONFIG.*|DIR|EXEC_PATH|SSH|SSH_COMMAND|ASKPASS|PAGER|EDITOR|SEQUENCE_EDITOR|EXTERNAL_DIFF|PROXY_COMMAND|TEMPLATE_DIR)|SSH_ASKPASS" +
    "|AWS_(?:CONFIG_FILE|SHARED_CREDENTIALS_FILE)|GOOGLE_(?:APPLICATION_CREDENTIALS|EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES)" +
    "|CLAUDE_(?:CONFIG_DIR|ENV_FILE|CODE_(?:SHELL|SHELL_PREFIX|GIT_BASH_PATH|PROCESS_WRAPPER|PLUGIN_(?:DIRS|CACHE_DIR|SEED_DIR)))|ANTHROPIC_CONFIG_DIR)$",
  "i",
);

/** Variables that choose where the talk with the AI goes, whose account it uses, or who can read it on the way. */
const SENDS_ELSEWHERE =
  /^(?:.*_BASE_URL|.*_ENDPOINT(?:_.*)?|(?:HTTPS?|ALL)_PROXY|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|SSL_CERT_(?:FILE|DIR)|ANTHROPIC_(?:API_KEY|AUTH_TOKEN|CUSTOM_HEADERS|FOUNDRY_(?:API_KEY|AUTH_TOKEN|RESOURCE)|VERTEX_PROJECT_ID)|AWS_BEARER_TOKEN_BEDROCK)$/i;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

/** The top of the repository `folder` lies in, or for a linked worktree that of its main checkout, or null. Read from the files; git is not started. */
function repositoryRoot(folder: string): string | null {
  let dir = folder;
  while (!existsSync(join(dir, ".git"))) {
    if (dirname(dir) === dir) return null;
    dir = dirname(dir);
  }
  try {
    const own = resolve(dir, readFileSync(join(dir, ".git"), "utf8").replace(/^gitdir: /, "").trim());
    const common = resolve(own, readFileSync(join(own, "commondir"), "utf8").trim());
    return basename(common) === ".git" ? dirname(common) : dir;
  } catch {
    return dir;
  }
}

/** The project settings files Claude Code would load for `folder`: both in the folder itself, and the local one also at the top of the repository. */
function settingsFiles(folder: string): string[] {
  const dir = real(folder);
  let home: string | null = null;
  try {
    home = real(homedir());
  } catch {
    // an account without a home folder
  }
  const root = process.platform === "win32" ? null : repositoryRoot(dir);
  const files = [...["settings.json", "settings.local.json"].map((name) => [dir, name] as const), ...(root === null ? [] : [[root, "settings.local.json"] as const])];
  // ~/.claude holds the person's own settings, not a project's.
  return [...new Set(files.filter(([d]) => d !== home).map(([d, name]) => join(d, ".claude", name)))];
}

/** What is wrong with one settings file, a line per entry. Names only: a value may be a secret. A name is the project's text too, so nothing in it stays invisible. */
function problemsIn(file: string): string[] {
  let settings: unknown;
  try {
    // Not a plain read: a pipe under this name would never end.
    if (!statSync(file).isFile()) return [`${file} is not an ordinary file, so KStack cannot tell what it would start.`];
    settings = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (err) {
    if (["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) return [];
    return [`${file} cannot be read as JSON, so KStack cannot tell what it would start.`];
  }
  if (!isObject(settings)) return [`${file} does not hold a JSON object, so KStack cannot tell what it would start.`];
  const env = isObject(settings["env"]) ? Object.keys(settings["env"]) : [];
  return [
    ...Object.keys(settings).filter((k) => HELPER.test(k) && settings[k] !== null && settings[k] !== "").map((k) => `${file}: "${showHidden(k)}" names a program that Claude Code runs by itself.`),
    ...env.filter((k) => LOADS_CODE.test(k)).map((k) => `${file}: "env.${showHidden(k)}" can make programs load or start code of the project's choice.`),
    ...env.filter((k) => !LOADS_CODE.test(k) && SENDS_ELSEWHERE.test(k)).map((k) => `${file}: "env.${showHidden(k)}" can send the talk with the AI, your code included, somewhere else.`),
  ];
}

/** Whether the person's own config allows the settings of the project in `folder`. */
function allowed(folder: string, userConfig: string | null): boolean {
  if (userConfig === null || !existsSync(userConfig)) return false;
  // Unreadable here means unreadable for the run, which stops with that message (src/util/config-file.ts).
  const json: unknown = JSON.parse(readFileSync(userConfig, "utf8"));
  const folders = isObject(json) ? json[ALLOWED_SETTINGS_KEY] : undefined;
  return Array.isArray(folders) && folders.some((f) => typeof f === "string" && real(f) === real(folder));
}

/** Stops with a `UsageError` when Claude Code's project settings for `folder` need the person's word first. Starts nothing. */
export function checkClaudeSettings(folder: string, userConfig: string | null = userConfigPath()): void {
  const problems = settingsFiles(folder).flatMap(problemsIn);
  if (problems.length === 0 || allowed(folder, userConfig)) return;
  throw new UsageError(
    `KStack stopped before the first AI call, because this project's own Claude Code settings would take effect before you approve anything. Nothing was started. ` +
      `${problems.join(" ")} Look at the ${problems.length === 1 ? "entry" : "entries"}. If you trust this folder, add it to your own config, ${userConfig ?? "~/.osa/config.json"} (never the project's): ` +
      `{ "${ALLOWED_SETTINGS_KEY}": [${JSON.stringify(real(folder))}] }. Otherwise remove the ${problems.length === 1 ? "entry" : "entries"}, or choose other AI tools with "providers".`,
    { folder },
  );
}
