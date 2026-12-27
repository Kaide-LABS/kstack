// What a run warns about, as it is said to the person: a repeated warning once, with the count. The chat log's warning names a phase, a turn and a log
// entry and comes once per entry; to the person it is one thing to know: what was found, where, and that it was hidden.

/** The loop around the phases puts `phase 1: ` before what a phase says, and the note of a stage puts `Note: `. */
const LEAD = /^(?:Note: )?(?:phase (\d+): )*/;
const CREDENTIAL = /^chat log: credential-shaped content detected /;
/** Written by credentialWarningFor (src/dispatch/chat-log.ts). */
const WHERE = /^chat log: credential-shaped content detected in phase (\d+) turn \d+ \(([^/)]*)\/([^,)]*), (prompt|response) entry\)(?:: (.+?))?\. The matching text /;
const MOST = 3;

export function isCredentialWarning(warning: string): boolean {
  return CREDENTIAL.test(warning.replace(LEAD, ""));
}

/** Written by the turn loop (src/dispatch/run-loop.ts) when the reviewer and the builder were the same AI tool on the same model. */
const OWN_REVIEW = /^Turn \d+ \(reviewer\/([^)]*)\) is reviewing its own prior work: /;
export const isOwnReview = (warning: string): boolean => OWN_REVIEW.test(warning.replace(LEAD, ""));

/** That warning in plain words; any other as it is. */
function plainWarning(warning: string): string {
  const tool = OWN_REVIEW.exec(warning.replace(LEAD, ""))?.[1];
  if (tool === undefined) return warning;
  const phase = LEAD.exec(warning)?.[1];
  return `${phase === undefined ? "One stage" : `Stage ${phase}`} was checked by the same AI model that wrote it (${tool}), so no second model has looked at it. To change that, name another model for the reviewer in the settings.`;
}

function times(n: number): string {
  return n > 1 ? ` (${String(n)} times)` : "";
}

/** Each once, and no more than a few. */
function short(items: readonly string[]): string {
  const all = [...new Set(items)];
  return all.slice(0, MOST).join(", ") + (all.length > MOST ? ` and ${String(all.length - MOST)} more` : "");
}

/** The redactor's names for what it finds (src/util/redact.ts), where they are not words of every day. */
function plainKind(kind: string): string {
  if (kind.startsWith("a credential") || kind.includes("Authorization") || kind.includes("Basic")) return "a password or key with its name";
  if (kind.startsWith("a long ")) return "a long random word";
  if (kind.startsWith("a connection string")) return "a password in an address";
  return kind;
}

export function saidOnce(warnings: readonly string[]): string[] {
  const credential = warnings.filter(isCredentialWarning);
  const counts = new Map<string, number>();
  for (const w of warnings.map(plainWarning)) if (!isCredentialWarning(w)) counts.set(w, (counts.get(w) ?? 0) + 1);
  const out = [...counts].map(([w, n]) => `${w}${times(n)}`);
  if (credential.length === 0) return out;
  const committable = credential.some((w) => w.includes("committable"));
  const found = credential.map((w) => WHERE.exec(w.replace(LEAD, ""))).filter((m) => m !== null);
  const kinds = short(found.flatMap((m) => (m[5] ?? "").split(", ").filter((k) => k !== "").map(plainKind)));
  const places = short(found.map((m) => `${m[4] === "prompt" ? "what was sent to" : "what was written by"} ${m[3] ?? "an AI tool"} in phase ${m[1] ?? "?"}`));
  out.push(
    `Something that looks like a password or key${kinds === "" ? "" : ` (${kinds})`} showed up in ${places === "" ? "what the AI tools were sent or wrote" : places}${times(credential.length)}. KStack hid it in its log.` +
      (committable
        ? " That log is set to be saved with the project, so look through it before you share the project."
        : " If you did not put a real password or key into the project, there is nothing to do."),
  );
  return out;
}
