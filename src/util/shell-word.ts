// A path or a branch as one word of a command line that KStack shows.

/** What double quotes do not make plain text: in sh, and on Windows in PowerShell or (`%`) in cmd. */
export const NOT_IN_QUOTES = process.platform === "win32" ? /[$`%“”„]/ : /[$`"\\!]/;

/** A path or a branch as one word of a command line. Pure. */
export function shellWord(text: string, windows = process.platform === "win32", special = NOT_IN_QUOTES): string {
  if (!special.test(text)) return `"${text}"`;
  // In PowerShell a quote inside single quotes is doubled, also a curly one. In sh the quotes are closed for it.
  return `'${windows ? text.replace(/['‘’‚‛]/g, "$&$&") : text.replaceAll("'", "'\\''")}'`;
}
