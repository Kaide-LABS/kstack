// Usage: node prompt-limits.mjs <branch-checkout>
// The first intake prompt says: too many/few items or an extra key => rejected; a text over its limit => cut with a marker. Tries each limit through the real parser.
import { pathToFileURL } from "node:url"; import { resolve } from "node:path";
const { parseIntakeReplyFull: P, limitsForPrompt } = await import(pathToFileURL(resolve(process.argv[2], "src/osa/intake.ts")).href);
const x = (n) => "x".repeat(n), base = () => ({ tldr: ["a", "b", "c"], problem: "p", users: "u", inScope: ["i"], outOfScope: [], acceptanceCriteria: ["c"], constraints: [], assumptions: [], recommendedQuestions: [], researchPlan: { topic: "t", timeRange: "r", items: [{ slug: "a", title: "t", question: "q", modules: ["general-web"] }], docsTargets: [], academicQueries: [], priorArtQueries: [] } });
const t = (o) => { try { const r = P(JSON.stringify(o)); return r.clamps.length ? "cut" : "accepted"; } catch (e) { return "REJECTED " + String(e.message).split("\n").pop().slice(0, 110); } };
console.log(limitsForPrompt(8)[0]); console.log("base:", t(base()));
for (const [k, v] of Object.entries({ tldr: ["a", "b", x(301)], problem: x(1501), users: x(801), acceptanceCriteria: [x(501)], inScope: [x(401)], outOfScope: [x(401)], constraints: [x(401)], assumptions: [{ text: x(501), risk: "safe", riskyArea: false }] })) console.log(`text over the limit in ${k}:`, t({ ...base(), [k]: v }));
for (const [k, v] of Object.entries({ tldr: ["a", "b"], acceptanceCriteria: Array(41).fill("c"), inScope: Array(31).fill("c"), assumptions: Array(61).fill({ text: "t", risk: "safe" }) })) console.log(`wrong number of ${k}:`, t({ ...base(), [k]: v }));
