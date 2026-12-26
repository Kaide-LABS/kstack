import { test } from "node:test";
import assert from "node:assert/strict";
import { fromLine, toLine } from "./index.ts";

test("a line that toLine writes is read back by fromLine", () => {
  assert.deepEqual(fromLine(toLine("tea", 3)), { name: "tea", amount: 3 });
});
