import { test } from "node:test";
import assert from "node:assert/strict";
import { Money } from "../src/money.js";
import { LedgerError } from "../src/errors.js";

test("of and parse agree, and toString writes two decimals and the currency", () => {
  assert.equal(Money.of(1230, "EUR").toString(), "12.30 EUR");
  assert.equal(Money.parse("12.30 EUR").cents, 1230);
  assert.equal(Money.parse("7 USD").toString(), "7.00 USD");
  assert.equal(Money.parse("-0.05 USD").toString(), "-0.05 USD");
});

test("arithmetic returns new values and refuses other currencies", () => {
  const a = Money.of(500, "EUR");
  assert.equal(a.add(Money.of(250, "EUR")).cents, 750);
  assert.equal(a.sub(Money.of(750, "EUR")).cents, -250);
  assert.equal(a.mul(3).cents, 1500);
  assert.throws(() => a.add(Money.of(1, "USD")), (e) => e instanceof LedgerError && e.code === "CURRENCY_MISMATCH");
  assert.equal(a.cents, 500);
});

test("bad input is a LedgerError with a code", () => {
  assert.throws(() => Money.of(1.5, "EUR"), (e) => e.code === "BAD_AMOUNT");
  assert.throws(() => Money.of(1, "eur"), (e) => e.code === "BAD_CURRENCY");
  assert.throws(() => Money.parse("12.3 EUR"), (e) => e.code === "BAD_AMOUNT");
});
