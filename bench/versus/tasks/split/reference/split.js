import { readFileSync } from "node:fs";

class InputError extends Error {}

/** Splits CSV text into records of { line, fields }; quoted fields may hold commas, doubled quotes and line breaks. */
export function parseCsv(text) {
  const records = [];
  let fields = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  const endRecord = () => {
    fields.push(field);
    if (fields.length > 1 || fields[0].trim() !== "") records.push({ line: start, fields });
    fields = [];
    field = "";
  };
  const src = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\n") line += 1;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field.trim() === "") {
      quoted = true;
      field = "";
    } else if (c === ",") {
      fields.push(field);
      field = "";
    } else if (c === "\n") {
      endRecord();
      start = line;
    } else field += c;
  }
  if (quoted) throw new InputError(`line ${start}: a quote is never closed`);
  endRecord();
  return records;
}

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function readExpenses(text) {
  const [header, ...rows] = parseCsv(text);
  if (header === undefined || header.fields.map((f) => f.trim()).join(",") !== "payer,amount,for,note") throw new InputError("line 1: the header must be payer,amount,for,note");
  return rows.map(({ line, fields }) => {
    if (fields.length > 4 || fields.length < 3) throw new InputError(`line ${line}: expected 4 columns, found ${fields.length}`);
    const payer = fields[0].trim();
    if (payer === "") throw new InputError(`line ${line}: no payer`);
    const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(fields[1].trim());
    const cents = m === null ? 0 : Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
    if (cents <= 0 || !Number.isSafeInteger(cents)) throw new InputError(`line ${line}: bad amount "${fields[1].trim()}"`);
    const people = [...new Set(fields[2].split(";").map((n) => n.trim()).filter((n) => n !== ""))];
    return { payer, cents, people };
  });
}

export function balancesOf(expenses) {
  const everyone = [...new Set(expenses.flatMap((e) => [e.payer, ...e.people]))].sort(byName);
  const balance = new Map(everyone.map((n) => [n, 0]));
  const add = (n, v) => balance.set(n, balance.get(n) + v);
  for (const e of expenses) {
    const sharers = e.people.length === 0 ? everyone : [...e.people].sort(byName);
    const each = Math.floor(e.cents / sharers.length);
    const left = e.cents - each * sharers.length;
    add(e.payer, e.cents);
    sharers.forEach((n, i) => add(n, -(each + (i < left ? 1 : 0))));
  }
  return balance;
}

export function settle(balance) {
  const debtors = [...balance].filter(([, v]) => v < 0).map(([n, v]) => ({ n, v: -v }));
  const creditors = [...balance].filter(([, v]) => v > 0).map(([n, v]) => ({ n, v }));
  const out = [];
  while (debtors.length > 0) {
    const d = debtors[0];
    const c = creditors[0];
    const v = Math.min(d.v, c.v);
    out.push({ from: d.n, to: c.n, v });
    d.v -= v;
    c.v -= v;
    if (d.v === 0) debtors.shift();
    if (c.v === 0) creditors.shift();
  }
  return out.sort((a, b) => byName(a.from, b.from) || byName(a.to, b.to));
}

const money = (c) => `${Math.floor(c / 100)}.${String(c % 100).padStart(2, "0")}`;

function main(args) {
  const flags = args.filter((a) => a.startsWith("--"));
  const files = args.filter((a) => !a.startsWith("--"));
  if (files.length !== 1 || flags.some((f) => f !== "--balances")) throw new InputError("usage: node split.js <expenses.csv> [--balances]");
  let text;
  try {
    text = readFileSync(files[0], "utf8");
  } catch (err) {
    throw new InputError(`cannot read ${files[0]}: ${err.code ?? err.message}`);
  }
  const balance = balancesOf(readExpenses(text));
  if (flags.length > 0) return [...balance].map(([n, v]) => `${n} ${v > 0 ? "+" : v < 0 ? "-" : ""}${money(Math.abs(v))}`);
  const lines = settle(balance).map((p) => `${p.from} pays ${p.to} ${money(p.v)}`);
  return lines.length === 0 ? ["Nothing to settle"] : lines;
}

try {
  const lines = main(process.argv.slice(2));
  if (lines.length > 0) console.log(lines.join("\n"));
} catch (err) {
  if (!(err instanceof InputError)) throw err;
  console.error(err.message);
  process.exitCode = 1;
}
