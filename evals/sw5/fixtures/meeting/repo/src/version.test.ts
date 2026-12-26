import { test } from "node:test";
import assert from "node:assert/strict";
import { VERSION } from "./index.ts";

test("the version is a semver string", () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
});
