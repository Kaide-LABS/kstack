// What must be true before money or subscription is spent. Nothing here calls a model.
import { access, constants, statfs } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { exec } from "./tasks.ts";

export interface Machine {
  readonly claude: string;
  readonly claudeVersion: string;
}
const atLeast = (have: string, want: readonly number[]): boolean => {
  const h = have.split(".").map(Number);
  for (const [i, w] of want.entries()) if ((h[i] ?? 0) !== w) return (h[i] ?? 0) > w;
  return true;
};

export async function findOnPath(name: string, path = process.env["PATH"] ?? ""): Promise<string | null> {
  for (const dir of path.split(delimiter)) {
    if (dir !== "" && (await access(join(dir, name), constants.X_OK).then(() => true, () => false))) return join(dir, name);
  }
  return null;
}

/** Returns the problems found, in plain words; `machine` is null when there are any. */
export async function checkMachine(root: string): Promise<{ readonly problems: string[]; readonly machine: Machine | null }> {
  const problems: string[] = [];
  if (process.platform !== "linux") problems.push("this runs on Linux only: it finds and stops leftover processes through /proc");
  if (!atLeast(process.versions.node, [22, 18])) problems.push(`Node ${process.versions.node} is too old; 22.18 or later is needed`);
  const git = await exec("git", ["--version"]).then((r) => /(\d+\.\d+(?:\.\d+)?)/.exec(r.stdout)?.[1] ?? "0", () => "0");
  if (!atLeast(git, [2, 40])) problems.push(`git ${git} is too old or missing; 2.40 or later is needed`);
  if ((await findOnPath("setpriv")) === null) problems.push("setpriv is missing (package util-linux); without it a stopped session could go on spending");
  if (process.getuid?.() === 0 && process.env["IS_SANDBOX"] !== "1") problems.push("do not run this as root: Claude Code refuses to work without permission questions for root");
  if (process.env["ANTHROPIC_API_KEY"] !== undefined && process.env["VERSUS_ALLOW_API_KEY"] !== "1") problems.push("ANTHROPIC_API_KEY is set, so every run would be billed to that key and not to your subscription; unset it, or set VERSUS_ALLOW_API_KEY=1 if you want that");
  const disk = await statfs(root).catch(() => null);
  if (disk !== null && disk.bavail * disk.bsize < 5e9) problems.push(`less than 5 GB is free under ${root}`);
  const claude = await findOnPath("claude");
  if (claude === null) return { problems: [...problems, "claude is not on PATH; install Claude Code and sign in"], machine: null };
  const claudeVersion = await exec(claude, ["--version"]).then((r) => r.stdout.trim().split(" ")[0] ?? "unknown", () => "unknown");
  const signedIn = await exec(claude, ["auth", "status"]).then((r) => (JSON.parse(r.stdout) as { loggedIn?: unknown }).loggedIn === true, () => false);
  if (!signedIn) problems.push("Claude Code is not signed in (`claude auth status`)");
  return { problems, machine: problems.length === 0 ? { claude, claudeVersion } : null };
}
