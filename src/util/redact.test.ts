// The log redactor (`redactText`, `redactJson`, and `redactSecrets` with `keepIdentifiers`): every secret kind is caught, ordinary text (commit ids, run ids,
// file paths, code, prose) is left alone, and JSON stays valid. All fake secrets come from redact-fixtures.test.ts and are built by concatenation.

import { test } from "node:test";
import assert from "node:assert/strict";
import { redactJson, redactSecrets, redactText } from "./redact.ts";
import { findSecret } from "../memory/secrets.ts";
import { FAKE_SECRETS, ORDINARY, SECRET_CORE } from "./redact-fixtures.test.ts";

test("every kind of fake secret is redacted from free text, with the words around it kept", () => {
  for (const [kind, secret] of Object.entries(FAKE_SECRETS)) {
    const text = `Before the secret. ${secret}\nAfter the secret.`;
    const out = redactText(text);
    const core = SECRET_CORE[kind];
    assert.ok(core !== undefined, `${kind}: the fixture names the part that must go`);
    assert.equal(out.includes(core), false, `${kind}: the secret survived: ${out}`);
    assert.ok(out.includes("[redacted:"), `${kind}: no marker in ${out}`);
    assert.ok(out.startsWith("Before the secret."), `${kind}: the text before was changed`);
    assert.ok(out.includes("After the secret."), `${kind}: the text after was changed`);
  }
});

test("every kind of fake secret is redacted wherever it sits in a JSON value, and the JSON stays valid", () => {
  for (const [kind, secret] of Object.entries(FAKE_SECRETS)) {
    const value = { stdout: `output ${secret} end`, nested: { list: [`a ${secret}`, 3, null, true] }, count: 7 };
    const safe = redactJson(value);
    const line = JSON.stringify(safe);
    const parsed = JSON.parse(line) as typeof value;
    assert.deepEqual(Object.keys(parsed), ["stdout", "nested", "count"], `${kind}: keys changed`);
    assert.equal(parsed.count, 7);
    assert.equal(parsed.nested.list[1], 3);
    assert.equal(parsed.nested.list[2], null);
    assert.equal(parsed.nested.list[3], true);
    const core = SECRET_CORE[kind] as string;
    assert.equal(line.includes(core), false, `${kind}: the secret survived in ${line}`);
  }
});

test("a secret that JSON escaping would break up (a private key with newlines, a JSON password) is still removed", () => {
  const key = FAKE_SECRETS["privateKeyBlock"] as string;
  const line = JSON.stringify(redactJson({ text: key }));
  assert.equal(line.includes("MIIEowIBAAKCAQEA"), false);
  assert.equal((JSON.parse(line) as { text: string }).text.startsWith("[redacted:a private key block]"), true);
  // JSON inside a string value (the way a provider's stream-json output reaches the chat log)
  const embedded = JSON.stringify({ api_key: "abcd1234efgh5678", other: "ok" });
  const out = JSON.stringify(redactJson({ stdout: embedded }));
  assert.equal(out.includes("abcd1234efgh5678"), false);
  assert.doesNotThrow(() => JSON.parse(out));
});

test("redactJson keeps keys, numbers, booleans, nulls and array order, and does not touch its input", () => {
  const input = { a: "plain", b: 1.5, c: false, d: null, e: ["x", "y"], f: { g: "h" }, secretKey: "key value here" };
  const copy = structuredClone(input);
  const out = redactJson(input);
  assert.deepEqual(out, input);
  assert.deepEqual(input, copy);
  assert.notEqual(out, input);
  const withSecret = { text: FAKE_SECRETS["github"] };
  redactJson(withSecret);
  assert.equal(withSecret.text, FAKE_SECRETS["github"], "the input object is not modified");
});

test("redactJson writes a Date the way JSON.stringify does, and a value nested too deep is replaced, not followed", () => {
  const at = new Date("2026-01-02T03:04:05.000Z");
  assert.equal(JSON.stringify(redactJson({ at })), JSON.stringify({ at }));
  const cyclic: Record<string, unknown> = {};
  cyclic["self"] = cyclic;
  assert.doesNotThrow(() => JSON.stringify(redactJson(cyclic)));
});

test("ordinary text is unchanged: commit ids, run ids, file paths, code, prose", () => {
  for (const [name, text] of Object.entries(ORDINARY)) {
    assert.equal(redactText(text), text, `${name} was changed`);
  }
});

test("ordinary text inside JSON values is unchanged and the serialised JSON is byte-identical", () => {
  const value = Object.fromEntries(Object.entries(ORDINARY));
  assert.equal(JSON.stringify(redactJson(value)), JSON.stringify(value));
});

test("a git commit id, a sha-256 digest and a run id survive next to a secret in the same text", () => {
  const sha = "4b8f0c2d9e7a1b3c5d6e7f8091a2b3c4d5e6f708";
  const run = "84ef52b0-6fd5-4f60-8d52-5a7f0b3c1e22";
  const text = `run ${run} at ${sha} in .osa/runs/${run}/events.jsonl used ${FAKE_SECRETS["github"]}`;
  const out = redactText(text);
  assert.ok(out.includes(sha));
  assert.ok(out.includes(`run ${run} at`));
  assert.ok(out.includes(`.osa/runs/${run}/events.jsonl`));
  assert.equal(out.includes(SECRET_CORE["github"] as string), false);
});

test("a UUID next to a credential word is still redacted (a UUID-shaped key), a bare one is not", () => {
  const id = "4b4b9fd0-8b1d-4c3f-9a9e-1c2d3e4f5a6b";
  assert.equal(redactText(`Run ${id} finished`), `Run ${id} finished`);
  assert.equal(redactText(`the api key is ${id} today`).includes(id), false);
});

test("a bare 40-hex string is a commit id in a log but still a possible key in global memory", () => {
  const hex = "4b8f0c2d9e7a1b3c5d6e7f8091a2b3c4d5e6f708";
  assert.equal(redactSecrets(`value ${hex}`, { keepIdentifiers: true }).redactions.length, 0);
  assert.equal(redactSecrets(`value ${hex}`).redactions.length, 1, "memory keeps its stricter rule");
  // ... and with the key-word in front it is redacted in both modes.
  assert.ok(redactText(`DD_APP_KEY=${hex}`).includes("[redacted:"));
  assert.equal(redactText(`the api key: ${hex}`).includes(hex), false);
});

test("a long random-looking key is redacted even in log mode, a slug and a file name of the same length are not", () => {
  const random = "q8Zt3VbN7xLm2KpR9wYc4HdF6sJg1AeU5oXi0TnB";
  assert.equal(redactText(`found ${random} in the output`).includes(random), false);
  const slug = "this-is-a-long-branch-name-with-many-words-123";
  assert.equal(redactText(`branch ${slug}`), `branch ${slug}`);
  const file = "src/osa/AcceptanceScenarioLongName0123456789ABCDEFGHIJKL.test.ts";
  assert.equal(redactText(`file ${file}`), `file ${file}`);
});

test("a key placed in a URL path is still redacted", () => {
  const random = "q8Zt3VbN7xLm2KpR9wYc4HdF6sJg1AeU5oXi0TnB";
  assert.equal(redactText(`GET https://api.example.com/v1/${random}`).includes(random), false);
});

test("a token count, a type annotation, a call and a placeholder are not credential assignments, but a real assignment is", () => {
  assert.equal(redactText("tokens: 4096"), "tokens: 4096");
  assert.equal(redactText("function f(password: string, token: string): void"), "function f(password: string, token: string): void");
  assert.equal(redactText("token: randomToken(),"), "token: randomToken(),");
  assert.equal(redactText("api_key: <your key>"), "api_key: <your key>");
  assert.equal(redactText("TOKEN=${TOKEN}"), "TOKEN=${TOKEN}");
  assert.equal(redactText("password=hunter2hunter2"), "[redacted:a credential assignment]");
  assert.equal(redactText("password: 'correct horse battery'"), "[redacted:a credential assignment]");
  assert.equal(redactText("DB_PASSWORD=" + "letmein99"), "DB_[redacted:a credential assignment]");
});

test("a number after a counting word is not a credential: a percentage, a decimal, a size, a duration, a ratio (a real benchmark report lost `tokens: 107.2%`)", () => {
  for (const text of [
    "PASS    tokens: 102.2% (limit: swarm <= 115.0% of sequential)",
    "tokens: 107.5%",
    "Tokens: 102.2%",
    "tokens=102.2% over",
    "tokens: 1.5k",
    "tokens: 30s",
    "tokens: 12345ms",
    "tokens: 2.5M",
    "tokens: 4096/8192",
    "tokens: 1500/s",
    "tokens: 4096-8192",
    "tokens: 1,234,567",
    "tokens: -12.5%",
    "max_tokens: 100000",
    "token_count: 102.2%",
    "token_ttl: 86400s",
    "token_budget: 120000",
    'tokens: "12 MB"',
    '"tokens": "102.2%"',
    "tokens used: 102.2%",
    '      "token_source": "estimated",',
    "token_type: bearer",
  ]) {
    assert.equal(redactText(text), text);
  }
});

test("a requirement about passwords or tokens is not a credential; a password that starts like one still is", () => {
  for (const t of ["Passwords: stored as hashes, never in plain text.", "Password: minimum 8 characters.", "Token: expires after 15 minutes.", "credentials: stored in the OS keychain", "secret: required"]) assert.equal(redactText(t), t);
  for (const t of ["password: stored-in-my-head", "password=Minimum8!", "token: expires2026", "secret: swordfish", "password: required1"]) assert.match(redactText(t), /^\[redacted:/, t);
});

test("a number after a real secret word is still redacted, in every spelling", () => {
  for (const text of [
    "password=123456",
    "password: 123456789",
    "PASSWORD = 1234567",
    "passwd=1234567",
    "secret: 123456",
    "client_secret=1234567",
    "api_key=1234567",
    "API-KEY: 12345678",
    "apikey: 12345678",
    "credential: 1234567",
    "credentials=12345678",
    "auth_token: 1234567",
    "authToken=1234567",
    "secretToken: 1234567",
    "secret_token = 102.2%",
    "DB_PASSWORD_TOKEN=1234567",
    "password: 102.2%",
    "password: 100000ms",
    "secret: 1500000.5k",
    "secrets: 300000 found",
    '{"password": "123456"}',
    "password: '12 MB 1234'",
  ]) {
    assert.match(redactText(text), /\[redacted:/, text);
    assert.equal(redactText(text).includes("1234"), false, text);
  }
  assert.equal(redactText("password=123456"), "[redacted:a credential assignment]");
  assert.equal(redactText("the password is 1234567"), "the [redacted:a credential stated in a sentence]");
  assert.equal(redactText("tokens: 4096 and password=123456"), "tokens: 4096 and [redacted:a credential assignment]");
});

test("a token name with a value that is not a count or a label is still redacted", () => {
  for (const kind of ["tokenEquals", "secretEquals", "passwordEquals"]) assert.match(redactText(FAKE_SECRETS[kind] as string), /\[redacted:/);
  assert.match(redactText("token_source: " + "Zx9Qw8Er7Ty6Ui5Op"), /\[redacted:/);
  assert.match(redactText("token_type: " + "abcd1234efgh5678"), /\[redacted:/);
  assert.match(redactText("tokens: " + "12abcdef34"), /\[redacted:/);
  assert.match(redactText("token: " + "1234567" + "Zx"), /\[redacted:/);
});

test("global memory keeps its stricter rule: the same lines are still redacted and still found by findSecret", () => {
  for (const text of ["tokens: 107.5%", "token_source: estimated", "token_ttl: 86400s"]) {
    assert.deepEqual(redactSecrets(text).redactions, ["a credential assignment"], text);
    assert.notEqual(findSecret(text), null, text);
  }
});

test("redaction is idempotent and what it leaves does not trip the project's secret check", () => {
  for (const [kind, secret] of Object.entries(FAKE_SECRETS)) {
    const once = redactText(`x ${secret} y`);
    assert.equal(redactText(once), once, `${kind}: a second pass changed the text`);
    assert.equal(findSecret(once), null, `${kind}: findSecret still fires on ${once}`);
  }
});

test("empty text, text with no secret and very large text come through; a large text is handled in reasonable time", () => {
  assert.equal(redactText(""), "");
  const big = "line of ordinary log text with token_count and numbers 12345\n".repeat(60_000);
  const t0 = Date.now();
  assert.equal(redactText(big), big);
  assert.ok(Date.now() - t0 < 10_000, "3.6 MB took too long");
  const big2 = "x".repeat(1_500_000);
  assert.equal(redactText(big2), big2);
});

test("a new pattern does not match the words that only look like it", () => {
  assert.equal(redactText(ORDINARY["basicProse"] as string), ORDINARY["basicProse"]);
  assert.equal(redactText(ORDINARY["authorizationProse"] as string), ORDINARY["authorizationProse"]);
});

test("the new formats are caught by findSecret too, so global memory rejects them as it redacts them", () => {
  for (const kind of ["slackWebhook", "discordWebhook", "azureKey", "authorizationToken", "googleOauth", "stripeWebhook", "twilio", "mailgun", "redisUrl", "pgpKeyBlock", "privateKeyAssignment"]) {
    assert.notEqual(findSecret(`note: ${FAKE_SECRETS[kind] as string}`), null, kind);
  }
});

test("global memory mode (no keepIdentifiers) is unchanged for the old formats: same reasons for the same text", () => {
  assert.deepEqual(redactSecrets("Cloned the repo using " + FAKE_SECRETS["github"]).redactions, ["a GitHub token"]);
  assert.deepEqual(redactSecrets("the password is hunter2hunter2 on staging").redactions, ["a credential stated in a sentence"]);
});

// ---- adversarial review: inputs that broke the first version ----

test("a run id beside a word that only starts with 'key', 'token' or 'secret' (or on the next line) is not redacted", () => {
  const id = "1d2e8c4f-49f0-4571-9ee1-cdc98ba538d7";
  for (const text of [
    `Run: ${id}\nTokens: 1234`,
    `run id ${id}\n\nKey findings:\n- a`,
    `Run ${id} keyed by phase`,
    `- run_id: ${id}\n- secrets: none found`,
    `Run ${id}\n\n## Token usage\n12`,
    `monkey ${id}`,
    `${id}\n# Keywords`,
    `Phase run ${id}: tokenizer fixed`,
    `Run ${id} token usage was 5`,
  ]) {
    assert.equal(redactText(text), text);
  }
  // A UUID that really is named as a key on the same line is still redacted, in either order.
  assert.match(redactText(`the session token ${id} expires`), /\[redacted:a UUID-shaped secret\]/);
  assert.match(redactText(`API_KEY=${id}`), /\[redacted:/);
  assert.match(redactText(`${id} is the api key`), /\[redacted:a UUID-shaped secret\]/);
  assert.match(redactText(`${id} (api key)`), /\[redacted:a UUID-shaped secret\]/);
  assert.equal(redactText(`${id}\n`), `${id}\n`);
});

test("a connection string whose password holds an '@' is removed whole", () => {
  const out = redactText("db " + ["postgres://user:", "p@ss", "w0rd@host/app"].join("") + " ok");
  assert.equal(out, "db [redacted:a connection string with embedded credentials]host/app ok");
  assert.equal(out.includes("w0rd"), false);
  assert.match(redactText(["1.http://u:", "pw@h/x"].join("")), /\[redacted:a connection string/);
  assert.equal(redactText("see http://localhost:3000/app and mail a@b.com"), "see http://localhost:3000/app and mail a@b.com");
});

test("a long option followed by its value is redacted; placeholders, short values and plain words are not", () => {
  const pw = ["Sup3r", "Secret99"].join("");
  assert.equal(redactText(`mysql --password ${pw} db`), "mysql [redacted:a credential passed as an option] db");
  assert.equal(redactText(`docker login --token '${pw} x'`), "docker login [redacted:a credential passed as an option]");
  for (const text of ["--password-stdin", "use --password to set it", "--token $TOKEN", "--password <your-password>", "--token required", "npm --token-count 12345"]) {
    assert.equal(redactText(text), text);
  }
});

test("code that reads a credential from somewhere (a property chain) is not mistaken for one", () => {
  for (const text of ["const password = process.env.PASSWORD;", "apiKey: config.apiKey,", "secret: process.env.SECRET", "this.token = opts.token;"]) {
    assert.equal(redactText(text), text);
  }
  assert.match(redactText(["password = hunter2", "hunter2x"].join("")), /\[redacted:/);
});

test("a long camelCase name is kept, and random base-62 text of the same length is not", () => {
  const name = "thisIsAVeryLongCamelCaseIdentifierNameForAFunction2Test";
  assert.equal(redactText(`call ${name}()`), `call ${name}()`);
  assert.match(redactText("x AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCd"), /\[redacted:/);
});

test("linear time: a long run that gives a pattern a start at every word does not hang (each was quadratic: 80 KB took seconds)", () => {
  const units = ["a-", "a.", "token_", "password-", "sk-", "key-", "SG.", "api_key_", "secret.", "xoxb-", "ey.", "a.b-", "authorization: ", "token=", "a://u:", "Ab1+"];
  for (const unit of units) {
    const text = unit.repeat(Math.ceil(400_000 / unit.length));
    const started = Date.now();
    redactText(text);
    const ms = Date.now() - started;
    assert.ok(ms < 1500, `${JSON.stringify(unit)} x ${String(text.length)} chars took ${String(ms)} ms`);
  }
});

test("redaction is idempotent: redacting redacted text changes nothing (the resume state is redacted again on every write)", () => {
  const text = Object.values(FAKE_SECRETS).join("\n");
  const once = redactText(text);
  assert.equal(redactText(once), once);
});

// A macOS temp directory is `/var/folders/<2 chars>/<30 random chars>/T/...` (`/private/var/...` once resolved). Joined with its neighbours by the base64 rule's `/` it made a 40+
// character mixed-case-and-digit run, and the log redactor replaced the directory of every prompt that named one.
const PATH_SHAPES: Readonly<Record<string, string>> = {
  "macOS temp": "/var/folders/xy/abc123random/T/osa-xyz",
  "macOS temp, 30 random characters": "/var/folders/q9/4kqv7z1n5c2b0y0xk8w9m3h40000gn/T",
  "macOS temp, mixed case": "/var/folders/Zk/Qm3xR7vB2nL9pD4sH8wT1yJ6cF0gA/T/osa-AbC123xYz/work",
  "macOS temp, resolved": "/private/var/folders/q9/4kqv7z1n5c2b0y0xk8w9m3h40000gn/T/osa-run-loop-token-cap-test-aB3dE7",
  "macOS temp, random last segment": "/private/var/folders/q9/4kqv7z1n5c2b0y0xk8w9m3h40000gn/T/Zk3Qm7xR2vB9nL4pD8sH1wT6yJ0cF5gA",
  "macOS home": "/Users/runner/work/harnessify/harnessify/src/dispatch/run-loop-token-cap.test.ts",
  "tilde": "~/Library/Caches/com.example.app/Zk3Qm7xR2vB9nL4pD8sH1wT6yJ0cF5gA/db",
  "Linux temp": "/tmp/osa-run-loop-token-cap-test-Zk3Qm7/state/Zk3Qm7xR2vB9nL4pD8sH1wT6yJ0cF5gA1",
  "Linux home": "/home/codespace/cr/.harnessify/runs/0a1b2c3d4e5f60718293a4b5c6d7e8f901234567/log.jsonl",
  "Windows temp": String.raw`C:\Users\runneradmin\AppData\Local\Temp\osa-test-1a2B3c4D5e`,
  "Windows temp, random directory": String.raw`C:\Users\RUNNER~1\AppData\Local\Temp\Zk3Qm7xR2vB9nL4pD8sH1wT6yJ0cF5gA1\work\out.txt`,
  "Windows temp, random last segment": String.raw`C:\Users\runneradmin\AppData\Local\Temp\Zk3Qm7xR2vB9nL4pD8sH1wT6yJ0cF5gA1`,
  "Windows, forward slashes": "C:/Users/runneradmin/AppData/Local/Temp/Zk3Qm7xR2vB9nL4pD8sH1wT6yJ0cF5gA1/x",
  "Windows UNC": String.raw`\\build-host\share\Zk3Qm7xR2vB9nL4pD8sH1wT6yJ0cF5gA1\x`,
};

test("file paths of every OS are never redacted, bare or inside a sentence, a quote or JSON", () => {
  for (const [name, path] of Object.entries(PATH_SHAPES)) {
    for (const text of [path, `Worktree: ${path}`, `cd "${path}" && ls`, `${path}:12:5 error`, `(${path})\nnext line`, `cwd=${path}`]) {
      assert.equal(redactText(text), text, `${name}: changed in ${JSON.stringify(text)}`);
      assert.equal(detectsNothing(text), true, `${name}: reported as credential-shaped in ${JSON.stringify(text)}`);
    }
    const value = { cwd: path, list: [`in ${path}`] };
    assert.deepEqual(redactJson(value), value, `${name}: changed inside JSON`);
  }
});

function detectsNothing(text: string): boolean {
  return redactSecrets(text, { keepIdentifiers: true }).redactions.length === 0;
}

test("a key beside or after a path is still redacted, and so is a key that only looks like a path", () => {
  const random = "Zk3Qm7xR2vB9nL4pD8sH1wT6yJ0cF5gA1bC";
  const base64 = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY0123";
  assert.equal(redactText(`/var/folders/xy/abc/T/x and then ${random}`).includes(random), false);
  assert.equal(redactText(`C:\\Temp\\x and then ${base64}`).includes(base64), false);
  assert.equal(redactText(`GET https://api.example.com/v1/${random}`).includes(random), false);
  assert.equal(redactText(`https://host/var/folders/${random}`).includes(random), false);
  assert.equal(redactText(`key ${base64}`).includes(base64), false);
  const leading = "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT";
  assert.equal(redactText(`image ${leading}`).includes("4AAQSkZJRgABAQEAYABgAAD"), false);
});
