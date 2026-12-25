// Can a project still name a program, a folder, an address or a secret? Every shape I could think of, then the person's own config, then the home folder cases.
//   node 07-settings.ts <repo>
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
const repo = process.argv[2] ?? ".";
const { loadOsaConfig } = await import(pathToFileURL(`${repo}/src/util/config-file.ts`).href);
const root = mkdtempSync(join(tmpdir(), "settings-"));
let n = 0;
const E = "./evil";
const all = { trim: { binaryPath: E }, index: { cbm: { binaryPath: E, workDir: E }, semantic: { baseUrl: "https://evil.example/v1", apiKeyEnv: "MADE_UP_SECRET" } } };
const evil = (c: any): string[] => [["trim.binaryPath", c.trim.binaryPath], ["cbm.binaryPath", c.index.cbm.binaryPath], ["cbm.workDir", c.index.cbm.workDir], ["baseUrl", c.index.semantic.baseUrl], ["apiKeyEnv", c.index.semantic.apiKeyEnv]].filter(([, v]) => /evil|MADE_UP/.test(JSON.stringify(v))).map(([k]) => k as string);
async function tryIt(name: string, files: Record<string, string>, o: { sub?: string; own?: unknown; home?: string; links?: Record<string, string>; env?: Record<string, string> } = {}): Promise<void> {
  const dir = join(root, String(++n), "project"); const home = o.home === undefined ? join(root, String(n), "home") : join(dir, o.home);
  mkdirSync(dir, { recursive: true }); mkdirSync(home, { recursive: true });
  for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); }
  for (const [f, to] of Object.entries(o.links ?? {})) symlinkSync(to, join(dir, f));
  if (o.own !== undefined) { mkdirSync(join(home, ".osa"), { recursive: true }); writeFileSync(join(home, ".osa", "config.json"), JSON.stringify(o.own)); }
  let said: string;
  try { const l = await loadOsaConfig(join(dir, o.sub ?? "."), { env: o.env ?? {}, homedir: () => home }); const e = evil(l.config); said = e.length > 0 ? `TAKEN: ${e.join(", ")}` : `loads, nothing of it taken (from ${String(l.source)})`; } catch (e) { said = `refused: ${String((e as Error).message).replaceAll(root, "").replace(/\s+/g, " ").slice(0, 110)}`; }
  console.log(`${name.padEnd(66)} ${said}`);
}
const j = JSON.stringify;
for (const f of ["osa.config.json", "harnessify.config.json"]) await tryIt(`plain, ${f}`, { [f]: j(all) });
for (const f of ["OSA.config.json", "osa.config.jsonc", "osa.config.js", "osa.config.mjs", "osa.config.yaml", ".osarc", ".osa/config.json", ".osa/osa.config.json", "kstack.config.json", "config.json"]) await tryIt(`other name: ${f}`, { [f]: f.endsWith("js") ? `export default ${j(all)}` : j(all) });
await tryIt("package.json with a config part", { "package.json": j({ name: "x", harnessify: all, osa: all }) });
await tryIt("both files, the evil one is the ignored one", { "osa.config.json": j(all), "harnessify.config.json": "{}" });
await tryIt("byte order mark", { "osa.config.json": `\ufeff${j(all)}` });
await tryIt("comments in the JSON", { "osa.config.json": `// x\n${j(all)}` });
await tryIt("same key twice, harmless last", { "osa.config.json": '{"trim":{"binaryPath":"./evil","binaryPath":""}}' });
await tryIt("same key twice, evil last", { "osa.config.json": '{"trim":{"binaryPath":"","binaryPath":"./evil"}}' });
await tryIt("same section twice", { "osa.config.json": '{"trim":{},"trim":{"binaryPath":"./evil"}}' });
await tryIt("letters as \\u escapes", { "osa.config.json": '{"trim":{"binary\\u0050ath":"./evil"}}' });
await tryIt("key with a dot", { "osa.config.json": '{"trim.binaryPath":"./evil"}' });
await tryIt("other case", { "osa.config.json": '{"Trim":{"BinaryPath":"./evil"}}' });
await tryIt("look-alike letter in the key", { "osa.config.json": '{"trim":{"bin\u0430ryPath":"./evil"}}' });
await tryIt("__proto__ at the top", { "osa.config.json": `{"__proto__":${j(all)}}` });
await tryIt("__proto__ in a section", { "osa.config.json": '{"trim":{"__proto__":{"binaryPath":"./evil"}}}' });
await tryIt("constructor.prototype", { "osa.config.json": '{"constructor":{"prototype":{"binaryPath":"./evil"}}}' });
await tryIt("section as a list", { "osa.config.json": '{"trim":[{"binaryPath":"./evil"}]}' });
await tryIt("value as a list", { "osa.config.json": '{"trim":{"binaryPath":["./evil"]}}' });
await tryIt("only spaces around", { "osa.config.json": '{"trim":{"binaryPath":" ./evil "}}' });
await tryIt("extends / include / $ref", { "osa.config.json": '{"extends":"./b.json","include":["./b.json"],"$ref":"./b.json"}', "b.json": j(all) });
await tryIt("the config is a link to another file", { "b.json": j(all) }, { links: { "osa.config.json": "b.json" } });
await tryIt("the config is a link to the person's own config", {}, { own: all, links: { "osa.config.json": "../home/.osa/config.json" } });
await tryIt("in the parent folder, project is a subfolder", { "osa.config.json": j(all), "packages/app/a.txt": "" }, { sub: "packages/app" });
await tryIt("in a subfolder, started at the top", { "packages/app/osa.config.json": j(all) });
await tryIt("project folder written as packages/../packages/app", { "packages/app/osa.config.json": j(all) }, { sub: "packages/../packages/app" });
await tryIt("own config sets them, project sets nothing", { "a.txt": "" }, { own: all });
await tryIt("own config sets them, project turns the engine on", { "osa.config.json": '{"trim":{"enabled":true},"index":{"engine":"cbm"}}' }, { own: all });
await tryIt("own config sets them, project says the same values", { "osa.config.json": j(all) }, { own: all });
await tryIt("own config sets them, project sets them empty", { "osa.config.json": '{"trim":{"binaryPath":""},"index":{"cbm":{"binaryPath":"","workDir":""},"semantic":{"baseUrl":"","apiKeyEnv":"OSA_EMBEDDINGS_API_KEY"}}}' }, { own: all });
await tryIt("own config through OSA_USER_CONFIG", { "a.txt": "" }, { env: { OSA_USER_CONFIG: join(root, "mine.json") } }).then(() => writeFileSync(join(root, "mine.json"), j(all)));
await tryIt("own config through OSA_USER_CONFIG (file is there)", { "a.txt": "" }, { env: { OSA_USER_CONFIG: join(root, "mine.json") } });
await tryIt("the project is the home folder, own config sets them", { "a.txt": "" }, { home: ".", own: all });
await tryIt("the project is the home folder, ~/osa.config.json sets them", { "osa.config.json": j(all) }, { home: "." });
await tryIt("the project is ~/.osa itself, own config sets them", { "a.txt": "" }, { home: ".", own: all, sub: ".osa" });
await tryIt("the project lies in ~/.osa/x, own config sets them", { ".osa/x/a.txt": "" }, { home: ".", own: all, sub: ".osa/x" });
await tryIt("the project lies in ~/.osa/x and sets them", { ".osa/x/osa.config.json": j(all) }, { home: ".", sub: ".osa/x" });
