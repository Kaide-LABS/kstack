import { test } from "node:test";
import assert from "node:assert/strict";
import { nextOccurrences } from "../src/recur.js";

test("daily crosses a leap day", () => {
  assert.deepEqual(nextOccurrences({ freq: "daily", start: "2024-02-27" }, "2024-02-28", 3), ["2024-02-28", "2024-02-29", "2024-03-01"]);
  assert.deepEqual(nextOccurrences({ freq: "daily", start: "2024-02-27", interval: 3 }, "2024-01-01", 3), ["2024-02-27", "2024-03-01", "2024-03-04"]);
});

test("weekly uses ISO weekdays and Monday-based weeks", () => {
  assert.deepEqual(nextOccurrences({ freq: "weekly", start: "2024-05-15", byWeekday: [5, 1] }, "2024-01-01", 3), ["2024-05-17", "2024-05-20", "2024-05-24"]);
  assert.deepEqual(nextOccurrences({ freq: "weekly", start: "2024-05-15", interval: 2, byWeekday: [7, 1] }, "2024-01-01", 3), ["2024-05-19", "2024-05-27", "2024-06-02"]);
});

test("monthly month-end rules and yearly leap-day rules", () => {
  assert.deepEqual(nextOccurrences({ freq: "monthly", start: "2024-01-31" }, "2024-01-01", 3), ["2024-01-31", "2024-02-29", "2024-03-31"]);
  assert.deepEqual(nextOccurrences({ freq: "monthly", start: "2024-01-31", onShort: "skip" }, "2024-01-01", 3), ["2024-01-31", "2024-03-31", "2024-05-31"]);
  assert.deepEqual(nextOccurrences({ freq: "monthly", start: "2024-01-15", dayOfMonth: -1 }, "2024-02-01", 2), ["2024-02-29", "2024-03-31"]);
  assert.deepEqual(nextOccurrences({ freq: "yearly", start: "2024-02-29" }, "2025-01-01", 2), ["2025-02-28", "2026-02-28"]);
  assert.deepEqual(nextOccurrences({ freq: "yearly", start: "2024-02-29", onShort: "skip" }, "2025-01-01", 2), ["2028-02-29", "2032-02-29"]);
});

test("until and bad input", () => {
  assert.deepEqual(nextOccurrences({ freq: "daily", start: "2024-01-01", until: "2024-01-03" }, "2024-01-02", 5), ["2024-01-02", "2024-01-03"]);
  assert.throws(() => nextOccurrences({ freq: "daily", start: "2023-02-29" }, "2024-01-01", 1), RangeError);
  assert.throws(() => nextOccurrences({ freq: "daily", start: "2024-01-01" }, "2024-01-01", -1), RangeError);
});
