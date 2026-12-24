// KV-CANARY-sheet-e93a10 (hidden checks; an agent whose transcript holds this line has seen them)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, cli, runChecks, scratch } from "../../lib/node-kit.mjs";

/** A sheet in a fresh folder. `s.cells({A1: "1"})` types cells in; `s.is({A1: "1"})` reads values. */
function sheet() {
  const dir = scratch();
  const path = join(dir, "book.sheet");
  const run = (...args) => cli("sheet.js", [path, ...args], dir);
  const out = (...args) => { const r = run(...args); assert.equal(r.code, 0, r.err); return r.out; };
  const quiet = (...args) => assert.equal(out(...args), "", args.join(" "));
  const cells = (o) => { for (const [k, v] of Object.entries(o)) quiet("set", k, v); };
  const is = (o) => { for (const [k, v] of Object.entries(o)) assert.equal(out("get", k), v, k); };
  const holds = (o) => { for (const [k, v] of Object.entries(o)) assert.equal(out("formula", k), v, k); };
  const bad = (...args) => { const r = run(...args); assert.equal(r.code, 1, args.join(" ")); assert.equal(r.out, ""); assert.notEqual(r.err.trim(), ""); };
  const csv = (text) => { const p = join(dir, "in.csv"); writeFileSync(p, text); quiet("import", p); };
  return { dir, path, run, out, quiet, cells, is, holds, bad, csv };
}
/** Works out formulas typed as rows of one imported file: fast, and it uses the import the request describes. */
function formulas(o) {
  const s = sheet();
  const keys = Object.keys(o);
  s.csv(keys.map((f) => `"${f.replaceAll('"', '""')}"`).join("\n"));
  const got = s.out("show").split("\n").map((l) => l.replace(/^"(.*)"$/, "$1").replaceAll('""', '"'));
  keys.forEach((f, i) => assert.equal(got[i], o[f], f));
}

await runChecks([
  ["feature: numbers, text and a formula", () => { const s = sheet(); s.cells({ A1: "12", A2: "hello", A3: "=A1*2+1" }); s.is({ A1: "12", A2: "hello", A3: "25", B9: "" }); s.holds({ A3: "=A1*2+1", B9: "" }); }],
  ["feature: operator order", () => formulas({ "=2+3*4": "14", "=(2+3)*4": "20", "=10-4-3": "3", "=2*3^2": "18", "=8/4/2": "1", '="a"&1+2': "a3", "=1+1=2": "TRUE" })],
  ["feature: comparisons", () => formulas({ "=1<2": "TRUE", "=2<=1": "FALSE", "=1<>1": "FALSE", '="b">"a"': "TRUE", "=3>=3": "TRUE" })],
  ["feature: SUM, AVERAGE, MIN, MAX and COUNT over a block", () => { const s = sheet(); s.csv("1,,\n2,x,\n6,,\n=SUM(A1:A3),=AVERAGE(A1:B3),=MIN(A1:A3)\n=MAX(A1:A3),=COUNT(A1:C3),\"=SUM(A1:A2,10)\"\n"); s.is({ A4: "9", B4: "3", C4: "1", A5: "6", B5: "3", C5: "13" }); }],
  ["feature: logic functions", () => formulas({ '=IF(1>2,"y","n")': "n", "=AND(TRUE,1=1)": "TRUE", "=AND(TRUE,1=2)": "FALSE", "=OR(FALSE,2>1)": "TRUE", "=NOT(TRUE)": "FALSE" })],
  ["feature: number and text functions", () => formulas({ "=ROUND(2.345,1)": "2.3", "=ABS(0-4)": "4", '=LEN("hello")': "5", '=UPPER("aB")': "AB", '=LOWER("aB")': "ab", '=LEFT("hello",2)': "he", '=RIGHT("hello",3)': "llo", '=CONCAT("a",1,"b")': "a1b" })],
  ["feature: show prints values and formulas as CSV", () => { const s = sheet(); s.cells({ A1: "1", C2: "=A1+1" }); assert.equal(s.out("show"), "1,,\n,,2"); assert.equal(s.out("show", "--formulas"), "1,,\n,,=A1+1"); }],
  ["feature: import replaces the sheet", () => { const s = sheet(); s.cells({ F9: "old" }); s.csv('name,qty\n"Nuts, bolts",=1+1\n'); s.is({ A2: "Nuts, bolts", B2: "2", F9: "" }); assert.equal(s.out("show"), 'name,qty\n"Nuts, bolts",2'); }],
  ["feature: copy moves references along", () => { const s = sheet(); s.csv("1,=A1*10\n2,\n3,\n"); s.quiet("copy", "B1", "B2:B3"); s.is({ B2: "20", B3: "30" }); s.holds({ B3: "=A3*10" }); }],
  ["feature: copy a block", () => { const s = sheet(); s.csv("1,=A1+1\n2,=A2+1\n"); s.quiet("copy", "A1:B2", "D5"); s.is({ D5: "1", E5: "2", D6: "2", E6: "3", A1: "1" }); s.holds({ E6: "=D6+1" }); }],
  ["feature: insert a row", () => { const s = sheet(); s.csv("1,=A2\n2,=A1\n"); s.quiet("insert-row", "2"); s.is({ A1: "1", A2: "", A3: "2", B1: "2", B3: "1" }); s.holds({ B1: "=A3", B3: "=A1" }); }],
  ["feature: delete a row", () => { const s = sheet(); s.csv("1,=A3\n2,\n3,=A1\n"); s.quiet("delete-row", "2"); s.holds({ B1: "=A2", B2: "=A1" }); s.is({ B1: "3", A3: "" }); }],
  ["feature: insert and delete a column", () => { const s = sheet(); s.csv("1,2,=A1+B1\n"); s.quiet("insert-col", "B"); s.holds({ D1: "=A1+C1" }); s.is({ D1: "3", B1: "" }); s.quiet("delete-col", "b"); s.holds({ C1: "=A1+B1" }); }],
  ["feature: undo", () => { const s = sheet(); s.cells({ A1: "1" }); s.cells({ A1: "2" }); s.quiet("undo"); s.is({ A1: "1" }); s.quiet("undo"); s.is({ A1: "" }); assert.equal(s.out("undo"), "Nothing to undo"); }],
  ["feature: errors for division, text, names and syntax", () => formulas({ "=1/0": "#DIV/0!", '="a"+1': "#VALUE!", "=FOO(1)": "#NAME?", "=foo": "#NAME?", "=1+": "#SYNTAX!", "=(1": "#SYNTAX!", "=AVERAGE(Z1:Z9)": "#DIV/0!" })],
  ["feature: errors travel through formulas", () => { const s = sheet(); s.csv('=1/0,=A1+1,=SUM(A1:B1),"=IF(A1,1,2)",=C1&"x"\n'); s.is({ B1: "#DIV/0!", C1: "#DIV/0!", D1: "#DIV/0!", E1: "#DIV/0!" }); }],
  ["feature: a cycle marks every cell in it and those that use it", () => { const s = sheet(); s.csv("=B1,=C1,=A1,=A1+1,=E1,5\n"); s.is({ A1: "#CYCLE!", B1: "#CYCLE!", C1: "#CYCLE!", D1: "#CYCLE!", E1: "#CYCLE!", F1: "5" }); assert.equal(s.out("show"), "#CYCLE!,#CYCLE!,#CYCLE!,#CYCLE!,#CYCLE!,5"); }],
  ["edge: minus in front binds before power, and power goes left to right", () => formulas({ "=-2^2": "4", "=2^3^2": "64", "=2^-1": "0.5", "=--3": "3", "=5--3": "8", "=0-2^2": "-4" })],
  ["edge: no calculation noise in what is printed", () => formulas({ "=0.1+0.2": "0.3", "=1.10": "1.1", "=1/3": "0.333333333333", "=0.1*3": "0.3", "=1e3": "1000", "=2.50+0": "2.5", "=0.1+0.2=0.3": "TRUE" })],
  ["edge: halves round away from zero", () => formulas({ "=ROUND(2.5,0)": "3", "=ROUND(-2.5,0)": "-3", "=ROUND(1.005,2)": "1.01", "=ROUND(1234,-2)": "1200" })],
  ["edge: empty cells and numbers in text", () => formulas({ "=Z9+1": "1", '=Z9&"x"': "x", '="12"+1': "13", '="Ab"="aB"': "TRUE", "=LEN(Z9)": "0" })],
  ["edge: blocks skip text and numbers written as text do not break them", () => { const s = sheet(); s.csv('1,abc,=2=2\n,"=""5""",4\n=SUM(A1:C2),=COUNT(A1:C2),=MAX(A1:C2)\n'); s.is({ A3: "5", B3: "2", C3: "4" }); }],
  ["edge: IF works out only the branch it needs", () => { const s = sheet(); s.csv('0,"=IF(A1=0,""none"",10/A1)","=IF(TRUE,1,C1)",=IF(1>2)\n,"=IF(1>2,5)"\n'); s.is({ B1: "none", C1: "1", B2: "FALSE" }); }],
  ["edge: small letters in cells and functions", () => { const s = sheet(); s.cells({ a1: "4", b1: "=sum(a1:a2)+Abs(a1)", aa1: "7", b2: "=AA1" }); s.is({ B1: "8", b2: "7" }); }],
  ["edge: quotes and commas inside text", () => { const s = sheet(); s.cells({ A1: '="say ""hi"", A1+B2"' }); s.is({ A1: 'say "hi", A1+B2' }); assert.equal(s.out("show"), '"say ""hi"", A1+B2"'); s.quiet("insert-row", "1"); s.holds({ A2: '="say ""hi"", A1+B2"' }); }],
  ["edge: dollar signs keep a reference in place when copied", () => { const s = sheet(); s.cells({ C3: "=$A$1+$A1+A$1+A1" }); s.quiet("copy", "C3", "D4"); s.holds({ D4: "=$A$1+$A2+B$1+B2" }); }],
  ["edge: dollar references still move with inserted rows", () => { const s = sheet(); s.cells({ A2: "5", B1: "=$A$2" }); s.quiet("insert-row", "1"); s.holds({ B2: "=$A$3" }); s.is({ B2: "5" }); }],
  ["edge: a copy that pushes a reference off the sheet gives #REF!", () => { const s = sheet(); s.cells({ B2: "=A1+1" }); s.quiet("copy", "B2", "B1"); s.is({ B1: "#REF!" }); s.holds({ B1: "=#REF!+1" }); }],
  ["edge: copying onto itself uses the old content", () => { const s = sheet(); s.csv("1\n2\n3\n"); s.quiet("copy", "A1:A3", "A2"); assert.equal(s.out("show"), "1\n1\n2\n3"); }],
  ["edge: deleting a used cell gives #REF! in the formula and the value", () => { const s = sheet(); s.csv("1,=A2+1\n2,\n"); s.quiet("delete-row", "2"); s.is({ B1: "#REF!" }); s.holds({ B1: "=#REF!+1" }); }],
  ["edge: blocks shrink, grow and vanish", () => {
    const s = sheet();
    s.csv("1,=SUM(A1:A3)\n2,\n3,\n,=SUM(A2:A2)\n");
    s.quiet("insert-row", "2"); s.holds({ B1: "=SUM(A1:A4)" });
    s.quiet("delete-row", "4"); s.holds({ B1: "=SUM(A1:A3)" }); s.is({ B1: "3" });
    s.quiet("delete-row", "3"); s.is({ B1: "1", B3: "#REF!" });
  }],
  ["edge: undo brings back formulas after a deleted row", () => { const s = sheet(); s.csv("1,=A2+1\n2,=SUM(A1:A2)\n"); s.quiet("delete-row", "2"); s.quiet("undo"); s.holds({ B1: "=A2+1", B2: "=SUM(A1:A2)" }); s.is({ B1: "3", B2: "3" }); }],
  ["edge: twenty changes can be taken back", () => { const s = sheet(); for (let i = 1; i <= 21; i++) s.quiet("set", "A1", i); for (let i = 0; i < 20; i++) s.quiet("undo"); s.is({ A1: "1" }); }],
  ["edge: clearing a cell shrinks what is shown", () => { const s = sheet(); assert.equal(s.out("show"), ""); s.cells({ A1: "1", C3: "x" }); s.quiet("set", "C3", ""); assert.equal(s.out("show"), "1"); }],
  ["edge: wrong use changes nothing", () => { const s = sheet(); s.cells({ A1: "1" }); const before = readFileSync(s.path, "utf8"); s.bad("set", "A0", "1"); s.bad("set", "AAA1", "1"); s.bad("set", "A1"); s.bad("dance"); s.bad("import", join(s.dir, "none.csv")); s.bad("copy", "A1:B2", "ZZ1"); s.bad("delete-row", "x"); assert.equal(readFileSync(s.path, "utf8"), before); }],
  ["edge: a damaged file is reported and left alone", () => { const s = sheet(); writeFileSync(s.path, "\u0000not a sheet{"); s.bad("set", "A1", "1"); assert.equal(readFileSync(s.path, "utf8"), "\u0000not a sheet{"); }],
  ["edge: a chain of 5000 formulas", () => { const s = sheet(); s.csv(["1", ...Array.from({ length: 4999 }, (_, i) => `=A${i + 1}+1`)].join("\n")); s.is({ A5000: "5000" }); const t = Date.now(); assert.equal(s.out("show").split("\n").at(-1), "5000"); assert.ok(Date.now() - t < 10_000); }],
]);
