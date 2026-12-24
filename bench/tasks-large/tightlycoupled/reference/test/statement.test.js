import { test } from "node:test";
import assert from "node:assert/strict";
import { Ledger } from "../src/ledger.js";
import { Money } from "../src/money.js";
import { renderStatement, statement } from "../src/statement.js";

function sample() {
  const l = new Ledger().open("cash", "EUR").open("sales", "EUR").open("rent", "EUR");
  l.post({ date: "2024-01-05", debit: "cash", credit: "sales", amount: Money.of(1000, "EUR"), memo: "first sale" });
  l.post({ date: "2024-02-05", debit: "rent", credit: "cash", amount: Money.of(300, "EUR") });
  return l;
}

test("a statement has an opening balance, running balances and a closing balance", () => {
  const st = statement(sample(), "cash", { from: "2024-02-01" });
  assert.equal(st.opening.cents, 1000);
  assert.deepEqual(st.lines.map((x) => x.amount.cents), [-300]);
  assert.equal(st.closing.cents, 700);
});

test("renderStatement writes one line per entry", () => {
  const text = renderStatement(statement(sample(), "cash"));
  assert.equal(text, ["Statement for cash (EUR)", "Opening balance: 0.00 EUR", "2024-01-05  sales  10.00 EUR  10.00 EUR  first sale", "2024-02-05  rent  -3.00 EUR  7.00 EUR", "Closing balance: 7.00 EUR"].join("\n"));
});

test("a range that ends before it starts is refused", () => {
  assert.throws(() => statement(sample(), "cash", { from: "2024-03-01", to: "2024-01-01" }), (e) => e.code === "BAD_RANGE");
});
