// Claude Code's live form (`--output-format stream-json --verbose --include-partial-messages`): one JSON object per line while it works, and as the last one
// the same `result` object that `--output-format json` prints alone. KStack asks for the live form to show what the AI does, and brings the output back to
// that one object HERE, while it arrives. So everything behind it (the answer, the cost and token figures, usage limits, the chat log, what counts as a sign
// of life) reads what it always read, nothing is held that is not needed, and a long stream cannot push its last line out of the output limit.
//
// The live form is only a courtesy. A version of the program that does not know one of the options refuses it before it works, and is started again as before.

import type { NewsForm, OutputKeeper } from "../domain/run.ts";

/** The options of the live form, and what stands in their place without it. */
export const CLAUDE_NEWS_ARGS = ["--output-format", "stream-json", "--verbose", "--include-partial-messages"] as const;

const NEWLINE = 0x0a;
/** Where the kind of a line stands in what Claude Code prints: at its very start. */
const HEAD_BYTES = 256;
const HEAD = /^\s*\{\s*"type"\s*:\s*"([A-Za-z_]{1,40})"/;
/** What is held of the lines that are not the result, and of one line: the output limit of a process (src/util/exec.ts). */
const MAX_HELD_BYTES = 10_000_000;

/** The kind of a whole line that is a JSON object with a `type`, or null. */
function typeOfLine(line: string): string | null {
  const text = line.trim();
  if (!text.startsWith("{")) return null;
  try {
    const type = (JSON.parse(text) as { type?: unknown }).type;
    return typeof type === "string" ? type : null;
  } catch {
    return null;
  }
}

/** Keeps the last `result` line and every line that is no line of the stream (a warning, an error text); all other lines are let go as they arrive. */
export class ClaudeKeeper implements OutputKeeper {
  /** `undecided`: the kind of the line is not known yet, so it is held. */
  private mode: "undecided" | "drop" | "keep" = "undecided";
  private line: Buffer[] = [];
  private lineBytes = 0;
  private readonly others: Buffer[] = [];
  private otherBytes = 0;
  private result: Buffer | null = null;
  /** Lines of the stream were seen: the program knows the live form. */
  private live = false;

  push(chunk: Buffer): boolean {
    const before = this.otherBytes + (this.result === null ? 0 : 1);
    let kept = false;
    for (let at = 0; at < chunk.length; ) {
      const nl = chunk.indexOf(NEWLINE, at);
      const end = nl === -1 ? chunk.length : nl + 1;
      kept = this.piece(chunk.subarray(at, end), nl !== -1) || kept;
      at = end;
    }
    // A line that has shown by its start that it is none of the stream's is output too, before it has ended.
    return kept || (this.mode === "undecided" && this.lineBytes >= HEAD_BYTES) || this.otherBytes + (this.result === null ? 0 : 1) !== before;
  }

  sawStream(): boolean {
    return this.live;
  }

  end(): Buffer {
    // The last line may have no line end. Cut off, it counts only when it is a result and no whole one came before it; the start of another line of the stream is
    // as little an output as the lines before it.
    if (this.lineBytes > 0) {
      const last = Buffer.concat(this.line).toString("utf8");
      const cut = typeOfLine(last) === null && last.trimStart().startsWith("{");
      if (!cut || (this.mode === "keep" ? this.result === null : !this.live)) this.closeLine();
      this.line = [];
      this.lineBytes = 0;
    }
    return Buffer.concat(this.result === null ? this.others : [...this.others, this.result]);
  }

  /** Whether the piece is held as something that is not news. */
  private piece(bytes: Buffer, whole: boolean): boolean {
    if (this.mode !== "drop") {
      this.line.push(bytes);
      this.lineBytes += bytes.length;
      if (this.mode === "undecided" && this.lineBytes - bytes.length < HEAD_BYTES) this.decide();
      // Larger than any output that is read: what is there is kept as text, and the limit of the process cuts it, as before.
      if (this.mode === "undecided" && this.lineBytes > MAX_HELD_BYTES) this.mode = "keep";
      if (this.lineBytes > 2 * MAX_HELD_BYTES) {
        this.line = [Buffer.concat(this.line).subarray(0, MAX_HELD_BYTES + 1)];
        this.lineBytes = MAX_HELD_BYTES + 1;
      }
    }
    const kept = this.mode === "keep";
    if (whole) this.closeLine();
    return kept;
  }

  private decide(): void {
    const type = HEAD.exec(Buffer.concat(this.line).subarray(0, HEAD_BYTES).toString("utf8"))?.[1];
    if (type === undefined) return;
    this.mode = type === "result" ? "keep" : "drop";
    if (this.mode === "drop") {
      this.live = true;
      this.line = [];
      this.lineBytes = 0;
    }
  }

  private closeLine(): void {
    if (this.lineBytes > 0) {
      const line = Buffer.concat(this.line);
      const type = this.lineBytes > MAX_HELD_BYTES ? null : typeOfLine(line.toString("utf8"));
      if (type === "result") this.result = line;
      else if (type !== null) this.live = true;
      else if (this.otherBytes <= MAX_HELD_BYTES) {
        this.others.push(line);
        this.otherBytes += line.length;
      }
    }
    this.line = [];
    this.lineBytes = 0;
    this.mode = "undecided";
  }
}

/** What an option parser says about an option, or a value of one, that it does not know. */
const REFUSED = /unknown option|unknown argument|unrecogni[sz]ed (?:option|argument)|unexpected argument|invalid (?:value|choice|option|argument)|is invalid|allowed choices|requires --verbose|only works with/i;
const NEWS_OPTION = /stream-json|--output-format|--verbose|--include-partial-messages/;

/** How KStack asks Claude Code for news. */
export const CLAUDE_NEWS: NewsForm = {
  keeper: () => new ClaudeKeeper(),
  plainArgs: (args) => args.flatMap((a) => (a === "stream-json" ? ["json"] : a === "--verbose" || a === "--include-partial-messages" ? [] : [a])),
  // Only a program that ended by itself, at once, with nothing but a word about one of these options: nothing was asked of an AI then.
  refused: (raw, sawStream) =>
    !sawStream && raw.exitCode !== null && raw.exitCode !== 0 && !raw.timedOut && raw.stdout.length < 4000 && !/"type"\s*:\s*"result"/.test(raw.stdout) &&
    `${raw.stderr}\n${raw.stdout}`.split(/\r?\n/).some((l) => REFUSED.test(l) && NEWS_OPTION.test(l)),
};

/**
 * The result object in the output of a Claude Code call: the whole output, as `--output-format json` prints it, or the last `result` line of a stream. Null when
 * there is none. Pure.
 */
export function claudeResult(stdout: string): unknown {
  try {
    return JSON.parse(stdout) as unknown;
  } catch {
    // A stream, or other text around the result.
  }
  const lines = stdout.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] as string;
    if (line.includes('"result"') && typeOfLine(line) === "result") return JSON.parse(line) as unknown;
  }
  return null;
}
