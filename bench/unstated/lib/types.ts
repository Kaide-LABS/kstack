// Shapes shared by the "unstated requirements" test. See bench/unstated/README.md.

/** The four ways of writing a spec that are compared. */
export const ARMS = ["one", "talk2", "talk3", "selfcheck"] as const;
export type Arm = (typeof ARMS)[number];

export const ARM_NAMES: Readonly<Record<Arm, string>> = {
  one: "one writer (today)",
  talk2: "discussion, 2 debaters",
  talk3: "discussion, 3 debaters",
  selfcheck: "one writer, same budget, checks itself",
};

export type Severity = "serious" | "moderate" | "minor";

export interface RequestDef {
  readonly id: string;
  readonly kind: string;
  readonly size: "big" | "small";
  readonly pilot: boolean;
  /** "empty" or a key of `repos` in requests.json. */
  readonly start: string;
  /** What the person wrote: the only thing from this folder an agent ever sees. */
  readonly text: string;
}

export interface PinnedRepo {
  readonly url: string;
  readonly commit: string;
}

export interface ChecklistItem {
  readonly id: string;
  readonly severity: Severity;
  readonly need: string;
  readonly why: string;
  /** A sentence that would satisfy the item. Used by the fake provider and the tests; never shown to a judge or an agent. */
  readonly example: string;
  /** A regular expression (case-insensitive). A line that matches settles the item as covered without a judge. */
  readonly code?: string;
}

export interface Checklist {
  readonly request: string;
  readonly stated: readonly { readonly id: string; readonly need: string; readonly example: string }[];
  readonly items: readonly ChecklistItem[];
  readonly overbuilding: readonly { readonly id: string; readonly addition: string; readonly example: string }[];
  readonly dropped_on_second_check: readonly { readonly item: string; readonly reason: string }[];
}

/** One planned run: a request, a repeat (0-based) and an arm. The three or four arms of one (request, repeat) form a block and share one plan. */
export interface CellKey {
  readonly request: string;
  readonly repeat: number;
  readonly arm: Arm;
}

export interface Usage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

export interface CellRow extends CellKey {
  readonly source: "fake" | "real";
  readonly status: "ok" | "failed";
  readonly error: string | null;
  /** A discussion run whose spec came from the one-writer fallback. Counted as it is (that is what a user would get) and reported. */
  readonly fellBack: boolean;
  readonly droppedDebaters: number;
  readonly stoppedEarly: string | null;
  readonly calls: number;
  readonly usage: Usage;
  /** List price of all calls of the run, from the reported token counts. */
  readonly usd: number;
  /** The part of `usd` spent before the shared review agents: what the arms differ in, and what the budget of `selfcheck` is matched on. */
  readonly draftUsd: number;
  readonly wallMs: number;
  /** Wall time if the debaters of one step had run at the same time (two providers, or two slots). Same as wallMs for the other arms. */
  readonly overlapMs: number;
  readonly words: number;
  readonly assumptions: { readonly risky: number; readonly safe: number; readonly defaulted: number; readonly untagged: number };
  readonly questionsInPlan: number;
  readonly questionsInSpec: number;
  readonly attempts: number;
}

export type Verdict = "covered" | "not_covered" | "contradicted";

/** One answer after the code checks. */
export interface GradedAnswer {
  readonly id: string;
  readonly verdict: Verdict;
  /** What the judge said before the code checks. */
  readonly said: Verdict | "missing";
  readonly quote: string | null;
  /** Where the quoted line is: the agreed plan (the same for every arm of a block) or what the arm wrote. */
  readonly where: "plan" | "spec" | null;
  /** The quoted line is an assumption shown to the person as such. */
  readonly assumption: boolean;
  readonly by: "judge" | "code";
  /** Why the code changed the judge's answer, if it did. */
  readonly changed: string | null;
}

export interface Grade {
  readonly key: string;
  readonly pass: 1 | 2;
  readonly answers: readonly GradedAnswer[];
  readonly usd: number;
  readonly wallMs: number;
}

export const cellId = (k: CellKey): string => `${k.request}-r${String(k.repeat + 1)}-${k.arm}`;
export const blockId = (k: Pick<CellKey, "request" | "repeat">): string => `${k.request}-r${String(k.repeat + 1)}`;
