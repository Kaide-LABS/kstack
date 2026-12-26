// Shows the project's test run while it works: that it runs, for how long, and how many tests passed or failed so far when the output tells it. Like the live
// view of an AI's turn (src/dispatch/live-turn.ts) it only listens: the run, its output and its result are what they are without it. The count is for a person
// who waits; whether the tests passed is decided elsewhere, from the whole output.

import { randomUUID } from "node:crypto";
import { LineSplitter } from "../adapters/live-activity.ts";
import { startLiveTurnFromContext } from "../dispatch/live-turn.ts";
import type { LiveTurnHandle } from "../dispatch/live-turn.ts";
import { runProcess } from "../util/exec.ts";
import type { RunTestSuiteInput, TestSuiteOutcome } from "./test-runner.ts";

export type SuiteRunner = (input: RunTestSuiteInput) => Promise<TestSuiteOutcome>;

const MAX_OPEN_SUITES = 1000;

/** Counts the tests in the output of the common test programs as it arrives. What it does not know it does not count. */
export class TestCounter {
  passed = 0;
  failed = 0;
  private readonly out = new LineSplitter();
  private readonly err = new LineSplitter();
  /** Node's `spec` output opens a group with `▶ name` and closes it like a test. */
  private readonly open = new Map<string, number>();
  /** Node's TAP output writes `1..n` at the end of a group, and then the group itself like a test: how far that line is indented. */
  private group: number | null = null;
  /** The failures are listed once more. */
  private over = false;

  stdout(chunk: Buffer): void {
    this.out.push(chunk, (l) => this.line(l));
  }

  /** Python's unittest writes one character per test there, without ending the line. */
  stderr(chunk: Buffer): void {
    const text = chunk.length < 4096 ? chunk.toString("utf8") : "";
    if (/^[.FEsxu]+\r?\n?$/.test(text)) this.dots(text.trim());
    else this.err.push(chunk, (l) => (/^[.FEsxu]*$/.test(l.trim()) ? undefined : this.line(l)));
  }

  words(): string | null {
    return this.passed + this.failed === 0 ? null : `${String(this.passed)} passed, ${String(this.failed)} failed`;
  }

  private add(ok: boolean, n = 1): void {
    if (ok) this.passed += n;
    else this.failed += n;
  }

  private dots(text: string): void {
    for (const c of text) if (c === "." || c === "F" || c === "E") this.add(c === ".");
  }

  private line(raw: string): void {
    // eslint-disable-next-line no-control-regex
    const line = raw.slice(0, 2000).replace(/\u001b\[[0-9;]*m/g, "").trimEnd();
    if (/^(?:[✖✗×] failing tests:|ℹ tests \d|# tests \d|=+ (?:FAILURES|ERRORS|short test summary info) =+|failures:)/.test(line)) this.over = true;
    if (this.over || line === "") return;

    const tap = /^(\s*)(not )?ok \d+\b(.*)$/.exec(line);
    if (tap !== null) {
      const parent = this.group === (tap[1] as string).length;
      this.group = null;
      if (!parent && !/# (?:SKIP|TODO)\b/i.test(tap[3] as string)) this.add(tap[2] === undefined);
      return;
    }
    const plan = /^(\s+)1\.\.\d+$/.exec(line);
    if (plan !== null) {
      this.group = (plan[1] as string).length - 4;
      return;
    }
    const opened = /^\s*▶ (.+?)(?: \(\d[\d.]*ms\))?$/.exec(line);
    if (opened !== null) {
      const name = opened[1] as string;
      if (this.open.size < MAX_OPEN_SUITES) this.open.set(name, (this.open.get(name) ?? 0) + 1);
      return;
    }
    const mark = /^\s*([✔✓√✖✕✗×]) (.+)$/.exec(line);
    if (mark !== null) {
      const ok = "✔✓√".includes(mark[1] as string);
      const rest = mark[2] as string;
      // Vitest: one line per file.
      const file = /\((\d+) tests?(?: \| (?:(\d+) failed)?[^)]*)?\)/.exec(rest);
      if (file !== null) {
        const failed = Number(file[2] ?? 0);
        this.add(true, Math.max(0, Number(file[1]) - failed));
        this.add(false, failed);
        return;
      }
      const name = rest.replace(/ \(\d[\d.]*ms\)$/, "");
      const groups = this.open.get(name) ?? 0;
      if (groups > 0) {
        if (groups === 1) this.open.delete(name);
        else this.open.set(name, groups - 1);
      } else if (!/# (?:SKIP|TODO)\b/i.test(rest)) this.add(ok);
      return;
    }
    const pytest = /^(?:\S+\.py\s+)?([.FEsxX]+)\s+\[\s*\d+%\]$/.exec(line) ?? /^\S+\.py\s+([.FEsxX]+)$/.exec(line);
    if (pytest !== null) return this.dots(pytest[1] as string);
    const word =
      /^\S+::\S.* (PASSED|FAILED|ERROR)\b/.exec(line)?.[1] ??
      /^--- (PASS|FAIL): /.exec(line)?.[1] ??
      /^test .+ \.\.\. (ok|FAILED)$/.exec(line)?.[1] ??
      /^test\w* \(.+\).* \.\.\. (ok|FAIL|ERROR)$/.exec(line)?.[1];
    if (word !== undefined) this.add(/^(?:PASS|ok)/.test(word));
  }
}

/** Wraps a suite runner so that each run of it shows as an entry of its own. */
export function liveSuite(run: SuiteRunner, remote = false): SuiteRunner {
  return async (input) => {
    const live = startLiveTurnFromContext({ turnId: `tests/${randomUUID()}`, role: "tests", part: null, provider: null, repoDir: input.repoDir, purpose: "tests", about: input.kind === "baseline" ? "before the build" : `after phase ${String(input.phase)}` });
    if (live === null) return run(input);
    let outcome: TestSuiteOutcome | null = null;
    let counter: TestCounter | null = null;
    try {
      const inner = input.runProcessFn ?? runProcess;
      let starts = 0;
      outcome = await run({
        ...input,
        ...(remote ? {} : { runProcessFn: (o: Parameters<typeof runProcess>[0]) => {
          starts += 1;
          counter = new TestCounter();
          return inner({ ...o, ...listen(live, counter, starts > 1) });
        } }),
      });
      return outcome;
    } finally {
      const result = outcome?.entry.result ?? null;
      const words = (counter as TestCounter | null)?.words() ?? null;
      const failed = result === null || result === "failed" || result === "timed_out" || result === "cancelled";
      live.finish(!failed, result === null ? null : `${result.replace(/_/g, " ")}${words === null || result === "could_not_start" ? "" : ` (${words})`}`);
    }
  };
}

function listen(live: LiveTurnHandle, counter: TestCounter, again: boolean): { readonly onStdout: (c: Buffer) => void; readonly onStderr: (c: Buffer) => void } {
  const what = again ? "running the failed tests once more" : "running";
  live.tell(what);
  const told = (): void => {
    const words = counter.words();
    if (words !== null) live.tell(`${what}, ${words} so far`);
  };
  return {
    onStdout: (c) => {
      counter.stdout(c);
      told();
    },
    onStderr: (c) => {
      counter.stderr(c);
      told();
    },
  };
}
