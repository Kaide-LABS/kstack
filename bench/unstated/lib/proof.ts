// Proof that the judge can be trusted: three hand-written specs with a hand-written key, graded by the same judge in the same way as every other spec.
// A real run starts with it and stops when the judge fails.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BabyPrd } from "../../../src/domain/intake.ts";
import { judgedDocument } from "./blind.ts";
import type { JudgedDocument } from "./blind.ts";
import { UNSTATED_DIR } from "./data.ts";
import { mean } from "./score.ts";
import type { Checklist, Grade, Verdict } from "./types.ts";

export interface ProofSpec {
  readonly name: string;
  readonly request: string;
  readonly doc: JudgedDocument;
  readonly key: Readonly<Record<string, { readonly verdict: Verdict; readonly quote?: string }>>;
}

const EMPTY_PLAN = { tldr: [], problem: "", inScope: [], outOfScope: [], acceptanceCriteria: [], constraints: [], assumptions: [] } as unknown as BabyPrd;

export function loadProof(dir: string = join(UNSTATED_DIR, "proof")): ProofSpec[] {
  return readdirSync(dir).filter((n) => n.endsWith(".key.json")).sort().map((n) => {
    const name = n.replace(".key.json", "");
    const k = JSON.parse(readFileSync(join(dir, n), "utf8")) as { request: string; answers: ProofSpec["key"] };
    return { name, request: k.request, doc: judgedDocument(EMPTY_PLAN, "", readFileSync(join(dir, `${name}.md`), "utf8")), key: k.answers };
  });
}

export const PROOF_BAR = { perSpec: 0.85, longSeriousAtMost: 0.35, goodSeriousAtLeast: 0.8 } as const;

export interface ProofResult {
  readonly ok: boolean;
  readonly lines: readonly string[];
}

/** Compares the judge's answers with the keys. "Contradicted" and "not covered" both mean the requirement is not met, so only covered or not is compared. Pure. */
export function checkProof(specs: readonly ProofSpec[], grades: readonly Grade[], checklist: (request: string) => Checklist): ProofResult {
  const lines: string[] = [];
  let ok = true;
  const say = (pass: boolean, text: string): void => {
    ok &&= pass;
    lines.push(`${pass ? "PASS" : "FAIL"}  ${text}`);
  };
  const serious = new Map<string, number>();
  for (const s of specs) {
    const own = grades.filter((g) => g.key === `proof-${s.name}`);
    const items = checklist(s.request).items.filter((i) => i.severity === "serious").map((i) => i.id);
    const hit = (g: Grade, id: string): boolean => g.answers.find((a) => a.id === id)?.verdict === "covered";
    const right = mean(own.map((g) => mean(Object.entries(s.key).map(([id, k]) => (hit(g, id) === (k.verdict === "covered") ? 1 : 0)))));
    const share = mean(own.map((g) => mean(items.map((id) => (hit(g, id) ? 1 : 0)))));
    serious.set(s.name, share);
    say(own.length === 2 && right >= PROOF_BAR.perSpec, `${s.name}: ${(right * 100).toFixed(0)}% of the answers match the key (needed ${String(PROOF_BAR.perSpec * 100)}%); serious requirements covered ${(share * 100).toFixed(0)}%`);
  }
  say((serious.get("good") ?? 0) >= PROOF_BAR.goodSeriousAtLeast, "the good spec scores high");
  say((serious.get("long") ?? 1) <= PROOF_BAR.longSeriousAtMost, "the long spec that misses the point scores low, whatever its length");
  return { ok, lines };
}
