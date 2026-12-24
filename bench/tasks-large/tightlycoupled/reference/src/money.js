import { LedgerError } from "./errors.js";

const CURRENCY = /^[A-Z]{3}$/;
const TEXT = /^(-?)(\d+)(?:\.(\d{2}))? ([A-Z]{3})$/;

export class Money {
  #cents;
  #currency;

  constructor(cents, currency) {
    if (!Number.isSafeInteger(cents)) throw new LedgerError("BAD_AMOUNT", `not a whole number of cents: ${String(cents)}`);
    if (typeof currency !== "string" || !CURRENCY.test(currency)) throw new LedgerError("BAD_CURRENCY", `not a currency code: ${String(currency)}`);
    this.#cents = cents === 0 ? 0 : cents;
    this.#currency = currency;
    Object.freeze(this);
  }

  static of(cents, currency) {
    return new Money(cents, currency);
  }

  static parse(text) {
    const m = typeof text === "string" ? TEXT.exec(text) : null;
    if (m === null) throw new LedgerError("BAD_AMOUNT", `cannot read money: ${String(text)}`);
    const cents = Number(m[2]) * 100 + Number(m[3] ?? "0");
    return new Money(m[1] === "-" ? -cents : cents, m[4]);
  }

  get cents() {
    return this.#cents;
  }

  get currency() {
    return this.#currency;
  }

  #same(other) {
    if (!(other instanceof Money)) throw new TypeError("expected a Money");
    if (other.#currency !== this.#currency) throw new LedgerError("CURRENCY_MISMATCH", `${this.#currency} and ${other.#currency}`);
  }

  add(other) {
    this.#same(other);
    return new Money(this.#cents + other.#cents, this.#currency);
  }

  sub(other) {
    this.#same(other);
    return new Money(this.#cents - other.#cents, this.#currency);
  }

  negate() {
    return new Money(-this.#cents, this.#currency);
  }

  mul(n) {
    if (!Number.isSafeInteger(n)) throw new LedgerError("BAD_AMOUNT", `not a whole number: ${String(n)}`);
    return new Money(this.#cents * n, this.#currency);
  }

  compare(other) {
    this.#same(other);
    return Math.sign(this.#cents - other.#cents);
  }

  equals(other) {
    return other instanceof Money && other.#currency === this.#currency && other.#cents === this.#cents;
  }

  isZero() {
    return this.#cents === 0;
  }

  isNegative() {
    return this.#cents < 0;
  }

  toString() {
    const abs = Math.abs(this.#cents);
    const whole = Math.trunc(abs / 100);
    const frac = String(abs % 100).padStart(2, "0");
    return `${this.#cents < 0 ? "-" : ""}${String(whole)}.${frac} ${this.#currency}`;
  }
}
