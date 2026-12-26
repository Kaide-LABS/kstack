import { test } from "node:test";
import assert from "node:assert/strict";
import { toLine } from "./to-line.ts";

test("toLine joins the name and the amount with a semicolon", () => {
  assert.equal(toLine("tea", 3), "tea;3");
});
