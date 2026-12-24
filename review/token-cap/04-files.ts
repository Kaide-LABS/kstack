// Check 4: damaged, missing, old, newer and read-only totals files.
import { chmodSync, chownSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Meter, PLAN, SPEC, check, config, deps, done, info, model, opts, savedTotal, session, totalsFile, world } from "./kit.ts";

async function planned(): Promise<{ repo: string; w: any; m: Meter }> {
  const { repo, w } = await world();
  const m = new Meter();
  await session(opts(repo, PLAN), deps(w, config(50_000_000), model(m), m));
  return { repo, w, m };
}
const cases: [string, (f: string) => void][] = [
  ["empty file", (f) => writeFileSync(f, "")],
  ["half a file", (f) => writeFileSync(f, readFileSync(f, "utf8").slice(0, 80))],
  ["not JSON", (f) => writeFileSync(f, "hello")],
  ["negative number", (f) => writeFileSync(f, readFileSync(f, "utf8").replace(/"model_output": \d+/, '"model_output": -5'))],
  ["another run's file", (f) => writeFileSync(f, readFileSync(f, "utf8").replace(/"run_id": "[^"]+"/, '"run_id": "other"'))],
  ["a folder in its place", (f) => { rmSync(f); mkdirSync(f); }],
  ["schema_version 2 (newer KStack)", (f) => writeFileSync(f, readFileSync(f, "utf8").replace('"schema_version": 1', '"schema_version": 2'))],
  ["version 1 with one extra field (newer KStack)", (f) => { const o = JSON.parse(readFileSync(f, "utf8")); o.note = "x"; writeFileSync(f, JSON.stringify(o)); }],
];
for (const [name, damage] of cases) {
  const { repo, w, m } = await planned();
  const f = totalsFile(repo);
  damage(f);
  const n = m.calls;
  const capped = await session(opts(repo, SPEC), deps(w, config(50_000_000), model(m), m));
  check(`${name}: a capped session does not start`, capped.exit === 11 && m.calls === n);
  info(capped.text.replace(repo, "<repo>"));
  const before = statSync(f).isDirectory() ? "dir" : readFileSync(f, "utf8");
  const free = await session(opts(repo, SPEC), deps(w, config(null), model(m), m));
  check(`${name}: an uncapped session works, warns and leaves the file`, free.ok && free.warnings.some((x) => x.includes("cannot be read")) && (statSync(f).isDirectory() ? "dir" : readFileSync(f, "utf8")) === before);
}
{ // `total` disagrees with the categories: which one counts?
  const { repo } = await planned();
  const f = totalsFile(repo);
  writeFileSync(f, readFileSync(f, "utf8").replace(/"total": \d+/, '"total": 999999999'));
  info(`a session whose "total" was edited but not its categories is accepted; the cap uses the categories (shown total ${String(savedTotal(repo))})`);
}
{ // missing
  const { repo, w, m } = await planned();
  rmSync(totalsFile(repo));
  const before = m.total;
  const s = await session(opts(repo, SPEC), deps(w, config(50_000_000), model(m), m));
  check("missing file: starts from zero", s.ok && savedTotal(repo) === m.total - before);
}
{ // the file is lost or damaged while a session runs
  const { repo, w, m } = await planned();
  let once = false;
  const s = await session(opts(repo, SPEC), deps(w, config(50_000_000), model(m, { hook: (p) => { if (p === "spec" && !once) { once = true; writeFileSync(totalsFile(repo), "{"); } } }), m));
  check("damaged during a session: restored with the earlier sessions kept", s.ok && savedTotal(repo) === m.total, `${String(savedTotal(repo))}/${String(m.total)}`);
}
{ // read-only: as an ordinary user (root ignores the permission bits)
  const { repo, w, m } = await planned();
  const dir = dirname(totalsFile(repo));
  const own = (p: string): void => { chownSync(p, 65534, 65534); if (statSync(p).isDirectory()) for (const x of readdirSync(p)) own(join(p, x)); };
  own(repo);
  process.env["HOME"] = repo;
  process.setgid?.(65534); process.setuid?.(65534);
  const saved = savedTotal(repo);
  chmodSync(dir, 0o555);
  for (const cap of [50_000_000, null]) {
    const s = await session(opts(repo, SPEC), deps(w, config(cap), model(m), m));
    info(`read-only run folder, ${cap === null ? "no cap" : "cap"}: ok ${String(s.ok)} exit ${String(s.exit)} ${s.text.replaceAll(repo, "<repo>").slice(0, 200)} | ${s.warnings.filter((x) => x.includes("token total")).join(" ")}`);
  }
  chmodSync(dir, 0o755);
  check("read-only: the old total is intact", savedTotal(repo) === saved && existsSync(totalsFile(repo)));
}
done();
