// Which process works on a run. One run has at most one owner at a time: the first terminal run, `harnessify resume`, or the server a run was started or
// carried on in.
//
// Each time a process takes a run it creates the next numbered file `.osa/runs/<id>/owner.<n>.json` with an exclusive create, so of two processes that
// want the same number exactly one gets it. The highest number is the owner now. The files are never deleted: a number that was used once can never be
// created again by a process that looked long ago and acts late.
//
// The run is free again when the owner said so (`released`), when its process is gone, or when it has stopped giving a sign of life. The owner touches its
// file every {@link OWNER_BEAT_MS}. A process that looks compares the file only with itself, never with a clock, and calls the owner gone after
// {@link OWNER_SILENT_LOOKS} looks without a touch. That covers what a process number cannot tell: a number used again by another program after a restart, and
// an owner on a machine that is no longer there.
//
// A silent owner on this computer whose process still exists, and is not a later one with its number, is paused (Ctrl+Z, marked text in a Windows console) or
// hangs. It keeps its run, so that it can go on; the person is told so, and how to end it. When the system does not tell whether it is the same process, the
// run stays held too, and the person is told which file to delete.
//
// An owner on another machine that was only paused can lose its run. It finds the next number at its next beat, before it records any result (`stillOwns`),
// and stops; it never takes the run back.

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readFile, readdir, stat, utimes, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { processLivenessVerdict } from "../util/lock.ts";
import { beganAt, ownStart } from "../util/process-tree.ts";

export const OWNER_BEAT_MS = 2_000;
/** Looks at a silent owner before it counts as gone: 30 s, many beats, so a busy machine does not lose a run that is being worked on. */
export const OWNER_SILENT_LOOKS = 120;
const LOOK_EVERY_MS = 250;
/** After so many looks (3 s) the person is told that something is being waited for. */
const SLOW_LOOKS = 12;
/** Numbers are used one after another. One much higher than the last was not made by this program: it is not counted, so it cannot use the numbers up. */
const BIGGEST_GAP = 1_000;

/** What a process sees before it decides to carry a run on. */
export interface RunLook {
  /** The highest number used so far (0 = none). {@link takeRun} needs it: if anybody took the run in between, that number is no longer the highest. */
  readonly number: number;
  /** The process that works on the run now, in words, or null when the run is free. */
  readonly heldBy: string | null;
  /** Where the person finds that process: "a terminal window on this computer". Absent when the run is free or this process has it. */
  readonly openIn?: string;
  /** Set when that process exists but gives no sign of life. `file`: the owner file, when nobody can tell whether it is still the same process. */
  readonly silent?: { readonly pid: number; readonly file?: string };
}

export interface RunOwner {
  /** False once another process has taken the run over. Read from disk, so it is right even just after this process was paused. */
  stillOwns(): boolean;
  /** Aborted when this process finds out that it lost the run. */
  readonly lost: AbortSignal;
  /** Gives the run free. A second call does nothing. */
  release(): Promise<void>;
}

/** What a person sees of a process that works on a run. */
const PLACES = {
  terminal: "a terminal window",
  mcp: "an AI tool that uses KStack (such as Claude Code or Codex)",
  chat: "a chat with KStack (in T3 Code or a similar app)",
} as const;
type Place = keyof typeof PLACES;
/** Said when the owner file does not tell. */
export const SOMEWHERE = "another window, terminal or AI tool";
let thisPlace: Place = "terminal";
/** Says once, at the start of a server, that this process is not a terminal command. */
export function runsAreOpenIn(place: Place): void {
  thisPlace = place;
}

/** This process, told apart from any other that has or had the same number. */
const THIS_PROCESS = randomUUID();
/** The owner files this process holds now. */
const held = new Set<string>();

const ownerPath = (folder: string, n: number): string => join(folder, `owner.${String(n)}.json`);
const codeOf = (err: unknown): unknown => (err as { code?: unknown } | null)?.code;

async function highestNumber(folder: string): Promise<number> {
  const names = await readdir(folder).catch((err: unknown) => {
    if (codeOf(err) === "ENOENT") return [];
    throw err;
  });
  const numbers = names.map((name) => Number(/^owner\.([1-9]\d{0,14})\.json$/.exec(name)?.[1] ?? 0)).sort((a, b) => a - b);
  return numbers.reduce((highest, n) => (n - highest <= BIGGEST_GAP ? n : highest), 0);
}

/** The files found silent for the whole wait, with the time of their last touch: as long as that is the same, nobody has to wait again. */
const foundSilent = new Map<string, number | null>();

/** The owner a file names, "released", or null when the file cannot be read as one (its writer was killed, or is writing it now). */
async function readOwner(path: string): Promise<{ readonly pid: number; readonly host: string; readonly process: string; readonly since: string; readonly place: string; readonly born: string | null } | "released" | null> {
  try {
    const v = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown> | null;
    if (v?.["released"] === true) return "released";
    const { pid, host, process: token, since, place, born } = v ?? {};
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 && typeof host === "string" && typeof token === "string" && typeof since === "string" ? { pid, host, process: token, since, place: typeof place === "string" && Object.hasOwn(PLACES, place) ? PLACES[place as Place] : SOMEWHERE, born: typeof born === "string" ? born : null } : null;
  } catch {
    return null;
  }
}

/**
 * The process that took the run last and has not given it free, and since when. It may be gone by now: only {@link lookAtRun} tells. Null when the run was
 * given free, or its files do not say. Reads two things and does not wait, so it can be asked again and again.
 */
export async function lastTaker(folder: string): Promise<{ readonly pid: number; readonly since: string } | null> {
  const number = await highestNumber(folder).catch(() => 0);
  const owner = number === 0 ? null : await readOwner(ownerPath(folder, number));
  return owner === null || owner === "released" ? null : { pid: owner.pid, since: owner.since };
}

/**
 * Whether another process works on the run in `folder`. Changes nothing. Answers at once for a free run and for an owner whose process is gone, within a beat
 * for a living one, and after the silence above for one that cannot be asked. `silentLooks` is for tests; `onSlow` is called once when the answer takes long.
 */
export async function lookAtRun(folder: string, silentLooks = OWNER_SILENT_LOOKS, onSlow?: () => void): Promise<RunLook> {
  const number = await highestNumber(folder);
  if (number === 0) return { number, heldBy: null };
  const path = ownerPath(folder, number);
  type Owner = Exclude<Awaited<ReturnType<typeof readOwner>>, "released">;
  const by = (owner: NonNullable<Owner>): RunLook => ({ number, heldBy: `process ${String(owner.pid)} on ${owner.host}, since ${owner.since}`, openIn: `${owner.place} on ${owner.host === hostname() ? "this computer" : `the computer "${owner.host}"`}` });
  // An owner file of an earlier version does not say when its process began: then the silence decides, as it did there.
  const afterSilence = async (owner: Owner): Promise<RunLook> => {
    const same = owner === null || owner.host !== hostname() || owner.born === null ? false : await beganAt(owner.pid, owner.born);
    if (owner === null || same === false || processLivenessVerdict(owner.pid) === "dead") return { number, heldBy: null };
    return { ...by(owner), silent: { pid: owner.pid, ...(same === null ? { file: path } : {}) } };
  };
  let first: number | null = null;
  let last: Owner = null;
  for (let look = 0; look < silentLooks; look++) {
    const owner = await readOwner(path);
    if (owner === "released") return { number, heldBy: null };
    if (owner?.process === THIS_PROCESS) return { number, heldBy: held.has(path) ? "this process" : null };
    if (owner !== null && owner.host === hostname() && processLivenessVerdict(owner.pid) === "dead") return { number, heldBy: null };
    const touched = await stat(path).then((s) => s.mtimeMs, () => null);
    first ??= touched;
    last = owner;
    // One beat of time, for an owner that has just woken up.
    if (look * LOOK_EVERY_MS > OWNER_BEAT_MS && foundSilent.has(path) && foundSilent.get(path) === touched) return afterSilence(owner);
    if (look === SLOW_LOOKS) onSlow?.();
    if (touched !== first && (await readOwner(path)) !== "released") {
      if (owner === null) return { number, heldBy: "another process", openIn: SOMEWHERE };
      return by(owner);
    }
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
  }
  if (silentLooks >= OWNER_SILENT_LOOKS) foundSilent.set(path, first);
  return afterSilence(last);
}

/** Makes this process the owner of a run that {@link lookAtRun} found free, or null when another process took it since that look. */
export async function takeRun(folder: string, look: RunLook): Promise<RunOwner | null> {
  const path = ownerPath(folder, look.number + 1);
  const next = ownerPath(folder, look.number + 2);
  try {
    await writeFile(path, JSON.stringify({ pid: process.pid, host: hostname(), process: THIS_PROCESS, since: new Date().toISOString(), place: thisPlace, born: await ownStart() }) + "\n", { encoding: "utf8", flag: "wx" });
  } catch (err) {
    if (codeOf(err) === "EEXIST") return null;
    throw err;
  }
  // A number just below a planted one: that one counts from now on, so this one would not be the highest.
  if ((await highestNumber(folder)) !== look.number + 1) return null;
  held.add(path);
  const lost = new AbortController();
  // The person may delete the file of a paused process (see `silent`); another process then uses its number.
  const usedAgain = (): boolean => {
    try {
      return !readFileSync(path, "utf8").includes(THIS_PROCESS);
    } catch {
      return false;
    }
  };
  const stillOwns = (): boolean => {
    if (!lost.signal.aborted && (existsSync(next) || usedAgain())) {
      clearInterval(beat);
      held.delete(path);
      lost.abort();
    }
    return !lost.signal.aborted;
  };
  const beat = setInterval(() => {
    if (!stillOwns()) return;
    const now = new Date();
    utimes(path, now, now).catch(() => undefined);
  }, OWNER_BEAT_MS);
  beat.unref();
  return {
    stillOwns,
    lost: lost.signal,
    release: async () => {
      clearInterval(beat);
      if (!held.has(path)) return;
      // A file that cannot be written leaves an owner that gives no sign of life, or is gone: the run is free a little later.
      await writeFile(path, JSON.stringify({ released: true }) + "\n", "utf8").catch(() => undefined);
      held.delete(path);
    },
  };
}

/** Forgets what this process owns, as if it had been restarted (tests). The files stay as a killed process leaves them. */
export function forgetOwnedRuns(): void {
  held.clear();
  foundSilent.clear();
}
