import { FUNCTIONS } from "./functions.js";
import { SyntaxProblem, parse } from "./parser.js";
import { key } from "./refs.js";
import { Err, compare, isErr, literal, toNumber, toText } from "./values.js";

const CYCLE = new Err("#CYCLE!");

/** Cells a tree may read. IF branches count too when they are taken, so dependencies are found while evaluating. */
class Missing {
  constructor(cell) {
    this.cell = cell;
  }
}

export function evaluator(cells) {
  const values = new Map();
  const trees = new Map();
  const state = new Map(); // cell -> index on the stack

  const treeOf = (k) => {
    if (!trees.has(k)) {
      const raw = cells.get(k);
      try {
        trees.set(k, parse(raw.slice(1)));
      } catch (err) {
        if (!(err instanceof SyntaxProblem)) throw err;
        trees.set(k, { t: "err", v: "#SYNTAX!" });
      }
    }
    return trees.get(k);
  };

  const read = (k) => {
    if (values.has(k)) return values.get(k);
    const raw = cells.get(k);
    if (raw === undefined) return null;
    if (!raw.startsWith("=")) {
      values.set(k, literal(raw));
      return values.get(k);
    }
    throw new Missing(k);
  };

  function blockValues({ a, b }) {
    const out = [];
    for (let row = Math.min(a.row, b.row); row <= Math.max(a.row, b.row); row++) for (let col = Math.min(a.col, b.col); col <= Math.max(a.col, b.col); col++) out.push(read(key(col, row)));
    return out;
  }

  function ev(n) {
    switch (n.t) {
      case "const":
        return n.v;
      case "err":
        return new Err(n.v);
      case "ref":
        return read(key(n.r.col, n.r.row));
      case "range":
        return new Err("#VALUE!");
      case "neg":
      case "pos": {
        const v = toNumber(ev(n.a));
        return isErr(v) ? v : n.t === "neg" ? -v : v;
      }
      case "bin":
        return binary(n.op, ev(n.a), ev(n.b));
      case "call": {
        const fn = Object.hasOwn(FUNCTIONS, n.name) ? FUNCTIONS[n.name] : undefined;
        if (fn === undefined) return new Err("#NAME?");
        return fn(n.args, { ev, blockValues });
      }
    }
  }

  /** Works a formula out without recursion between cells, so a chain of thousands of cells is fine. */
  function valueOf(start) {
    try {
      return read(start);
    } catch (err) {
      if (!(err instanceof Missing)) throw err;
    }
    const stack = [start];
    state.set(start, 0);
    while (stack.length > 0) {
      const k = stack[stack.length - 1];
      try {
        const v = ev(treeOf(k));
        if (!values.has(k)) values.set(k, v === null ? 0 : v);
      } catch (err) {
        if (!(err instanceof Missing)) throw err;
        const on = state.get(err.cell);
        if (on !== undefined) {
          for (const c of stack.slice(on)) values.set(c, CYCLE);
        } else {
          state.set(err.cell, stack.length);
          stack.push(err.cell);
          continue;
        }
      }
      stack.pop();
      state.delete(k);
    }
    return values.get(start);
  }
  return valueOf;
}

function binary(op, a, b) {
  if (isErr(a)) return a;
  if (isErr(b)) return b;
  if (op === "&") return toText(a) + toText(b);
  if (["=", "<>", "<", "<=", ">", ">="].includes(op)) {
    const c = compare(a, b);
    return { "=": c === 0, "<>": c !== 0, "<": c < 0, "<=": c <= 0, ">": c > 0, ">=": c >= 0 }[op];
  }
  const x = toNumber(a);
  const y = toNumber(b);
  if (isErr(x)) return x;
  if (isErr(y)) return y;
  if (op === "/" && y === 0) return new Err("#DIV/0!");
  const v = { "+": x + y, "-": x - y, "*": x * y, "/": x / y, "^": x ** y }[op];
  return Number.isFinite(v) ? v : new Err(op === "^" && x === 0 ? "#DIV/0!" : "#VALUE!");
}
