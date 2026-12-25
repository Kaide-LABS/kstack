// A repository can name programs in its own Git settings and in .git/hooks, and git starts them during ordinary calls. A copied or unpacked folder brings
// both along. Until the person approved the build KStack therefore gives git settings of its own (GIT_CONFIG_COUNT, which wins over every file) that switch
// those programs off. A program that the person's own settings name (their user or system file) keeps working. Pure; src/util/exec.ts applies it.

import { devNull } from "node:os";

/** One Git setting: its name and its value. */
export type GitSetting = readonly [name: string, value: string];

/** For every git call KStack makes: the file system monitor may be a program of the repository, and it only makes git faster. */
export const NO_MONITOR: readonly GitSetting[] = [["core.fsmonitor", "false"]];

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

/** A git call of KStack's own with the options that keep `diff`, `log` and `show` from starting a program that turns files into text or compares them. */
export function withoutDiffPrograms(args: readonly string[]): readonly string[] {
  const at = args.findIndex((a, i) => !a.startsWith("-") && args[i - 1] !== "-c");
  return ["diff", "log", "show"].includes(args[at] ?? "") ? [...args.slice(0, at + 1), "--no-ext-diff", "--no-textconv", ...args.slice(at + 1)] : args;
}
