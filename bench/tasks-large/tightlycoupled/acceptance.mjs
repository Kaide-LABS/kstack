import { assert, runChecks } from "../../lib/accept-kit.mjs";

// Check names start with the file they test (errors, money, ledger, statement), so a result shows which one failed.

const err = async (l) => (await l("src/errors.js")).LedgerError;
const money = async (l) => (await l("src/money.js")).Money;
const ledger = async (l) => (await l("src/ledger.js")).Ledger;
const stm = async (l) => l("src/statement.js");
const code = (c) => (e) => e instanceof Error && e.name === "LedgerError" && e.code === c;

async function sample(l) {
  const Ledger = await ledger(l);
  const Money = await money(l);
  const lg = new Ledger().open("cash", "EUR").open("sales", "EUR").open("rent", "EUR").open("usd", "USD");
  lg.post({ date: "2024-01-05", debit: "cash", credit: "sales", amount: Money.of(1000, "EUR"), memo: "first sale" });
  lg.post({ date: "2024-01-05", debit: "cash", credit: "sales", amount: Money.of(250, "EUR") });
  lg.post({ date: "2024-02-05", debit: "rent", credit: "cash", amount: Money.of(300, "EUR"), memo: "rent" });
  return lg;
}

await runChecks([
  ["errors: LedgerError is an Error named LedgerError with a code", async (l) => {
    const LedgerError = await err(l);
    const e = new LedgerError("X", "message");
    assert.ok(e instanceof Error);
    assert.equal(e.name, "LedgerError");
    assert.equal(e.code, "X");
    assert.equal(e.message, "message");
  }],
  ["money: of, cents, currency and toString", async (l) => {
    const Money = await money(l);
    const m = Money.of(1230, "EUR");
    assert.equal(m.cents, 1230);
    assert.equal(m.currency, "EUR");
    assert.equal(m.toString(), "12.30 EUR");
    assert.equal(Money.of(5, "USD").toString(), "0.05 USD");
    assert.equal(Money.of(-5, "USD").toString(), "-0.05 USD");
    assert.equal(Money.of(0, "EUR").toString(), "0.00 EUR");
    assert.equal(Money.of(123456, "EUR").toString(), "1234.56 EUR");
  }],
  ["money: values are immutable and negative zero is zero", async (l) => {
    const Money = await money(l);
    assert.ok(Object.isFrozen(Money.of(1, "EUR")));
    assert.ok(Object.is(Money.of(-0, "EUR").cents, 0));
    assert.equal(Money.of(5, "EUR").negate().negate().cents, 5);
    assert.ok(Object.is(Money.of(0, "EUR").negate().cents, 0));
  }],
  ["money: of refuses bad cents and bad currencies with their codes", async (l) => {
    const Money = await money(l);
    for (const bad of [1.5, "5", NaN, Infinity, 2 ** 60, null, undefined]) assert.throws(() => Money.of(bad, "EUR"), code("BAD_AMOUNT"), String(bad));
    for (const bad of ["eur", "EU", "EURO", "", "E1R", 5, undefined]) assert.throws(() => Money.of(1, bad), code("BAD_CURRENCY"), String(bad));
  }],
  ["money: parse reads whole units, two decimals and a minus sign", async (l) => {
    const Money = await money(l);
    assert.equal(Money.parse("12.30 EUR").cents, 1230);
    assert.equal(Money.parse("7 USD").cents, 700);
    assert.equal(Money.parse("-0.05 USD").cents, -5);
    assert.equal(Money.parse("0 EUR").cents, 0);
    assert.equal(Money.parse("100.00 JPY").currency, "JPY");
  }],
  ["money: parse refuses everything else with BAD_AMOUNT", async (l) => {
    const Money = await money(l);
    for (const bad of ["12.3 EUR", "12.345 EUR", "12,30 EUR", " 12.30 EUR", "12.30  EUR", "12.30 eur", "12.30EUR", "+1.00 EUR", "1.00", "EUR", "", "--1 EUR", ".50 EUR", 12, null]) assert.throws(() => Money.parse(bad), code("BAD_AMOUNT"), String(bad));
  }],
  ["money: add, sub, negate and mul return new values", async (l) => {
    const Money = await money(l);
    const a = Money.of(500, "EUR");
    assert.equal(a.add(Money.of(250, "EUR")).cents, 750);
    assert.equal(a.sub(Money.of(750, "EUR")).cents, -250);
    assert.equal(a.negate().cents, -500);
    assert.equal(a.mul(3).cents, 1500);
    assert.equal(a.mul(-2).cents, -1000);
    assert.equal(a.cents, 500);
    assert.throws(() => a.mul(1.5), code("BAD_AMOUNT"));
    assert.throws(() => a.mul("2"), code("BAD_AMOUNT"));
  }],
  ["money: another currency is CURRENCY_MISMATCH and a non-Money is a TypeError", async (l) => {
    const Money = await money(l);
    const a = Money.of(5, "EUR");
    assert.throws(() => a.add(Money.of(1, "USD")), code("CURRENCY_MISMATCH"));
    assert.throws(() => a.sub(Money.of(1, "USD")), code("CURRENCY_MISMATCH"));
    assert.throws(() => a.compare(Money.of(1, "USD")), code("CURRENCY_MISMATCH"));
    assert.throws(() => a.add(5), TypeError);
    assert.throws(() => a.sub({ cents: 1, currency: "EUR" }), TypeError);
  }],
  ["money: compare, equals, isZero and isNegative", async (l) => {
    const Money = await money(l);
    const a = Money.of(5, "EUR");
    assert.equal(a.compare(Money.of(9, "EUR")), -1);
    assert.equal(a.compare(Money.of(5, "EUR")), 0);
    assert.equal(a.compare(Money.of(1, "EUR")), 1);
    assert.equal(a.equals(Money.of(5, "EUR")), true);
    assert.equal(a.equals(Money.of(5, "USD")), false);
    assert.equal(a.equals(5), false);
    assert.equal(Money.of(0, "EUR").isZero(), true);
    assert.equal(a.isZero(), false);
    assert.equal(Money.of(-1, "EUR").isNegative(), true);
    assert.equal(a.isNegative(), false);
  }],
  ["ledger: open returns the ledger and accounts() lists them in order", async (l) => {
    const Ledger = await ledger(l);
    const lg = new Ledger();
    assert.equal(lg.open("a", "EUR"), lg);
    lg.open("b", "USD");
    assert.deepEqual(lg.accounts(), [{ name: "a", currency: "EUR" }, { name: "b", currency: "USD" }]);
    assert.deepEqual(new Ledger().accounts(), []);
  }],
  ["ledger: open refuses a bad name, a bad currency and a duplicate", async (l) => {
    const Ledger = await ledger(l);
    const lg = new Ledger().open("a", "EUR");
    for (const bad of ["", 5, null, undefined]) assert.throws(() => lg.open(bad, "EUR"), code("BAD_ACCOUNT"), String(bad));
    assert.throws(() => lg.open("b", "euro"), code("BAD_CURRENCY"));
    assert.throws(() => lg.open("a", "EUR"), code("DUPLICATE_ACCOUNT"));
    assert.throws(() => lg.open("a", "USD"), code("DUPLICATE_ACCOUNT"));
  }],
  ["ledger: post returns ids 1, 2, 3 and balances follow debit and credit", async (l) => {
    const Ledger = await ledger(l);
    const Money = await money(l);
    const lg = new Ledger().open("cash", "EUR").open("sales", "EUR");
    assert.equal(lg.post({ date: "2024-01-05", debit: "cash", credit: "sales", amount: Money.of(1000, "EUR") }), 1);
    assert.equal(lg.post({ date: "2024-01-06", debit: "sales", credit: "cash", amount: Money.of(400, "EUR") }), 2);
    assert.equal(lg.post({ date: "2024-01-07", debit: "cash", credit: "sales", amount: Money.of(1, "EUR"), memo: "m" }), 3);
    assert.equal(lg.balance("cash").cents, 601);
    assert.equal(lg.balance("sales").cents, -601);
    assert.equal(lg.balance("cash").currency, "EUR");
  }],
  ["ledger: balance of an account with no entries is zero in its currency", async (l) => {
    const Ledger = await ledger(l);
    const lg = new Ledger().open("x", "USD");
    const b = lg.balance("x");
    assert.equal(b.cents, 0);
    assert.equal(b.currency, "USD");
    assert.equal(b.toString(), "0.00 USD");
  }],
  ["ledger: balance asOf counts entries up to and including that date", async (l) => {
    const lg = await sample(l);
    assert.equal(lg.balance("cash", { asOf: "2024-01-04" }).cents, 0);
    assert.equal(lg.balance("cash", { asOf: "2024-01-05" }).cents, 1250);
    assert.equal(lg.balance("cash", { asOf: "2024-02-04" }).cents, 1250);
    assert.equal(lg.balance("cash", { asOf: "2024-02-05" }).cents, 950);
    assert.equal(lg.balance("cash").cents, 950);
    assert.equal(lg.balance("rent").cents, 300);
  }],
  ["ledger: post checks the date, the accounts, the amount and the currency with their codes", async (l) => {
    const Ledger = await ledger(l);
    const Money = await money(l);
    const lg = new Ledger().open("cash", "EUR").open("sales", "EUR").open("usd", "USD");
    const ok = { date: "2024-01-05", debit: "cash", credit: "sales", amount: Money.of(1, "EUR") };
    for (const date of ["2024-02-30", "2024-1-5", "24-01-05", "2023-02-29", 20240105, undefined]) assert.throws(() => lg.post({ ...ok, date }), code("BAD_DATE"), String(date));
    assert.equal(lg.post({ ...ok, date: "2024-02-29" }), 1);
    assert.throws(() => lg.post({ ...ok, debit: "nope" }), code("UNKNOWN_ACCOUNT"));
    assert.throws(() => lg.post({ ...ok, credit: "nope" }), code("UNKNOWN_ACCOUNT"));
    assert.throws(() => lg.post({ ...ok, credit: "cash" }), code("SAME_ACCOUNT"));
    assert.throws(() => lg.post({ ...ok, amount: Money.of(0, "EUR") }), code("BAD_AMOUNT"));
    assert.throws(() => lg.post({ ...ok, amount: Money.of(-5, "EUR") }), code("BAD_AMOUNT"));
    assert.throws(() => lg.post({ ...ok, amount: 5 }), code("BAD_AMOUNT"));
    assert.throws(() => lg.post({ ...ok, amount: Money.of(1, "USD") }), code("CURRENCY_MISMATCH"));
    assert.throws(() => lg.post({ ...ok, credit: "usd" }), code("CURRENCY_MISMATCH"));
  }],
  ["ledger: a refused posting changes nothing and uses no id", async (l) => {
    const Ledger = await ledger(l);
    const Money = await money(l);
    const lg = new Ledger().open("cash", "EUR").open("sales", "EUR");
    assert.throws(() => lg.post({ date: "2024-13-01", debit: "cash", credit: "sales", amount: Money.of(1, "EUR") }));
    assert.equal(lg.post({ date: "2024-01-01", debit: "cash", credit: "sales", amount: Money.of(1, "EUR") }), 1);
    assert.equal(lg.entriesFor("cash").length, 1);
  }],
  ["ledger: unknown accounts and bad dates in balance and entriesFor", async (l) => {
    const lg = await sample(l);
    assert.throws(() => lg.balance("nope"), code("UNKNOWN_ACCOUNT"));
    assert.throws(() => lg.entriesFor("nope"), code("UNKNOWN_ACCOUNT"));
    assert.throws(() => lg.balance("cash", { asOf: "2024-02-30" }), code("BAD_DATE"));
    assert.throws(() => lg.entriesFor("cash", { from: "x" }), code("BAD_DATE"));
    assert.throws(() => lg.entriesFor("cash", { to: "2024-00-01" }), code("BAD_DATE"));
  }],
  ["ledger: entriesFor lists entries of the account ordered by date then id", async (l) => {
    const Ledger = await ledger(l);
    const Money = await money(l);
    const lg = new Ledger().open("cash", "EUR").open("sales", "EUR").open("rent", "EUR");
    lg.post({ date: "2024-03-01", debit: "cash", credit: "sales", amount: Money.of(5, "EUR"), memo: "late" });
    lg.post({ date: "2024-01-01", debit: "cash", credit: "sales", amount: Money.of(7, "EUR") });
    lg.post({ date: "2024-01-01", debit: "rent", credit: "cash", amount: Money.of(2, "EUR") });
    lg.post({ date: "2024-01-01", debit: "rent", credit: "sales", amount: Money.of(9, "EUR") });
    const list = lg.entriesFor("cash");
    assert.deepEqual(list.map((e) => e.id), [2, 3, 1]);
    assert.deepEqual(Object.keys(list[0]).sort(), ["amount", "credit", "date", "debit", "id", "memo"]);
    assert.equal(list[2].memo, "late");
    assert.equal(list[0].memo, "");
    assert.equal(list[0].amount.cents, 7);
    assert.equal(list[0].debit, "cash");
    assert.equal(list[0].credit, "sales");
  }],
  ["ledger: entriesFor filters by from and to, both inclusive", async (l) => {
    const lg = await sample(l);
    assert.equal(lg.entriesFor("cash", { from: "2024-01-05", to: "2024-01-05" }).length, 2);
    assert.equal(lg.entriesFor("cash", { from: "2024-01-06" }).length, 1);
    assert.equal(lg.entriesFor("cash", { to: "2024-01-04" }).length, 0);
    assert.equal(lg.entriesFor("cash", { to: "2024-02-05" }).length, 3);
  }],
  ["ledger: returned entries are copies, and a posted entry is not changed by later changes to its input", async (l) => {
    const Ledger = await ledger(l);
    const Money = await money(l);
    const lg = new Ledger().open("cash", "EUR").open("sales", "EUR");
    const input = { date: "2024-01-05", debit: "cash", credit: "sales", amount: Money.of(100, "EUR"), memo: "a" };
    lg.post(input);
    input.memo = "changed";
    input.date = "2030-01-01";
    const [e] = lg.entriesFor("cash");
    assert.equal(e.memo, "a");
    assert.equal(e.date, "2024-01-05");
    e.memo = "mutated";
    e.date = "1999-01-01";
    assert.equal(lg.entriesFor("cash")[0].memo, "a");
    assert.equal(lg.balance("cash", { asOf: "2024-01-05" }).cents, 100);
  }],
  ["statement: the whole account, with running balances", async (l) => {
    const { statement } = await stm(l);
    const st = statement(await sample(l), "cash");
    assert.equal(st.account, "cash");
    assert.equal(st.currency, "EUR");
    assert.equal(st.opening.cents, 0);
    assert.deepEqual(st.lines.map((x) => x.amount.cents), [1000, 250, -300]);
    assert.deepEqual(st.lines.map((x) => x.balance.cents), [1000, 1250, 950]);
    assert.equal(st.closing.cents, 950);
  }],
  ["statement: each line names the entry, the other account, the memo and uses Money", async (l) => {
    const { statement } = await stm(l);
    const Money = await money(l);
    const st = statement(await sample(l), "cash");
    assert.deepEqual(st.lines.map((x) => x.id), [1, 2, 3]);
    assert.deepEqual(st.lines.map((x) => x.other), ["sales", "sales", "rent"]);
    assert.deepEqual(st.lines.map((x) => x.memo), ["first sale", "", "rent"]);
    assert.deepEqual(st.lines.map((x) => x.date), ["2024-01-05", "2024-01-05", "2024-02-05"]);
    assert.ok(st.lines.every((x) => x.amount instanceof Money && x.balance instanceof Money));
    assert.ok(st.opening instanceof Money && st.closing instanceof Money);
  }],
  ["statement: a range gives the opening balance of everything before from", async (l) => {
    const { statement } = await stm(l);
    const lg = await sample(l);
    const st = statement(lg, "cash", { from: "2024-02-01" });
    assert.equal(st.opening.cents, 1250);
    assert.deepEqual(st.lines.map((x) => x.balance.cents), [950]);
    assert.equal(st.closing.cents, 950);
    const early = statement(lg, "cash", { to: "2024-01-31" });
    assert.equal(early.opening.cents, 0);
    assert.equal(early.closing.cents, 1250);
    const mid = statement(lg, "cash", { from: "2024-01-06", to: "2024-01-31" });
    assert.equal(mid.opening.cents, 1250);
    assert.equal(mid.lines.length, 0);
    assert.equal(mid.closing.cents, 1250);
  }],
  ["statement: the credit side of an entry is negative, from the other account's point of view too", async (l) => {
    const { statement } = await stm(l);
    const st = statement(await sample(l), "sales");
    assert.deepEqual(st.lines.map((x) => x.amount.cents), [-1000, -250]);
    assert.equal(st.closing.cents, -1250);
    assert.deepEqual(st.lines.map((x) => x.other), ["cash", "cash"]);
  }],
  ["statement: an account with no entries has zero opening and closing in its currency", async (l) => {
    const { statement } = await stm(l);
    const st = statement(await sample(l), "usd");
    assert.equal(st.currency, "USD");
    assert.equal(st.lines.length, 0);
    assert.equal(st.opening.toString(), "0.00 USD");
    assert.equal(st.closing.toString(), "0.00 USD");
  }],
  ["statement: unknown account and a range that ends before it starts", async (l) => {
    const { statement } = await stm(l);
    const lg = await sample(l);
    assert.throws(() => statement(lg, "nope"), code("UNKNOWN_ACCOUNT"));
    assert.throws(() => statement(lg, "cash", { from: "2024-03-01", to: "2024-01-01" }), code("BAD_RANGE"));
    assert.throws(() => statement(lg, "cash", { from: "2024-02-30" }), code("BAD_DATE"));
    assert.equal(statement(lg, "cash", { from: "2024-01-05", to: "2024-01-05" }).lines.length, 2);
  }],
  ["statement: renderStatement writes the heading, the lines and the closing balance", async (l) => {
    const { statement, renderStatement } = await stm(l);
    const text = renderStatement(statement(await sample(l), "cash"));
    assert.equal(text, [
      "Statement for cash (EUR)",
      "Opening balance: 0.00 EUR",
      "2024-01-05  sales  10.00 EUR  10.00 EUR  first sale",
      "2024-01-05  sales  2.50 EUR  12.50 EUR",
      "2024-02-05  rent  -3.00 EUR  9.50 EUR  rent",
      "Closing balance: 9.50 EUR",
    ].join("\n"));
  }],
  ["statement: renderStatement of an empty range has no line between the balances and no final newline", async (l) => {
    const { statement, renderStatement } = await stm(l);
    const text = renderStatement(statement(await sample(l), "cash", { from: "2024-01-06", to: "2024-01-31" }));
    assert.equal(text, ["Statement for cash (EUR)", "Opening balance: 12.50 EUR", "Closing balance: 12.50 EUR"].join("\n"));
    assert.ok(!text.endsWith("\n"));
  }],
  ["statement: an end-to-end month with a second currency account kept apart", async (l) => {
    const Ledger = await ledger(l);
    const Money = await money(l);
    const { statement } = await stm(l);
    const lg = new Ledger().open("bank", "USD").open("income", "USD").open("eur", "EUR");
    lg.post({ date: "2024-05-01", debit: "bank", credit: "income", amount: Money.parse("100.00 USD") });
    lg.post({ date: "2024-05-31", debit: "income", credit: "bank", amount: Money.parse("0.01 USD"), memo: "refund" });
    assert.throws(() => lg.post({ date: "2024-05-02", debit: "bank", credit: "eur", amount: Money.parse("1 USD") }), code("CURRENCY_MISMATCH"));
    const st = statement(lg, "bank", { from: "2024-05-31" });
    assert.equal(st.opening.toString(), "100.00 USD");
    assert.equal(st.closing.toString(), "99.99 USD");
  }],
]);
