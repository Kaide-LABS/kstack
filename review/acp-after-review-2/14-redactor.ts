// Does the redactor show anything that main hides? Own texts: random sentences, settings, code, JSON, logs, and downloaded public texts, cut and joined at random. Usage: 14-redactor.ts <main checkout> [folder with texts] [seconds]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as here from "../../src/util/redact.ts";
import { random } from "./kit.ts";
const [main = ".", dir = "", seconds = "25"] = process.argv.slice(2);
const there = (await import(pathToFileURL(join(main, "src/util/redact.ts")).href)) as typeof here;
const r = random(20261225), pick = <T>(a: readonly T[]): T => a[r(a.length)] as T;
const words = "password passwd secret token api_key API-Key apikey client_secret access_key private key bearer Basic Authorization credential passphrase stored hashed random shared required never optional revoked the is was not and all users deleted production example changeme commit sha256 digest run id url mysql redis https".split(" ");
const seps = [": ", "=", " = ", ":", " ", "\n", "\t", "\" : \"", "': '", " -> ", ", ", "/", "_", "-", ".", "@", "://", "\r\n", "\u00a0", "--"];
const alpha = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=_-!$%&*".split("");
const blob = (): string => Array.from({ length: 4 + r(60) }, () => alpha[r(alpha.length)]).join("");
const made = [() => pick(words), () => pick(words).toUpperCase(), blob, () => `sk-ant-${blob()}`, () => `ghp_${blob()}`, () => `eyJ${blob()}.${blob()}.${blob()}`, () => `${"0123456789abcdef".repeat(3).slice(0, 40)}`, () => "3f2504e0-4f89-41d3-9a0c-0305e82c3301", () => `"${pick(words)} ${pick(words)} ${pick(words)}"`, () => String(r(100000)), () => "-----BEGIN RSA PRIVATE KEY-----", () => `postgres://u:${blob()}@h/db`, () => `/usr/lib/${blob()}/x`];
const files = dir !== "" && existsSync(dir) ? readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8")) : [];
let n = 0, hid = 0, differ = 0; const end = Date.now() + Number(seconds) * 1000;
while (Date.now() < end) {
  let t = ""; for (let i = 0; i < 2 + r(9); i++) t += pick(made)() + pick(seps);
  if (files.length > 0 && r(3) === 0) { const f = pick(files), at = r(f.length); t = f.slice(at, at + r(600)) + t; }
  n += 1; const a = there.redactText(t), b = here.redactText(t); if (a !== t) hid += 1;
  if (a !== b || JSON.stringify(there.redactSecrets(t)) !== JSON.stringify(here.redactSecrets(t)) || JSON.stringify(there.redactJson({ password: t, x: [t] })) !== JSON.stringify(here.redactJson({ password: t, x: [t] }))) { differ += 1; if (differ < 4) console.log(JSON.stringify(t)); }
}
console.log(`${n} texts, main takes something out of ${hid}, differences ${differ}`);
