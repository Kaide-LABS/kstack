// What a person can do about a stop that `continue` alone runs into again. wayOutOf (chat-text.ts) comes first: it knows the stops with lines to run. A stop
// that is not known here keeps "Reply `continue`": most stops (a limit, a crash, a failed turn, red tests) are mended by going on.

import { readPartsIndex } from "../dispatch/parts-index.ts";
import { readWorktreeRegistry } from "../dispatch/worktree-registry.ts";
import { ExitCode } from "../domain/errors.ts";
import { inline } from "./quote.ts";

const AGAIN = "start your message with `new:` and say what you want built";
/** Said when the two builders' work was not put into the project: a new build would leave it behind without a word. */
const ON_BRANCHES = ", but what the two builders made in this phase is only on branches of their own: it is not in your project, and a new build does not begin with it";
const TWO_BUILDERS = /[Pp]arts? (?:p\d+-)?[a-eA-E]\b|[Tt]he parts\b|built in parts/;
const MERGED = /The merge (?:at HEAD )?[0-9a-f]{7,}|combine record of phase/;
const kept = (why: string): string => `What was built is kept${TWO_BUILDERS.test(why) && !MERGED.test(why) ? ON_BRANCHES : ""}.`;
const sure = (what: string, why: string): string => `**\`continue\` cannot help here:** ${what} ${kept(why)} To go on, ${AGAIN}. If the reason is something on your computer, put it right first, or it can stop the new build too.`;
/** A piece of KStack's own reason, short and safe to show. */
const piece = (text: string | undefined): string => inline((text ?? "").trim().replace(/[.\s]+$/, "").slice(0, 300));
const first = (what: string, then: string): string => `**\`continue\` alone cannot help here:** ${what} ${then} Then reply \`continue\`. Or ${AGAIN}.`;

/** The computer refused to read or write at that moment (a full disk, a file another program holds, a folder that was away): the next try can go well. */
const FOR_NOW = /\b(?:EACCES|EPERM|EBUSY|EMFILE|ENFILE|ENOSPC|EDQUOT|EROFS|EIO|ESTALE|ETIMEDOUT|ENOTCONN|EAGAIN)\b/;

/**
 * Stops whose cause is written down in the run, so that every further try ends in the same place. Not here: a merge that is made and kept but not yet
 * recorded (`The combine record could not be written`, `The part records could not be copied`, `The merge at HEAD ... was not recorded`). Going on takes
 * that merge up, checks it again and asks again for what was missing (parallel-phase.ts).
 */
const FINAL: readonly (readonly [RegExp, string | ((m: RegExpExecArray) => string)])[] = [
  [/the parts conflict in ([^\n]*?)\. /, (m) => `the two builders changed the same place in different ways (${piece(m[1])}), and their work is finished, so putting it together fails each time.`],
  [/which is not among its declared files|declares a shared file|the parts must not share a file/, "a builder changed a file that was not its own, and its work is finished, so putting the work together is refused each time."],
  [/ has (?:a declared path (\S+) that is a symlink or junction|a committed symlink \(mode 120000\) at (\S+?),)/, (m) => `a builder made a link (${piece(m[1] ?? m[2])}) where KStack expects a file or folder of its own. KStack does not follow links, and the builder's work is finished, so putting the work together is refused each time.`],
  [/ changed ([^\n]*?), which the main repository ignores/, (m) => `a builder made a file that your project tells git to ignore (${piece(m[1])}). KStack does not put such a file into the project, because it could write over one of yours, and the builder's work is finished, so putting the work together is refused each time.`],
  [/The combine record of phase \d+ (?:could not be read|did not pass its check)/, "KStack's own notes about the joined work are damaged or incomplete, and it does not go on without them."],
  [/with no turn plan \(it may be from an older KStack version\)|the worktree registry records no base for them|parts index records \S+, which the spec no longer declares/, "the notes about the two builders do not say enough to go on safely."],
  [/Part p\d+-[a-e]\b[^\n]*?(?:its worktree is not recorded as created|'s branch does not descend from the phase base|its branch no longer contains the phase boundary|that is no longer on its branch|its build-turn ledger in its worktree is )/, "the folder a builder worked in was changed from outside, and KStack cannot tell any more what was finished there."],
  [/This build's saved seats (?:cannot be read|do not give the models)|it is not known which AI models this build was approved with/, "the note of which AI models you approved cannot be read, and KStack does not let others take over."],
  [/The build-turn ledger could not be read|The hand-over records of phase \d+ could not be read|There is no saved state for this run to carry on from/, "the notes KStack needs to find the place where it stopped are missing or cannot be read."],
];

/** Stops the person can mend, by a step that comes before `continue`. */
const MENDABLE: readonly (readonly [RegExp, string, (m: RegExpExecArray) => string])[] = [
  [/Part p\d+-[a-e]\b[^\n]*? but its worktree (\S[^\n]*?) is missing\./, "the folder a builder worked in is not there any more.", (m) => `If you moved, renamed or deleted ${piece(m[1])}, or it is on a disk that is not connected, put it back.`],
  [/the spec for phase \d+ \(([^)\n]*)\) is not in the repository|phases are recorded as finished, but (\S+) is missing/, "a file that KStack needs to go on is not there any more.", (m) => `Put ${piece(m[1] ?? m[2])} back; if it was saved with git, git can bring it back.`],
  [/was built in parts, so it cannot go on one part at a time: ([^\n]*)/, "two builders had begun this phase, and KStack cannot use two builders now.", (m) => `Set back what was changed since then. KStack's reason: ${piece(m[1])}.`],
  [/ was planned on ([^\n]*?) but would now run on ([^\n]*?), so/, "the AI tools in your settings are not the ones the builders had begun with.", (m) => `Set them back to ${piece(m[1])} (now: ${piece(m[2])}).`],
  [/osa\.config\.json now gives its (\w+) as ([^\n]*?), but the build started with ([^\n]*?)\. Start/, "the AI tools in your settings are not the ones this build started with.", (m) => `Set the ${piece(m[1])} back to ${piece(m[3])} in \`osa.config.json\` (now: ${piece(m[2])}).`],
  [/worktree (\S.*?) is on branch (\S+), not its own branch (\S+?)[.;\s]/, "a builder's own folder was switched to another branch.", (m) => `Switch the folder ${piece(m[1])} back to the branch ${piece(m[3])}.`],
  [/The current branch no longer contains the commit that closed|The repository history no longer holds the commit that closed/, "your project is on another branch than the build, or its history was changed.", () => "Switch back to the branch the build was on, or undo that change."],
];

/** Files a builder left beside its saved work: the check before joining refuses them each time, and the person can take them away. */
const LEFT_FILES = /^Part ([A-E]) (?:has ((?:modified tracked|staged|untracked) files[^\n]*?) outside \.osa|changed ([^\n]*?) outside the project's folder), which would not be merged/m;
async function leftFiles(repoDir: string, runId: string, why: string): Promise<string | null> {
  // `The merge at HEAD ... was not recorded`: going on takes that merge up and looks again.
  const m = MERGED.test(why) ? null : LEFT_FILES.exec(why.replace(/^.*?(?=Part [A-E] )/gm, ""));
  if (m === null) return null;
  const registry = await readWorktreeRegistry(repoDir, runId).catch(() => null);
  const folders = (registry?.entries ?? []).filter((e) => e.part.endsWith(`-${(m[1] ?? "").toLowerCase()}`)).map((e) => e.path);
  const folder = folders.at(-1);
  const where = folder === undefined ? "the folder that builder worked in" : piece(folder);
  return m[3] !== undefined
    ? first(`a builder changed files outside your project's folder (${piece(m[3])}), and KStack does not put those into your project.`, `They are only in that builder's own copy: undo those changes in ${where}.`)
    : first("a builder left files that it did not save with git, and KStack does not put work together while they lie there.", `Look in ${where} (${piece(m[2])}): keep a copy of what you want, then delete them or undo the changes there.`);
}

/** What helps instead of a plain `continue`, or null when going on can mend it. `why`: what KStack says stopped the run. */
export async function pastMending(repoDir: string, runId: string, why: string, exitCode: number | null = null): Promise<string | null> {
  for (const [re, what, then] of MENDABLE) {
    const m = re.exec(why);
    if (m !== null) return first(what, then(m));
  }
  if (exitCode === ExitCode.DRIVER_START_INCOHERENT) return first("your project holds a file `BUILD_COMPLETE.md`, which says that a build is finished, and it is not from this run.", "Move that file to another place or give it another name.");
  if (FOR_NOW.test(why)) return null;
  const left = await leftFiles(repoDir, runId, why);
  if (left !== null) return left;
  for (const [re, what] of FINAL) {
    const m = re.exec(why);
    if (m !== null) return sure(typeof what === "string" ? what : what(m), why);
  }
  // The words of a part that failed are the AI tool's; that it is never run again stands in the index.
  if (/was built in parts and not every part finished/.test(why)) {
    const failed = (await readPartsIndex(repoDir, runId).catch(() => null))?.entries.some((e) => e.state === "failed") ?? false;
    const cause = /Part p\d+-[a-e] failed: ([^\n]*?)\. (?:Its worktree|No worktree)/.exec(why)?.[1];
    const again = cause === undefined || /is recorded failed; only a part that stopped/.test(cause);
    if (failed) return sure(`one of the two builders failed for good${again ? "" : ` (${piece(cause)})`}, and KStack does not run a failed builder again.`, why);
  }
  return null;
}
