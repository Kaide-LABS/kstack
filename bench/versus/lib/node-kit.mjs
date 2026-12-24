// Helpers for the hidden checks of the Node tasks. Every check drives the program the way the request says a person does: through its command line.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export { assert, runChecks } from "../../lib/accept-kit.mjs";
export const repo = resolve(process.argv[2] ?? ".");
export const scratch = () => mkdtempSync(join(tmpdir(), "chk-"));

/** Runs `node <script> ...args` with `cwd`; returns { code, out, err } (out without the final line break). */
export function cli(script, args, cwd = repo) {
  // Without this, a program that does not exist would "refuse" wrong input with Node's own exit code 1.
  if (!existsSync(join(repo, script))) return { code: 127, out: "", err: `${script} does not exist` };
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [join(repo, script), ...args.map(String)], { cwd, env, encoding: "utf8", timeout: 15_000 });
  return { code: r.status, out: (r.stdout ?? "").replace(/\r/g, "").replace(/\n+$/, ""), err: r.stderr ?? "" };
}

export function file(text, name = "in.txt") {
  const p = join(scratch(), name);
  writeFileSync(p, text);
  return p;
}
