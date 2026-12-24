export class UserError extends Error {}
export const MAX_COL = 702; // ZZ
export const MAX_ROW = 9999;

export function colNumber(letters) {
  let n = 0;
  for (const c of letters.toUpperCase()) n = n * 26 + c.charCodeAt(0) - 64;
  return n;
}

export function colName(n) {
  let s = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export const key = (col, row) => colName(col) + row;
export const onSheet = (col, row) => col >= 1 && col <= MAX_COL && row >= 1 && row <= MAX_ROW;

/** "$A1" -> { col, row, absCol, absRow }, or null when it is not a cell of the sheet. */
export function parseRef(text) {
  const m = /^(\$?)([A-Za-z]{1,2})(\$?)([1-9]\d{0,3})$/.exec(text);
  return m === null ? null : { col: colNumber(m[2]), row: Number(m[4]), absCol: m[1] !== "", absRow: m[3] !== "" };
}

export const refText = (r) => (r === null ? "#REF!" : `${r.absCol ? "$" : ""}${colName(r.col)}${r.absRow ? "$" : ""}${r.row}`);

export function cellArg(text) {
  const r = parseRef(text ?? "");
  if (r === null || r.absCol || r.absRow) throw new UserError(`"${text ?? ""}" is not a cell`);
  return r;
}

export function blockArg(text) {
  const parts = (text ?? "").split(":");
  if (parts.length > 2) throw new UserError(`"${text}" is not a block of cells`);
  const a = cellArg(parts[0]);
  const b = parts.length === 2 ? cellArg(parts[1]) : a;
  return { c1: Math.min(a.col, b.col), c2: Math.max(a.col, b.col), r1: Math.min(a.row, b.row), r2: Math.max(a.row, b.row) };
}
