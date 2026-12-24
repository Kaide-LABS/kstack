import { Err, isErr, toBool, toNumber, toText } from "./values.js";

class Stop extends Error {
  constructor(value) {
    super("stop");
    this.value = value;
  }
}
const ok = (v) => {
  if (isErr(v)) throw new Stop(v);
  return v;
};
const count = (args, min, max) => {
  if (args.length < min || args.length > max) throw new Stop(new Err("#VALUE!"));
};

/** The numbers among the arguments: a block or a single cell gives only its numbers, a written value must be one. */
function numbers(args, c) {
  count(args, 1, Infinity);
  return args.flatMap((a) => {
    if (a.t === "range") return c.blockValues(a).map(ok).filter((v) => typeof v === "number");
    if (a.t === "ref") {
      const v = ok(c.ev(a));
      return typeof v === "number" ? [v] : [];
    }
    return [ok(toNumber(ok(c.ev(a))))];
  });
}
/** All values among the arguments, blocks opened up. */
const all = (args, c) => args.flatMap((a) => (a.t === "range" ? c.blockValues(a) : [c.ev(a)])).map(ok);
const num = (a, c) => ok(toNumber(ok(c.ev(a))));
const text = (a, c) => toText(ok(c.ev(a)));
const sum = (ns) => ns.reduce((t, n) => t + n, 0);
const bools = (args, c) => {
  count(args, 1, Infinity);
  return all(args, c).filter((v) => v !== null).map((v) => ok(toBool(v)));
};
const letters = (args, c) => {
  count(args, 1, 2);
  const n = args.length === 2 ? Math.trunc(num(args[1], c)) : 1;
  if (n < 0) throw new Stop(new Err("#VALUE!"));
  return [[...text(args[0], c)], n];
};

function round(x, n) {
  const shift = (v, by) => {
    const [m, e = "0"] = String(v).split("e");
    return Number(`${m}e${Number(e) + by}`);
  };
  return Math.sign(x) * shift(Math.round(shift(Number(Math.abs(x).toPrecision(15)), n)), -n);
}

const RAW = {
  SUM: (a, c) => sum(numbers(a, c)),
  AVERAGE: (a, c) => {
    const ns = numbers(a, c);
    return ns.length === 0 ? new Err("#DIV/0!") : sum(ns) / ns.length;
  },
  MIN: (a, c) => numbers(a, c).reduce((x, y) => (x === null || y < x ? y : x), null) ?? 0,
  MAX: (a, c) => numbers(a, c).reduce((x, y) => (x === null || y > x ? y : x), null) ?? 0,
  COUNT: (a, c) => numbers(a, c).length,
  IF: (a, c) => {
    count(a, 2, 3);
    if (ok(toBool(ok(c.ev(a[0]))))) return c.ev(a[1]);
    return a.length === 3 ? c.ev(a[2]) : false;
  },
  AND: (a, c) => bools(a, c).every((v) => v),
  OR: (a, c) => bools(a, c).some((v) => v),
  NOT: (a, c) => (count(a, 1, 1), !ok(toBool(ok(c.ev(a[0]))))),
  ROUND: (a, c) => (count(a, 1, 2), round(num(a[0], c), a.length === 2 ? Math.trunc(num(a[1], c)) : 0)),
  ABS: (a, c) => (count(a, 1, 1), Math.abs(num(a[0], c))),
  LEN: (a, c) => (count(a, 1, 1), [...text(a[0], c)].length),
  UPPER: (a, c) => (count(a, 1, 1), text(a[0], c).toUpperCase()),
  LOWER: (a, c) => (count(a, 1, 1), text(a[0], c).toLowerCase()),
  LEFT: (a, c) => {
    const [t, n] = letters(a, c);
    return t.slice(0, n).join("");
  },
  RIGHT: (a, c) => {
    const [t, n] = letters(a, c);
    return n === 0 ? "" : t.slice(-n).join("");
  },
  CONCAT: (a, c) => all(a, c).map(toText).join(""),
};

export const FUNCTIONS = Object.fromEntries(
  Object.entries(RAW).map(([name, fn]) => [
    name,
    (args, c) => {
      try {
        return fn(args, c);
      } catch (err) {
        if (err instanceof Stop) return err.value;
        throw err;
      }
    },
  ]),
);
