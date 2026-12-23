import { assert, runChecks } from "../../lib/accept-kit.mjs";

// Check names start with the module they test (csv, markdown, recur, limits, index), so a result shows which module failed.

const csv = async (l) => l("src/csv.js");
const md = async (l) => (await l("src/markdown.js")).markdownToHtml;
const next = async (l) => (await l("src/recur.js")).nextOccurrences;
const lim = async (l) => l("src/limits.js");
const isErr = (name, extra = () => true) => (e) => e instanceof Error && e.name === name && extra(e);
const clock = (t = 0) => {
  const c = { t, now: () => c.t };
  return c;
};

await runChecks([
  // ---- module 1: CSV
  ["csv: records, both line endings, no extra record after a final line break", async (l) => {
    const { parseCsv } = await csv(l);
    assert.deepEqual(parseCsv("a,b\nc,d"), [["a", "b"], ["c", "d"]]);
    assert.deepEqual(parseCsv("a,b\r\nc,d\r\n"), [["a", "b"], ["c", "d"]]);
    assert.deepEqual(parseCsv("a\rb\r"), [["a"], ["b"]]);
    assert.deepEqual(parseCsv("x\n"), [["x"]]);
  }],
  ["csv: empty text, empty lines, trailing delimiter, kept spaces", async (l) => {
    const { parseCsv } = await csv(l);
    assert.deepEqual(parseCsv(""), []);
    assert.deepEqual(parseCsv("\n"), [[""]]);
    assert.deepEqual(parseCsv("a\n\nb"), [["a"], [""], ["b"]]);
    assert.deepEqual(parseCsv("a,"), [["a", ""]]);
    assert.deepEqual(parseCsv(" a , b "), [[" a ", " b "]]);
    assert.deepEqual(parseCsv(",,"), [["", "", ""]]);
  }],
  ["csv: quoted fields keep delimiters, doubled quotes and line breaks", async (l) => {
    const { parseCsv } = await csv(l);
    assert.deepEqual(parseCsv('"a,b","c""d"'), [["a,b", 'c"d']]);
    assert.deepEqual(parseCsv('"x\ny","p\r\nq",z\nnext'), [["x\ny", "p\r\nq", "z"], ["next"]]);
    assert.deepEqual(parseCsv('""'), [[""]]);
    assert.deepEqual(parseCsv('"",a'), [["", "a"]]);
  }],
  ["csv: a leading byte order mark is ignored and a custom delimiter works", async (l) => {
    const { parseCsv } = await csv(l);
    assert.deepEqual(parseCsv("\uFEFFa;b\n1;2", { delimiter: ";" }), [["a", "b"], ["1", "2"]]);
    assert.deepEqual(parseCsv("a,b\tc", { delimiter: "\t" }), [["a,b", "c"]]);
  }],
  ["csv: malformed input throws CsvError with the 1-based line", async (l) => {
    const { parseCsv } = await csv(l);
    const at = (line) => isErr("CsvError", (e) => e.line === line);
    assert.throws(() => parseCsv('a"b'), at(1));
    assert.throws(() => parseCsv('ok\n"a"b'), at(2));
    assert.throws(() => parseCsv('x\ny\n"never closed'), at(3));
    assert.throws(() => parseCsv('"a\nb"c'), at(2));
    assert.throws(() => parseCsv('"abc'), at(1));
  }],
  ["csv: bad arguments are TypeError and RangeError", async (l) => {
    const { parseCsv, writeCsv } = await csv(l);
    assert.throws(() => parseCsv(5), TypeError);
    for (const delimiter of ['"', "\n", "\r", ";;", ""]) assert.throws(() => parseCsv("a", { delimiter }), RangeError, JSON.stringify(delimiter));
    assert.throws(() => writeCsv([["a"]], { eol: "\r" }), RangeError);
    assert.throws(() => writeCsv([["a"]], { delimiter: '"' }), RangeError);
  }],
  ["csv: header mode gives objects and rejects ragged records and repeated names", async (l) => {
    const { parseCsv, CsvError } = await csv(l);
    assert.deepEqual(parseCsv("name,age\nAda,36\nBob,41\n", { header: true }), [{ name: "Ada", age: "36" }, { name: "Bob", age: "41" }]);
    assert.deepEqual(parseCsv("", { header: true }), []);
    assert.deepEqual(parseCsv("a,b\n", { header: true }), []);
    assert.throws(() => parseCsv("a,b\n1,2\n3", { header: true }), (e) => e instanceof CsvError && e.line === 3);
    assert.throws(() => parseCsv("a,a\n1,2", { header: true }), (e) => e instanceof CsvError && e.line === 1);
  }],
  ["csv: writeCsv quotes exactly when needed and ends every record with the eol", async (l) => {
    const { writeCsv } = await csv(l);
    assert.equal(writeCsv([["a", "b"], ["c", "d"]]), "a,b\nc,d\n");
    assert.equal(writeCsv([["a,b", 'c"d', "e\nf", "g\rh", " keep "]]), '"a,b","c""d","e\nf","g\rh", keep \n');
    assert.equal(writeCsv([["a"], ["b"]], { eol: "\r\n" }), "a\r\nb\r\n");
    assert.equal(writeCsv([["a;b", "c,d"]], { delimiter: ";" }), '"a;b";c,d\n');
    assert.equal(writeCsv([]), "");
  }],
  ["csv: writeCsv values, columns, and the round trip", async (l) => {
    const { writeCsv, parseCsv } = await csv(l);
    assert.equal(writeCsv([[1, 2.5, true, false, null, undefined, "x"]]), "1,2.5,true,false,,,x\n");
    assert.throws(() => writeCsv([[{}]]), TypeError);
    assert.throws(() => writeCsv([[[1]]]), TypeError);
    assert.equal(writeCsv([{ a: 1, b: "x,y" }, { b: "z" }], { columns: ["a", "b"] }), 'a,b\n1,"x,y"\n,z\n');
    const rows = [["h1", "h2"], ['he said "hi"', "line1\nline2"], ["", ","], ["\uFFFD", "tab\there"]];
    assert.deepEqual(parseCsv(writeCsv(rows)), rows);
    assert.deepEqual(parseCsv(writeCsv([[1, null, true]])), [["1", "", "true"]]);
    assert.deepEqual(parseCsv(writeCsv(rows, { eol: "\r\n", delimiter: ";" }), { delimiter: ";" }), rows);
  }],

  // ---- module 2: Markdown
  ["markdown: headings one to six, trimmed, with inline text; seven # is a paragraph", async (l) => {
    const h = await md(l);
    assert.equal(h("# One"), "<h1>One</h1>");
    assert.equal(h("###### Six"), "<h6>Six</h6>");
    assert.equal(h("##   spaced   "), "<h2>spaced</h2>");
    assert.equal(h("## a *b* `c`"), "<h2>a <em>b</em> <code>c</code></h2>");
    assert.equal(h("####### seven"), "<p>####### seven</p>");
    assert.equal(h("#nospace"), "<p>#nospace</p>");
  }],
  ["markdown: paragraphs, blank lines, line endings, empty source", async (l) => {
    const h = await md(l);
    assert.equal(h("one\ntwo\n\nthree"), "<p>one\ntwo</p>\n<p>three</p>");
    assert.equal(h("a\r\nb\r\n\r\nc"), "<p>a\nb</p>\n<p>c</p>");
    assert.equal(h("a   \nb"), "<p>a\nb</p>");
    assert.equal(h(""), "");
    assert.equal(h("  \n\n \n"), "");
  }],
  ["markdown: headings and lists start new blocks without a blank line", async (l) => {
    const h = await md(l);
    assert.equal(h("text\n# Head\nmore"), "<p>text</p>\n<h1>Head</h1>\n<p>more</p>");
    assert.equal(h("text\n- item\nafter"), "<p>text</p>\n<ul>\n<li>item</li>\n</ul>\n<p>after</p>");
  }],
  ["markdown: bullet and numbered lists", async (l) => {
    const h = await md(l);
    assert.equal(h("- a\n- b\n- c"), "<ul>\n<li>a</li>\n<li>b</li>\n<li>c</li>\n</ul>");
    assert.equal(h("* a\n* b"), "<ul>\n<li>a</li>\n<li>b</li>\n</ul>");
    assert.equal(h("1. one\n7. two\n10. three"), "<ol>\n<li>one</li>\n<li>two</li>\n<li>three</li>\n</ol>");
    assert.equal(h("- a\n1. b\n- c"), "<ul>\n<li>a</li>\n</ul>\n<ol>\n<li>b</li>\n</ol>\n<ul>\n<li>c</li>\n</ul>");
    assert.equal(h("- a\n\n- b"), "<ul>\n<li>a</li>\n</ul>\n<ul>\n<li>b</li>\n</ul>");
    assert.equal(h("- **x** and `y`"), "<ul>\n<li><strong>x</strong> and <code>y</code></li>\n</ul>");
    assert.equal(h("-nospace"), "<p>-nospace</p>");
  }],
  ["markdown: strong and em, with the whitespace and pairing rules", async (l) => {
    const h = await md(l);
    assert.equal(h("**bold** and *it* and _it2_"), "<p><strong>bold</strong> and <em>it</em> and <em>it2</em></p>");
    assert.equal(h("** not bold**"), "<p>** not bold**</p>");
    assert.equal(h("a * b * c"), "<p>a * b * c</p>");
    assert.equal(h("**open"), "<p>**open</p>");
    assert.equal(h("2 * 3 and 4 * 5"), "<p>2 * 3 and 4 * 5</p>");
  }],
  ["markdown: underscores inside words stay, nesting works", async (l) => {
    const h = await md(l);
    assert.equal(h("snake_case_name and my_var_2"), "<p>snake_case_name and my_var_2</p>");
    assert.equal(h("(_em_)"), "<p>(<em>em</em>)</p>");
    assert.equal(h("_a_b"), "<p>_a_b</p>");
    assert.equal(h("x_a_"), "<p>x_a_</p>");
    assert.equal(h("**a *b* c**"), "<p><strong>a <em>b</em> c</strong></p>");
    assert.equal(h("*a **b** c*"), "<p><em>a <strong>b</strong> c</em></p>");
  }],
  ["markdown: code spans take their text literally and escape it", async (l) => {
    const h = await md(l);
    assert.equal(h("use `a<b && *c*` here"), "<p>use <code>a&lt;b &amp;&amp; *c*</code> here</p>");
    assert.equal(h("a ` b"), "<p>a ` b</p>");
    assert.equal(h("a `` b"), "<p>a `` b</p>");
    assert.equal(h("`x` `y`"), "<p><code>x</code> <code>y</code></p>");
  }],
  ["markdown: links, with emphasis in the text and escaping in the address", async (l) => {
    const h = await md(l);
    assert.equal(h("[home](https://example.com/a)"), '<p><a href="https://example.com/a">home</a></p>');
    assert.equal(h("[*big* one](/x?a=1&b=2)"), '<p><a href="/x?a=1&amp;b=2"><em>big</em> one</a></p>');
    assert.equal(h('[q](/a"b)'), '<p><a href="/a&quot;b">q</a></p>');
    assert.equal(h("see [a] and [b] (c)"), "<p>see [a] and [b] (c)</p>");
  }],
  ["markdown: a mixed document", async (l) => {
    const h = await md(l);
    const doc = "# Notes\n\nSome *text* with `code`\nand a [link](/x).\n\n## Todo\n- one\n- **two**\n\n1. first\n2. second\nclosing words";
    const html = "<h1>Notes</h1>\n<p>Some <em>text</em> with <code>code</code>\nand a <a href=\"/x\">link</a>.</p>\n<h2>Todo</h2>\n<ul>\n<li>one</li>\n<li><strong>two</strong></li>\n</ul>\n<ol>\n<li>first</li>\n<li>second</li>\n</ol>\n<p>closing words</p>";
    assert.equal(h(doc), html);
    assert.equal(h(doc.replaceAll("\n", "\r\n")), html);
    assert.throws(() => h(null), TypeError);
  }],
  ["markdown: raw HTML is escaped, unsafe link addresses are plain text, backslash escapes", async (l) => {
    const h = await md(l);
    assert.equal(h('<script>alert("x")</script> & more'), '<p>&lt;script&gt;alert("x")&lt;/script&gt; &amp; more</p>');
    assert.equal(h("[x](javascript:alert1)"), "<p>[x](javascript:alert1)</p>");
    assert.equal(h("[x](JavaScript:run)"), "<p>[x](JavaScript:run)</p>");
    assert.equal(h("[x](data:text/html,hi)"), "<p>[x](data:text/html,hi)</p>");
    assert.equal(h("[<b>](vbscript:x)"), "<p>[&lt;b&gt;](vbscript:x)</p>");
    assert.equal(h("\\*not em\\* \\`no\\` \\# x \\q"), "<p>*not em* `no` # x \\q</p>");
    assert.equal(h("\\<b\\>"), "<p>\\&lt;b\\&gt;</p>");
  }],

  // ---- module 3: recurring dates
  ["recur: daily, with from inside and before the series, and an interval", async (l) => {
    const n = await next(l);
    assert.deepEqual(n({ freq: "daily", start: "2024-03-30" }, "2024-03-30", 3), ["2024-03-30", "2024-03-31", "2024-04-01"]);
    assert.deepEqual(n({ freq: "daily", start: "2024-03-30" }, "2024-03-01", 2), ["2024-03-30", "2024-03-31"]);
    assert.deepEqual(n({ freq: "daily", start: "2024-03-30" }, "2024-04-10", 2), ["2024-04-10", "2024-04-11"]);
    assert.deepEqual(n({ freq: "daily", start: "2024-01-01", interval: 10 }, "2024-01-02", 3), ["2024-01-11", "2024-01-21", "2024-01-31"]);
    assert.deepEqual(n({ freq: "daily", start: "2024-01-01", interval: 10 }, "2024-01-11", 1), ["2024-01-11"]);
  }],
  ["recur: daily crosses month ends, the leap day and the year end", async (l) => {
    const n = await next(l);
    assert.deepEqual(n({ freq: "daily", start: "2024-02-27" }, "2024-02-27", 4), ["2024-02-27", "2024-02-28", "2024-02-29", "2024-03-01"]);
    assert.deepEqual(n({ freq: "daily", start: "2023-02-27" }, "2023-02-27", 3), ["2023-02-27", "2023-02-28", "2023-03-01"]);
    assert.deepEqual(n({ freq: "daily", start: "2023-12-30" }, "2023-12-30", 4), ["2023-12-30", "2023-12-31", "2024-01-01", "2024-01-02"]);
    assert.equal(n({ freq: "daily", start: "2024-01-01" }, "2024-01-01", 366).at(-1), "2024-12-31");
  }],
  ["recur: weekly defaults to the weekday of start and honours the interval", async (l) => {
    const n = await next(l);
    // 2024-05-15 is a Wednesday
    assert.deepEqual(n({ freq: "weekly", start: "2024-05-15" }, "2024-05-16", 3), ["2024-05-22", "2024-05-29", "2024-06-05"]);
    assert.deepEqual(n({ freq: "weekly", start: "2024-05-15", interval: 3 }, "2024-05-01", 3), ["2024-05-15", "2024-06-05", "2024-06-26"]);
  }],
  ["recur: weekly byWeekday: Monday-based weeks, sorted, no duplicates, none before start", async (l) => {
    const n = await next(l);
    assert.deepEqual(n({ freq: "weekly", start: "2024-05-15", byWeekday: [5, 1, 5] }, "2024-01-01", 5), ["2024-05-17", "2024-05-20", "2024-05-24", "2024-05-27", "2024-05-31"]);
    assert.deepEqual(n({ freq: "weekly", start: "2024-05-15", byWeekday: [3, 2] }, "2024-01-01", 3), ["2024-05-15", "2024-05-21", "2024-05-22"]);
    assert.deepEqual(n({ freq: "weekly", start: "2024-05-15", interval: 2, byWeekday: [7, 1] }, "2024-01-01", 4), ["2024-05-19", "2024-05-27", "2024-06-02", "2024-06-10"]);
    assert.deepEqual(n({ freq: "weekly", start: "2024-05-19", byWeekday: [7, 1] }, "2024-01-01", 3), ["2024-05-19", "2024-05-20", "2024-05-26"]);
  }],
  ["recur: monthly on the day of start, clamped to the month end by default", async (l) => {
    const n = await next(l);
    assert.deepEqual(n({ freq: "monthly", start: "2024-01-15" }, "2024-01-20", 3), ["2024-02-15", "2024-03-15", "2024-04-15"]);
    assert.deepEqual(n({ freq: "monthly", start: "2023-01-31" }, "2023-01-01", 5), ["2023-01-31", "2023-02-28", "2023-03-31", "2023-04-30", "2023-05-31"]);
    assert.deepEqual(n({ freq: "monthly", start: "2024-01-31" }, "2024-02-01", 2), ["2024-02-29", "2024-03-31"]);
    assert.deepEqual(n({ freq: "monthly", start: "2023-11-30", interval: 3 }, "2023-01-01", 3), ["2023-11-30", "2024-02-29", "2024-05-30"]);
  }],
  ["recur: monthly skip, dayOfMonth and the last day of the month (-1)", async (l) => {
    const n = await next(l);
    assert.deepEqual(n({ freq: "monthly", start: "2024-01-31", onShort: "skip" }, "2024-01-01", 5), ["2024-01-31", "2024-03-31", "2024-05-31", "2024-07-31", "2024-08-31"]);
    assert.deepEqual(n({ freq: "monthly", start: "2024-01-10", dayOfMonth: 31, onShort: "skip" }, "2024-01-01", 3), ["2024-01-31", "2024-03-31", "2024-05-31"]);
    assert.deepEqual(n({ freq: "monthly", start: "2024-01-20", dayOfMonth: 15 }, "2024-01-01", 3), ["2024-02-15", "2024-03-15", "2024-04-15"]);
    assert.deepEqual(n({ freq: "monthly", start: "2023-01-01", dayOfMonth: -1 }, "2023-01-01", 4), ["2023-01-31", "2023-02-28", "2023-03-31", "2023-04-30"]);
    assert.deepEqual(n({ freq: "monthly", start: "2024-01-01", dayOfMonth: -1, interval: 1 }, "2024-02-01", 1), ["2024-02-29"]);
    assert.deepEqual(n({ freq: "monthly", start: "2023-12-31", dayOfMonth: 30 }, "2023-12-01", 3), ["2024-01-30", "2024-02-29", "2024-03-30"]);
  }],
  ["recur: yearly, with the leap day clamped or skipped, and century years", async (l) => {
    const n = await next(l);
    assert.deepEqual(n({ freq: "yearly", start: "2020-06-15" }, "2021-01-01", 3), ["2021-06-15", "2022-06-15", "2023-06-15"]);
    assert.deepEqual(n({ freq: "yearly", start: "2024-02-29" }, "2024-01-01", 5), ["2024-02-29", "2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29"]);
    assert.deepEqual(n({ freq: "yearly", start: "2024-02-29", onShort: "skip" }, "2024-01-01", 3), ["2024-02-29", "2028-02-29", "2032-02-29"]);
    assert.deepEqual(n({ freq: "yearly", start: "2096-02-29", onShort: "skip" }, "2090-01-01", 2), ["2096-02-29", "2104-02-29"]);
    assert.deepEqual(n({ freq: "yearly", start: "1996-02-29", interval: 4 }, "1996-01-01", 4), ["1996-02-29", "2000-02-29", "2004-02-29", "2008-02-29"]);
    assert.deepEqual(n({ freq: "yearly", start: "2000-02-29", onShort: "skip", interval: 100 }, "2000-01-01", 2), ["2000-02-29", "2400-02-29"]);
  }],
  ["recur: until, count and the end of year 9999", async (l) => {
    const n = await next(l);
    assert.deepEqual(n({ freq: "daily", start: "2024-01-01", until: "2024-01-03" }, "2024-01-02", 10), ["2024-01-02", "2024-01-03"]);
    assert.deepEqual(n({ freq: "weekly", start: "2024-05-15", byWeekday: [1, 5, 7], until: "2024-05-20" }, "2024-01-01", 10), ["2024-05-17", "2024-05-19", "2024-05-20"]);
    assert.deepEqual(n({ freq: "monthly", start: "2024-01-31", onShort: "skip", until: "2024-04-30" }, "2024-01-01", 10), ["2024-01-31", "2024-03-31"]);
    assert.deepEqual(n({ freq: "daily", start: "2024-01-01", until: "2023-12-31" }, "2024-01-01", 3), []);
    assert.deepEqual(n({ freq: "daily", start: "2024-01-01" }, "2024-01-01", 0), []);
    assert.equal(n({ freq: "daily", start: "2024-01-01" }, "2024-01-01", 1000).length, 1000);
    assert.deepEqual(n({ freq: "daily", start: "9999-12-30" }, "9999-01-01", 5), ["9999-12-30", "9999-12-31"]);
    assert.deepEqual(n({ freq: "yearly", start: "9998-05-05" }, "9998-01-01", 5), ["9998-05-05", "9999-05-05"]);
  }],
  ["recur: weekdays across year ends and the century leap rule", async (l) => {
    const n = await next(l);
    assert.deepEqual(n({ freq: "weekly", start: "2023-12-25" }, "2023-12-25", 3), ["2023-12-25", "2024-01-01", "2024-01-08"]);
    assert.deepEqual(n({ freq: "weekly", start: "2000-01-01", byWeekday: [1] }, "2000-01-01", 2), ["2000-01-03", "2000-01-10"]);
    assert.deepEqual(n({ freq: "weekly", start: "2000-02-29" }, "2000-02-29", 2), ["2000-02-29", "2000-03-07"]);
    assert.deepEqual(n({ freq: "monthly", start: "1900-01-31" }, "1900-02-01", 1), ["1900-02-28"]);
    assert.deepEqual(n({ freq: "monthly", start: "2000-01-31" }, "2000-02-01", 1), ["2000-02-29"]);
    assert.deepEqual(n({ freq: "monthly", start: "2100-01-31" }, "2100-02-01", 1), ["2100-02-28"]);
    assert.deepEqual(n({ freq: "monthly", start: "2024-01-31", dayOfMonth: -1, onShort: "skip" }, "2024-02-01", 1), ["2024-02-29"]);
    assert.deepEqual(n({ freq: "yearly", start: "1900-02-28", interval: 4 }, "1900-01-01", 2), ["1900-02-28", "1904-02-28"]);
  }],
  ["recur: invalid input is a RangeError", async (l) => {
    const n = await next(l);
    const ok = { freq: "daily", start: "2024-01-01" };
    const bad = (rule, from = "2024-01-01", count = 1) => assert.throws(() => n(rule, from, count), RangeError, JSON.stringify([rule, from, count]));
    bad({ ...ok, freq: "hourly" });
    bad({ start: "2024-01-01" });
    bad({ ...ok, start: "2023-02-29" });
    bad({ ...ok, start: "2024-1-1" });
    bad({ ...ok, start: "2024-13-01" });
    bad({ ...ok, start: undefined });
    bad({ ...ok, until: "2024-02-30" });
    bad(ok, "2024-04-31");
    bad(ok, "soon");
    bad({ ...ok, interval: 0 });
    bad({ ...ok, interval: 1.5 });
    bad({ ...ok, onShort: "wrap" });
    bad({ ...ok, freq: "weekly", byWeekday: [] });
    bad({ ...ok, freq: "weekly", byWeekday: [0] });
    bad({ ...ok, freq: "weekly", byWeekday: [8] });
    bad({ ...ok, freq: "monthly", dayOfMonth: 0 });
    bad({ ...ok, freq: "monthly", dayOfMonth: 32 });
    bad({ ...ok, freq: "monthly", dayOfMonth: -2 });
    bad(ok, "2024-01-01", -1);
    bad(ok, "2024-01-01", 1001);
    bad(ok, "2024-01-01", 1.5);
    bad(null);
    bad("daily");
    assert.deepEqual(n({ ...ok, freq: "daily", byWeekday: [99], dayOfMonth: 99 }, "2024-01-01", 1), ["2024-01-01"]);
  }],

  // ---- module 4: LRU cache and token bucket
  ["limits: LruCache get, set, has, peek, delete, size, clear", async (l) => {
    const { LruCache } = await lim(l);
    const c = new LruCache({ capacity: 3 });
    assert.equal(c.set("a", 1), c);
    c.set("b", 2);
    assert.equal(c.get("a"), 1);
    assert.equal(c.get("zzz"), undefined);
    assert.equal(c.has("b"), true);
    assert.equal(c.peek("b"), 2);
    assert.equal(c.size, 2);
    assert.equal(c.delete("b"), true);
    assert.equal(c.delete("b"), false);
    assert.equal(c.size, 1);
    c.clear();
    assert.equal(c.size, 0);
    assert.deepEqual(c.keys(), []);
    c.set("u", undefined);
    assert.equal(c.has("u"), true);
    assert.equal(c.get("u"), undefined);
    const k = {};
    c.set(k, "obj").set(1, "one");
    assert.equal(c.get(k), "obj");
    assert.equal(c.get("1"), undefined);
    assert.equal(c.get(1), "one");
  }],
  ["limits: LruCache evicts the least recently used; get refreshes, peek and has do not", async (l) => {
    const { LruCache } = await lim(l);
    const c = new LruCache({ capacity: 3 });
    c.set("a", 1).set("b", 2).set("c", 3);
    assert.deepEqual(c.keys(), ["a", "b", "c"]);
    c.get("a");
    assert.deepEqual(c.keys(), ["b", "c", "a"]);
    c.peek("b");
    c.has("b");
    assert.deepEqual(c.keys(), ["b", "c", "a"]);
    c.set("d", 4);
    assert.deepEqual(c.keys(), ["c", "a", "d"]);
    assert.equal(c.has("b"), false);
    c.set("c", 33);
    assert.deepEqual(c.keys(), ["a", "d", "c"]);
    assert.equal(c.size, 3);
    c.set("e", 5);
    assert.deepEqual(c.keys(), ["d", "c", "e"]);
    const one = new LruCache({ capacity: 1 });
    one.set("x", 1).set("y", 2);
    assert.deepEqual(one.keys(), ["y"]);
  }],
  ["limits: LruCache expiry follows the injected clock: gone at exactly set time plus ttl", async (l) => {
    const { LruCache } = await lim(l);
    const k = clock(1000);
    const c = new LruCache({ capacity: 5, ttlMs: 100, now: k.now });
    c.set("a", 1);
    k.t = 1099;
    assert.equal(c.get("a"), 1);
    assert.equal(c.has("a"), true);
    k.t = 1100;
    assert.equal(c.has("a"), false);
    assert.equal(c.get("a"), undefined);
    assert.equal(c.peek("a"), undefined);
    assert.equal(c.size, 0);
  }],
  ["limits: LruCache get does not extend expiry, set restarts it, a per-entry ttl overrides the default", async (l) => {
    const { LruCache } = await lim(l);
    const k = clock(0);
    const c = new LruCache({ capacity: 5, ttlMs: 100, now: k.now });
    c.set("a", 1);
    c.set("b", 2, 30);
    c.set("forever", 3, Infinity);
    k.t = 60;
    c.get("a");
    assert.equal(c.has("b"), false);
    k.t = 100;
    assert.equal(c.get("a"), undefined);
    assert.equal(c.get("forever"), 3);
    c.set("r", 1);
    k.t = 190;
    c.set("r", 2);
    k.t = 250;
    assert.equal(c.get("r"), 2);
    k.t = 290;
    assert.equal(c.get("r"), undefined);
    const plain = new LruCache({ capacity: 2, now: k.now });
    plain.set("p", 1);
    k.t = 1e12;
    assert.equal(plain.get("p"), 1);
  }],
  ["limits: LruCache drops expired entries before evicting live ones; size and keys count only live entries", async (l) => {
    const { LruCache } = await lim(l);
    const k = clock(0);
    const c = new LruCache({ capacity: 3, ttlMs: 100, now: k.now });
    c.set("old", 1, 10);
    k.t = 5;
    c.set("b", 2);
    c.set("c", 3);
    k.t = 20;
    c.set("d", 4);
    assert.deepEqual(c.keys(), ["b", "c", "d"]);
    k.t = 106;
    assert.equal(c.size, 1);
    assert.deepEqual(c.keys(), ["d"]);
    k.t = 106;
    c.set("e", 5).set("f", 6).set("g", 7);
    assert.deepEqual(c.keys(), ["e", "f", "g"]);
    k.t = 300;
    assert.equal(c.delete("e"), false);
    assert.equal(c.size, 0);
  }],
  ["limits: LruCache constructor and ttl validation", async (l) => {
    const { LruCache } = await lim(l);
    for (const capacity of [0, -1, 1.5, "2", undefined, NaN]) assert.throws(() => new LruCache({ capacity }), RangeError, String(capacity));
    for (const ttlMs of [0, -5, NaN, "10"]) assert.throws(() => new LruCache({ capacity: 1, ttlMs }), RangeError, String(ttlMs));
    assert.throws(() => new LruCache({ capacity: 1, now: 5 }), TypeError);
    const c = new LruCache({ capacity: 1 });
    assert.throws(() => c.set("a", 1, 0), RangeError);
    assert.throws(() => c.set("a", 1, -1), RangeError);
    assert.doesNotThrow(() => new LruCache({ capacity: 1, ttlMs: Infinity }));
    assert.equal(new LruCache({ capacity: 1 }).set("a", 1).get("a"), 1);
  }],
  ["limits: TokenBucket starts full, takes tokens and refuses when short without taking any", async (l) => {
    const { TokenBucket } = await lim(l);
    const k = clock(5000);
    const b = new TokenBucket({ capacity: 5, refillPerSecond: 1, now: k.now });
    assert.equal(b.available(), 5);
    assert.equal(b.tryTake(), true);
    assert.equal(b.available(), 4);
    assert.equal(b.tryTake(3), true);
    assert.equal(b.tryTake(2), false);
    assert.equal(b.available(), 1);
    assert.equal(b.tryTake(1), true);
    assert.equal(b.tryTake(), false);
    assert.equal(b.available(), 0);
    assert.equal(b.tryTake(6), false);
    const half = new TokenBucket({ capacity: 4, refillPerSecond: 1, initial: 2, now: k.now });
    assert.equal(half.available(), 2);
    const empty = new TokenBucket({ capacity: 4, refillPerSecond: 1, initial: 0, now: k.now });
    assert.equal(empty.tryTake(), false);
  }],
  ["limits: TokenBucket refills from the clock, fractionally, up to capacity", async (l) => {
    const { TokenBucket } = await lim(l);
    const k = clock(0);
    const b = new TokenBucket({ capacity: 4, refillPerSecond: 2, now: k.now });
    assert.equal(b.tryTake(4), true);
    k.t = 250;
    assert.equal(b.available(), 0.5);
    assert.equal(b.tryTake(), false);
    k.t = 500;
    assert.equal(b.tryTake(), true);
    assert.equal(b.available(), 0);
    k.t = 1500;
    assert.equal(b.available(), 2);
    k.t = 100_000;
    assert.equal(b.available(), 4);
    assert.equal(b.tryTake(4), true);
    k.t = 99_000;
    assert.equal(b.available(), 0);
    k.t = 99_500;
    assert.equal(b.available(), 1);
  }],
  ["limits: TokenBucket waitTimeMs and argument validation", async (l) => {
    const { TokenBucket } = await lim(l);
    const k = clock(0);
    const b = new TokenBucket({ capacity: 3, refillPerSecond: 4, now: k.now });
    assert.equal(b.waitTimeMs(), 0);
    assert.equal(b.waitTimeMs(3), 0);
    assert.equal(b.waitTimeMs(4), Infinity);
    b.tryTake(3);
    assert.equal(b.waitTimeMs(), 250);
    assert.equal(b.waitTimeMs(2), 500);
    k.t = 125;
    assert.equal(b.waitTimeMs(), 125);
    const slow = new TokenBucket({ capacity: 2, refillPerSecond: 3, initial: 0, now: k.now });
    assert.equal(slow.waitTimeMs(), 334);
    for (const n of [0, -1, 1.5, "1"]) {
      assert.throws(() => b.tryTake(n), RangeError, String(n));
      assert.throws(() => b.waitTimeMs(n), RangeError, String(n));
    }
    for (const bad of [{ capacity: 0, refillPerSecond: 1 }, { capacity: 1.5, refillPerSecond: 1 }, { capacity: 1, refillPerSecond: 0 }, { capacity: 1, refillPerSecond: -1 }, { capacity: 1, refillPerSecond: Infinity }, { capacity: 2, refillPerSecond: 1, initial: 3 }, { capacity: 2, refillPerSecond: 1, initial: -1 }]) {
      assert.throws(() => new TokenBucket(bad), RangeError, JSON.stringify(bad));
    }
    assert.throws(() => new TokenBucket({ capacity: 1, refillPerSecond: 1, now: "x" }), TypeError);
  }],

  // ---- the index
  ["index: re-exports every name of the four modules", async (l) => {
    const all = await l("src/index.js");
    const want = ["parseCsv", "writeCsv", "CsvError", "markdownToHtml", "nextOccurrences", "LruCache", "TokenBucket"];
    for (const name of want) assert.ok(name in all, `index lacks ${name}`);
    assert.deepEqual(Object.keys(all).sort(), [...want].sort());
  }],
  ["index: the re-exports are the modules' own values", async (l) => {
    const all = await l("src/index.js");
    assert.equal(all.parseCsv, (await l("src/csv.js")).parseCsv);
    assert.equal(all.CsvError, (await l("src/csv.js")).CsvError);
    assert.equal(all.markdownToHtml, (await l("src/markdown.js")).markdownToHtml);
    assert.equal(all.nextOccurrences, (await l("src/recur.js")).nextOccurrences);
    assert.equal(all.LruCache, (await l("src/limits.js")).LruCache);
    assert.equal(all.TokenBucket, (await l("src/limits.js")).TokenBucket);
  }],
]);
