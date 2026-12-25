// Compares the log redactor of two checkouts on many made-up secrets. Usage: node 01-redactor.ts <main checkout> <branch checkout>
// Prints every text of which the branch hides less than main. All values are invented.
import { pathToFileURL } from "node:url";
import { join } from "node:path";
const [a, b] = process.argv.slice(2) as [string, string];
const load = async (d: string): Promise<(t: string) => string> => ((await import(pathToFileURL(join(d, "src/util/redact.ts")).href)) as { redactText: (t: string) => string }).redactText;
const main = await load(a), branch = await load(b);
const words = "always cannot changed checked created deleted encrypted entered expired expires expiry expiring generated handled hashed hashing hidden ignored issued length limited managed masked maximum minimum needed neither nothing optional passed provided random removed rejected required requires revoked rotated salted sealed shared should stored supplied supported unique unused validated verified visible without".split(" ");
const names = ["password", "Password", "DB_PASSWORD", "MYSQL_PWD", "secret", "client_secret", "api_key", "apiKey", "auth_token", "token", "credential", "private_key", "--password", "--token", "Passwords"];
const forms: Record<string, (w: string) => string[]> = {
  "a value that only begins, ends or contains the word": (w) => [`${w}1`, `${w}-Kx92`, `${w}_horse`, `Kx92${w}`, `my${w}`, `${w}${w}`, `x-${w}-9`, `${w}!`, `${w}?`, `${w}#7`, `${w}:abc`, `${w}/abc`, `${w},hunter22`, `${w};hunter22`, `${w})hunter22`, `${w}.hunter22`, `ü${w}`, `${w}é`, `${w}密码`],
  "a passphrase of several words": (w) => [`${w} horse battery staple`, `correct ${w} battery staple`, `${w} Kx92-pq71 horse`],
  "in quotes": (w) => [`"${w}"`, `'${w}'`, `"${w} horse battery"`, `'${w} horse battery'`],
  "closing quote or end mark": (w) => [`${w}"`, `${w}'`, `${w}"Kx92pq71"`, `${w}'Kx92pq71'`],
  "exactly the word (with or without an end mark)": (w) => [w, w.toUpperCase(), `${w}.`, `${w},`, `${w};`, `${w})`],
};
const seps: Record<string, (n: string, v: string) => string> = {
  env: (n, v) => `${n}=${v}`, yaml: (n, v) => `${n}: ${v}`, yamlNextLine: (n, v) => `${n}:\n  ${v}`, yamlList: (n, v) => `- ${n}: ${v}\n- name: x`, spaced: (n, v) => `${n} = ${v}`, crlf: (n, v) => `${n}=\r\n${v}\r\n`, json: (n, v) => `{"${n}": ${v.startsWith('"') ? v : JSON.stringify(v)}}`,
  jsonInText: (n, v) => JSON.stringify(`{"${n}":"${v}"}`), url: (n, v) => `https://h.example/x?${n}=${v}&b=1`, urlUser: (_n, v) => `postgres://bob:${v}@db.example/x`, header: (n, v) => `X-${n}: ${v}`, bearer: (_n, v) => `Authorization: Bearer ${v}`, cli: (n, v) => `tool --${n.replace(/^--/, "")} ${v}`, cliEq: (n, v) => `tool --${n.replace(/^--/, "")}=${v} --x`, said: (n, v) => `the ${n} is ${v}`, saidColon: (n, v) => `Das ${n}: ${v} bitte nicht teilen`, french: (n, v) => `le ${n} : ${v}`, ini: (n, v) => `[db]\n${n}=${v}\nuser=x`,
};
const mark = /\[redacted:[^\]]*\]/g;
const tally = new Map<string, { n: number; ex: string[]; seps: Set<string> }>();
let tried = 0, hidden = 0;
for (const w of words) for (const [form, values] of Object.entries(forms)) for (const v of values(w)) for (const n of names) for (const [sep, put] of Object.entries(seps)) {
  const t = put(n, v), m = main(t), x = branch(t);
  tried += 1;
  if (m !== t) hidden += 1;
  if (m === x) continue;
  const e = tally.get(form) ?? { n: 0, ex: [], seps: new Set<string>() };
  e.n += 1; e.seps.add(sep);
  if (e.ex.length < 400) e.ex.push(`${JSON.stringify(t)}  main: ${JSON.stringify(m.replace(mark, "[..]"))}  branch: ${JSON.stringify(x.replace(mark, "[..]"))}`);
  tally.set(form, e);
}
console.log(`${tried} texts, main takes something out of ${hidden}`);
for (const [f, e] of tally) { console.log(`\n${f}: ${e.n} differ (${[...e.seps].join(", ")})`); for (const i of [0, 7, 19, 33, 58, 91, 137, 201, 333]) if (e.ex[i] !== undefined) console.log(`  ${e.ex[i]}`); }
