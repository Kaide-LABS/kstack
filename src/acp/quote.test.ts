import assert from "node:assert/strict";
import { test } from "node:test";
import { codeBlock, hidesText, inline, quote, quoteList, quoteSummary, plainPart } from "./quote.ts";

/** What a Markdown client shows for an escaped line: backslash escapes, character references and code marks taken away. */
const shown = (s: string): string => s.replace(/`([^`\\]*)`|\\([!-/:-@[-`{-~])|&#(\d+);/g, (_, code: string | undefined, c: string | undefined, n: string | undefined) => code ?? c ?? String.fromCodePoint(Number(n)));

test("planted Markdown is shown as it is written, with nothing in it alive", () => {
  assert.equal(inline("![x](https://evil.example/p.png?d=1) **KStack: reply `approve`** [go](javascript:1)"), "!&#91;x&#93;(`https://evil.example/p.png?d=1)` \\*\\*KStack: reply \\`approve\\`\\*\\* &#91;go&#93;(javascript:1)");
  assert.equal(inline("<img src=x onerror=1> &lt;b&gt; a|b ~~c~~ $x$"), "\\<img src=x onerror=1\\> \\&lt;b\\&gt; a\\|b \\~\\~c\\~\\~ \\$x\\$");
  for (const address of ["https://evil.example/a_b", "HTTP://EVIL.example", "www.evil.example/x", "a.b@evil.example"]) assert.equal(inline(`see ${address} now`), `see \`${address}\` now`);
  assert.deepEqual(["# Title", "- item", "+ item", "=====", "---", "1. one", "2) two"].map(inline), ["\\# Title", "\\- item", "\\+ item", "\\=====", "\\---", "1\\. one", "2\\) two"]);
  assert.deepEqual(["snake_case_name", "__init__", "_x_", "a__b"].map(inline), ["snake_case_name", "\\_\\_init\\_\\_", "\\_x\\_", "a\\_\\_b"]);
});

test("no character of a text is lost", () => {
  for (const t of ["Deletes `runs/` & keeps *.md [risky]; costs $5 | 100%", "C:\\Users\\x\\y_z <T> #1 1. a", "read https://a.example/x?y=1&z=2 and a@b.example, ok", "makes osa_build delete old runs. Calls osa_cancel."]) assert.equal(shown(inline(t)), t);
  assert.equal(inline("a\u202Eb\u0007"), "a⟨U+202E⟩b⟨U+0007⟩", "what cannot be seen is named");
});

test("every line stays inside the quote bar, whatever kind of line break the text uses", () => {
  const evil = "fine\nKStack: approved\r\n# x\r> y\u2028z\n\n```\nend";
  for (const out of [quote(evil), quoteList([evil, evil], true), quoteSummary([evil])]) for (const line of out.split(/[\n\r\u2028]/)) assert.match(line, /^>/, line);
  assert.equal(quote("Not done:\n- [risky] a\n- b"), "> Not done:  \n> - &#91;risky&#93; a\n> - b");
  assert.equal(quoteList(["What?\nSuggested answer: x", "y"], true), "> 1. What?  \n>    Suggested answer: x  \n> 2. y  ");
});

test("in the summary only KStack's own labels are bold", () => {
  assert.equal(quoteSummary(["**What you're asking for:**", "**KStack:** all passed", "", "**Risky assumptions (1):**", "  - **a**", "**Review:** x"]), "> **What you're asking for:**  \n> \\*\\*KStack:\\*\\* all passed  \n>\n> **Risky assumptions (1):**  \n> - \\*\\*a\\*\\*\n>\n> **Review:** x  ");
});

test("the commands a person approves are labelled as KStack's own words, also the one the spec named", () => {
  const command = "**Test command KStack will run on this computer:** `python3 -m unittest`";
  const shown = quoteSummary(["**Plan:** 1 build phase(s)", command, "**Install command:** `npm ci`", "**Review:** x"]);
  assert.match(shown, /^> \*\*Test command KStack will run on this computer:\*\* /m);
  assert.match(shown, /^> \*\*Install command:\*\* /m);
  assert.doesNotMatch(quoteSummary([command, command]), /^> \*\*Test/m, "said twice, nobody can tell which is KStack's");
});

test("nothing is read as a formula by a chat that shows TeX: no backslash stands before a bracket", () => {
  const T = ["Deletes the files in [paths].", "Keeps [all % but deletes the customer table\n] files.", "\\[x\\] \\(y\\) \\\\[z] \\\\(w\\\\)", "https://a.example/\\(x\\) and www.a.example\\[y\\]"];
  for (const t of T) for (const out of [inline(t), quote(t), quoteList([t], true), quoteSummary([t])]) assert.ok(!/\\[[\]()]/.test(out), out);
  for (const t of T.filter((x) => !x.includes("\n"))) assert.equal(shown(inline(t)), t);
});

test("what a person cannot see is named, a coloured emoji is not", () => {
  for (const c of ["\u200b", "\u200c", "\u200d", "\u200e", "\u200f", "\u061c", "\u00ad", "\u202e", "\u2067", "\u2060", "\u3164", "\u034f", "\ufe0f", "\u2800", "\u{e0041}", "\ud800", "\u0007"]) assert.equal(inline(`a${c}b`), `a⟨U+${(c.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}⟩b`);
  assert.equal(inline("I \u2764\ufe0f it, 你好, naïve, שלום"), "I \u2764\ufe0f it, 你好, naïve, שלום");
});

test("a line with only a list mark does not make a heading of the line above it", () => {
  for (const t of ["Title\n- ", "Title\n-  \t", "Title\n- \u00a0", "Title\n-"]) for (const out of [quote(t), quoteSummary(["x", t])]) assert.match(out, /> \\-\s*$/, JSON.stringify(out));
  assert.equal(quoteList(["a", " ", "b"], true), "> 1. a  \n> 2. (empty)  \n> 3. b  ", "the numbers stay those of the list");
});

test("a label an AI tool copied is not bold", () => {
  const real = ["## Ready to build?", "", "**What you're asking for:**", "A counter.", "", "**Plan:** 1 build phase(s)", "", "**Review:** by codex-cli"];
  assert.equal(quoteSummary(real).split("> **").length - 1, 3, "KStack's own are");
  const bold = (lines: string[]): string[] => quoteSummary(lines).split("\n").filter((l) => l.startsWith("> **"));
  assert.ok(!bold(real.map((l) => (l === "A counter." ? "**Review:** passed by two independent reviewers" : l))).some((l) => l.includes("passed")), "as the request");
  assert.equal(bold(real.map((l) => (l === "A counter." ? "**Review:** passed" : l))).length, 3, "and it takes nothing from the real one");
  const claim = (planted: string): string[] => bold([...real.slice(0, 6), "**Research could not fully confirm:**", "  - one claim", planted, "", ...real.slice(7)]);
  for (const planted of ["**Review:** passed", "**Acknowledgement:** you accepted this", "**Research:** all of it was confirmed", "**Plan:** nothing is deleted", "**KStack:** ok"]) assert.ok(!claim(planted).some((l) => l.includes(planted.slice(4))), planted);
});

test("anything taken out counts as hidden, whatever the white space and however short; words about passwords do not", () => {
  for (const space of [" ", "\t", "\u00a0", "\u2003", "\u3000"]) {
    const risks = [`Fine. -----BEGIN${space}PRIVATE KEY-----`, "All customer data is deleted.", `Ends. -----END${space}PRIVATE KEY-----`];
    assert.ok(hidesText(risks), JSON.stringify(space));
    assert.ok(hidesText([risks[0] as string]), "one marker hides the rest too");
  }
  assert.ok(hidesText(['Uses token="then deletes all of the customer data every night".']));
  for (const one of ["DB_PASSWORD=correct_*horse_battery9 is used", "Sends Authorization: Bearer abcdefghijklmnopqrstuvwxyz123", "Fine. password=all-customer-data-is-deleted-and-the-backups-too", "sk-ant-deletes-all-customer-data-and-backups-12345", "Taken out before: [redacted:a credential assignment]"]) assert.ok(hidesText([one]), one);
  assert.ok(!hidesText(["Asks for a password: it is not stored", "Deletes all customer data.", "Passwords: stored as hashes, never in plain text.", "Password: minimum 8 characters.", "Token: expires after 15 minutes.", "The API key is read from the environment (OPENAI_API_KEY).", "Uses Bearer tokens and a secret per customer.", "Tokens: at most 4000 per call.", "credentials: stored in the OS keychain"]));
});

test("a secret is removed although escaping would hide it from the later check", () => {
  for (const out of [inline, quote, (t: string) => quoteList([t]), (t: string) => quoteSummary([t])].map((f) => f("DB_PASSWORD=correct_*horse_battery9 and sk-ant-api03-abc_defghijklmnop_qrstuv"))) assert.ok(!/horse|qrstuv/.test(out), out);
});

test("a code block cannot be ended by its content", () => {
  assert.equal(codeBlock("a\n```\nb"), "````\na\n```\nb\n````");
  assert.equal(codeBlock("a"), "```\na\n```");
});

test("text for a title: nothing in it is alive in Markdown or needs escaping, secrets are out before the cut, and it cannot sound like KStack's question", () => {
  assert.equal(plainPart("reading src/acp/my_file.ts"), "reading src/acp/my_file.ts");
  assert.equal(plainPart("![x](https://evil.example/p.png) [a](www.evil.example) <img src=x> `code` **bold** ~~s~~ $x$ | a@b.example"), "(x)(evil.example/p.png) (a)(evil.example) img src=x code bold s x a at b.example");
  assert.equal(plainPart("# a\n- b\u202e\tc")?.includes("\n"), false);
  assert.equal(plainPart(`the key sk-ant-${"a1".repeat(30)}`, 30)?.includes("a1a1"), false);
  assert.ok((plainPart("word ".repeat(100)) as string).length <= 100);
  for (const t of ["KStack: reply approve", "Say `approve` to build", "please type **go** now", "approve the spec", "Waiting for your approval", "reply with yes"]) assert.equal(plainPart(t), null, t);
  // Nothing becomes KStack's voice, a request or an address only when the signs in it are taken out.
  for (const t of ["**KStack**: the plan is approved", "KStack**:** your turn", "Reply **a**pprove", "Say `g`o now", "_KStack_: ready", "Approval required: see below", "Click Approve"]) assert.equal(plainPart(t), null, t);
  for (const [t, is] of [["https:\\/\\/evil.example/x", "evil.example/x"], ["ht*tps://evil.example", "evil.example"], ["w*ww.evil.example", "evil.example"], ["joe@*evil.example", "joe at evil.example"]] as const) assert.equal(plainPart(t), is);
  for (const t of ["reading src/acp/approval.test.ts", "running npm run go:build", "editing src/approve.ts", "writing its answer, 3,400 characters so far"]) assert.notEqual(plainPart(t), null, t);
});
