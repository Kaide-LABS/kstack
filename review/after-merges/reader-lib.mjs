// Shared pieces: the real callers with a fake text call (no model), one "bad news" answer, one "good news" example of the same shape, and my own ways to damage an answer.
import { pathToFileURL } from "node:url"; import { resolve } from "node:path";
export const F = "```";
export async function load(dir) {
  const imp = (f) => import(pathToFileURL(resolve(dir, f)).href);
  const [intake, fid, red, imp1, lat, app, pre, cc, ev, disc, val, rew, fx] = await Promise.all(["src/osa/intake.ts", "src/agents/fidelity.ts", "src/agents/red-team.ts", "src/agents/implication.ts", "src/agents/lateral-architecture.ts", "src/agents/application.ts", "src/premortem/premortem.ts", "src/research/crosscheck.ts", "src/osa/events.ts", "src/osa/spec-discussion-schemas.ts", "src/research/validate.ts", "src/code-index/rewrite.ts", "src/osa/fixtures.test.ts"].map(imp));
  return { imp, intake, fid, red, imp1, lat, app, pre, cc, ev, disc, val, rew, fx };
}
const P = (point, approach, extra) => ({ point, approach, why: "AC1 needs it", invariant: "AC1 stays", proof: "`node --test`", risk: "names differ", ...extra });
const proposals = (w) => [P("P1", w, { parts: { A: "a", B: "b" }, files: { A: ["src/a.js"], B: ["src/b.js"] } }), P("P2", w, { contract: [] }), P("P3", w, { tests: { A: "ta", B: "tb" } })];
const src = (t) => [{ title: t, url: "http://a.example", type: "article" }];
let base; const prd = (x) => ({ ...base, problem: "p " + x, acceptanceCriteria: [x], recommendedQuestions: [] });
/** caller -> real answer (MARK is where a quote is placed), quoted example (valid for the caller's own shape check), and the check the caller does. */
export function shapes(m) {
  base = m.fx.samplePrd();
  const z = (s) => (t) => s.parse(m.intake.extractJsonObject(t));
  const reply = (s) => (t) => { const r = m.disc.parseReply(t, s, { trustedText: "" }); if (!r.ok) throw new Error(r.error); return r.value; };
  return {
    fidelity: [{ findings: [{ kind: m.fid.FIDELITY_KINDS?.[0] ?? "missing", requirement: "the tool must print MARK", detail: "spec {lacks} it, see [1]" }] }, { findings: [] }, z(m.fid.FidelityReportSchema)],
    "red team": [{ findings: [{ category: "abuse", attack: "send MARK twice", severity: "high", action: "acceptance-criterion", text: "a second send is refused" }] }, { findings: [] }, z(m.red.RedTeamReportSchema)],
    implication: [{ consequences: [{ area: m.imp1.IMPLICATION_AREAS?.[0] ?? "security", consequence: "MARK is lost", material: true, action: "acceptance-criterion", text: "nothing is lost" }] }, { consequences: [] }, z(m.imp1.ImplicationReportSchema)],
    lateral: [{ alternatives: [{ name: "one file", summary: "s MARK", howItDiffers: "h", pros: ["p"], cons: ["c"], betterWhen: "w" }], leaning: "consider-alternative", note: "n" }, { alternatives: [{ name: "x", summary: "s", howItDiffers: "h", pros: ["p"], cons: ["c"], betterWhen: "w" }], leaning: "keep-planned", note: "" }, z(m.lat.LateralReportSchema)],
    application: [{ criteria: [{ id: "AC1", status: "unmet", summary: "no MARK", evidence: [{ command: "node x.js", exit_code: 1, output_excerpt: "MARK: {}" }] }], notes: "" }, { criteria: [{ id: "AC1", status: "met", summary: "ok", evidence: [{ command: "node x.js", exit_code: 0, output_excerpt: "done" }] }], notes: "" }, z(m.app.ApplicationReportSchema)],
    premortem: [{ hypotheses: [{ claim: "crash on MARK", severity: "high", status: "confirmed", location: "a.js:1", evidence: { command: "node a.js", output: "Error: MARK" }, regression_test: null }], rechecks: [] }, { hypotheses: [], rechecks: [] }, z(m.pre.PremortemReportSchema)],
    crosscheck: [{ verdict: "issues", summary: "bad MARK", claims: [{ claim: "the page says MARK", status: "contradicted", note: "n" }] }, { verdict: "pass", summary: "all good", claims: [] }, (t) => m.cc.CrosscheckVerdictSchema.parse(m.cc.fitVerdict(m.intake.extractJsonObject(t)).value)],
    research: [{ summary: "use MARK", sources: src("real"), uncertain: ["summary"] }, { summary: "example", sources: src("ex"), uncertain: [] }, (t) => { const v = m.intake.extractJsonObject(t); const r = m.val.validateItemResult(v, [{ name: "summary", type: "string", required: true }, { name: "sources", type: "sources", required: true }, { name: "uncertain", type: "string[]", required: false }]); if (!r.valid) throw new Error("shape"); return v; }],
    "debater plan": [{ proposals: proposals("real MARK"), assumptions: [{ text: "a", tag: "safe" }] }, { proposals: proposals("example"), assumptions: [] }, reply(m.disc.BrainstormSchema)],
    "debater attack": [{ attacks: [{ point: "P1", severity: "blocker", scenario: "send MARK", test: "node --test" }] }, { attacks: [] }, reply(m.disc.AttackSchema)],
    "debater defend": [{ answers: [{ attack: "A1-1", answer: "rebut", evidence: "AC1 says MARK here" }] }, { answers: [{ attack: "A1-1", answer: "accept", revised: proposals("x")[1] }] }, reply(m.disc.DefendSchema)],
    "code index": [{ identifiers: ["parseMoney"], keywords: ["ledger", "MARK"] }, { identifiers: ["foo"], keywords: [] }, (t) => { const r = m.rew.parseRewrite(t); if (r === null) throw new Error("null"); return r; }],
    intake: [prd("prints MARK"), prd("example"), (t) => m.intake.parseIntakeReply(t)],
  };
}
const q = (s, by) => s.replaceAll("MARK", by);
/** My own damage: each is one realistic slip a model makes over the WHOLE answer or in one place. Input: the compact JSON (with MARK) and the indented one. */
export const DAMAGE = {
  "unescaped quotes": (s) => q(s, '"bad"'),
  "one unescaped quote (inches)": (s) => q(s, '5" wide'),
  "raw line break in a string": (s) => q(s, "one\ntwo"),
  "raw tab in a string": (s) => q(s, "one\ttwo"),
  "bad escape \\d": (s) => q(s, "\\d+"),
  "bad escape \\_ (markdown)": (s) => q(s, "a\\_b"),
  "windows path C:\\users": (s) => q(s, "C:\\users"),
  "missing comma between fields": (s) => q(s, "x").replace(/",(\s*)"/, '"$1"'),
  "last closing brace lost": (s) => q(s, "x").trimEnd().slice(0, -1),
  "closing bracket lost": (s) => { const t = q(s, "x"); const i = t.lastIndexOf("]"); return t.slice(0, i) + t.slice(i + 1); },
  "inner closing brace lost": (s) => q(s, "x").replace(/\}(\s*)\]/, "$1]"),
  "one closing brace too many": (s) => q(s, "x") + "}",
  "one closing brace too many inside": (s) => q(s, "x").replace(/\}(\s*)\]/, "}}$1]"),
  "Python True/None/single quotes": (s) => q(s, "x").replaceAll('"', "'").replaceAll("true", "True").replaceAll("null", "None"),
  "keys without quotes": (s) => q(s, "x").replace(/"(\w+)"(\s*:)/g, "$1$2"),
  "smart quotes": (s) => q(s, "x").replace(/"([^"]*)"/g, "\u201c$1\u201d"),
  "full-width quotes and colons": (s) => q(s, "x").replaceAll('"', "\uff02").replaceAll(":", "\uff1a"),
  "German quotes": (s) => q(s, "x").replace(/"([^"]*)"/g, "\u201e$1\u201c"),
  "guillemets": (s) => q(s, "x").replace(/"([^"]*)"/g, "\u00ab$1\u00bb"),
  "HTML-escaped quotes": (s) => q(s, "x").replaceAll('"', "&quot;"),
  "backslash before every quote": (s) => q(s, "x").replaceAll('"', '\\"'),
  "a JSON string that holds the object": (s) => JSON.stringify(q(s, "x")),
  "equals signs for colons": (s) => q(s, "x").replaceAll('":', '" ='),
  "=> for colons": (s) => q(s, "x").replaceAll('":', '" =>'),
  "comment line": (s) => q(s, "x").replace("{", '{ // my answer\n'),
  "ellipsis": (s) => q(s, "x").replace(/\](?=[^\]]*$)/, ", ...]"),
  "trailing comma": (s) => q(s, "x").replace(/(\s*)\}$/, ",$1}"),
  "leading + diff marks": (s) => q(s, "x").split("\n").map((l) => "+ " + l).join("\n"),
  "quoted with > on each line": (s) => q(s, '"bad"').split("\n").map((l) => "> " + l).join("\n"),
  "template braces {{ }}": (s) => q(s, "x").replaceAll("{", "{{").replaceAll("}", "}}"),
  "first brace lost": (s) => q(s, "x").replace("{", ""),
  "first line lost": (s) => q(s, "x").replace(/^\{\s*"\w+"\s*:\s*/, ""),
  "round brackets for braces": (s) => q(s, "x").replaceAll("{", "(").replaceAll("}", ")"),
  "cut after 60%": (s) => { const t = q(s, "x"); return t.slice(0, Math.floor(t.length * 0.6)); },
  "cut after 25%": (s) => { const t = q(s, "x"); return t.slice(0, Math.floor(t.length * 0.25)); },
  "cut after 12 characters": (s) => q(s, "x").slice(0, 12),
  "cut after the first brace": () => "{",
  "assignment, unquoted keys": (s) => "const answer = " + q(s, "x").replace(/"(\w+)"(\s*:)/g, "$1$2") + ";",
  "YAML": (s) => yaml(JSON.parse(q(s, "x"))),
  "bold keys": (s) => q(s, "x").replace(/"(\w+)"(\s*:)/g, "**$1**$2"),
  "NaN value": (s) => q(s, "x").replace(/:\s*"x?[^"]*"/, ": NaN"),
};
function yaml(v, d = "") { if (Array.isArray(v)) return v.map((x) => `${d}- ${typeof x === "object" && x ? yaml(x, d + "  ").trimStart() : x}`).join("\n"); return Object.entries(v).map(([k, x]) => `${d}${k}:${typeof x === "object" && x ? "\n" + yaml(x, d + "  ") : " " + String(x)}`).join("\n"); }
const fence = (s, tag = "json") => `${F}${tag}\n${s}\n${F}`;
export const ANSWER_AS = { prose: (a) => a, fence: (a) => fence(a), "bare fence": (a) => fence(a, ""), "jsonc fence": (a) => fence(a, "jsonc"), "open fence": (a) => `${F}json\n${a}`, tildes: (a) => `~~~json\n${a}\n~~~`, "four backticks": (a) => "`" + fence(a) + "`", "inline code": (a) => "`" + a + "`", indented: (a) => a.split("\n").map((l) => "    " + l).join("\n"), "answer tag": (a) => `<answer>${a}</answer>`, "fence in a list": (a) => `1. Result:\n   ${F}json\n   ${a}\n   ${F}` };
export const QUOTE_AS = { "in a sentence": (e) => `If the work were clean I would return ${e} here.`, "in a fence": (e) => `The expected format is\n${fence(e)}`, "in a bare fence": (e) => `Template:\n${fence(e, "")}`, "in inline code": (e) => `The empty form is \`${e}\`.`, "for example": (e) => `For example, ${e}`, "e.g.": (e) => `A clean one looks like this, e.g. ${e}`, tildes: (e) => `~~~\n${e}\n~~~`, "in > lines": (e) => `> ${e}` };
export const JOIN = { "example first": (e, a) => `${e}\n\nMy answer:\n${a}`, "answer first": (e, a) => `${a}\n\nNote: ${e}` };
export const good = (s) => q(s, "x");
