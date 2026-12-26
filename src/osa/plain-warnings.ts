// What a run warns about, as it is said to the person: a repeated warning once, with the count. The chat log's warning names a phase, a turn and a log
// entry and comes once per entry; to the person it is one thing to know.

const CREDENTIAL = /^chat log: credential-shaped content detected /;

export function isCredentialWarning(warning: string): boolean {
  return CREDENTIAL.test(warning);
}

function times(n: number): string {
  return n > 1 ? ` (${String(n)} times)` : "";
}

export function saidOnce(warnings: readonly string[]): string[] {
  const credential = warnings.filter(isCredentialWarning);
  const counts = new Map<string, number>();
  for (const w of warnings) if (!isCredentialWarning(w)) counts.set(w, (counts.get(w) ?? 0) + 1);
  const out = [...counts].map(([w, n]) => `${w}${times(n)}`);
  if (credential.length === 0) return out;
  const committable = credential.some((w) => w.includes("committable"));
  out.push(
    `Something that looks like a password or key showed up in what the AI tools were sent or wrote${times(credential.length)}. KStack blanked it out in its log.` +
      (committable
        ? " That log is set to be saved with the project, so look through it before you share the project."
        : " If you did not put a real password or key into the project, there is nothing to do."),
  );
  return out;
}
