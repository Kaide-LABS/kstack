import { rewrite } from "./parser.js";
import { MAX_COL, MAX_ROW, UserError, key, onSheet, parseRef, refText } from "./refs.js";

export function put(cells, k, raw) {
  if (raw === "") cells.delete(k);
  else cells.set(k, raw);
}

const isFormula = (raw) => raw.startsWith("=");

export function moved(raw, dc, dr) {
  if (!isFormula(raw)) return raw;
  const shift = (r) => {
    const n = { ...r, col: r.absCol ? r.col : r.col + dc, row: r.absRow ? r.row : r.row + dr };
    return onSheet(n.col, n.row) ? n : null;
  };
  return rewrite(raw, (r) => refText(shift(r)), (a, b) => {
    const [x, y] = [shift(a), shift(b)];
    return x === null || y === null ? "#REF!" : `${refText(x)}:${refText(y)}`;
  });
}

export function copy(cells, from, to) {
  const single = from.c1 === from.c2 && from.r1 === from.r2;
  const fill = to.c1 !== to.c2 || to.r1 !== to.r2;
  if (fill && !single) throw new UserError("give one cell to copy a block to");
  const width = fill ? to.c2 - to.c1 : from.c2 - from.c1;
  const height = fill ? to.r2 - to.r1 : from.r2 - from.r1;
  if (!onSheet(to.c1 + width, to.r1 + height)) throw new UserError("the copy does not fit on the sheet");
  const source = new Map(cells);
  for (let r = 0; r <= height; r++) {
    for (let c = 0; c <= width; c++) {
      const sc = fill ? from.c1 : from.c1 + c;
      const sr = fill ? from.r1 : from.r1 + r;
      put(cells, key(to.c1 + c, to.r1 + r), moved(source.get(key(sc, sr)) ?? "", to.c1 + c - sc, to.r1 + r - sr));
    }
  }
}

/** Inserts (`by` = 1) or deletes (`by` = -1) one row or column at `at`. */
export function shiftLines(cells, axis, at, by) {
  const max = axis === "row" ? MAX_ROW : MAX_COL;
  const place = (n) => (by > 0 ? (n >= at ? n + 1 : n) : n > at ? n - 1 : n);
  const lost = (n) => by < 0 && n === at;
  const one = (r) => (lost(r[axis]) || place(r[axis]) > max ? "#REF!" : refText({ ...r, [axis]: place(r[axis]) }));
  const block = (a, b) => {
    const [lo, hi] = a[axis] <= b[axis] ? [a, b] : [b, a];
    if (lost(lo[axis]) && lost(hi[axis])) return "#REF!";
    const low = lost(lo[axis]) ? at : place(lo[axis]);
    const high = lost(hi[axis]) ? at - 1 : Math.min(place(hi[axis]), max);
    if (low > max) return "#REF!";
    const set = (r) => refText({ ...r, [axis]: r === lo ? low : high });
    return `${set(a)}:${set(b)}`;
  };
  const next = new Map();
  for (const [k, raw] of cells) {
    const p = parseRef(k);
    if (lost(p[axis])) continue;
    const n = { ...p, [axis]: place(p[axis]) };
    if (n[axis] > max) throw new UserError(`there is something in the last ${axis === "row" ? "row" : "column"}, so nothing can be inserted`);
    next.set(key(n.col, n.row), isFormula(raw) ? rewrite(raw, one, block) : raw);
  }
  cells.clear();
  for (const [k, v] of next) cells.set(k, v);
}
