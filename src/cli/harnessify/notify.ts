import { withoutCredentials } from "../../util/safe-env.ts";
import { runProcess } from "../../util/exec.ts";
import type { RunSnapshot } from "./run-store.ts";

export interface NotifyMessage {
  title: string;
  body: string;
}
export type Exec = (file: string, args: readonly string[], opts: { env: Record<string, string>; timeoutMs: number; windowsHide: true }) => Promise<void>;

export const NOTIFY_TIMEOUT_MS = 10_000;

/** Fixed script: the title and body arrive only through the environment. */
export const WINDOWS_SCRIPT =
  "Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; " +
  "$n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; " +
  "$n.ShowBalloonTip(10000, $env:OSA_NOTIFY_TITLE, $env:OSA_NOTIFY_BODY, [System.Windows.Forms.ToolTipIcon]::Info); " +
  "Start-Sleep -Seconds 6; $n.Dispose()";

/** Fixed script: the title and body arrive as argv entries. */
export const MACOS_SCRIPT = "on run argv\n display notification (item 2 of argv) with title (item 1 of argv)\nend run";

export function defaultNotifier(platform: NodeJS.Platform, launch: Exec, env: Readonly<Record<string, string>>): (m: NotifyMessage) => Promise<void> {
  return async (m) => {
    const base = withoutCredentials(env);
    const opts = { timeoutMs: NOTIFY_TIMEOUT_MS, windowsHide: true } as const;
    if (platform === "win32") {
      await launch("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCRIPT], { ...opts, env: { ...base, OSA_NOTIFY_TITLE: m.title, OSA_NOTIFY_BODY: m.body } });
    } else if (platform === "darwin") {
      await launch("osascript", ["-e", MACOS_SCRIPT, "--", m.title, m.body], { ...opts, env: base });
    } else if (platform === "linux") {
      await launch("notify-send", ["--", m.title, m.body], { ...opts, env: base });
    }
  };
}

/** The real exec: runProcess (argument array, no shell). */
export const realExec: Exec = async (file, args, o) => {
  await runProcess({ command: file, args, cwd: process.cwd(), env: o.env, timeoutMs: o.timeoutMs, noShellFallback: true });
};

export function realNotifier(): (m: NotifyMessage) => Promise<void> {
  return defaultNotifier(process.platform, realExec, process.env as Record<string, string>);
}

export function notifyMessageFor(s: RunSnapshot): NotifyMessage {
  const word = s.status === "completed" ? "completed" : s.status === "cancelled" ? "cancelled" : s.status === "running" || s.status === "stopped" ? "stopped before its end" : s.open !== undefined ? "is not finished" : "failed";
  const v = s.verification;
  return { title: `KStack run ${word}`, body: `${s.runId} | ${s.open === undefined ? "" : `${s.open.what} | `}tests: ${v.tests} | typecheck: ${v.typecheck} | review: ${v.reviewVerdict}` };
}

/** Best effort: sends once, never throws, never waits longer than the timeout. */
export async function sendNotification(notify: (m: NotifyMessage) => Promise<void>, m: NotifyMessage, timeoutMs = NOTIFY_TIMEOUT_MS): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      notify(m).catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } catch {
    /* best effort */
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
