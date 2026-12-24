// Usage: node speed.mjs <checkout> [size] : CPU time of the reader on long and hostile replies. Prints size N and 2N, so growth shows.
import { pathToFileURL } from "node:url"; import { resolve } from "node:path";
const { extractJsonObject: x } = await import(pathToFileURL(resolve(process.argv[2], "src/osa/intake.ts")).href); const F = "```"; const N = Number(process.argv[3] ?? 150000);
const big = (n) => JSON.stringify({ findings: Array.from({ length: Math.ceil(n / 60) }, (_, i) => ({ kind: "k" + i, detail: "d".repeat(30) })) });
const rep = (s) => (n) => s.repeat(Math.ceil(n / s.length));
const cases = {
  "long fenced answer + many side notes in prose": (n) => `${F}json\n${big(n / 2)}\n${F}\n` + rep('{"ok":true} ')(n / 2),
  "long fenced answer + many broken side notes": (n) => `${F}json\n${big(n / 2)}\n${F}\n` + rep('{"ok":tru} ')(n / 2),
  "long fenced answer + many fenced copies of {}": (n) => `${F}json\n${big(n / 2)}\n${F}\n` + rep(`${F}\n{}\n${F}\n`)(n / 2),
  "the same big object twice, many small same": (n) => rep(`{"a":1}\n`)(n),
  "one answer with very many keys + side notes": (n) => `${F}json\n${JSON.stringify(Object.fromEntries(Array.from({ length: n / 20 }, (_, i) => ["zz" + i, i])))}\n${F}\n` + rep('{"ok":true} ')(n / 2),
  "loose keys": rep('"a": '), "loose keys with lists": rep('"a": ['), "keys then closing braces": rep('"a":1}'), "closing braces": rep("}"), "opening braces": rep("{"), "{{\"a\":": rep('{"a":'),
  "quotes": rep('"'), "spaces after a key": (n) => '"a"' + " ".repeat(n) + ":", "many keys + spaces": rep('"a"                   '), "commas no newline": (n) => '"a":' + ",".repeat(n) + '"b', "fences": rep(F), "fences and braces": rep(`${F}{`), "json fences no value": rep(`${F}json x${F}`), "words in braces": rep("{x} "), "nested words in braces": (n) => "{ x ".repeat(n / 8) + "} ".repeat(n / 4), "citations": rep("[1] "), "open brackets": rep("["), "brackets and objects": rep('[{"a":1},'), "raw line breaks": (n) => '{"a":'.repeat(n / 20) + '"' + "\n".repeat(n), "backslashes": (n) => '{"a":"' + "\\".repeat(n), "example cues": rep("for example {"), "json fence + spaces": (n) => `${F}json` + " ".repeat(n) + F, "spaces before fence": (n) => '{"a":1,' + " ".repeat(n) + F, "many spaces before fences": (n) => ('{"a":' + " ".repeat(150) + F).repeat(n / 158), "digits": (n) => '{"a":' + "1".repeat(n), "deep arrays": (n) => '{"a":' + "[".repeat(n / 2) + "]".repeat(n / 2) + "}",
};
const time = (t) => { const c = process.cpuUsage(); try { x(t); } catch { /* refused */ } const u = process.cpuUsage(c); return Math.round((u.user + u.system) / 1000); };
x('{"a":1}'); const only = process.argv[4]; for (const [k, f] of Object.entries(cases)) { if (only !== undefined && !(only[0] === "!" ? !k.includes(only.slice(1)) : k.includes(only))) continue; const a = time(f(N)), b = time(f(2 * N)); console.log(`${b > 300 ? "SLOW " : "     "}${k}: ${N}: ${a} ms, ${2 * N}: ${b} ms`); }
