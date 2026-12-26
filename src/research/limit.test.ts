import assert from "node:assert/strict";
import { test } from "node:test";
import type { BabyPrd } from "../domain/intake.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import { samplePrd } from "../osa/fixtures.test.ts";
import { limitNote, limitNoteOf, limitResearch, namedInRequirements, researchToApprove } from "./limit.ts";

const plan = (free: number, docs: readonly string[], over: Partial<BabyPrd> = {}): BabyPrd => {
  const base = samplePrd();
  const items = Array.from({ length: free }, (_, i) => ({ slug: `f${String(i)}`, title: `Free ${String(i)}`, question: "q", modules: ["general-web" as const] }));
  return { ...base, ...over, researchPlan: { ...base.researchPlan, items, docsTargets: [...docs] } };
};
const names = (n: number): string[] => Array.from({ length: n }, (_, i) => `Tool${String(i)}`);
const sizes = (p: BabyPrd): [number, number] => [p.researchPlan.items.length, p.researchPlan.docsTargets.length];

test("the limit covers free items and documentation together, and both get a place", () => {
  for (const [free, docs, max, want] of [
    [2, 12, 2, [1, 1]],
    [8, 12, 20, [8, 12]],
    [8, 12, 8, [4, 4]],
    [8, 12, 5, [2, 3]],
    [2, 12, 8, [2, 6]],
    [4, 0, 1, [1, 0]],
    [8, 1, 4, [3, 1]],
    [9, 0, 4, [4, 0]],
    [3, 5, 1, [0, 1]],
    [64, 64, 64, [32, 32]],
  ] as const) {
    const cut = limitResearch(plan(free, names(docs)), max);
    assert.deepEqual(sizes(cut.prd), want, `${String(free)} free and ${String(docs)} documentation at ${String(max)}`);
    assert.equal(cut.skipped.length, free + docs - want[0] - want[1], "everything left out is named");
  }
});

test("documentation the requirements speak of comes first, then the plan's order; what is kept stays in the plan's order", () => {
  const prd = plan(1, ["Vitest", "Zod", "TypeScript", "Stripe API", "Node.js"], { constraints: ["It must use node.js and take payments with Stripe."] });
  assert.equal(namedInRequirements(prd, "Stripe API"), true);
  assert.equal(namedInRequirements(prd, "Vitest"), false);
  const cut = limitResearch(prd, 4);
  assert.deepEqual(cut.prd.researchPlan.docsTargets, ["Vitest", "Stripe API", "Node.js"]);
  assert.deepEqual(cut.skipped, ["Zod (documentation)", "TypeScript (documentation)"]);
});

test("what was read before the stop is kept and takes a place; nothing more is read than the limit allows, and a target named twice is one", () => {
  const prd = plan(4, names(6));
  const cut = limitResearch(prd, 4, { item: () => false, target: (t) => ["Tool3", "Tool4", "Tool5"].includes(t) });
  assert.deepEqual(cut.prd.researchPlan.docsTargets, ["Tool3", "Tool4", "Tool5"]);
  assert.equal(cut.prd.researchPlan.items.length, 1);
  const all = limitResearch(prd, 2, { item: () => false, target: () => true });
  assert.deepEqual(sizes(all.prd), [0, 6], "all of it is there already, and nothing new is started");
  assert.deepEqual(sizes(limitResearch(plan(1, ["Zod", "Zod", "Zod"]), 3).prd), [1, 1]);
});

test("the note names what is left out, fits an assumption however long the names are, and is found again in the plan", () => {
  const cut = limitResearch(plan(2, names(12)), 2);
  const note = limitNote(cut, 2);
  assert.match(note, /^Research is limited to 2 of 14 planned topics \(research\.maxItems is 2\)\. Not read: Free 1; Tool1 \(documentation\);/);
  assert.equal(limitNoteOf({ ...cut.prd, assumptions: [{ text: note, risk: "safe" }] }), note);
  const long = limitNote(limitResearch(plan(1, Array.from({ length: 64 }, (_, i) => `${String(i)}${"x".repeat(110)}`)), 2), 2);
  assert.ok(long.length <= 500, String(long.length));
  assert.match(long, / and \d+ more\.$/);
});

test("the person is told what is read and what is left out, also by a light run and when research is off", () => {
  const limits = { enabled: true, maxItems: 4, light: null };
  const [read, skipped] = researchToApprove(plan(2, names(4)), limits);
  assert.match(read as string, /^Research reads 4 topics, and each one costs money\. Questions: Free 0; Free 1\. Documentation: Tool0; Tool1\.$/);
  assert.match(skipped as string, /Not read: Tool2 \(documentation\); Tool3 \(documentation\)\.$/);
  const light = researchToApprove(plan(5, names(5)), { ...limits, maxItems: 20, light: { ...OsaConfig.parse({}).process.light, maxResearchItems: 3, maxDocsTargets: 3 } });
  assert.match(light.join("\n"), /reads 6 topics[\s\S]*Not read because this is a light run \(process\.light\): Free 3; Free 4; Tool3 \(documentation\); Tool4 \(documentation\)\./);
  assert.match(researchToApprove(plan(2, []), { ...limits, enabled: false }).join(), /switched off/);
});

test("doubles are taken out before the limit is counted, so a carried-on research never passes it", () => {
  const prd = plan(0, ["Node", "node", "Node ", "Zod", "C#", "C++"]);
  const readNode = { item: () => false, target: (t: string) => t.trim().toLowerCase() === "node" };
  const cut = limitResearch(prd, 3, readNode);
  assert.deepEqual(cut.prd.researchPlan.docsTargets, ["Node", "Zod", "C#"]);
  assert.equal(cut.planned, 4);
  assert.deepEqual(limitResearch(plan(0, ["Zod", "zod"]), 20).prd.researchPlan.docsTargets, ["Zod"]);
});

