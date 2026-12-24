import { readFileSync } from "node:fs";
import { parseCsv, toCsv } from "./src/csv.js";
import { copy, put, shiftLines } from "./src/edit.js";
import { evaluator } from "./src/evaluate.js";
import { MAX_COL, MAX_ROW, UserError, blockArg, cellArg, colNumber, key, onSheet, parseRef } from "./src/refs.js";
import { load, save, write } from "./src/store.js";
import { toText } from "./src/values.js";

const rowArg = (t) => {
  if (!/^[1-9]\d{0,3}$/.test(t)) throw new UserError(`"${t}" is not a row`);
  return Number(t);
};
const colArg = (t) => {
  if (!/^[A-Za-z]{1,2}$/.test(t)) throw new UserError(`"${t}" is not a column`);
  return colNumber(t);
};
const name = (t) => {
  const r = cellArg(t);
  return key(r.col, r.row);
};

function importCsv(cells, path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new UserError(`cannot read ${path}: ${err.message}`);
  }
  cells.clear();
  parseCsv(text).forEach((row, r) => row.forEach((raw, c) => {
    if (raw !== "" && !onSheet(c + 1, r + 1)) throw new UserError(`${path} is larger than ${MAX_ROW} rows or ${MAX_COL} columns`);
    put(cells, key(c + 1, r + 1), raw);
  }));
}

/** Commands that change the sheet: [number of arguments, what they do]. */
const CHANGES = {
  set: [2, (cells, [at, raw]) => put(cells, name(at), raw)],
  import: [1, (cells, [path]) => importCsv(cells, path)],
  copy: [2, (cells, [from, to]) => copy(cells, blockArg(from), blockArg(to))],
  "insert-row": [1, (cells, [n]) => shiftLines(cells, "row", rowArg(n), 1)],
  "delete-row": [1, (cells, [n]) => shiftLines(cells, "row", rowArg(n), -1)],
  "insert-col": [1, (cells, [n]) => shiftLines(cells, "col", colArg(n), 1)],
  "delete-col": [1, (cells, [n]) => shiftLines(cells, "col", colArg(n), -1)],
};

function show(cells, args) {
  if (args.length > 1 || (args.length === 1 && args[0] !== "--formulas")) throw new UserError("usage: show [--formulas]");
  if (cells.size === 0) return null;
  const places = [...cells.keys()].map(parseRef);
  const cols = Math.max(...places.map((p) => p.col));
  const rows = places.reduce((m, p) => Math.max(m, p.row), 0);
  const value = evaluator(cells);
  const cell = args.length === 1 ? (k) => cells.get(k) ?? "" : (k) => toText(value(k));
  return toCsv(Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => cell(key(c + 1, r + 1)))));
}

function main([path, command, ...args]) {
  if (path === undefined || command === undefined) throw new UserError("usage: node sheet.js <file> <command> ...");
  const sheet = load(path);
  const need = (n) => {
    if (args.length !== n) throw new UserError(`${command} takes ${n} argument${n === 1 ? "" : "s"}`);
  };
  if (Object.hasOwn(CHANGES, command)) {
    const [n, change] = CHANGES[command];
    need(n);
    const before = new Map(sheet.cells);
    change(sheet.cells, args);
    save(path, before, sheet);
    return null;
  }
  switch (command) {
    case "get":
      need(1);
      return toText(evaluator(sheet.cells)(name(args[0])));
    case "formula":
      need(1);
      return sheet.cells.get(name(args[0])) ?? "";
    case "show":
      return show(sheet.cells, args);
    case "undo": {
      need(0);
      const back = sheet.undo.pop();
      if (back === undefined) return "Nothing to undo";
      for (const [k, v] of Object.entries(back)) put(sheet.cells, k, v ?? "");
      write(path, sheet.cells, sheet.undo);
      return null;
    }
    default:
      throw new UserError(`unknown command "${command}"`);
  }
}

try {
  const out = main(process.argv.slice(2));
  if (out !== null) process.stdout.write(`${out}\n`);
} catch (err) {
  if (!(err instanceof UserError)) throw err;
  console.error(err.message);
  process.exitCode = 1;
}
