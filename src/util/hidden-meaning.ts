// Whether the redactor (redact.ts) hid something a person has to know before they agree to a text.
//
// The redactor takes out what stands where a password can stand, so an ordinary sentence loses a word ("Password: between 8 and 64 characters"), and a risk can
// be dressed up as a password ("password=all-data-is-deleted"). This does not change what is shown. It only tells the two apart: a hidden piece is harmless when
// it is short and EVERY word in it is on the list below, or is a number, and no line loses more words than a secret has: harmless words can still make a
// harmful sentence ("password1 is valid for every user account"). The list holds names of secrets, how they are made and checked, placeholders and small
// words. Nothing on it can delete, send, publish, share, switch off or weaken something, name a company, or say "not": such a word, and any unknown one,
// counts as hidden meaning. So the list must stay free of them, and a word that is missing costs a new spec, never a hidden risk.

import { redactText, takenOut } from "./redact.ts";

const WORDS = new Set(`
password passwords passwd pwd pass passcode passphrase secret secrets api key keys apikey token tokens credential credentials bearer basic digest authorization auth oauth openid oidc saml jwt jwts
private signing encryption account client session refresh access csrf xsrf db database env var environment variable variables header headers cookie cookies
postgres postgresql mysql mongodb redis amqp smtp https localhost
bcrypt scrypt argon argon2 argon2i argon2id pbkdf2 hmac 256 384 512 aes gcm rsa ecdsa ed25519 hs256 hs384 hs512 rs256 rs384 rs512 es256 es384 es512 ps256 uuid uuidv4 nonce salt pepper pkce totp
hash hashed hashes hashing salted encrypted signed sealed protected masked verified validated confirmed handled checked compared stored kept held saved loaded read injected supplied provided entered typed chosen configured given created generated made issued obtained derived computed refreshed renewed rotated rotating rotation
expire expires expiring expiry expiration valid validity lifetime lived limited needed required requires require must should opaque random unique secure strong strength length minimum maximum min max between least most exactly about than more up
character characters chars letter letters digit digits symbol symbols string strings text number numbers byte bytes bit bits alphanumeric lowercase uppercase mixed case format
managed counted identifiers colours colors sixteen http sk
second seconds sec minute minutes min hour hours day days daily hourly weekly monthly quarterly week weeks month months year years once every after before within
a an the of in on at as by for from to with and or per is are be it its only one two each single use used time short long
your my our some this here goes value name example sample dummy placeholder changeme me test testing tests demo fake foo bar baz abc todo
mindestens höchstens maximal minimal zwischen zeichen gültig gehasht verschlüsselt gespeichert erforderlich signiert erneuert minuten stunden tage
mínimo máximo mínima máxima entre caracteres válido válida cifrado cifrada cifradas guardado guardada requerido requerida obligatorio obligatoria minutos horas días
caractères chiffré chiffrée chiffrés haché hachée hachés stocké stockée stockés requis requise valable obligatoire heures jours
`.trim().split(/\s+/));
/** `32bytes`, `15min`, `8`: a number, with its unit. Not 0, and not a huge one: "0 characters" and "999999999 days" switch something off. */
const AMOUNT = /^[1-9]\d{0,4}(?:chars?|characters?|digits?|bytes?|bits?|ms|s|secs?|seconds?|m|mins?|minutes?|h|hours?|d|days?)?$/;
/** Words that stand for a value people make up, with or without a number: `test1234`, `user1`. */
const MADE_UP = /^(?:test|example|sample|demo|dummy|fake|user|password|pass|secret|token|key|foo|bar|abc|changeme)\d{1,6}$/;
/** An order that belongs to a placeholder; anywhere else these words can be an instruction. */
const FILL_IN = /(?<![\p{L}\p{N}])(?:change|replace|insert)[-_ ](?=(?:me|this|with|your)(?![\p{L}\p{N}]))/giu;
/** Names people log in to a test database with; only inside an address, elsewhere they can say who may do something, or that the password is the name. */
const LOGIN = /^(?:root|admin|guest|users?|username)$/;
/** `xxxxxx` */
const FILLER = /^x{3,}$/;
/** `JWT_SECRET=secret`: the name of a secret as its value is a weak secret, which the person has to know. */
const NAMED_AFTER_ITSELF = /[:=]\s*["']?(?:secret|password)["']?$/i;
const LONGEST = 80;
const MOST_WORDS = 8;
/** What may stand between the words. Not `!`, which can mean "not", nor a sign or picture that says something by itself. */
const ONLY_THIS = /^[\p{L}\p{N}\s"'.,:;=()/_@<>${}+*-]*$/u;

/** Whether a piece the redactor hides cannot matter to a person who does not see it. Pure. */
export function isHarmless(piece: string): boolean {
  if (piece.length > LONGEST || !ONLY_THIS.test(piece) || NAMED_AFTER_ITSELF.test(piece)) return false;
  const words = piece.replace(FILL_IN, "").replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").toLowerCase().normalize("NFC").match(/[\p{L}\p{N}]+/gu) ?? [];
  const address = /^\w+:\/\//.test(piece);
  return words.length <= MOST_WORDS && words.every((w) => (address && LOGIN.test(w)) || WORDS.has(w) || AMOUNT.test(w) || MADE_UP.test(w) || FILLER.test(w));
}

/** What stands where something was taken out earlier; what it was can no longer be judged. */
export const TAKEN_OUT = /\[(?:redacted|withheld):/;

/** A text without those marks, for judging the rest of it. Only where it is known that what they stand for was harmless. */
export const withoutMarks = (text: string): string => text.replace(/\[redacted:[^\]\n]*\]/g, "...");

/** Every kind of space as a plain one: a tab in a key marker must not hide it from the redactor. */
export const spaced = (text: string): string => text.replace(/[\t\p{Zs}]/gu, " ");

const wordsIn = (text: string): number => text.split(/\s+/).filter((w) => w !== "").length;
/** A name, a scheme and a key (`Authorization: Bearer abc`): more than that is not a secret but a text dressed up as one. */
const WORDS_OF_A_SECRET = 3;
const losesTooMuch = (line: string): boolean => wordsIn(line) - wordsIn(redactText(line).replace(/\[redacted:[^\]]*\]/g, " ")) > WORDS_OF_A_SECRET;

/** Whether showing `text` hides something that can matter from the person who has to agree to it. Pure. */
export function hidesMeaning(text: string): boolean {
  if (TAKEN_OUT.test(text)) return true;
  try {
    return [text, spaced(text)].some((t) => takenOut(t).some((piece) => !isHarmless(piece)) || t.split(/[\r\n]+/).some(losesTooMuch));
  } catch {
    return true; // The redactor withholds the whole text then.
  }
}

/**
 * What a person cannot see: control characters, marks that change the reading direction, joiners, soft hyphens, "tag" letters and the like. They can make a
 * text read differently from what it says, so they are shown by name. Only the mark that asks for the coloured form of the emoji before it is left alone.
 */
const HIDDEN = /(?<!\p{Extended_Pictographic})[\ufe0e\ufe0f]|(?![\ufe0e\ufe0f])[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** Those of them that make a terminal write over what stands there, or turn a line round. Line breaks and tabs are ordinary in a text of several lines. */
const MOVES_TEXT = /\r(?!\n)|(?![\r\n\t])[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;
const named = (c: string): string => `⟨U+${(c.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}⟩`;

/** One line (a command, a name) with everything a person cannot see shown by its number, line breaks too. Pure. */
export const showHidden = (line: string): string => line.replace(HIDDEN, named);
/** A text for a terminal in which nothing can write over what stands before it. Pure. */
export const showControls = (text: string): string => text.replace(MOVES_TEXT, named);
