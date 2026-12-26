// Whether a reply of an AI tool holds something that looks like a password or a key. The reply is JSON (one value, or one per line), and read as raw text
// it gives false alarms in ordinary turns: a commit id at the start of a line stands there as `\n3f9c...`, which looks like one long random word, and a
// tool's own signature or id is a long random string by design. So the text is read as it will be read: escapes undone, those fields left out.
// This decides only whether the person is warned. What is written to the log is redacted as before.

import { redactSecrets } from "../util/redact.ts";

/** The reasons of the two rules that judge by looks alone (see util/redact.ts). Every other rule names a kind of key. */
const BY_LOOKS_ALONE = new Set(["a long random-looking token", "a long base64-style key"]);

const OPAQUE = /^[A-Za-z0-9+/_-]{32,}={0,2}$/;

/** Blanks the fields a tool fills with its own opaque bytes. Only there, and only for a value of that shape. */
function withoutToolsOwnBytes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutToolsOwnBytes);
  if (value === null || typeof value !== "object") return value;
  const o = value as Record<string, unknown>;
  const own = o["type"] === "thinking" || o["type"] === "signature_delta" ? "signature" : o["type"] === "redacted_thinking" ? "data" : o["type"] === "reasoning" ? "encrypted_content" : null;
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, k === own && typeof v === "string" && OPAQUE.test(v) ? "" : withoutToolsOwnBytes(v)]));
}

function cleaned(text: string): string {
  try {
    return JSON.stringify(withoutToolsOwnBytes(JSON.parse(text)));
  } catch {
    return text;
  }
}

/** `text` with the string escapes of JSON undone, also of JSON quoted inside JSON. */
function unescaped(text: string): string {
  let out = text;
  for (let i = 0; i < 3; i++) out = out.replace(/\\(["\\/nrt])/g, (_m, c: string) => (c === "n" || c === "r" ? "\n" : c === "t" ? "\t" : c));
  return out;
}

/** What the text holds, by the names the redactor gives it ("a GitHub token"), each once; empty when it holds no secret. */
export function secretKindsIn(text: string): string[] {
  const whole = cleaned(text);
  const read = unescaped(whole === text ? text.split("\n").map(cleaned).join("\n") : whole);
  const found = redactSecrets(read, { keepIdentifiers: true }).redactions;
  // Whatever a named rule finds in the raw text counts too.
  return [...new Set([...found, ...redactSecrets(text, { keepIdentifiers: true }).redactions.filter((r) => !BY_LOOKS_ALONE.has(r))])];
}
