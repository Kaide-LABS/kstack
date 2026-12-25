// The claim on a folder (src/acp/folder-claim.ts) with real processes. Usage: node 05-folder-claim.ts [case ...]
import { fork, spawn, execFileSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { claimFolder, folderClaimDir } from "../../src/acp/folder-claim.ts";
import type { FolderClaim } from "../../src/acp/folder-claim.ts";

if (process.argv[2] === "child") {
  const mine: FolderClaim[] = [];
  process.on("message", (m: { do: string; cwd: string; at?: number; looks?: number; id: number }) => {
    if (m.do === "claim") setTimeout(() => { while (Date.now() < (m.at ?? 0)); const t = Date.now(); claimFolder(m.cwd, m.looks).then((c) => { if (c !== null) { mine.push(c); c.lost.addEventListener("abort", () => process.send?.({ lost: true })); } process.send?.({ id: m.id, got: c !== null, ms: Date.now() - t }); }, (e: unknown) => process.send?.({ id: m.id, got: false, error: String(e).slice(0, 110), ms: Date.now() - t })); }, Math.max(0, (m.at ?? 0) - Date.now() - 3));
    if (m.do === "release") void mine.shift()?.release().then(() => process.send?.({ id: m.id, released: true }), (e: unknown) => process.send?.({ id: m.id, error: String(e) }));
  });
  setInterval(() => undefined, 1000);
} else {
  const kids: ChildProcess[] = [];
  const kid = (): ChildProcess => { const k = fork(new URL(import.meta.url).pathname, ["child"], { silent: true }); kids.push(k); return k; };
  const ask = (k: ChildProcess, m: object): Promise<any> => new Promise((r) => { const id = ++asked; const on = (a: { id?: number }): void => { if (a.id !== id) return; k.off("message", on); delete a.id; r(a); }; k.setMaxListeners(0); k.on("message", on); k.send({ ...m, id }); });
  let asked = 0;
  const fresh = (): Promise<string> => mkdtemp(join(tmpdir(), "kstack-claim-"));
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const leave = async (cwd: string, n: number, body: string): Promise<void> => { await mkdir(folderClaimDir(cwd), { recursive: true }); await writeFile(join(folderClaimDir(cwd), `owner.${String(n)}.json`), body); };
  const owner = (pid: number, host = hostname()): string => JSON.stringify({ pid, host, process: "another", since: "2026-12-01T00:00:00.000Z" });
  const j = (x: unknown): string => JSON.stringify(x);
  const cases: Record<string, (p: (a: string, b?: unknown) => void) => Promise<void>> = {
    race: async (p) => {
      const k = [kid(), kid(), kid()]; await sleep(800);
      // Looks for 3 s at a silent claim: longer than the 2 s between two signs of life, as the real 30 s are. All folders at once, the three processes at the same moment.
      await Promise.all(([["nothing there", null], ["leftover, process gone", owner(4_194_000)], ["leftover, unreadable", ""], ["given back", j({ released: true })]] as const).map(async ([name, body], c) => {
        const seen: Record<number, number> = {};
        await Promise.all(Array.from({ length: 100 }, async (_, i) => { const cwd = await fresh(); if (body !== null) await leave(cwd, 1, body); const at = Date.now() + 1500 + 10 * (4 * i + c); const got = (await Promise.all(k.map((x) => ask(x, { do: "claim", cwd, at, looks: 12 })))).filter((a) => a.got).length; seen[got] = (seen[got] ?? 0) + 1; }));
        p(`3 processes, 100 meetings, ${name}: how many got it`, j(seen));
      }));
    },
    reusedNumber: async (p) => { const other = spawn("sleep", ["100"]), cwd = await fresh(); await leave(cwd, 1, owner(other.pid as number)); p("process number in use by another program", j(await ask(kid(), { do: "claim", cwd }))); other.kill(); },
    otherMachine: async (p) => { const cwd = await fresh(); await leave(cwd, 7, owner(1, "a-machine-that-is-gone")); p("claim of a machine that is gone (network folder)", j(await ask(kid(), { do: "claim", cwd }))); },
    paused: async (p) => {
      const cwd = await fresh(), a = kid(), b = kid(); p("A", j(await ask(a, { do: "claim", cwd }))); const lost = new Promise((r) => a.on("message", (m: { lost?: boolean }) => { if (m.lost === true) r(Date.now()); }));
      a.kill("SIGSTOP"); p("B while A is paused", j(await ask(b, { do: "claim", cwd }))); const t = Date.now(); a.kill("SIGCONT"); p("A goes on and notices after ms", (await lost as number) - t); p("A asks again", j(await ask(a, { do: "claim", cwd })));
    },
    shortPause: async (p) => { const cwd = await fresh(), a = kid(), b = kid(); await ask(a, { do: "claim", cwd }); a.kill("SIGSTOP"); const asked = ask(b, { do: "claim", cwd }); await sleep(20_000); a.kill("SIGCONT"); p("A paused for 20 s while B asks", j(await asked)); },
    bothAsleep: async (p) => { const cwd = await fresh(), a = kid(), b = kid(); await ask(a, { do: "claim", cwd }); const asked = ask(b, { do: "claim", cwd }); await sleep(300); a.kill("SIGSTOP"); b.kill("SIGSTOP"); await sleep(35_000); b.kill("SIGCONT"); a.kill("SIGCONT"); p("both asleep for 35 s (laptop closed)", j(await asked)); },
    twoChatsOneProcess: async (p) => { const cwd = await fresh(), a = kid(), b = kid(); await ask(a, { do: "claim", cwd }); await ask(a, { do: "claim", cwd }); await ask(a, { do: "release", cwd }); p("one of two chats of A done; B asks", j(await ask(b, { do: "claim", cwd }))); await ask(a, { do: "release", cwd }); p("both done; B asks", j(await ask(b, { do: "claim", cwd }))); },
    killed: async (p) => { const cwd = await fresh(), a = kid(); await ask(a, { do: "claim", cwd }); a.kill("SIGKILL"); await sleep(300); p("A killed; B asks at once", j(await ask(kid(), { do: "claim", cwd }))); },
    manyRuns: async (p) => { const cwd = await fresh(), a = kid(); let ms = 0; for (let i = 0; i < 1500; i++) { ms = (await ask(a, { do: "claim", cwd })).ms; await ask(a, { do: "release", cwd }); } p("1,500 runs in one folder; the last claim took ms", ms); p("  files left", (await readdir(folderClaimDir(cwd))).length); },
    disks: async (p) => {
      const cwd = await fresh(); try { execFileSync("mount", ["-t", "tmpfs", "-o", "size=64k", "tmpfs", cwd], { stdio: "pipe" }); } catch { p("no small disk could be made here"); return; }
      const a = kid(); await ask(a, { do: "claim", cwd }); try { execFileSync("sh", ["-c", `dd if=/dev/zero of=${cwd}/fill bs=1k count=200`], { stdio: "pipe" }); } catch { /* full */ }
      p("full disk: another process while A works", j(await ask(kid(), { do: "claim", cwd }))); p("full disk: A gives back", j(await ask(a, { do: "release", cwd }))); p("full disk: B asks", j(await ask(kid(), { do: "claim", cwd })));
      execFileSync("rm", [join(cwd, "fill")]); p("room again: C asks", j(await ask(kid(), { do: "claim", cwd })));
      execFileSync("mount", ["-o", "remount,ro", cwd]); p("read-only: D asks", j(await ask(kid(), { do: "claim", cwd }))); execFileSync("umount", ["-l", cwd]);
    },
  };
  const want = process.argv.slice(2);
  await Promise.all(Object.entries(cases).filter(([k]) => want.length === 0 || want.includes(k)).map(async ([k, f]) => { const mine = [`== ${k}`]; await f((a, b = "") => void mine.push(`${a.padEnd(62)} ${String(b)}`)).catch((e: unknown) => void mine.push(`SCRIPT FAILED ${String(e)}`)); console.log(mine.join("\n")); }));
  for (const k of kids) k.kill("SIGKILL");
  process.exit(0);
}
void existsSync; void readFile;
