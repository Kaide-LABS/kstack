// Secrets in shapes the assignment rules of redact.ts do not know: `api key: X` with a blank, `:=`, `=>`, `password: string = "X"`, Markdown and tables, lists,
// XML, and a passphrase without quotes. For the log profile only (docs/osa/LATER_LIST.md).
//
// In these places ordinary text is far more common than a secret, so a value counts only when it looks made up: it has letters AND digits and is not made of
// everyday words and numbers (`sha256`, `32-byte`, `phase-2`). Between real quotes a value needs no digit, unless it is a sentence or made of such words. The
// words below only ever KEEP a text; what is hidden here is hidden from the person who approves a spec too, so a false alarm here costs them a new spec.

/** `[start, end)` of what has to go, and why. */
export interface ShapeSpan {
  readonly start: number;
  readonly end: number;
  readonly reason: string;
}

/** Words that names, rules and descriptions of secrets are made of. */
const PLAIN = new Set(`
password passwords passwd pwd pass passcode passphrase secret secrets api key keys apikey token tokens credential credentials bearer basic digest auth oauth openid oidc saml jwt jwts private public
signing encryption master account client session refresh access csrf xsrf bot database db env var environment variable variables config settings file path name id ids user users username email login
logout admin role value values type types string str text number int integer float bool boolean varchar nvarchar timestamp decimal bytes byte bit bits char chars character characters letter letters digit digits symbol symbols
null none undefined true false object array list map set any unknown optional required require requires nullable default empty blank missing invalid valid incorrect wrong
bcrypt scrypt argon argon2 argon2i argon2id pbkdf hmac sha sha1 md aes gcm cbc rsa ecdsa ed curve hs rs es ps uuid ulid nanoid nonce salt pepper pkce totp otp mfa hex base base64 base64url utf ascii url uri http https tls ssl ssh
hash hashed hashes hashing salted encrypted signed sealed protected masked redacted verified validated confirmed checked stored kept saved loaded read injected provided entered generated created issued derived rotated expired expires expire expiry
min max minimum maximum length strength strong weak random unique secure opaque long short per between least most than more less up over under about
second seconds sec minute minutes hour hours day days week weeks month months year years ms s m h d v x k mb kb gb
phase step part stage version spec section table column row field form page screen button label input output route endpoint header headers cookie cookies request response error errors status code test tests testing example sample demo dummy placeholder
colors colours spacing typography fonts design theme radius shadows sizes
`.trim().split(/\s+/));
/** Small words that make a row of words a sentence. A passphrase has none. */
const SMALL = new Set(`
a an the this that these those it its is are was were be been being am do does did has have had will would can could should shall must may might not no never nor and or but if then else when while where why how who what which
of in on at as by for from to into onto with without within via after before every each once until since because so than too very only also just again always here there out off up down over under between through against about your you my our we they he she his her their
`.trim().split(/\s+/));
/** `required`, `rotating`, `safely`, `rotation`: words that tell something. */
const TELLS = /(?:ed|ing|ly|tion|sion|ment|able|ible)$/;

const piecesOf = (v: string): string[] => (v.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\p{L}+|\d+/gu) ?? []).map((p) => p.toLowerCase());
const allPlain = (v: string): boolean => piecesOf(v).every((p) => /^\d+$/.test(p) || PLAIN.has(p) || SMALL.has(p));
const isSentence = (v: string): boolean => /\s/.test(v) && piecesOf(v).some((p) => SMALL.has(p));

const PLACEHOLDER = /^[<$*{%[(@#\\/~|.=>!&?+-]/;
const FILE_OR_ADDRESS = /:\/\/|\.(?:[cm]?[jt]sx?|jsonl?|py|md|txt|ya?ml|toml|env|lock|sh|html?|css|csv|xml|pem|key|crt|go|rs|java|rb|php|sql|log|ini|cfg|conf|example)(?::\d+)*$/i;
const DATE_OR_VERSION = /^v?\d+(?:[.:-]\d+)+(?:t\d|z?$)/i;
/** `JWT_SECRET_2`: the name of a setting. */
const isSettingName = (v: string): boolean => /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(v) && (v.match(/\d/g) ?? []).length <= 2;
/** `admin123`: the passwords people take are such a word and a number. */
const WEAK_PASSWORD = /^(?:password|passwort|pass|secret|admin|root|user|test|login|welcome|changeme)[\W_]?\d{3,8}[!.]?$/i;

/** `config.apiKey`: where a value is found. */
const PROPERTY = /^[A-Za-z_$]+(?:\.[A-Za-z_$]+)+,?$/;

/** Without what a sentence or a list puts behind it. */
const trimmed = (v: string): string => v.replace(/[.,;:)\]}]+$/, "");

/** Whether a value without quotes looks made up. Pure. */
export function looksMadeUp(raw: string): boolean {
  const v = trimmed(raw);
  if (v.length < 6 || PLACEHOLDER.test(v) || v.includes("(") || !/\d/.test(v) || !/\p{L}/u.test(v)) return false;
  if (FILE_OR_ADDRESS.test(v) || DATE_OR_VERSION.test(v) || isSettingName(v)) return false;
  return WEAK_PASSWORD.test(v) || !allPlain(v);
}

/** Whether a value between quotes can be a secret: it needs no digit, but a sentence or a rule (`required|min:8`) is none. Pure. */
export function quotedSecret(v: string): boolean {
  if (looksMadeUp(v)) return true;
  return v.length >= 6 && !PLACEHOLDER.test(v) && !FILE_OR_ADDRESS.test(v) && !PROPERTY.test(v) && !isSettingName(v) && !v.includes("(") && /\p{L}/u.test(v) && !allPlain(v) && !isSentence(v);
}

/** The names, also with a blank in them. `key` and `token` alone are names only where a rule says so. */
const NAME = String.raw`(?:pass(?:word|phrase|code|wd)|passwort|pwd|(?:client[ _-])?secret(?:[ _-]?key)?|(?:api|access|private|signing|encryption|master|account|licen[cs]e)[ _-]?key|(?:(?:api|access|auth|refresh|session|bearer|bot|github)[ _-]?)?token|credential)s?`;
/** The start of a name: no letter before it, but `DB_`, `my-` and the like may be. */
const START = String.raw`(?<![A-Za-z0-9])`;
const TOKEN_ONLY = /^\W*tokens?\W*$/i;
/** The mark-up a name or value can wear: bold, code, italics. */
const MARK = "[*_`]{0,3}";

// `**Password:** X`, `api key: X`, `token => X`, `password := "X"`, `password: string = "X"`. Groups: name, sign, value in quotes, value without.
const TYPED = String.raw`[?!]?:[ \t]*[A-Za-z_][\w.]{0,40}(?:<[\w., ]{0,40}>)?(?:\[[\w., ]{0,40}\])?(?:[ \t]*\|[ \t]*\w{1,30}){0,3}[ \t]*=`;
const SIGNED = new RegExp(String.raw`${START}(${NAME})["']?${MARK}[ \t]*(${TYPED}|:=|=>|->|[:=])${MARK}[ \t]*(?:"([^"\n]{6,300})"|'([^'\n]{6,300})'|${MARK}([^\s"'${"`"}]{6,300}))`, "gi");
/** What the rule of redact.ts sees by itself; here it would only be judged a second time, by other rules. */
const KNOWN_ALREADY = (name: string, between: string): boolean => !/ /.test(name) && /^["']?[ \t]*[:=][ \t]*$/.test(between);

function signedSpans(text: string, out: ShapeSpan[]): void {
  for (const m of text.matchAll(SIGNED)) {
    const [whole, name = "", sign = "", double, single, bare] = m;
    const quoted = double ?? single;
    const value = quoted ?? bare ?? "";
    const between = whole.slice(name.length, whole.length - value.length - (quoted === undefined ? 0 : 2));
    if (KNOWN_ALREADY(name, between)) continue;
    // `token => token.kind2` is a small function, not a value.
    if (quoted === undefined && sign === "=>" && /^[\w$]+[.[]/.test(value)) continue;
    // `token => "end of line"`: what the words of a program are called.
    if (quoted === undefined ? !looksMadeUp(value) : !quotedSecret(quoted) || (TOKEN_ONLY.test(name) && /\s/.test(quoted))) continue;
    out.push({ start: m.index, end: m.index + whole.length, reason: "a credential assignment" });
  }
}

/** One cell or item without its mark-up, and where it starts. */
function core(cell: string): { readonly at: number; readonly value: string; readonly quoted: boolean } {
  const m = /^[\s*_`]*(["']?)([\s\S]*?)\1[\s*_`]*$/.exec(cell);
  const value = m?.[2] ?? cell;
  return { at: value === "" ? 0 : cell.indexOf(value), value, quoted: (m?.[1] ?? "") !== "" };
}
const isName = (cell: string): boolean => new RegExp(String.raw`^(?:[\w-]{1,30}[ _-])?${NAME}$`, "i").test(core(cell).value.trim().replace(/:$/, ""));
/** Whether a cell or an item is a secret as a whole. A number alone is one only as a password (`strong`): elsewhere it is a count. */
function secretItem(c: { readonly value: string; readonly quoted: boolean }, strong = false): boolean {
  if (/\s/.test(c.value.trim())) return false;
  return looksMadeUp(c.value) || (c.quoted && quotedSecret(c.value)) || (strong && /^\d{6,12}$/.test(c.value));
}
const STRONG_NAME = /^\W*(?:[\w-]{1,30}[ _-])?(?:password|passwd|passcode|passwort|pwd)\W*$/i;

/** `| password | X |` in a row, and the column under a heading `password`. */
function tableSpans(text: string, out: ShapeSpan[]): void {
  if (!text.includes("|")) return;
  let columns: { readonly at: number; readonly strong: boolean }[] = [];
  let offset = 0;
  let inTable = false;
  for (const line of text.split("\n")) {
    const start = offset;
    offset += line.length + 1;
    if (!/^\s*\|.*\|\s*$/.test(line) || line.length > 4_000) {
      inTable = false;
      columns = [];
      continue;
    }
    const cells: { readonly at: number; readonly text: string }[] = [];
    let at = line.indexOf("|") + 1;
    for (const cell of line.slice(at, line.lastIndexOf("|")).split("|")) {
      cells.push({ at: start + at, text: cell });
      at += cell.length + 1;
    }
    const take = (cell: { readonly at: number; readonly text: string } | undefined, strong: boolean): void => {
      if (cell === undefined) return;
      const c = core(cell.text);
      if (secretItem(c, strong)) out.push({ start: cell.at + c.at, end: cell.at + c.at + c.value.length, reason: "a credential in a table" });
    };
    if (!inTable) columns = cells.flatMap((c, i) => (isName(c.text) ? [{ at: i, strong: STRONG_NAME.test(c.text) }] : []));
    else for (const c of columns) take(cells[c.at], c.strong);
    cells.forEach((c, i) => {
      if (isName(c.text)) take(cells[i + 1], STRONG_NAME.test(c.text));
    });
    inTable = true;
  }
}

const LIST = new RegExp(String.raw`${START}(${NAME})["']?[ \t]*(?::=|=>|[:=])[ \t]*\[([^\]]{6,2000})\]`, "gi");
const BLOCK = new RegExp(String.raw`^([ \t]*)(?:-[ \t]+)?["']?(?:[\w-]{1,30}[_-])?(${NAME})["']?:[ \t]*$`, "i");
/** `passwords: [X, Y]`, and the lines under `passwords:` or `secrets:`. Each item for itself. */
function listSpans(text: string, out: ShapeSpan[]): void {
  for (const m of text.matchAll(LIST)) {
    const items = m[2] ?? "";
    if (/^(?:redacted|withheld):/.test(items)) continue;
    let at = m.index + m[0].length - 1 - items.length;
    for (const item of items.split(",")) {
      const c = core(item);
      // The words of a program are called tokens too: there an item needs a digit, and more than a name such as `ident12`.
      if (secretItem(c) && (!TOKEN_ONLY.test(m[1] ?? "") || (c.value.length >= 10 && looksMadeUp(c.value)))) out.push({ start: at + c.at, end: at + c.at + c.value.length, reason: "a credential in a list" });
      at += item.length + 1;
    }
  }
  let offset = 0;
  let under: number | null = null;
  for (const full of text.split("\n")) {
    const line = full.replace(/\r$/, "");
    const start = offset;
    offset += full.length + 1;
    if (line.length > 1_000) {
      under = null;
      continue;
    }
    const indent = /^[ \t]*/.exec(line)?.[0].length ?? 0;
    const dash = /^[ \t]*[-*][ \t]+/.test(line);
    if (under !== null && line.trim() !== "" && (indent > under || (dash && indent === under))) {
      const item = /^[ \t]*(?:[-*][ \t]+)?(?:["']?[\w.-]{1,60}["']?:[ \t]+)?(.*)$/.exec(line)?.[1] ?? "";
      const c = core(item);
      if (secretItem(c)) out.push({ start: start + line.length - item.length + c.at, end: start + line.length - item.length + c.at + c.value.length, reason: "a credential in a list" });
      continue;
    }
    if (line.trim() !== "") under = BLOCK.test(line) ? indent : null;
  }
}

const ELEMENT = new RegExp(String.raw`<(?:[\w.-]{1,30}[:_-])?(${NAME})(?:[ \t][^<>\n]{0,200})?>[ \t]*(?:<!\[CDATA\[)?([^<>\]\n]{6,300}?)(?:\]\]>)?[ \t]*<\/`, "gi");
/** `<add key="password" value="X"/>`, `{"name": "API_KEY", "value": "X"}` and the same in YAML. */
const PAIR = new RegExp(String.raw`\b(?:key|name|id)\\?["']?[ \t]*[:=][ \t]*\\?["']?(?:[\w.-]{1,30}[_.-])?(${NAME})\\?["']?[ \t]*,?\s{0,40}\\?["']?value\\?["']?[ \t]*[:=][ \t]*(?:\\?["']([^"'\\\n]{6,300})\\?["']|([^\s"',}>]{6,300}))`, "gi");
function markupSpans(text: string, out: ShapeSpan[]): void {
  for (const re of [ELEMENT, PAIR]) {
    for (const m of text.matchAll(re)) {
      const quoted = re === ELEMENT ? undefined : m[2];
      const value = m[2] ?? m[3] ?? "";
      const alone = !/\s/.test(value);
      if (!(looksMadeUp(value) && alone) && !((quoted !== undefined || (alone && !TOKEN_ONLY.test(m[1] ?? ""))) && quotedSecret(value))) continue;
      const at = m.index + m[0].lastIndexOf(value);
      out.push({ start: at, end: at + value.length, reason: "a credential in markup" });
    }
  }
}

const PHRASE = /(?<![A-Za-z0-9])(?:pass(?:word|phrase|code|wd)|passwort|pwd|secret|(?:seed|recovery)[ _-]phrase|mnemonic)["']?[*_`]{0,3}[ \t]*(?::=|=>|[:=]|is(?=[ \t]))[*_`]{0,3}[ \t]*([\p{L}\d]+(?:[ \t]+[\p{L}\d]+){2,24})[ \t]*[.!`*_]{0,3}[ \t]*\r?$/gimu;
/** `password: four words without quotes` to the end of the line. Three words are enough where the first is hidden already; a word that tells something makes it a sentence. */
function phraseSpans(text: string, out: ShapeSpan[]): void {
  for (const m of text.matchAll(PHRASE)) {
    const words = (m[1] ?? "").split(/[ \t]+/);
    const letters = words.filter((w) => !/^\d{1,4}$/.test(w));
    if (letters.length < ((words[0] ?? "").length >= 6 ? 3 : 4)) continue;
    if (letters.some((w) => SMALL.has(w.toLowerCase()) || PLAIN.has(w.toLowerCase()) || (TELLS.test(w) && w.length > 4))) continue;
    out.push({ start: m.index, end: m.index + m[0].trimEnd().length, reason: "a credential of several words" });
  }
}

/** Every secret of these shapes in `text`, in no order; they can overlap. Pure, and linear in the length of the text. */
export function shapeSpans(text: string): ShapeSpan[] {
  const out: ShapeSpan[] = [];
  for (const find of [signedSpans, tableSpans, listSpans, markupSpans, phraseSpans]) find(text, out);
  return out;
}
