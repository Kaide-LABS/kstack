// Compares every JSON and JSONL file under .osa that two versions left for the same tests, after hiding ids, hashes, times and measured numbers.
// It reports each key path that only one version has, and the count of each event. node compare-records.mjs <tmp of main> <tmp of branch>
import { readdirSync, readFileSync } from "node:fs"; import { join } from "node:path";
const walk = (d, out = []) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) { if (e.name !== ".git" && e.name !== "node_modules") walk(p, out); } else out.push(p); } return out; };
const clean = (s) => s.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID").replace(/\b[0-9a-f]{7,64}\b/g, "HASH").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME").replace(/\d+/g, "N");
const read = (dir) => { const paths = new Map(); const add = (k) => paths.set(k, (paths.get(k) ?? 0) + 1); let files = 0;
  for (const f of walk(dir)) { const i = f.indexOf("/.osa/"); if (i < 0) continue; files++; const name = clean(f.slice(i)); add(`file ${name}`); if (!/\.jsonl?$/.test(f)) continue;
    const visit = (v, k) => { if (Array.isArray(v)) v.forEach((x) => visit(x, `${k}[]`)); else if (v && typeof v === "object") for (const [n, x] of Object.entries(v)) visit(x, `${k}.${clean(n)}`); else add(`${k} : ${typeof v === "string" ? (v.length < 60 ? clean(v).replace(/\/tmp\S*/g, "PATH") : "text") : typeof v}`); };
    for (const t of f.endsWith("l") ? readFileSync(f, "utf8").split("\n").filter(Boolean) : [readFileSync(f, "utf8")]) { let o; try { o = JSON.parse(t); } catch { add(`${name} unparsed`); continue; } visit(o, `${name}${o.event ? `<${o.event}>` : ""}`); } }
  return { paths, files }; };
const [m, b] = process.argv.slice(2, 4).map(read); console.log(`files under .osa: main ${m.files}, branch ${b.files}; distinct entries: main ${m.paths.size}, branch ${b.paths.size}`);
let n = 0; for (const k of [...new Set([...m.paths.keys(), ...b.paths.keys()])].sort()) if ((m.paths.get(k) ?? 0) !== (b.paths.get(k) ?? 0) && n++ < 60) console.log(`main ${m.paths.get(k) ?? 0}  branch ${b.paths.get(k) ?? 0}  ${k}`); console.log(`${n} entries differ`);
