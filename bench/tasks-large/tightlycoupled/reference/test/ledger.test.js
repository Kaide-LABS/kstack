import { test } from "node:test";
import assert from "node:assert/strict";
import { Ledger } from "../src/ledger.js";
import { Money } from "../src/money.js";

function sample() {
  return new Ledger().open("cash", "EUR").open("sales", "EUR").open("rent", "EUR");
}

test("a posting moves money from the credit account to the debit account", () => {
  const l = sample();
  assert.equal(l.post({ date: "2024-01-05", debit: "cash", credit: "sales", amount: Money.of(1000, "EUR"), memo: "first sale" }), 1);
  assert.equal(l.balance("cash").cents, 1000);
  assert.equal(l.balance("sales").cents, -1000);
});

test("balance asOf only counts entries up to that date", () => {
  const l = sample();
  l.post({ date: "2024-01-05", debit: "cash", credit: "sales", amount: Money.of(1000, "EUR") });
  l.post({ date: "2024-02-05", debit: "rent", credit: "cash", amount: Money.of(300, "EUR") });
  assert.equal(l.balance("cash", { asOf: "2024-01-31" }).cents, 1000);
  assert.equal(l.balance("cash").cents, 700);
});

test("bad postings throw LedgerError codes", () => {
  const l = sample();
  const post = (o) => l.post({ date: "2024-01-05", debit: "cash", credit: "sales", amount: Money.of(1, "EUR"), ...o });
  assert.throws(() => post({ date: "2024-02-30" }), (e) => e.code === "BAD_DATE");
  assert.throws(() => post({ debit: "nope" }), (e) => e.code === "UNKNOWN_ACCOUNT");
  assert.throws(() => post({ credit: "cash" }), (e) => e.code === "SAME_ACCOUNT");
  assert.throws(() => post({ amount: Money.of(0, "EUR") }), (e) => e.code === "BAD_AMOUNT");
  assert.throws(() => post({ amount: Money.of(1, "USD") }), (e) => e.code === "CURRENCY_MISMATCH");
});

test("entriesFor returns copies in date then id order", () => {
  const l = sample();
  l.post({ date: "2024-03-01", debit: "cash", credit: "sales", amount: Money.of(5, "EUR") });
  l.post({ date: "2024-01-01", debit: "cash", credit: "sales", amount: Money.of(7, "EUR") });
  const list = l.entriesFor("cash");
  assert.deepEqual(list.map((e) => e.id), [2, 1]);
  list[0].memo = "changed";
  assert.equal(l.entriesFor("cash")[0].memo, "");
});
