// `--write-config` as an ordinary user: read-only files, and a disk that is full.   setpriv --reuid 65534 node 15-write-config-user.ts <repo> <empty folder> [full]
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path"; import { pathToFileURL } from "node:url";
const [repo = "", dir = "", full] = process.argv.slice(2);
const { writeCbmConfig } = await import(pathToFileURL(`${repo}/src/code-index/cbm/install.ts`).href);
const cfg = { index: { engine: "cbm", cbm: { binaryPath: "/own/cbm", workDir: "/own/work" } } };
const go = async (name: string, p: string, h: string): Promise<void> => { const f = `${p}/osa.config.json`; const was = [f, h].map((x) => (existsSync(x) ? readFileSync(x, "utf8") : null)); let said = "ok"; try { await writeCbmConfig(p, cfg, h); } catch (e) { said = String((e as Error).message).slice(0, 160); }
  const now = [f, h].map((x) => (existsSync(x) ? readFileSync(x, "utf8") : null)); const word = (i: number): string => (now[i] === was[i] ? "unchanged" : now[i] === "" ? "EMPTY NOW" : (() => { try { JSON.parse(now[i] as string); return "written"; } catch { return `BROKEN NOW (${String(now[i]?.length)} of ${String(was[i]?.length)} bytes)`; } })()); console.log(`${name.padEnd(34)} project ${word(0)}, home ${word(1)}: ${said}`); };
const old = JSON.stringify({ notify: true, index: { engine: "cbm", cbm: { binaryPath: "/old", workDir: "/old" } } });
if (full === undefined) for (const [name, ro] of [["project file read-only", 0], ["home file read-only", 1], ["home folder read-only", 2]] as const) {
  const d = join(dir, String(ro)); mkdirSync(join(d, "p"), { recursive: true }); mkdirSync(join(d, "h"), { recursive: true }); const [p, h] = [join(d, "p"), join(d, "h", "config.json")];
  writeFileSync(join(p, "osa.config.json"), old); if (ro !== 2) writeFileSync(h, '{"trim":{"enabled":true}}'); if (ro === 2) chmodSync(join(d, "h"), 0o555); else chmodSync(ro === 0 ? join(p, "osa.config.json") : h, 0o444); await go(name, p, h);
} else {
  // A person's own config just under one block, then no space left: the file grows by one block.
  mkdirSync(join(dir, "p"), { recursive: true }); mkdirSync(join(dir, "h"), { recursive: true }); const h = join(dir, "h", "config.json"); writeFileSync(join(dir, "p", "osa.config.json"), old);
  writeFileSync(h, JSON.stringify({ trim: { enabled: true }, process: { riskyPaths: Array.from({ length: 212 }, (_, i) => `src/part${String(i)}/x.ts`) } })); console.log("home file before:", statSync(h).size, "bytes");
  try { writeFileSync(join(dir, "fill"), Buffer.alloc(64 << 20)); } catch { /* full, as wanted */ } await go("disk full", join(dir, "p"), h);
}
