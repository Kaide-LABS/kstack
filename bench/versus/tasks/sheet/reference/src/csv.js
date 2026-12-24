export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  let any = false;
  const src = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const endRow = () => {
    row.push(field);
    rows.push(row);
    row = [];
    field = "";
    any = false;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    any = true;
    if (quoted) {
      if (c !== '"') field += c;
      else if (src[i + 1] === '"') field += src[++i];
      else quoted = false;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") endRow();
    else field += c;
  }
  if (any) endRow();
  return rows;
}

const quote = (s) => (/[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);
export const toCsv = (rows) => rows.map((r) => r.map(quote).join(",")).join("\n");
