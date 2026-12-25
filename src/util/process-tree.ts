// A dependency-free snapshot of the machine's process table and a pure descendant walk over it, so the build-turn watchdog can tell a
// silent provider that is waiting on a long child command (a test suite) from one that has genuinely stalled. The table is read through
// `runProcess` like every other external program (boundary rule B10): `ps` on POSIX, PowerShell's `Get-CimInstance Win32_Process` on
// Windows (WMIC is removed from current Windows).

import { readFile } from "node:fs/promises";
import { runProcess } from "./exec.ts";
import { currentBootId } from "./lock.ts";

/** One row of the process table. */
export interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  /** CPU time the process has used so far (user + system), in ms. Absent when the platform listing did not give one. */
  readonly cpuMs?: number;
}

const LIST_TIMEOUT_MS = 15_000;

// `conhost.exe` is left out: Windows attaches a console host to every console process it starts, as that process's child, so counting
// it would make every provider look permanently busy and nothing would ever stall.
const WINDOWS_PROCESS_SCRIPT =
  "Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,Name,UserModeTime,KernelModeTime | Where-Object { $_.Name -ne 'conhost.exe' } | " +
  // UserModeTime and KernelModeTime are in units of 100 ns; the third column is the process's CPU time in ms.
  "ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, [math]::Floor(([double]$_.UserModeTime + [double]$_.KernelModeTime) / 10000) }";

/**
 * Parses a `ps` CPU time: `[[dd-]hh:]mm:ss` (Linux) or `[hh:]mm:ss.cc` / `mm:ss.cc` (macOS), into ms. Null when it is none of these, so a
 * platform whose `ps` prints something else gives no CPU figure rather than a wrong one. Pure.
 */
export function parseCpuTime(text: string): number | null {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(text);
  if (m === null) return null;
  const [, days, hours, minutes, seconds] = m;
  return Math.round((Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000);
}

/**
 * Parses `<pid> <ppid>` lines, each with an optional third column of CPU time (`ps` time text, or whole ms on Windows). A line that is not two
 * non-negative integers and at most one such column is skipped; an unreadable CPU column leaves `cpuMs` out and keeps the row.
 */
function parseRows(text: string, cpuColumn: "time" | "ms"): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)(?:\s+(\S+))?\s*$/.exec(line);
    if (m === null) continue;
    const raw = m[3];
    const cpuMs = raw === undefined ? null : cpuColumn === "ms" ? (/^\d+$/.test(raw) ? Number(raw) : null) : parseCpuTime(raw);
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), ...(cpuMs !== null ? { cpuMs } : {}) });
  }
  return rows;
}

/** One whole-table snapshot via runProcess (timeout 15000 ms, noShellFallback: true). Never throws. */
export async function listProcessTable(): Promise<{ readonly rows: readonly ProcessRow[] } | { readonly error: string }> {
  const win = process.platform === "win32";
  const command = win ? "powershell.exe" : "ps";
  const args = win ? ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_PROCESS_SCRIPT] : ["-A", "-o", "pid=", "-o", "ppid=", "-o", "time="];
  try {
    const raw = await runProcess({ command, args, cwd: process.cwd(), timeoutMs: LIST_TIMEOUT_MS, noShellFallback: true });
    if (raw.timedOut) return { error: `${command}: timed out after ${String(LIST_TIMEOUT_MS)} ms` };
    if (raw.exitCode !== 0) {
      const reason = raw.exitCode === null ? raw.stderr.trim() || "could not be started" : `exited ${String(raw.exitCode)}`;
      return { error: `${command}: ${reason}` };
    }
    const rows = parseRows(raw.stdout, win ? "ms" : "time");
    if (rows.length === 0) return { error: `${command}: no process rows parsed` };
    return { rows };
  } catch (err) {
    return { error: `${command}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Pure BFS from rootPid over a ppid->children map with a visited set; returns descendants with depth >= minDepth (root is depth 0), each with its depth. */
export function descendantsOf(rootPid: number, rows: readonly ProcessRow[], minDepth: number): readonly { readonly pid: number; readonly depth: number }[] {
  const children = new Map<number, number[]>();
  for (const r of rows) {
    if (r.pid === r.ppid) continue;
    const list = children.get(r.ppid);
    if (list === undefined) children.set(r.ppid, [r.pid]);
    else list.push(r.pid);
  }
  const out: { pid: number; depth: number }[] = [];
  const visited = new Set<number>([rootPid]);
  let frontier: number[] = [rootPid];
  let depth = 0;
  while (frontier.length > 0) {
    depth += 1;
    const next: number[] = [];
    for (const p of frontier) {
      for (const c of children.get(p) ?? []) {
        if (visited.has(c)) continue;
        visited.add(c);
        next.push(c);
        if (depth >= minDepth) out.push({ pid: c, depth });
      }
    }
    frontier = next;
  }
  return out;
}

/** process.kill(pid, 0): true if it does not throw, or throws EPERM; false on ESRCH. */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Linux: the start of the computer and the tick of that start in which the process began. Null when it cannot be read. */
async function linuxStart(pid: number): Promise<string | null> {
  const stat = await readFile(`/proc/${String(pid)}/stat`, "utf8").catch(() => "");
  // The name of the program stands in brackets and may hold anything; the 22nd field counts from before it.
  const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  return ticks === undefined ? null : `${String(currentBootId())} ${ticks}`;
}

/** When this process began, for {@link beganAt} to compare later: on Linux as the system counts it, elsewhere in ms. */
export async function ownStart(): Promise<string | null> {
  return process.platform === "linux" ? linuxStart(process.pid) : String(Math.round(performance.timeOrigin));
}

/** Whether process `pid` is the one that began at `start` ({@link ownStart}) and not a later one with the same number. Null when the system does not tell. */
export async function beganAt(pid: number, start: string): Promise<boolean | null> {
  if (process.platform === "linux") {
    const now = await linuxStart(pid);
    return now === null ? null : now === start;
  }
  const win = process.platform === "win32";
  const script = `([DateTimeOffset](Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId=${String(pid)}').CreationDate).ToUnixTimeMilliseconds()`;
  const asked = await runProcess({
    command: win ? "powershell.exe" : "ps",
    args: win ? ["-NoProfile", "-NonInteractive", "-Command", script] : ["-o", "lstart=", "-p", String(pid)],
    ...(win ? {} : { env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }),
    cwd: process.cwd(),
    timeoutMs: LIST_TIMEOUT_MS,
    noShellFallback: true,
  }).catch(() => null);
  const text = asked?.exitCode === 0 ? asked.stdout.trim() : "";
  const began = text === "" ? NaN : win ? Number(text) : Date.parse(`${text} UTC`);
  // Both are the clock at the start of the process. The system reads it first, on a busy machine some seconds earlier; a later process began after it.
  const later = began - Number(start);
  return Number.isNaN(began) ? null : later > -10_000 && later < 500;
}
