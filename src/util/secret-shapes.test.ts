// The shapes of secrets that escaped the log redactor until 27 December (docs/osa/LATER_LIST.md), and the ordinary texts that look like them. Every secret
// is fake and built from pieces, so that no secret scanner sees a whole one here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { redactJson, redactText } from "./redact.ts";
import { shapeSpans } from "./secret-shapes.ts";

const R = "Zx9Qw8Er7Ty6" + "Ui5Op4As";
const H = "hunter" + "2-like";
const B = "butter" + "cups";
const PHRASE = "correct horse " + "battery staple";

/** `[text, the part that must be gone]`. */
const SECRETS: readonly (readonly [string, string])[] = [
  // a name with a blank
  [`api key: ${R}`, R], [`API key: ${H}`, H], [`the access key = ${H}`, H], [`client secret: ${H}`, H], [`Private Key: ${R}`, R],
  // other signs than : and =
  [`token => ${R}`, R], [`token -> ${H}`, H], [`password => "${B}"`, B], [`:password => '${H}'`, H], [`password := "${B}"`, B], [`password := ${H}`, H], [`secretKey := "${R}"`, R],
  // Markdown
  [`**Password:** ${H}`, H], [`**token**: ${R}`, R], [`\`token\`: \`${R}\``, R], [`- **API key**: \`${H}\``, H], [`**API key** = ${R}`, R],
  // tables
  [`| password | ${H} |`, H], [`| \`api_key\` | \`${R}\` |`, R], [`| DB password | ${H} | x |`, H], [`| user | password |\n|---|---|\n| bob | ${H} |`, H], [`| user | password |\r\n|---|---|\r\n| bob | ${H} |\r\n`, H],
  [`| user | password |\n|---|---|\n| eve | ${"1234" + "5678"} |`, "1234" + "5678"], [`| password | ${"admin" + "123"} |`, "admin" + "123"],
  // with a type
  [`password: string = "${B}"`, B], [`let apiKey: string = '${R}';`, R], [`token: str = "${R}"`, R], [`password: Optional[str] = "${H}"`, H], [`secret?: string | null = "${H}"`, H], [`private password: String = "${B}"`, B],
  // lists
  [`passwords: [${H}, x]`, H], [`passwords = ["x", "${B}"]`, B], [`tokens: ["${R}"]`, R], [`passwords:\n  - ${H}\n`, H], [`passwords:\n- "${B}"\n`, B], [`secrets:\n  db: ${H}\n  mail: "${B}"\n`, B], [`secrets:\n  db: ${H}\n`, H], [`API_KEYS=["${H}"]`, H],
  // XML, and pairs of a name and a value
  [`<password>${H}</password>`, H], [`<Password>${B}</Password>`, B], [`<api-key>${R}</api-key>`, R], [`<token type="x">${R}</token>`, R], [`<add key="password" value="${B}"/>`, B], [`<db:password><![CDATA[${H}]]></db:password>`, H],
  [JSON.stringify({ name: "API_KEY", value: H }), H], [JSON.stringify(JSON.stringify({ name: "API_KEY", value: H })), H], [`- name: DB_PASSWORD\n  value: ${H}`, H],
  // a name with a number in it is a secret where the name does not say otherwise
  [`| access token | ${H}-22 |`, H], [`| token | ${"abc12" + "def34gh"} |`, "abc12"], [`| password | ${"blue-horse" + "-42"} |`, "horse"], [`| token | ${"tok-live-" + "12345678"} |`, "12345678"],
  // several words without quotes
  [`password: ${PHRASE}`, "staple"], [`password: ${"blue monkey " + "dance kite"}`, "kite"], [`the passphrase is ${PHRASE}`, "staple"], [`password=${PHRASE} 7`, "staple"], [`**Password:** ${PHRASE}`, "staple"],
  [`seed phrase: ${"zebra lamp orbit candle river stone maple ghost tunnel violin " + "basket copper"}`, "copper"],
];

const HARMLESS: readonly string[] = [
  // hidden by mistake until now
  "design tokens: colors, spacing, type",
  "Design tokens: colors",
  "design tokens: #ff8800",
  "let token = tokens[i];",
  "const token = tokens[index + 1];",
  "token = tokens[0]",
  "password = passwords[i]",
  'secret = config["secret"]',
  // tables, Markdown, lists
  "| password | string, required |\n| token | uuid |",
  "| Field | Type |\n|---|---|\n| password | string |\n| api_key | varchar255 |",
  "| Feature | Tokens |\n|---|---|\n| run 1 | 123456 |",
  "| token | sha256-hash |",
  "| API key | OPENAI_API_KEY_2 |",
  "| password | 8-64 |",
  "| secret | v1.2.3 |",
  "**Password:** at least 8 characters",
  "**Token**: `src/auth/token2.ts`",
  "**Secret**: `JWT_SECRET_2`",
  "`token`: 15min",
  "tokens: [ident, number, plus]",
  "tokens: ['if', 'else', 'ident12']",
  "passwords:\n  - hashed with argon2id\n  - at least 12 characters",
  // the named values of a design, coins, requirements and standards
  "| Token | Value |\n|---|---|\n| color-primary-500 | #1d4ed8 |\n| space-4 | 16px |\n| `text-2xl` | 1.5rem |",
  "| Design token | Light |\n|---|---|\n| bg-surface-1 | gray-50 |",
  "| Name | Token |\n|---|---|\n| Bitcoin | BTC2024 |",
  "tokens:\n  - color-primary-500\n  - spacing-1.5",
  'tokens: ["color-primary-500", "brand-600"]',
  '{ name: "token", value: "color-primary-500" }',
  'designToken := "x"\ntoken := "color-primary-500"',
  "| Password | REQ-014 |\n| Access token | RFC7519 |",
  "Password:\n- min8chars\n- OWASP2021",
  "securitySchemes:\n  ApiKey:\n    type: apiKey\n    in: header\n    name: X-Acme2-Key",
  "password => validatePasswordV2",
  // names with a blank
  "api key: stored in the environment",
  "API key: 32 characters, base64url",
  "access key: see docs/setup2.md",
  "api key: 2026-12-26",
  "- API key: read from OPENAI_API_KEY",
  // code
  "tokens => tokens.length",
  "token => token.type2 === 'x'",
  "password => password.length >= 8",
  "'password' => 'required|string|min:8'",
  "password: string = undefined",
  "token: string = getToken2()",
  "token: Token = tokens[i]",
  'password := os.Getenv("DB_PASSWORD")',
  "passwords = ['config.password', 'config.secret']",
  // XML and pairs
  "<password>secret</password>",
  "<password>your-password</password>",
  '<label for="password">Password</label>',
  '<input name="password" type="password" value="">',
  '{"name":"password","value":"string"}',
  // sentences
  "The password is checked against known lists",
  "The secret is rotated every month",
  "Password reset: email link expires",
  "passphrase: words chosen by the user",
  "The API key -> header mapping",
  "secret santa: buy three gifts",
];

test("a secret in one of these shapes is hidden, alone and in the middle of a text, and hiding twice changes nothing", () => {
  const through = SECRETS.filter(([text, core]) => [text, `Notes.\n${text}\nEnd.`].some((t) => redactText(t).includes(core)));
  assert.deepEqual(through, []);
  for (const [text] of SECRETS) assert.equal(redactText(redactText(text)), redactText(text));
});

test("ordinary texts of the same shapes are not touched", () => {
  assert.deepEqual(HARMLESS.filter((t) => redactText(t) !== t), []);
});

test("what is no design and no list is still hidden", () => {
  for (const [text, core] of [[`design tokens: ${R}`, R], [`tokens: ${B}`, B], [`token = ${"abc123" + "[x]"}`, "abc123"], [`password = ${"hunter" + "22[1]"}`, "hunter22"]] as const) assert.equal(redactText(text).includes(core), false, text);
});

test("only the value goes from a table, a list or markup: the structure stays", () => {
  assert.equal(redactText(`| password | ${H} |`), "| password | [redacted:a credential in a table] |");
  assert.equal(redactText(`passwords:\n  - ${H}\n  - x`), "passwords:\n  - [redacted:a credential in a list]\n  - x");
  assert.equal(redactText(`<password>${H}</password>`), "<password>[redacted:a credential in markup]</password>");
  assert.deepEqual(Object.keys(redactJson({ note: `| password | ${H} |`, n: 1 })), ["note", "n"]);
});

test("long and hostile texts take no longer than they are long", () => {
  for (const unit of ["| ", "| password ", "|\n", "tokens: [", "password: string | ", "name=password ", "<password>", "<password a", "passwords:\n", "- a\n", "password is a b c ", "value ", "*_`", "token => ", " "]) {
    const text = unit.repeat(Math.ceil(200_000 / unit.length));
    const started = Date.now();
    shapeSpans(text);
    const ms = Date.now() - started;
    assert.ok(ms < 1500, `${JSON.stringify(unit)} took ${String(ms)} ms`);
  }
});
