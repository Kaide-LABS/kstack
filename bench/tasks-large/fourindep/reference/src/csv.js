// CSV parser and writer. Imports nothing.

export class CsvError extends Error {
  constructor(message, line) {
    super(message);
    this.name = "CsvError";
    this.line = line;
  }
}

function checkDelimiter(delimiter) {
  if (typeof delimiter !== "string" || delimiter.length !== 1 || delimiter === '"' || delimiter === "\r" || delimiter === "\n") {
    throw new RangeError("delimiter must be one character that is not a double quote or a line break");
  }
}

function tokenize(text, delimiter) {
  const records = [];
  let record = [];
  let field = "";
  let line = 1;
  let i = 0;
  let started = false; // the current record has had any character
  let atStart = true; // nothing of the current field has been read yet
  const endField = () => {
    record.push(field);
    field = "";
    atStart = true;
  };
  const endRecord = () => {
    endField();
    records.push(record);
    record = [];
    started = false;
  };
  while (i < text.length) {
    const ch = text[i];
    started = true;
    if (ch === '"') {
      if (!atStart) throw new CsvError(`quote inside an unquoted field on line ${line}`, line);
      const openLine = line;
      let closed = false;
      i++;
      while (i < text.length && !closed) {
        const c = text[i];
        if (c === '"' && text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else if (c === '"') {
          closed = true;
          i++;
        } else {
          if (c === "\n" || (c === "\r" && text[i + 1] !== "\n")) line++;
          field += c;
          i++;
        }
      }
      if (!closed) throw new CsvError(`unterminated quoted field starting on line ${openLine}`, openLine);
      atStart = false;
      const next = text[i];
      if (next !== undefined && next !== delimiter && next !== "\n" && next !== "\r") {
        throw new CsvError(`unexpected character after the closing quote on line ${line}`, line);
      }
    } else if (ch === delimiter) {
      endField();
      i++;
    } else if (ch === "\n" || ch === "\r") {
      endRecord();
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
      line++;
    } else {
      field += ch;
      atStart = false;
      i++;
    }
  }
  if (started) endRecord();
  return records;
}

/** parseCsv(text, { delimiter = ",", header = false } = {}) */
export function parseCsv(text, options = {}) {
  const { delimiter = ",", header = false } = options;
  if (typeof text !== "string") throw new TypeError("text must be a string");
  checkDelimiter(delimiter);
  const rows = tokenize(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, delimiter);
  if (!header) return rows;
  if (rows.length === 0) return [];
  const names = rows[0];
  if (new Set(names).size !== names.length) throw new CsvError("duplicate column name in the header", 1);
  return rows.slice(1).map((r, n) => {
    if (r.length !== names.length) throw new CsvError(`record ${n + 2} has ${r.length} fields, the header has ${names.length}`, n + 2);
    return Object.fromEntries(names.map((name, k) => [name, r[k]]));
  });
}

function cell(value, delimiter) {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
    throw new TypeError("a CSV value must be a string, number, boolean, null or undefined");
  }
  const s = String(value);
  return s.includes(delimiter) || s.includes('"') || s.includes("\n") || s.includes("\r") ? `"${s.replaceAll('"', '""')}"` : s;
}

/** writeCsv(rows, { delimiter = ",", eol = "\n", columns } = {}) */
export function writeCsv(rows, options = {}) {
  const { delimiter = ",", eol = "\n", columns } = options;
  checkDelimiter(delimiter);
  if (eol !== "\n" && eol !== "\r\n") throw new RangeError("eol must be \\n or \\r\\n");
  const lines = [];
  if (columns !== undefined) {
    lines.push(columns.map((c) => cell(c, delimiter)));
    for (const r of rows) lines.push(columns.map((c) => cell(r[c], delimiter)));
  } else {
    for (const r of rows) lines.push(r.map((v) => cell(v, delimiter)));
  }
  return lines.map((l) => l.join(delimiter) + eol).join("");
}
