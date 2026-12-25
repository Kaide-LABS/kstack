// What `harnessify cbm install --write-config` does to the two config files. The download itself is not run: writeCbmConfig is called as cbm-cmd.ts calls it.
//   node 08-cbm-write-config.ts <repo>
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const repo = process.argv[2] ?? ".";
const { writeCbmConfig } = await import(pathToFileURL(`${repo}/src/code-index/cbm/install.ts`).href);
const cfg = { index: { engine: "cbm", cbm: { binaryPath: "/own/cbm", workDir: "/own/work" } } };
const root = mkdtempSync(join(tmpdir(), "cbm-"));
if (process.getuid?.() === 0) console.log("(running as root: read-only is tried with a second user, see the end)");
let n = 0;
async function one(name: string, project: string | null, home: string | null, prep: (p: string, h: string) => void = () => undefined): Promise<void> {
  const d = join(root, String(++n)); mkdirSync(join(d, "p"), { recursive: true }); mkdirSync(join(d, "h"), { recursive: true });
  const [p, h] = [join(d, "p", "osa.config.json"), join(d, "h", "config.json")];
  if (project !== null) writeFileSync(p, project); if (home !== null) writeFileSync(h, home); prep(p, h);
  let said = "ok"; try { await writeCbmConfig(join(d, "p"), cfg, h); } catch (e) { said = `REFUSED ${String((e as Error).message).replaceAll(root, "").slice(0, 150)}`; }
  const show = (f: string): string => (existsSync(f) ? JSON.stringify(readFileSync(f, "utf8")) : "(none)");
  console.log(`\n== ${name}: ${said}\n   project ${show(p)}\n   home    ${show(h)}`);
}
await one("both absent", null, null);
await one("old paths in the project, other keys", '{"notify":true,"index":{"engine":"cbm","topK":7,"cbm":{"binaryPath":"/old","workDir":"/old","indexMode":"fast"}},"providers":{"pair":["codex-cli","claude-code"]}}', '{"trim":{"binaryPath":"/own/trim"}}');
await one("odd formatting: tabs, one line, long numbers", '{\t"providers" : {"maxRunTokens":1e6},  "index":{ "topK":  7.0 } }', '{"a":12345678901234567890,\n\n\n"trim":{"enabled":true}}');
await one("comments in the project file", '{\n  // mine\n  "notify": true\n}', '{"trim":{"enabled":true}}');
await one("comments in the home file", '{"notify":true}', '{\n  // mine\n  "trim": {"enabled": true}\n}');
await one("broken home file", '{"notify":true}', '{"trim":');
await one("empty home file", '{"notify":true}', "");
await one("byte order mark in the project file", '\ufeff{"notify":true}', null);
await one("index is not an object", '{"index":[1,2]}', '{"index":"x"}');
await one("the same key twice", '{"notify":true,"notify":false}', null);
await one("__proto__ key", '{"__proto__":{"x":1},"notify":true}', '{"__proto__":{"x":1}}');
await one("other entries that a project may not set", '{"trim":{"binaryPath":"/old/trim"},"index":{"semantic":{"baseUrl":"https://a.example"}}}', null);
await one("home file is a link", null, null, (_p, h) => { writeFileSync(`${h}.real`, '{"notify":true}'); symlinkSync(`${h}.real`, h); });
await one("home file for the person only (0600)", null, '{"notify":true}', (_p, h) => chmodSync(h, 0o600));
console.log("   mode after", (statSync(join(root, String(n), "h", "config.json")).mode & 0o777).toString(8), lstatSync(join(root, String(n - 1), "h", "config.json")).isSymbolicLink() ? "| the link is still a link" : "| THE LINK IS GONE");
await one("project file read-only", '{"notify":true,"index":{"engine":"lexical"}}', '{"trim":{"enabled":true}}', (p) => chmodSync(p, 0o444));
await one("home file read-only", '{"index":{"engine":"cbm","cbm":{"binaryPath":"/old","workDir":"/old"}}}', '{"trim":{"enabled":true}}', (_p, h) => chmodSync(h, 0o444));
