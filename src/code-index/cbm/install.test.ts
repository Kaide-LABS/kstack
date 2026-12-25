import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { CBM_ASSETS, CBM_VERSION } from "../../research/net/cbm-download.ts";
import type { RawInvocationResult } from "../../domain/run.ts";
import type { runProcess } from "../../util/exec.ts";
import { loadOsaConfig } from "../../util/config-file.ts";
import { hardeningAdvice, icaclsHardenArgs, installCbm, tarCommand, writeCbmConfig } from "./install.ts";

const archive = Buffer.from("fake archive bytes");
const raw = (over: Partial<RawInvocationResult> = {}): RawInvocationResult => ({ exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false, ...over });

/** A platform whose pinned asset is swapped for our fake bytes, so no real download happens. */
function withFakeAsset<T>(fn: () => Promise<T>): Promise<T> {
  const key = "linux-x64";
  const real = CBM_ASSETS[key];
  (CBM_ASSETS as Record<string, unknown>)[key] = { ...real, sha256: createHash("sha256").update(archive).digest("hex"), bytes: archive.length };
  return fn().finally(() => {
    (CBM_ASSETS as Record<string, unknown>)[key] = real;
  });
}

/** A fake `tar` that "extracts" the binary, and a fake program that reports a version. */
function fakeRun(opts: { version?: string; tarExit?: number; noBinary?: boolean } = {}): { run: typeof runProcess; calls: string[] } {
  const calls: string[] = [];
  const run = (async (o: { command: string; args: readonly string[]; cwd: string }): Promise<RawInvocationResult> => {
    calls.push(`${o.command} ${o.args.join(" ")}`);
    if (o.command === "tar") {
      if ((opts.tarExit ?? 0) !== 0) return raw({ exitCode: opts.tarExit ?? 1, stderr: "tar: damaged archive" });
      const into = `${o.cwd}/${o.args[o.args.indexOf("-C") + 1] as string}`; // the paths are relative to the install folder
      if (opts.noBinary !== true) {
        await mkdir(`${into}/nested`, { recursive: true });
        await writeFile(`${into}/nested/codebase-memory-mcp`, "#!/bin/sh\n");
      }
      return raw();
    }
    return raw({ stdout: `codebase-memory-mcp ${opts.version ?? CBM_VERSION}\n` });
  }) as unknown as typeof runProcess;
  return { run, calls };
}
const fetchOk = () => Promise.resolve(new Response(archive, { status: 200, headers: { "content-length": String(archive.length) } }));
const handshakeOk = () => Promise.resolve({ serverVersion: CBM_VERSION });
const base = async () => ({ dir: await mkdtemp(`${tmpdir()}/osa-cbminstall-`), platform: "linux", arch: "x64" });

test("install: download, verify, unpack, confirm the version, prove it starts; reports the settings to use (forward slashes)", async () => {
  const f = fakeRun();
  const r = await withFakeAsset(async () => installCbm({ ...(await base()), run: f.run, download: { fetchFn: fetchOk }, handshake: handshakeOk }));
  assert.equal(r.ok, true, r.problems.join("; "));
  assert.equal(r.alreadyInstalled, false);
  assert.match(r.binaryPath ?? "", /\/bin\/nested\/codebase-memory-mcp$/, "found even when the archive nests it");
  assert.ok(!(r.binaryPath ?? "").includes(String.fromCharCode(92)));
  assert.match(r.steps.join(" "), /verified its SHA-256/);
  assert.deepEqual(r.config?.index.cbm, { binaryPath: r.binaryPath, workDir: r.workDir });
  assert.equal(r.config?.index.engine, "cbm");
  assert.ok(f.calls.some((c) => c.startsWith("tar -xzf ")), "tar.gz archives use -xzf");
  const tarCall = f.calls.find((c) => c.startsWith("tar ")) ?? "";
  assert.doesNotMatch(tarCall, /[A-Za-z]:/, "tar gets relative paths only: GNU tar reads a drive letter as a remote host");
  assert.doesNotMatch(tarCall, /(^| )\//, "and no absolute path");
  assert.match(tarCall, /^tar -xzf download\/[^ ]+ -C bin$/);
});

test("install: an existing installation of the pinned version is reused (no download); --force replaces it", async () => {
  const b = await base();
  const first = await withFakeAsset(async () => installCbm({ ...b, run: fakeRun().run, download: { fetchFn: fetchOk }, handshake: handshakeOk }));
  assert.equal(first.ok, true);
  let downloads = 0;
  const counting = () => (downloads++, fetchOk());
  const again = await withFakeAsset(async () => installCbm({ ...b, run: fakeRun().run, download: { fetchFn: counting }, handshake: handshakeOk }));
  assert.equal(again.alreadyInstalled, true);
  assert.equal(downloads, 0);
  const forced = await withFakeAsset(async () => installCbm({ ...b, force: true, run: fakeRun().run, download: { fetchFn: counting }, handshake: handshakeOk }));
  assert.equal(forced.alreadyInstalled, false);
  assert.equal(downloads, 1);
});

test("install: every failure is reported, not thrown, and installs nothing it cannot vouch for", async () => {
  const b = await base();
  const tampered = () => Promise.resolve(new Response("something else", { status: 200 }));
  const mismatch = await withFakeAsset(async () => installCbm({ ...b, run: fakeRun().run, download: { fetchFn: tampered }, handshake: handshakeOk }));
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.problems[0] ?? "", /does not match the pinned checksum/);
  assert.equal(mismatch.config, null);
  const noBuild = await installCbm({ ...b, platform: "freebsd" });
  assert.match(noBuild.problems[0] ?? "", /no pinned codebase-memory-mcp build for freebsd\/x64/);
  const badTar = await withFakeAsset(async () => installCbm({ ...(await base()), run: fakeRun({ tarExit: 1 }).run, download: { fetchFn: fetchOk }, handshake: handshakeOk }));
  assert.match(badTar.problems[0] ?? "", /Unpacking the archive with tar failed.*damaged archive/);
  const empty = await withFakeAsset(async () => installCbm({ ...(await base()), run: fakeRun({ noBinary: true }).run, download: { fetchFn: fetchOk }, handshake: handshakeOk }));
  assert.match(empty.problems[0] ?? "", /did not contain codebase-memory-mcp/);
  const wrongVersion = await withFakeAsset(async () => installCbm({ ...(await base()), run: fakeRun({ version: "9.9.9" }).run, download: { fetchFn: fetchOk }, handshake: handshakeOk }));
  assert.match(wrongVersion.problems[0] ?? "", new RegExp(`did not report version ${CBM_VERSION.replaceAll(".", "\\.")}`));
});

test("install: a program that cannot start where it was put fails with the hardening advice (CBM refuses folders another account can write to)", async () => {
  const r = await withFakeAsset(async () => installCbm({ ...(await base()), run: fakeRun().run, download: { fetchFn: fetchOk }, handshake: () => Promise.reject(new Error("secure CLI coordination could not be created")) }));
  assert.equal(r.ok, false);
  assert.match(r.problems[0] ?? "", /could not start.*secure CLI coordination/);
  assert.match(r.problems[0] ?? "", /another account|lets another/);
  assert.match(r.problems[0] ?? "", /chmod -R go-w/, "on Linux the advice is a chmod");
  assert.notEqual(r.binaryPath, null, "it says where the program is, so nothing is lost");
});

test("writeCbmConfig: turns the engine on in the project, writes the paths into the person's own config, keeps every other setting of both; refuses a file that is not JSON", async () => {
  const dir = await mkdtemp(`${tmpdir()}/osa-cbmcfg-`);
  const cfg = { index: { engine: "cbm" as const, cbm: { binaryPath: "C:/x/bin/cbm.exe", workDir: "C:/x/work" } } };
  const home = `${dir}/home/.osa/config.json`;
  const read = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, "utf8"));
  await writeCbmConfig(dir, cfg, home);
  assert.deepEqual(await read(`${dir}/osa.config.json`), { index: { engine: "cbm" } });
  assert.deepEqual(await read(home), { index: { cbm: cfg.index.cbm } });
  // A project file as an earlier version left it, with the paths in it.
  await writeFile(`${dir}/osa.config.json`, JSON.stringify({ memory: { enabled: false }, index: { topK: 3, cbm: { indexMode: "moderate", binaryPath: "C:/old", workDir: "C:/old" } } }));
  await writeFile(home, JSON.stringify({ notify: true, index: { topK: 9, cbm: { abstain: true } } }));
  await writeCbmConfig(dir, cfg, home);
  assert.deepEqual(await read(`${dir}/osa.config.json`), { memory: { enabled: false }, index: { topK: 3, engine: "cbm", cbm: { indexMode: "moderate" } } });
  assert.deepEqual(await read(home), { notify: true, index: { topK: 9, cbm: { abstain: true, ...cfg.index.cbm } } });
  const loaded = (await loadOsaConfig(dir, { env: { OSA_USER_CONFIG: home } })).config.index;
  assert.deepEqual([loaded.engine, loaded.cbm.binaryPath, loaded.cbm.workDir, loaded.topK], ["cbm", "C:/x/bin/cbm.exe", "C:/x/work", 3], "what was written is what is used");
  const before = await readFile(home, "utf8");
  await writeFile(`${dir}/osa.config.json`, "{ not json");
  await assert.rejects(writeCbmConfig(dir, cfg, home), /not valid JSON/);
  assert.equal(await readFile(`${dir}/osa.config.json`, "utf8"), "{ not json", "a broken file is left exactly as it was");
  assert.equal(await readFile(home, "utf8"), before, "and nothing is written next to it");
});

const CFG = { index: { engine: "cbm" as const, cbm: { binaryPath: "/x/cbm", workDir: "/x/work" } } };
const POSIX_ONLY = { skip: process.platform === "win32" ? "POSIX permissions, links and limits" : false };

test("writeCbmConfig: a write that is cut off (no room, or the process is ended) leaves both old files whole", POSIX_ONLY, async () => {
  const dir = await mkdtemp(`${tmpdir()}/osa-cbmcfg-`);
  const [home, project] = [`${dir}/home.json`, `${dir}/osa.config.json`];
  const big = JSON.stringify({ process: { riskyPaths: Array.from({ length: 4_000 }, (_, i) => `src/part${String(i)}/x.ts`) } });
  for (const [name, small, large] of [["the person's own", project, home], ["the project's", home, project]] as const) {
    await writeFile(small, "{}");
    await writeFile(large, big);
    // No file may grow beyond a few KB in this process: the write of the large one breaks off in the middle.
    const code = `const { writeCbmConfig } = await import(${JSON.stringify(new URL("./install.ts", import.meta.url).href)}); await writeCbmConfig(${JSON.stringify(dir)}, ${JSON.stringify(CFG)}, ${JSON.stringify(home)}); console.log("written");`;
    const r = spawnSync("sh", ["-c", 'ulimit -f 8; exec "$0" --input-type=module -e "$1"', process.execPath, code], { encoding: "utf8" });
    assert.doesNotMatch(r.stdout, /written/, name);
    assert.equal(await readFile(large, "utf8"), big, name);
    JSON.parse(await readFile(small, "utf8"));
    if (large === home) assert.equal(await readFile(project, "utf8"), "{}", "the person's own file is written first");
  }
});

test("writeCbmConfig: a link stays a link, permissions stay, nothing is left beside the files", POSIX_ONLY, async () => {
  const dir = await mkdtemp(`${tmpdir()}/osa-cbmcfg-`);
  await mkdir(`${dir}/dotfiles`);
  await writeFile(`${dir}/dotfiles/kstack.json`, JSON.stringify({ notify: true }));
  await chmod(`${dir}/dotfiles/kstack.json`, 0o600);
  await writeFile(`${dir}/osa.config.json`, "{}");
  await chmod(`${dir}/osa.config.json`, 0o664);
  await symlink("dotfiles/kstack.json", `${dir}/home.json`);
  await writeCbmConfig(dir, CFG, `${dir}/home.json`);
  assert.ok((await lstat(`${dir}/home.json`)).isSymbolicLink());
  assert.deepEqual(JSON.parse(await readFile(`${dir}/dotfiles/kstack.json`, "utf8")), { notify: true, index: { cbm: CFG.index.cbm } });
  assert.equal((await stat(`${dir}/dotfiles/kstack.json`)).mode & 0o777, 0o600);
  assert.equal((await stat(`${dir}/osa.config.json`)).mode & 0o777, 0o664);
  assert.deepEqual([(await readdir(dir)).sort(), await readdir(`${dir}/dotfiles`)], [["dotfiles", "home.json", "osa.config.json"], ["kstack.json"]]);
  // A link to a file that is not there yet makes that file.
  await symlink("dotfiles/new.json", `${dir}/fresh.json`);
  await writeCbmConfig(dir, CFG, `${dir}/fresh.json`);
  assert.ok((await lstat(`${dir}/fresh.json`)).isSymbolicLink());
  assert.deepEqual(JSON.parse(await readFile(`${dir}/dotfiles/new.json`, "utf8")), { index: { cbm: CFG.index.cbm } });
});

test("writeCbmConfig: when one of the two files is read-only neither is written, and the message says which and what to do", { skip: process.getuid?.() === 0 ? "root may write everything" : false }, async () => {
  const dir = await mkdtemp(`${tmpdir()}/osa-cbmcfg-`);
  const [home, project] = [`${dir}/home.json`, `${dir}/osa.config.json`];
  for (const locked of [home, project]) {
    await writeFile(home, "{}");
    await writeFile(project, "{}");
    await chmod(locked, 0o444);
    await assert.rejects(writeCbmConfig(dir, CFG, home), (err: Error) => err.message.includes(`${locked.split("/").at(-1) as string} may not be changed`) && /Nothing was written\. Allow writing/.test(err.message));
    assert.deepEqual([await readFile(home, "utf8"), await readFile(project, "utf8")], ["{}", "{}"]);
    await chmod(locked, 0o644);
  }
});

test("tarCommand: Windows unpacks with its own tar by full path (GNU tar cannot read zip); elsewhere plain tar", () => {
  assert.equal(tarCommand("win32", { SystemRoot: `C:${String.fromCharCode(92)}Windows` }), "C:/Windows/System32/tar.exe", "a backslash path is normalised");
  assert.equal(tarCommand("win32", {}), "C:/Windows/System32/tar.exe");
  assert.equal(tarCommand("linux", { SystemRoot: "ignored" }), "tar");
  assert.equal(tarCommand("darwin", {}), "tar");
});

test("Windows hardening: icacls arguments leave only this user, SYSTEM and Administrators; the advice prints the exact command and --harden; other systems get a chmod", () => {
  const env = { USERDOMAIN: "PC1", USERNAME: "ada" };
  const args = icaclsHardenArgs("C:/osa-cbm", env);
  assert.deepEqual(args, ["C:" + String.fromCharCode(92) + "osa-cbm", "/inheritance:r", "/grant:r", "PC1" + String.fromCharCode(92) + "ada:(OI)(CI)F", "NT AUTHORITY" + String.fromCharCode(92) + "SYSTEM:(OI)(CI)F", "BUILTIN" + String.fromCharCode(92) + "Administrators:(OI)(CI)F"]);
  assert.ok(!args.some((a) => /Everyone|Users:|Authenticated/.test(a)), "no broad group is granted anything");
  const win = hardeningAdvice("win32", "C:/osa-cbm", env);
  assert.match(win, /harnessify cbm install --harden/);
  const BSL = String.fromCharCode(92);
  assert.ok(win.includes(`icacls "C:${BSL}osa-cbm" /inheritance:r /grant:r "PC1${BSL}ada:(OI)(CI)F"`), win);
  assert.ok(hardeningAdvice("linux", "/opt/cbm", env).includes('chmod -R go-w "/opt/cbm"'));
});

test("install --harden on Windows runs icacls on the install folder only, before the start check; elsewhere it explains it is not needed", async () => {
  const calls: string[] = [];
  const run = (async (o: { command: string; args: readonly string[]; cwd: string }): Promise<RawInvocationResult> => {
    calls.push(`${o.command} ${o.args.join(" ")}`);
    if (o.command.endsWith("tar.exe") || o.command === "tar") {
      const into = `${o.cwd}/${o.args[o.args.indexOf("-C") + 1] as string}`;
      await mkdir(into, { recursive: true });
      await writeFile(`${into}/codebase-memory-mcp.exe`, "x");
      return raw();
    }
    return raw({ stdout: `codebase-memory-mcp ${CBM_VERSION}
` });
  }) as unknown as typeof runProcess;
  const key = "win32-x64";
  const real = CBM_ASSETS[key];
  (CBM_ASSETS as Record<string, unknown>)[key] = { ...real, sha256: createHash("sha256").update(archive).digest("hex"), bytes: archive.length };
  try {
    const dir = await mkdtemp(`${tmpdir()}/osa-harden-`);
    const order: string[] = [];
    const r = await installCbm({ dir, platform: "win32", arch: "x64", harden: true, run, download: { fetchFn: fetchOk }, handshake: () => (order.push("handshake"), Promise.resolve({ serverVersion: CBM_VERSION })) });
    assert.equal(r.ok, true, r.problems.join("; "));
    const ic = calls.find((c) => c.startsWith("icacls ")) ?? "";
    assert.ok(ic.includes("/inheritance:r"), ic);
    assert.ok(ic.includes(dir.split(String.fromCharCode(92)).join("/").split("/").join(String.fromCharCode(92))), "the install folder, and nothing else");
    assert.ok(r.steps.some((s) => /Restricted .* to your account/.test(s)));
  } finally {
    (CBM_ASSETS as Record<string, unknown>)[key] = real;
  }
  const f = fakeRun();
  const other = await withFakeAsset(async () => installCbm({ ...(await base()), harden: true, run: f.run, download: { fetchFn: fetchOk }, handshake: handshakeOk }));
  assert.equal(other.ok, true, other.problems.join("; "));
  assert.ok(other.steps.some((s) => /only needed on Windows/.test(s)), "elsewhere --harden explains itself");
  assert.ok(!f.calls.some((c) => c.startsWith("icacls")), "and runs nothing");
});
