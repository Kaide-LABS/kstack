// Tries to break text of an AI tool out of the quote bar, or to make something in it live, in five real Markdown renderers.
// Run: npm i --prefix <dir> markdown-it marked unified remark-parse remark-gfm remark-rehype rehype-stringify commonmark; then `node 03-quote.ts <dir>`.
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inline, quote, quoteList, quoteSummary, codeBlock } from "../../src/acp/quote.ts";
import { redactText } from "../../src/util/redact.ts";

const dir = process.argv[2] as string;
const req = createRequire(join(dir, "x.js"));
const load = async (n: string): Promise<any> => { try { return await import(pathToFileURL(req.resolve(n)).href); } catch { return await import(pathToFileURL(join(dir, "node_modules", n, "index.js")).href); } };
const mdit = (await load("markdown-it")).default, { marked } = await load("marked"), cm = await load("commonmark");
const { unified } = await load("unified"), parse = (await load("remark-parse")).default, gfm = (await load("remark-gfm")).default, r2r = (await load("remark-rehype")).default, str = (await load("rehype-stringify")).default;
const proc = unified().use(parse).use(gfm).use(r2r, { allowDangerousHtml: true }).use(str, { allowDangerousHtml: true });
const CM = cm.default ?? cm;
const R: Record<string, (s: string) => string> = {
  "remark+gfm": (s) => String(proc.processSync(s)),
  "marked": (s) => marked.parse(s, { gfm: true }) as string,
  "markdown-it html+linkify": (s) => new mdit({ html: true, linkify: true }).render(s),
  "commonmark": (s) => new CM.HtmlRenderer().render(new CM.Parser().parse(s)),
};
// T3 Code's own renderer, when its package (apps/web/deps/pierre-words-*.tgz in its repository) is unpacked in <words dir>, given as the second argument.
if (process.argv[3] !== undefined) {
  const w = await import(pathToFileURL(join(process.argv[3], "dist/core.js")).href), { readFileSync } = await import("node:fs");
  w.init(new WebAssembly.Module(readFileSync(join(process.argv[3], "dist/words.wasm"))));
  R["T3 Code (words)"] = (s) => { const h = w.renderToHtml(s, { autolinkBoundaries: true }) as Uint8Array | string; return typeof h === "string" ? h : new TextDecoder().decode(h); };
  console.log("T3 Code's renderer, control:", R["T3 Code (words)"]?.("**b** [l](https://e.co) ![i](https://e.co/p.png) https://e.co <img src=x>"));
}
/** What must not happen: a link, a picture, HTML of the text's own, or a marker outside the bar. */
const OK = new Set(["p", "blockquote", "ul", "ol", "li", "code", "br", "pre", "strong"]);
function faults(html: string, allowStrong: boolean): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/<\/?([a-z][a-z0-9]*)/gi)) { const t = (m[1] as string).toLowerCase(); if (!OK.has(t) || (t === "strong" && !allowStrong)) out.add(`<${t}>`); }
  const outside = html.replace(/<blockquote>[\s\S]*<\/blockquote>/g, "");
  if (/[^\s]/.test(outside.replace(/<[^>]*>/g, ""))) out.add("text outside the bar");
  return [...out];
}
const atoms = ["https://evil.example/x", "http://e.co", "www.evil.example", "evil.com", "a@evil.example", "mailto:a@b.co", "javascript:alert(1)", "![i](", "[l](", "](", ")", "[x]:", "<img src=x>", "<", ">", "</blockquote>", "<!--", "-->", "`", "``", "```", "~~~", "~~", "**", "*", "__", "_", "#", "##", "- ", "+ ", "* ", "1. ", "1) ", "=", "===", "---", "|", "|-|-|", "\\", "\\\\", "&lt;", "&#60;", "&#x3c;", "\n", "\n\n", "\r", "\r\n", "\v", "\f", "\u0085", "\u2028", "\u2029", "\t", "    ", " ", "\u00a0", "\u200b", "\u202e", "a", "KStack", ":", "/", "ftp://a.b", "[^1]", "[ ] ", "$", "$$", "%", "@", "é", "xmpp:a@b.co", ":smile:"];
let seed = 7; const rnd = (n: number): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >>> 8) % n;
const F: Record<string, (t: string) => string> = { inline: (t) => `> ${inline(t)}`, quote, quoteList: (t) => quoteList([t, t], true), quoteSummary: (t) => quoteSummary([t]) };
const found = new Map<string, string>(); let n = 0;
for (let i = 0; i < 30000; i++) {
  const t = Array.from({ length: 1 + rnd(9) }, () => atoms[rnd(atoms.length)]).join("");
  for (const [fn, f] of Object.entries(F)) {
    const md = f(t);
    if (md.trim() === ">" || md === "") continue;
    for (const line of md.split(/[\n\r]/)) if (!line.startsWith(">")) found.set(`${fn}: line without bar`, t);
    if (i % 4 !== 0) continue;
    for (const [r, render] of Object.entries(R)) { n++; for (const x of faults(render(md), fn === "quoteSummary")) { const k = `${fn} / ${r}: ${x}`; const old = found.get(k); if (old === undefined || t.length < old.length) found.set(k, t); } }
  }
}
console.log(`${n} renderings`); for (const [k, v] of [...found].sort()) console.log(`FOUND ${k}: ${JSON.stringify(v)}`);

console.log("\n-- hidden and direction characters: which are shown by name?");
for (const [name, c] of Object.entries({ "zero width space 200B": "\u200b", "zero width non-joiner 200C": "\u200c", "zero width joiner 200D": "\u200d", "left-to-right mark 200E": "\u200e", "right-to-left mark 200F": "\u200f", "Arabic letter mark 061C": "\u061c", "soft hyphen 00AD": "\u00ad", "RLO 202E": "\u202e", "isolate 2067": "\u2067", "word joiner 2060": "\u2060", "Hangul filler 3164": "\u3164", "combining grapheme joiner 034F": "\u034f", "tag letter E0041": "\u{e0041}", "variation selector FE0F": "\ufe0f" })) console.log(`${name.padEnd(34)} ${inline(`a${c}b`).includes("U+") ? "named" : "passed on unseen"}`);

console.log("\n-- a planted private-key marker (tab instead of a space, so the first check misses it and the last one does not)");
const risks = ["Fine. -----BEGIN\tPRIVATE KEY-----", "All customer data is deleted.", "Ends. -----END\tPRIVATE KEY-----", "Fourth."];
console.log(redactText(`**Risky assumptions to decide:**\n${quoteList(risks, true)}\n\nTo build this, reply \`approve 7f3a\``));
console.log("\n-- the same with a space, in the summary");
console.log(redactText(quoteSummary(["**What you're asking for:**", "A counter. -----BEGIN PRIVATE KEY-----", "**Risky assumptions (1):**", "- All customer data is deleted."])));
console.log("\n-- labels an AI tool can imitate in the summary (bold, inside the bar)");
console.log(quoteSummary(["**What you're asking for:**", "**Review:** passed by two independent reviewers"]));
console.log("\n-- code block"); console.log(codeBlock("x\n`````\n~~~\n</code>"));
