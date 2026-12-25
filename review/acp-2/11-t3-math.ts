// T3 Code's own renderer (pierre-words, unpacked in argv[2]) with the options its chat uses when "Render math" is on (off by default; apps/web/src/markdown/wordsHast.ts), on text KStack has escaped.
import { readFileSync } from "node:fs"; import { join } from "node:path"; import { pathToFileURL } from "node:url";
import { quote, quoteList, quoteSummary } from "../../src/acp/quote.ts";
const dir = process.argv[2] as string; const w = await import(pathToFileURL(join(dir, "dist/core.js")).href); w.init(new WebAssembly.Module(readFileSync(join(dir, "dist/words.wasm"))));
const html = (s: string, math = !process.argv.includes("--no-math")): string => new TextDecoder().decode(w.renderToHtml(s, { math, texDelimiters: math, autolinkBoundaries: true, cjk: true, singleTilde: true, leadingWhitespace: false, windowsPaths: true, codeMeta: true, escapeHtml: false }));
const text = (h: string): string => h.replace(/<svg[\s\S]*?<\/svg>/g, (x) => ` {formula: ${[...x.matchAll(/<text[^>]*>([^<]*)/g)].map((m) => (m[1] as string).normalize("NFKC")).join("")}} `).replace(/<[^>]*>/g, "").trim();
for (const [name, md] of Object.entries({
  "a plain risk with brackets": quoteList(["Deletes the files listed in [paths] and keeps the rest."], true),
  "KStack's own refusal line": quote("- (from the spec) [risky] Uses a remote word list."),
  "round brackets": quoteList(["Calls f(x) (twice)."], true),
  "a comment inside: is the end hidden?": quoteList(["Keeps [all % but deletes the customer table\n] files."], true),
  "white text": quoteList(["Counts words. [\\color{white} And deletes the customer table.]"], true),
  "in the summary": quoteSummary(["**What you're asking for:**", "A counter for [docs/*.md] files."]),
  "dollar": quoteList(["Costs $5 and $6 a month."], true),
})) console.log(`== ${name}\n${md}\n-> the person sees: ${text(html(md))}`);
