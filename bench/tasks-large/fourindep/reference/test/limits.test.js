import { test } from "node:test";
import assert from "node:assert/strict";
import { LruCache, TokenBucket } from "../src/limits.js";

const clock = (start = 0) => {
  const c = { t: start, now: () => c.t };
  return c;
};

test("LruCache evicts the least recently used entry", () => {
  const c = new LruCache({ capacity: 2 });
  c.set("a", 1).set("b", 2);
  c.get("a");
  c.set("c", 3);
  assert.deepEqual(c.keys(), ["a", "c"]);
  assert.equal(c.has("b"), false);
});

test("LruCache entries expire on the injected clock, and expired ones are dropped before live ones", () => {
  const k = clock();
  const c = new LruCache({ capacity: 2, ttlMs: 100, now: k.now });
  c.set("a", 1);
  k.t = 50;
  c.set("b", 2);
  k.t = 100;
  assert.equal(c.get("a"), undefined);
  assert.equal(c.size, 1);
  c.set("c", 3, 10);
  k.t = 110;
  c.set("d", 4);
  assert.deepEqual(c.keys(), ["b", "d"]);
});

test("TokenBucket spends, refills from the clock and reports the wait", () => {
  const k = clock(1000);
  const b = new TokenBucket({ capacity: 2, refillPerSecond: 2, now: k.now });
  assert.equal(b.tryTake(2), true);
  assert.equal(b.tryTake(), false);
  assert.equal(b.waitTimeMs(), 500);
  k.t += 500;
  assert.equal(b.tryTake(), true);
  k.t += 10_000;
  assert.equal(b.available(), 2);
  assert.equal(b.waitTimeMs(3), Infinity);
});
