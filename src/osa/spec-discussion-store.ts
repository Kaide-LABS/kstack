// The spec discussion's notes folder, `runs/<id>/spec-discussion/`: one file per finished call, so a run that was killed does not pay again for what
// it finished (design 4.4). The folder is outside `runs/<id>/spec/`, so the spec hash does not cover it, and it is committed with the spec.
// Every file goes through the redactor before it is written. Nothing here calls a model.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { repoRelToAbs } from "../util/paths.ts";
import { redactJson } from "../util/redact.ts";
import type { IgnoredField } from "./spec-discussion-schemas.ts";

/** Repo-relative folder of a run's discussion notes. */
export function specDiscussionDirRel(runId: string): string {
  return `runs/${runId}/spec-discussion`;
}

/** The hash a finished call is keyed by: the exact prompt text it was sent. A changed PRD, setting or earlier answer changes the prompt, so a stale file is never used. */
export function promptHash(prompt: string): string {
  // The spec stage's own prompt fences the research report with a random nonce; two runs of the same prompt differ only there.
  const steady = prompt.replace(/(<<<(?:END-)?UNTRUSTED-DATA )[0-9a-f]{12}/g, "$1<nonce>");
  return createHash("sha256").update(steady).digest("hex");
}

/** What one finished call leaves behind. `reply` is the parsed (and redacted) reply, or the writer's text. */
export interface StepFile {
  readonly inputHash: string;
  readonly reply: unknown;
  readonly tokens: number;
  readonly durationMs: number;
  /** What was removed from the reply before it was kept (extra fields and the like): where, what it was called, why. Absent when nothing was. */
  readonly ignored?: readonly IgnoredField[];
}

export class DiscussionStore {
  private readonly repoDir: string;
  private readonly dir: string;
  private made = false;

  constructor(repoDir: string, runId: string) {
    this.repoDir = repoDir;
    this.dir = specDiscussionDirRel(runId);
  }

  /** The folder, repo-relative. It exists once something has been written. */
  get dirRel(): string {
    return this.dir;
  }

  get started(): boolean {
    return this.made;
  }

  private async ensure(): Promise<void> {
    if (this.made) return;
    await mkdir(repoRelToAbs(this.repoDir, this.dir), { recursive: true });
    this.made = true;
  }

  /** The file `name` if it is there, readable, and was written for exactly this prompt; otherwise null. A damaged file is simply not used. */
  async read(name: string, inputHash: string): Promise<StepFile | null> {
    try {
      const parsed = JSON.parse(await readFile(repoRelToAbs(this.repoDir, `${this.dir}/${name}`), "utf8")) as Partial<StepFile> | null;
      if (parsed === null || typeof parsed !== "object" || parsed.inputHash !== inputHash || parsed.reply === undefined) return null;
      return { inputHash, reply: parsed.reply, tokens: typeof parsed.tokens === "number" ? parsed.tokens : 0, durationMs: typeof parsed.durationMs === "number" ? parsed.durationMs : 0, ...(Array.isArray(parsed.ignored) ? { ignored: parsed.ignored as readonly IgnoredField[] } : {}) };
    } catch {
      return null;
    }
  }

  async write(name: string, file: StepFile): Promise<void> {
    await this.writeJson(name, file);
  }

  /** Writes any JSON note (the ledger, for one), redacted. */
  async writeJson(name: string, value: unknown): Promise<void> {
    await this.ensure();
    await writeFile(repoRelToAbs(this.repoDir, `${this.dir}/${name}`), `${JSON.stringify(redactJson(value), null, 2)}\n`, "utf8");
  }
}
