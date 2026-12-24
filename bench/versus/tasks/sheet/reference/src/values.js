/** Values are numbers, texts, booleans, null (an empty cell) and Err. */
export class Err {
  constructor(code) {
    this.code = code;
  }
}
export const isErr = (v) => v instanceof Err;

const NUMBER = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*$/;

export function literal(raw) {
  return NUMBER.test(raw) && Number.isFinite(Number(raw)) ? Number(raw) : raw;
}

export function toNumber(v) {
  if (isErr(v) || typeof v === "number") return v;
  if (v === null) return 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  return NUMBER.test(v) ? Number(v) : new Err("#VALUE!");
}

export function showNumber(n) {
  const v = Number(n.toPrecision(12));
  if (v === 0) return "0";
  const s = String(v);
  if (!s.includes("e-")) return s;
  const [mantissa, exp] = s.split("e-");
  const digits = mantissa.replace("-", "").replace(".", "");
  return `${v < 0 ? "-" : ""}0.${"0".repeat(Number(exp) - 1)}${digits}`;
}

export function toText(v) {
  if (v === null) return "";
  if (isErr(v)) return v.code;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return typeof v === "number" ? showNumber(v) : v;
}

export function toBool(v) {
  if (isErr(v) || typeof v === "boolean") return v;
  if (typeof v === "string" && /^(true|false)$/i.test(v)) return v.toLowerCase() === "true";
  const n = toNumber(v);
  return isErr(n) ? n : n !== 0;
}

const rank = (v) => (typeof v === "number" ? 0 : typeof v === "string" ? 1 : 2);

/** Numbers before texts before FALSE and TRUE; an empty cell takes the kind of the other side. */
export function compare(a, b) {
  const empty = (o) => (typeof o === "string" ? "" : typeof o === "boolean" ? false : 0);
  let x = a === null ? empty(b) : a;
  let y = b === null ? empty(a) : b;
  if (rank(x) !== rank(y)) return rank(x) - rank(y);
  if (typeof x === "string") [x, y] = [x.toLowerCase(), y.toLowerCase()];
  if (typeof x === "number") [x, y] = [Number(x.toPrecision(15)), Number(y.toPrecision(15))];
  return x < y ? -1 : x > y ? 1 : 0;
}
