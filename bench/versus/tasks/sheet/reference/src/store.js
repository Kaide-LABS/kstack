import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { UserError } from "./refs.js";

const KEEP = 50;

export function load(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return { cells: new Map(), undo: [] };
    throw new UserError(`cannot read ${path}: ${err.message}`);
  }
  try {
    const d = JSON.parse(text);
    if (d.kind === "sheet" && Array.isArray(d.undo)) return { cells: new Map(Object.entries(d.cells)), undo: d.undo };
  } catch {
    /* reported below */
  }
  throw new UserError(`${path} is not a sheet; it was not changed`);
}

/** Saves the sheet with what is needed to go back: the cells that differ from before, with their earlier content (null = empty). */
export function save(path, before, sheet) {
  const back = {};
  for (const k of new Set([...before.keys(), ...sheet.cells.keys()])) if (before.get(k) !== sheet.cells.get(k)) back[k] = before.get(k) ?? null;
  write(path, sheet.cells, [...sheet.undo, back].slice(-KEEP));
}

export function write(path, cells, undo) {
  try {
    writeFileSync(`${path}.tmp`, JSON.stringify({ kind: "sheet", cells: Object.fromEntries(cells), undo }));
    renameSync(`${path}.tmp`, path);
  } catch (err) {
    throw new UserError(`cannot write ${path}: ${err.message}`);
  }
}
