// A repository can name programs in its own Git settings and in .git/hooks, and git starts them during ordinary calls. A copied or unpacked folder brings
// both along. Until the person approved the build KStack therefore gives git settings of its own (GIT_CONFIG_COUNT, which wins over every file) that switch
// those programs off. A program that the person's own settings name (their user or system file) keeps working. Git also fetches nothing until then
// (NO_FETCHING): getting a missing file from a remote has too many ways to start a program. src/util/exec.ts applies all of it.

import { randomUUID } from "node:crypto";
import { devNull } from "node:os";

/** One Git setting: its name and its value. */
export type GitSetting = readonly [name: string, value: string];

/** For every git call KStack makes: the file system monitor may be a program of the repository, and it only makes git faster. */
export const NO_MONITOR: readonly GitSetting[] = [["core.fsmonitor", "false"]];

/**
 * Until the approval git fetches nothing, neither here nor in a submodule: these variables win over every setting. No KStack call needs a remote before it.
 * The first keeps git from getting a missing file by itself. A Git before 2.45 may not know it. The second closes every transport, in every version: it names
 * the only one that is allowed, and there is none of that name. A repository could make one (`remote.<name>.vcs` with an alias, also for an empty name), so
 * the name cannot be guessed.
 */
export const NO_FETCHING = { GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: `none-${randomUUID()}` } as const;

/** Git writes this into its log of the branch (`git reflog`) for every commit that KStack, or an AI tool it started for a build, makes. A person's has it not. */
export const BUILD_MARK = { GIT_REFLOG_ACTION: "kstack-build" } as const;

/** `env` with the mark, and with git's log of the branch switched on: without the log no commit can be told from a person's. */
export function markedForBuild(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return { ...withGitSettings(env, [["core.logAllRefUpdates", "true"]]), ...BUILD_MARK };
}

/** How git says that it needs an object it has not got: with a word about {@link NO_FETCHING}, which newer versions leave out, or only as a broken file. */
const MISSING = /lazy fetching disabled|transport '.*' not allowed|^fatal: git cat-file [0-9a-f]{40,64}: bad file|unable to read (?:tree |sha1 file of .*)?\(?[0-9a-f]{40,64}|invalid object \d+ [0-9a-f]{40,64} for |could not read [0-9a-f]{40,64}/im;

/** What the person reads when git failed because a part of the history is missing; null when it failed for another reason. */
export function missingHistory(stderr: string): string | null {
  if (!MISSING.test(stderr)) return null;
  return (
    "KStack: a part of this project's Git history is missing on this computer, and before you approve the build KStack lets git fetch nothing. " +
    "If you trust the folder, get everything with `git fetch --refetch --no-filter` in it, then try again. Git said:"
  );
}

/** Until the approval, in every repository: no hooks, and no clean-up in the background (it can start `gc.recentObjectsHook`). */
const ALWAYS_OFF: readonly GitSetting[] = [...NO_MONITOR, ["core.hooksPath", devNull], ["gc.auto", "0"], ["maintenance.auto", "false"]];

/** Settings that name one program, and what git uses without them. */
const DEFAULTS: readonly (readonly [RegExp, string])[] = [
  [/^gpg\.(?:openpgp\.)?program$/, "gpg"],
  [/^gpg\.x509\.program$/, "gpgsm"],
  [/^gpg\.ssh\.program$/, "ssh-keygen"],
  [/^gpg\.ssh\.defaultkeycommand$/, ""],
  // The next ones run when git fetches a missing object of a partial clone by itself.
  [/^core\.sshcommand$/, "ssh"],
  [/^core\.askpass$/, ""],
  [/^core\.alternaterefscommand$/, "true"],
  [/^remote\..*\.uploadpack$/s, "git-upload-pack"],
  [/^protocol\.ext\.allow$/, "never"],
  [/^protocol\.allow$/, "user"],
  // git-lfs runs an extension's program for every file it handles.
  [/^lfs\.extension\..*\.(?:clean|smudge)$/s, "cat"],
];

const FILTER = /^filter\.(.*)\.(?:clean|smudge|process|required)$/s;
/** What `git lfs install` writes. */
const LFS_COMMAND = /^git-lfs (?:clean|smudge|filter-process)(?: --skip)?(?: -- %f)?$/;

interface Entry {
  readonly own: boolean;
  readonly name: string;
  readonly value: string;
}

/** What {@link switchesFor} found in `git config --null --show-scope --show-origin --list`. */
export interface GitSwitches {
  readonly settings: readonly GitSetting[];
  /** Filters (`filter.<name>.clean`) that only the repository defines and that are switched off. */
  readonly filtersOff: readonly string[];
  /** The files the settings came from, as git names them. */
  readonly files: readonly string[];
}

/** The settings that switch the repository's own programs off, from the list git prints. */
export function switchesFor(listing: string): GitSwitches {
  const fields = listing.split("\0");
  const entries: Entry[] = [];
  const files = new Set<string>();
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const [scope = "", origin = "", setting = ""] = fields.slice(i, i + 3);
    const end = setting.indexOf("\n");
    entries.push({ own: scope !== "local" && scope !== "worktree", name: end < 0 ? setting : setting.slice(0, end), value: end < 0 ? "true" : setting.slice(end + 1) });
    if (origin.startsWith("file:")) files.add(origin.slice("file:".length));
  }
  const theirs = entries.filter((e) => !e.own);
  const ownValue = (name: string): string | undefined => entries.findLast((e) => e.own && e.name === name)?.value;
  const settings: GitSetting[] = [...ALWAYS_OFF];
  const filtersOff = new Set<string>();

  for (const name of new Set(theirs.map((e) => e.name))) {
    const program = DEFAULTS.find(([pattern]) => pattern.test(name));
    if (program !== undefined) settings.push([name, ownValue(name) ?? program[1]]);
    // The first of these settings counts, so another one cannot win; without the protocol git never asks for it.
    if (name === "core.gitproxy") settings.push(["protocol.git.allow", "never"]);
    // Git asks `protocol.allow` for every protocol without a rule of its own, and `ext::` starts any program.
    // Of several upload programs git takes the first, which is the repository's; it starts one only for a remote that is a folder.
    if (/^remote\..*\.uploadpack$/s.test(name)) settings.push(["protocol.file.allow", "never"]);
    if (name === "protocol.allow") settings.push(["protocol.ext.allow", ownValue("protocol.ext.allow") ?? "never"]);
  }
  // An empty helper clears the list that git collected from all files; the person's own follow again.
  if (theirs.some((e) => /^credential\.(?:.*\.)?helper$/s.test(e.name))) {
    settings.push(["credential.helper", ""], ...entries.filter((e) => e.own && /^credential\.(?:.*\.)?helper$/s.test(e.name)).map((e): GitSetting => [e.name, e.value]));
  }
  for (const filter of new Set(theirs.map((e) => FILTER.exec(e.name)?.[1]).filter((f) => f !== undefined))) {
    const commands = theirs.filter((e) => FILTER.exec(e.name)?.[1] === filter && !e.name.endsWith(".required"));
    if (commands.every((e) => LFS_COMMAND.test(e.value))) continue;
    const mine = (key: string): string | undefined => ownValue(`filter.${filter}.${key}`);
    const known = mine("clean") !== undefined || mine("process") !== undefined;
    for (const key of ["clean", "smudge", "process"]) settings.push([`filter.${filter}.${key}`, mine(key) ?? ""]);
    settings.push([`filter.${filter}.required`, mine("required") ?? "false"]);
    if (!known) filtersOff.add(filter);
  }
  // Newer git versions also read hooks from the settings, and core.hooksPath does not reach those.
  for (const hook of new Set(entries.map((e) => /^hook\.(.*)\.command$/s.exec(e.name)?.[1]).filter((h) => h !== undefined))) settings.push([`hook.${hook}.enabled`, "false"]);
  return { settings, filtersOff: [...filtersOff], files: [...files] };
}

/** `env` with `settings` for git added after those it already carries. */
export function withGitSettings(env: Readonly<Record<string, string | undefined>>, settings: readonly GitSetting[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v;
  let n = Number.parseInt(out["GIT_CONFIG_COUNT"] ?? "", 10) || 0;
  for (const [name, value] of settings) {
    out[`GIT_CONFIG_KEY_${String(n)}`] = name;
    out[`GIT_CONFIG_VALUE_${String(n)}`] = value;
    n += 1;
  }
  return { ...out, GIT_CONFIG_COUNT: String(n) };
}

const NO_DIFF_PROGRAMS = ["--no-ext-diff", "--no-textconv"];
/** Git looks for changed files in a submodule with the submodule's own settings, and those can name a filter. Another commit in it is still seen. */
const NOT_INSIDE_SUBMODULES = "--ignore-submodules=dirty";
const SAFE_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  diff: [...NO_DIFF_PROGRAMS, NOT_INSIDE_SUBMODULES],
  log: NO_DIFF_PROGRAMS,
  show: NO_DIFF_PROGRAMS,
  status: [NOT_INSIDE_SUBMODULES],
};

/** A git call of KStack's own with the options that keep it from starting a program that compares files, turns them into text, or is named in a submodule. */
export function withSafeOptions(args: readonly string[]): readonly string[] {
  const at = args.findIndex((a, i) => !a.startsWith("-") && args[i - 1] !== "-c");
  return [...args.slice(0, at + 1), ...(SAFE_OPTIONS[args[at] ?? ""] ?? []), ...args.slice(at + 1)];
}
