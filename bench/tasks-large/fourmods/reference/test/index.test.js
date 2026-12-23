import { test } from "node:test";
import assert from "node:assert/strict";
import * as all from "../src/index.js";

test("the index exports every module's names", () => {
  for (const name of ["parseCsv", "writeCsv", "CsvError", "markdownToHtml", "nextOccurrences", "LruCache", "TokenBucket"]) assert.ok(name in all, name);
});
