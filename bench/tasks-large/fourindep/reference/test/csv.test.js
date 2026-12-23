import { test } from "node:test";
import assert from "node:assert/strict";
import { CsvError, parseCsv, writeCsv } from "../src/csv.js";

test("parses records, quotes and line endings", () => {
  assert.deepEqual(parseCsv("a,b\r\nc,d\n"), [["a", "b"], ["c", "d"]]);
  assert.deepEqual(parseCsv('"a,b","c""d","x\ny"'), [["a,b", 'c"d', "x\ny"]]);
  assert.deepEqual(parseCsv(""), []);
  assert.deepEqual(parseCsv("a\n\nb"), [["a"], [""], ["b"]]);
});

test("header mode and the delimiter option", () => {
  assert.deepEqual(parseCsv("n;v\n1;2", { delimiter: ";", header: true }), [{ n: "1", v: "2" }]);
  assert.throws(() => parseCsv("a,a\n1,2", { header: true }), CsvError);
});

test("malformed input is a CsvError with a line number", () => {
  assert.throws(() => parseCsv('a\n"b'), (e) => e instanceof CsvError && e.name === "CsvError" && e.line === 2);
  assert.throws(() => parseCsv('a"b'), CsvError);
  assert.throws(() => parseCsv('"a"b'), CsvError);
});

test("writes and round-trips", () => {
  const rows = [["a,b", 'q"', 1, null, true], ["", "x\r\ny", " z "]];
  assert.equal(writeCsv([["a,b", 'c"d', 1, null]]), '"a,b","c""d",1,\n');
  assert.deepEqual(parseCsv(writeCsv(rows)), rows.map((r) => r.map((v) => (v === null ? "" : String(v)))));
  assert.equal(writeCsv([{ a: 1 }], { columns: ["a", "b"], eol: "\r\n" }), "a,b\r\n1,\r\n");
});
