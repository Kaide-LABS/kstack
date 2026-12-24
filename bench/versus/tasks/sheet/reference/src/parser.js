import { parseRef } from "./refs.js";

export class SyntaxProblem extends Error {}

const TOKEN = /\s+|(?<num>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|(?<str>"(?:[^"]|"")*")|(?<err>#REF!|#DIV\/0!|#VALUE!|#NAME\?|#CYCLE!|#SYNTAX!)|(?<ref>\$?[A-Za-z]{1,3}\$?\d+(?![A-Za-z0-9_(.]))|(?<name>[A-Za-z_][A-Za-z0-9_.]*)|(?<op><>|<=|>=|[-+*/^&=<>(),:])/gy;

/** Tokens with their place in the text, so references can be rewritten without touching anything else. */
export function tokenize(text) {
  const out = [];
  TOKEN.lastIndex = 0;
  let at = 0;
  while (at < text.length) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(text);
    if (m === null) throw new SyntaxProblem(`unexpected ${text[at]}`);
    const kind = Object.keys(m.groups).find((k) => m.groups[k] !== undefined);
    if (kind !== undefined) out.push({ kind, text: m[0], at, end: at + m[0].length });
    at += m[0].length;
  }
  return out;
}

const LEVELS = [["=", "<>", "<", "<=", ">", ">="], ["&"], ["+", "-"], ["*", "/"], ["^"]];

export function parse(source) {
  const tokens = tokenize(source);
  let i = 0;
  const peek = (t) => tokens[i]?.kind === "op" && tokens[i].text === t;
  const expect = (t) => {
    if (!peek(t)) throw new SyntaxProblem(`expected ${t}`);
    i += 1;
  };
  function binary(level) {
    if (level === LEVELS.length) return unary();
    let left = binary(level + 1);
    while (tokens[i]?.kind === "op" && LEVELS[level].includes(tokens[i].text)) {
      const op = tokens[i++].text;
      left = { t: "bin", op, a: left, b: binary(level + 1) };
    }
    return left;
  }
  function unary() {
    if (peek("-") || peek("+")) {
      const op = tokens[i++].text;
      const a = unary();
      return op === "-" ? { t: "neg", a } : { t: "pos", a };
    }
    return primary();
  }
  function reference(tok) {
    if (tok.kind === "err") return null;
    const r = parseRef(tok.text);
    return r === null ? undefined : r;
  }
  function primary() {
    const tok = tokens[i++];
    if (tok === undefined) throw new SyntaxProblem("the formula stops too early");
    if (tok.kind === "num") return { t: "const", v: Number(tok.text) };
    if (tok.kind === "str") return { t: "const", v: tok.text.slice(1, -1).replaceAll('""', '"') };
    if (tok.kind === "err" && !(tok.text === "#REF!" && peek(":"))) return { t: "err", v: tok.text };
    if (tok.kind === "ref" || tok.kind === "err") {
      const a = reference(tok);
      if (peek(":")) {
        i += 1;
        const next = tokens[i++];
        if (next === undefined || (next.kind !== "ref" && next.text !== "#REF!")) throw new SyntaxProblem("a block needs two cells");
        const b = reference(next);
        if (a === undefined || b === undefined) return { t: "err", v: "#NAME?" };
        return a === null || b === null ? { t: "err", v: "#REF!" } : { t: "range", a, b };
      }
      return a === undefined ? { t: "err", v: "#NAME?" } : { t: "ref", r: a };
    }
    if (tok.kind === "name") {
      const name = tok.text.toUpperCase();
      if (!peek("(")) return name === "TRUE" || name === "FALSE" ? { t: "const", v: name === "TRUE" } : { t: "err", v: "#NAME?" };
      i += 1;
      const args = [];
      if (!peek(")")) {
        args.push(binary(0));
        while (peek(",")) {
          i += 1;
          args.push(binary(0));
        }
      }
      expect(")");
      return { t: "call", name, args };
    }
    if (tok.text === "(") {
      const inner = binary(0);
      expect(")");
      return inner;
    }
    throw new SyntaxProblem(`unexpected ${tok.text}`);
  }
  const tree = binary(0);
  if (i < tokens.length) throw new SyntaxProblem(`unexpected ${tokens[i].text}`);
  return tree;
}

/** Rewrites every reference and block of a formula. `one(ref)` and `block(a, b)` return new references, or null for a lost one. */
export function rewrite(source, one, block) {
  let tokens;
  try {
    tokens = tokenize(source);
  } catch {
    return source;
  }
  let out = "";
  let last = 0;
  for (let i = 0; i < tokens.length; i++) {
    const a = tokens[i].kind === "ref" ? parseRef(tokens[i].text) : null;
    if (a === null) continue;
    const b = tokens[i + 1]?.text === ":" && tokens[i + 2]?.kind === "ref" ? parseRef(tokens[i + 2].text) : null;
    out += source.slice(last, tokens[i].at) + (b === null ? one(a) : block(a, b));
    if (b !== null) i += 2;
    last = tokens[i].end;
  }
  return out + source.slice(last);
}
