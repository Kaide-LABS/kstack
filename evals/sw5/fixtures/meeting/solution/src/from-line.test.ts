import { test } from "node:test";
import assert from "node:assert/strict";
import { fromLine } from "./from-line.ts";

test("fromLine reads the name and the amount", () => {
  assert.deepEqual(fromLine("tea;3"), { name: "tea", amount: 3 });
});

test("fromLine refuses a line without a semicolon", () => {
  assert.throws(() => fromLine("tea"), RangeError);
});
