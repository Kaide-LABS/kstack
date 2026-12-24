import { LedgerError } from "./errors.js";
import { Money } from "./money.js";

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function checkDate(date) {
  const m = typeof date === "string" ? DATE.exec(date) : null;
  const ok = m !== null && (() => {
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
  })();
  if (!ok) throw new LedgerError("BAD_DATE", `not a calendar date: ${String(date)}`);
  return date;
}

export class Ledger {
  #accounts = new Map();
  #entries = [];

  open(name, currency) {
    if (typeof name !== "string" || name === "") throw new LedgerError("BAD_ACCOUNT", "an account name is a non-empty string");
    Money.of(0, currency);
    if (this.#accounts.has(name)) throw new LedgerError("DUPLICATE_ACCOUNT", name);
    this.#accounts.set(name, currency);
    return this;
  }

  #currencyOf(name) {
    const c = this.#accounts.get(name);
    if (c === undefined) throw new LedgerError("UNKNOWN_ACCOUNT", String(name));
    return c;
  }

  accounts() {
    return [...this.#accounts].map(([name, currency]) => ({ name, currency }));
  }

  post({ date, debit, credit, amount, memo = "" }) {
    checkDate(date);
    const dc = this.#currencyOf(debit);
    const cc = this.#currencyOf(credit);
    if (debit === credit) throw new LedgerError("SAME_ACCOUNT", debit);
    if (!(amount instanceof Money) || amount.cents <= 0) throw new LedgerError("BAD_AMOUNT", "an entry amount is a positive Money");
    if (amount.currency !== dc || amount.currency !== cc) throw new LedgerError("CURRENCY_MISMATCH", `${amount.currency} against ${dc} and ${cc}`);
    const id = this.#entries.length + 1;
    this.#entries.push({ id, date, debit, credit, amount, memo: String(memo) });
    return id;
  }

  balance(account, { asOf } = {}) {
    const currency = this.#currencyOf(account);
    if (asOf !== undefined) checkDate(asOf);
    let cents = 0;
    for (const e of this.#entries) {
      if (asOf !== undefined && e.date > asOf) continue;
      if (e.debit === account) cents += e.amount.cents;
      if (e.credit === account) cents -= e.amount.cents;
    }
    return Money.of(cents, currency);
  }

  entriesFor(account, { from, to } = {}) {
    this.#currencyOf(account);
    if (from !== undefined) checkDate(from);
    if (to !== undefined) checkDate(to);
    return this.#entries
      .filter((e) => (e.debit === account || e.credit === account) && (from === undefined || e.date >= from) && (to === undefined || e.date <= to))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))
      .map((e) => ({ ...e }));
  }
}
