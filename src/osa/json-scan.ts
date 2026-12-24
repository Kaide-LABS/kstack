// Finds complete JSON objects and arrays inside free text (a model reply). Used by `extractJsonObject` in intake.ts.
//
// The scan is linear in the length of the text. A container that turns out to be broken makes every container still open around it broken at the same
// place, and a container that closed is complete wherever it is reached from, so the verdict on each start is remembered and no start is read twice.

const WS = /[ \t\r\n]*/y;
const STRING_STOP = /["\\\u0000-\u001f]/g;
const ESCAPE = /\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/y;
const SCALAR = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;

type State = "first" | "key" | "value" | "after";

/** Reads containers of one text, remembering the verdict on every start it has seen. */
export class JsonScanner {
  private readonly text: string;
  /** Start of a container -> index of its closing bracket, or -1 when it is broken. */
  private readonly ends = new Map<number, number>();
  private readonly stops = new Map<number, number>();

  constructor(text: string) {
    this.text = text;
  }

  /** Index of the closing bracket of the JSON object or array that starts at `start`, or -1 when there is no complete one. */
  endOf(start: number): number {
    const known = this.ends.get(start);
    if (known !== undefined) return known;
    this.read(start);
    return this.ends.get(start) ?? -1;
  }

  /** Where the scan of the broken container at `start` stopped. */
  private stopOf(start: number): number {
    return this.stops.get(start) ?? start;
  }

  private match(re: RegExp, at: number): number {
    re.lastIndex = at;
    return re.test(this.text) ? re.lastIndex : -1;
  }

  /** Index after the JSON string that opens at `at`, or -1; `stopped` is then where it broke (a raw control character, a bad escape, or the end). */
  private string(at: number): { readonly end: number; readonly stopped: number } {
    let i = at + 1;
    for (;;) {
      STRING_STOP.lastIndex = i;
      const stop = STRING_STOP.exec(this.text);
      if (stop === null) return { end: -1, stopped: this.text.length };
      if (stop[0] === '"') return { end: stop.index + 1, stopped: stop.index };
      i = stop[0] === "\\" ? this.match(ESCAPE, stop.index) : -1;
      if (i === -1) return { end: -1, stopped: stop.index };
    }
  }

  private read(start: number): void {
    const { text } = this;
    const open: { readonly start: number; readonly object: boolean; state: State }[] = [{ start, object: text[start] === "{", state: "first" }];
    let i = start + 1;
    for (;;) {
      const top = open[open.length - 1];
      if (top === undefined) return;
      i = this.match(WS, i);
      const c = text[i];
      if (c === (top.object ? "}" : "]") && (top.state === "first" || top.state === "after")) {
        this.ends.set(top.start, i);
        open.pop();
        i++;
        const parent = open[open.length - 1];
        if (parent !== undefined) parent.state = "after";
        continue;
      }
      if (top.state === "after" && c === ",") {
        top.state = top.object ? "key" : "value";
        i++;
        continue;
      }
      let next = -1;
      if (top.object && (top.state === "first" || top.state === "key")) {
        if (c === '"') {
          const key = this.string(i);
          i = key.end === -1 ? key.stopped : this.match(WS, key.end);
          if (key.end !== -1 && text[i] === ":") {
            top.state = "value";
            next = i + 1;
          }
        }
      } else if (top.state !== "after") {
        if (c === "{" || c === "[") {
          const known = this.ends.get(i);
          if (known === undefined) {
            open.push({ start: i, object: c === "{", state: "first" });
            i++;
            continue;
          }
          if (known !== -1) next = known + 1;
          else i = this.stopOf(i);
        } else if (c === '"') {
          const str = this.string(i);
          next = str.end;
          if (next === -1) i = str.stopped;
        } else next = this.match(SCALAR, i);
        if (next !== -1) top.state = "after";
      }
      if (next === -1) {
        for (const o of open) {
          this.ends.set(o.start, -1);
          this.stops.set(o.start, i);
        }
        return;
      }
      i = next;
    }
  }
}

/**
 * For each `{` that is matched by plain counting (strings are not looked at, so this also works on text that is not JSON): the index after the `}` that
 * closes it (`closed`), or the start of the next ``` fence when that comes first. A `{` that neither closes nor meets a fence is absent. Linear.
 */
export function braceExtents(text: string): Map<number, { readonly end: number; readonly closed: boolean }> {
  const extents = new Map<number, { end: number; closed: boolean }>();
  let open: number[] = [];
  for (const m of text.matchAll(/[{}]|```/g)) {
    if (m[0] === "{") open.push(m.index);
    else if (m[0] === "}") {
      const start = open.pop();
      if (start !== undefined) extents.set(start, { end: m.index + 1, closed: true });
    } else {
      for (const start of open) extents.set(start, { end: m.index, closed: false });
      open = [];
    }
  }
  return extents;
}

/** True when a parsed value is an object with at least one key, or an array that holds one at any depth. Citations, `[]`, `{}` and `["x"]` are not. */
export function holdsAnswer(value: unknown): boolean {
  const todo: unknown[] = [value];
  while (todo.length > 0) {
    const v = todo.pop();
    if (Array.isArray(v)) for (const x of v) todo.push(x);
    else if (typeof v === "object" && v !== null && Object.keys(v).length > 0) return true;
  }
  return false;
}
