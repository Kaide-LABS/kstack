// Questions 2 and 3: builds stopped or killed at random moments and carried on, with a person's work beside the project (or the project at the top).
// ROOT=<throwaway checkout> node kill-and-carry-on.mjs <how many> <seed> <single|parts> <sub|top> [person]
// "person": meanwhile somebody saves files beside the project and runs git status / git add there. Fake AI tools, real git. Each trial has a repository of its own.
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os"; import { join } from "node:path";
const [count, seed0, kind, where, person] = process.argv.slice(2); const WIN = process.platform === "win32";
let seed = Number(seed0) * 2654435761 % 4294967296; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tally = {}; const add = (k) => (tally[k] = (tally[k] ?? 0) + 1); let bad = 0;
const CHILD = join(import.meta.dirname, "kill-child.ts");
async function trial(n) {
  const base = mkdtempSync(join(tmpdir(), "ks-kill-")), top = join(base, "top"), dir = where === "top" ? top : join(top, "packages", "mein prøjekt"), home = join(base, "home"), tmp = join(base, "tmp");
  for (const d of [dir, home, tmp]) mkdirSync(d, { recursive: true });
  const git = (...a) => execFileSync("git", ["-c", "core.quotepath=false", ...a], { cwd: top, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q"); git("config", "user.name", "t"); git("config", "user.email", "t@example.invalid"); git("config", "core.autocrlf", "false");
  writeFileSync(join(top, ".gitignore"), ".osa\n"); writeFileSync(join(dir, "readme.md"), "app\n");
  const o = (f) => join(top, "other", f);
  if (where !== "top") { mkdirSync(join(top, "other")); for (const f of ["changed", "staged", "both", "renamed", "deleted", "live"]) writeFileSync(o(f), `committed ${f}\n`.repeat(5)); }
  git("add", "-A"); git("commit", "-qm", "start"); const start = git("rev-parse", "HEAD").trim();
  const wanted = {};
  if (where !== "top") {
    writeFileSync(o("changed"), "a day of work\n"); writeFileSync(o("staged"), "staged work\n"); writeFileSync(o("both"), "staged first\n"); git("add", "other/staged", "other/both"); writeFileSync(o("both"), "then changed\n");
    git("mv", "other/renamed", "other/new name"); git("rm", "-q", "other/deleted"); writeFileSync(o("private"), "never added\n"); writeFileSync(o("added"), "new and staged\n"); git("add", "other/added");
  }
  const indexOf = () => (where === "top" ? "" : git("ls-files", "-s", "--", "other").split("\n").filter((l) => !/other\/(live|new-\d+)/.test(l)).join("\n"));
  const index0 = indexOf(); for (const f of where === "top" ? [] : ["changed", "staged", "both", "new name", "private", "added"]) wanted[f] = readFileSync(o(f), "utf8");
  let saved = 0, personStop = false, gitBusy = 0;
  const personLoop = person === "person" ? (async () => { while (!personStop) { saved += 1; writeFileSync(o("live"), `save ${saved}\n`); writeFileSync(o(`new-${saved % 5}`), `n ${saved}\n`); try { execFileSync("git", saved % 3 === 0 ? ["add", "other/live"] : ["status", "--short"], { cwd: top, stdio: "ignore" }); } catch { gitBusy += 1; } await sleep(60 + rnd() * 120); } })() : null;
  const log = []; const lockSaid = new Set(); void lockSaid;
  const look = (when) => {
    const wrong = [];
    for (const [f, text] of Object.entries(wanted)) if (!existsSync(o(f)) || readFileSync(o(f), "utf8") !== text) wrong.push(`other/${f} LOST or changed`);
    if (person === "person" && readFileSync(o("live"), "utf8") !== `save ${saved}\n`) wrong.push("a file saved during the build was put back");
    if (indexOf() !== index0) wrong.push("what was staged beside the project changed");
    const c = git("log", "--format=", "--name-only", `${start}..HEAD`).split("\n").filter((l) => l.startsWith("other/")); if (c.length > 0) wrong.push(`committed: ${[...new Set(c)].join(", ")}`);
    if (wrong.length > 0) { bad += 1; log.push(`${when}: ${wrong.join("; ")}`); }
  };
  const session = (steps, stopAfter, how) => new Promise((resolve) => {
    const c = spawn(process.execPath, [CHILD, dir, home, kind, ...steps], { cwd: dir, detached: !WIN, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp, OSA_MEMORY_DB: join(home, "m.db") } });
    let end = null, err = "", hit = false; const t = [];
    createInterface({ input: c.stdout }).on("line", (l) => { if (l === "READY" && stopAfter !== null) t.push(setTimeout(() => { hit = true; if (how === "stop" && !WIN) c.kill("SIGUSR2"); else if (how === "node" && !WIN) c.kill("SIGKILL"); else if (WIN) try { execFileSync("taskkill", ["/pid", String(c.pid), ...(how === "group" ? ["/T"] : []), "/F"], { stdio: "ignore" }); } catch { /* gone */ } else try { process.kill(-c.pid, "SIGKILL"); } catch { /* gone */ } }, stopAfter)); if (l.startsWith("END ")) end = JSON.parse(l.slice(l.indexOf("{"))); });
    c.stderr.on("data", (d) => (err += d)); t.push(setTimeout(() => { add("HANG"); bad += 1; log.push("session hung for 90 s"); c.kill("SIGKILL"); }, 90_000));
    c.on("close", (code) => { t.forEach(clearTimeout); resolve({ end, err, hit, code }); });
  });
  const p = await session(["plan", "spec"], null); if (!p.end?.ok) { bad += 1; log.push(`preparation failed: ${JSON.stringify(p.end)} ${p.err.slice(-400)}`); }
  let ok = false, kills = 0, again = false; const HOW = WIN ? ["group", "node"] : ["group", "node", "stop"];
  for (let i = 0; i < 12 && !ok; i += 1) {
    const how = i < 3 ? HOW[Math.floor(rnd() * HOW.length)] : null; const at = Math.floor(rnd() * (WIN ? 9000 : kind === "parts" ? 1500 : 900));
    const started = existsSync(join(dir, ".osa", "runs")) && git("log", "--format=%s", `${start}..HEAD`).includes("initial phase context");
    const r = await session([again ? "build" : started || i > 0 ? "resume" : "build"], how === null ? null : at, how);
    if (r.hit) { kills += 1; add(`stopped (${how})`); await sleep(how === "node" ? 700 : 150); }
    look(`after ${r.hit ? `${how} at ${at} ms` : "a session"}`);
    if (r.end?.ok) { ok = true; break; }
    const why = `${r.end?.threw ?? ""} ${(r.end?.problems ?? []).join(" ")}`;
    const byDesign = /are not in the ledger|cannot be shown to be its own work|no longer holds the commit that closed the setup|already exists; it is not overwritten|ledger in its worktree is missing|passed in an earlier attempt|An earlier combined-review attempt|already has a worktree recorded as created|already exists at the target repository root/.exec(why)?.[0];
    if (!r.hit && byDesign === undefined) log.push(`carry-on refused: ${why.replaceAll(base, "<t>").replace(/\s+/g, " ").slice(0, 330)}`);
    const lock = join(top, ".git", "index.lock"); if (existsSync(lock)) { add("index.lock left behind (removed by hand)"); rmSync(lock); }
    for (const l of readdirSync(join(top, ".git")).filter((f) => /^(HEAD|config|ORIG_HEAD)\.lock$/.test(f))) { add(`${l} left behind`); rmSync(join(top, ".git", l)); }
    if (!r.hit && !again && byDesign?.startsWith("no longer holds")) { again = true; continue; } // killed before the build had begun: it is started, not carried on
    again = false;
    if (!r.hit && byDesign !== undefined) { add(`carry-on refused after a kill, nothing lost: "${byDesign}"`); ok = "refused"; break; }
    if (existsSync(join(top, ".git", "MERGE_HEAD"))) {
      add("an open merge left behind"); const inIndex = git("diff", "--cached", "--name-only", "--", dir).trim() !== ""; add(`  ... whose files are ${inIndex ? "" : "NOT "}in the staging area`);
      if (!r.hit) { const k = join(base, "kept"); mkdirSync(k); if (where !== "top") for (const f of ["staged", "added"]) writeFileSync(join(k, f), wanted[f]); const said = /merge is in progress[^.]*/.exec(why)?.[0]; add(`  ... KStack says: ${said}`); try { git("merge", "--abort"); add("  ... git merge --abort by hand worked"); } catch (e) { add("  ... git merge --abort by hand FAILED"); log.push(String(e.stderr).slice(0, 200)); rmSync(join(top, ".git", "MERGE_HEAD")); }
        if (where !== "top") { const lost = ["staged", "added"].filter((f) => !existsSync(o(f)) || readFileSync(o(f), "utf8") !== wanted[f]); if (lost.length > 0) add("  ... and it THREW AWAY the person's staged files beside the project"); ok = "merge"; break; } }
    }
  }
  personStop = true; await personLoop;
  if (ok === true) {
    const files = git("ls-files", "--", dir); for (const f of ["a-p1.txt", "b-p1.txt", "BUILD_COMPLETE.md"]) if (!files.includes(f)) { bad += 1; log.push(`${f} is missing after the build`); }
    const left = git("status", "--short", "--", dir).trim(); if (left !== "") { add("project not clean at the end"); log.push(`left: ${left.slice(0, 200)}`); }
    add("finished");
  } else if (ok === false) { add("NOT finished after 9 sessions"); bad += 1; }
  const t = readdirSync(tmp).filter((f) => /^osa-(index|snapshot)-/.test(f)).length; if (t > 0) add("temporary copies of the staging area left in the temp folder"); if (gitBusy > 0) add("the person's own git was told 'index.lock' at least once");
  add(`stops in one build: ${kills}`); if (log.length > 0) console.log(`trial ${n}: ${log.join("\n    ")}`);
  if (process.env.KEEP !== "1") for (let k = 0; k < 5; k += 1) try { rmSync(base, { recursive: true, force: true }); break; } catch { await sleep(500); }
}
void renameSync;
for (let n = 0; n < Number(count); n += 1) await trial(n);
console.log(`${kind} ${where} ${person ?? ""}: ${count} builds, ${bad} wrong\n${Object.entries(tally).sort().map(([k, v]) => `  ${v} x ${k}`).join("\n")}`);
process.exit(0);
