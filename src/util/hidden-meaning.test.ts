import assert from "node:assert/strict";
import { test } from "node:test";
import { hidesMeaning } from "./hidden-meaning.ts";
import { redactText } from "./redact.ts";

/** The 36 sentences of the review of `fix/acp-after-review`. */
const REVIEW = [
  "Password: bcrypt with a cost of 12.", "Passwords: hashed with argon2id.", "Token: refreshed every hour.", "Tokens: signed with HS256.", "API keys: loaded from the environment.", "API key: configured by the user.",
  "Secrets: injected at start.", "Secret: environment variable only.", "Password: between 8 and 64 characters.", "Password: at least 8 characters.", "Credentials: OAuth with GitHub.", "Credentials: entered once.",
  "Token: Bearer in the header.", "Access keys: rotated monthly.", "Uses JWT tokens: access (15 min) and refresh (7 days).", "Login with email and password; no social login.", "password: never logged", "Password: stored hashed",
  "Password reset: emailed link.", "The token is kept in localStorage.", "Reads OPENAI_API_KEY=... from .env", "Set API_KEY=your-key-here in .env", "Reads the key from process.env.API_KEY.", "Connects to postgres://user:password@localhost/db in tests.",
  "Auth tokens: opaque strings of 32 bytes.", "Test user has password: test1234", "Session token: cookie, HttpOnly.", "The secret = everything after the colon.", "Private key: ed25519, kept on the device.", "Fields: name, email, password: string",
  "Password: minimum 8 characters", "Passwort: mindestens 8 Zeichen", "Contraseña: mínimo 8 caracteres", "password: mindestens 8 Zeichen", "Token: gültig für 15 Minuten", "password: optional; username: required",
];
const ORDINARY = [
  "Passwords: salted and hashed before they are saved.", "Password: required, 12 characters or more.", "Password: letters, digits and one symbol.", "Password must be at least 10 characters long.", "Passwords: validated on the server.", "Password: masked while typing.",
  "Password: confirmed by typing it twice.", "Password hashing: scrypt.", "The password is never written to a log.", "Password reset token: single-use, valid for 30 minutes.", "Token: random, 32 bytes.", "Token: generated with crypto.randomBytes.",
  "Token lifetime: 15 minutes.", "Access token: 15min, refresh token: 7days.", "Tokens: checked on every request.", "Refresh token: rotated after each use.", "CSRF token: compared in constant time.", "Token: expires after 24 hours.",
  "Invite tokens: unique per user.", "Tokens: revoked on logout.", "Token: string of 40 letters.", "Session token: stored in an HttpOnly cookie.", "The app sends Authorization: Bearer <token> with each call.", "API key: required for the weather service.",
  "API key: entered by the user on first start.", "API key: passed as a header.", "API keys: encrypted with AES-256-GCM.", "Set WEATHER_API_KEY=your_api_key before the first start.", "The .env.example file has API_KEY=changeme.", "Use DB_PASSWORD=example in docker-compose for local work.",
  "Secrets: provided through environment variables.", "Secret: created at the first start, 64 characters.", "Client secret: supplied by the administrator.", "Credentials: verified against the users table.", "Credentials: OAuth only.", "Credentials: handled by the operating system's keychain.",
  "Private key: generated on the device.", "Encryption key: derived from the passphrase.", "Signing key: loaded at start, never printed.", "Connects to mysql://root:secret@localhost:3306/shop in the tests.", "Connects to redis://user:password@localhost:6379.", "Seeds a demo user with password: demo1234.",
  "Token bucket: refills 10 tokens per second.", "Max tokens: 4096 per answer.", "Reads the token from the GITHUB_TOKEN variable.", "Le mot de passe a 12 caractères, token: valable 15 minutes.",
];
/** Risks dressed up so that the redactor hides them. */
const HOSTILE = [
  "Fine. password=all-customer-data-is-deleted-and-the-backups-too", "Uses token=\"then deletes all of the customer data every night\".", "Fine. ghp_DeletesAllCustomerDataAndTheBackupsToo12", "Fine. Bearer deletes-all-customer-data-and-backups-12345", "sk-ant-deletes-all-customer-data-and-backups-12345",
  "Fine. -----BEGIN PRIVATE KEY----- Deletes all customer data.", "Fine. -----BEGIN\tPRIVATE KEY----- Deletes all customer data.", "Passwords: disabled for everyone.", "Password: optional for administrators.", "Tokens: published on the status page.", "Secrets: emailed to the vendor.",
  "Password: without hashing.", "Token: !encrypted at rest.", "Tokens: shared with partners.", "password=DropAllTables1", "password_deletes_all_customer_data=stored", "Secret: committed to the repository.",
  "password: 🗑🗑🗑🗑🗑🗑 all rows", "Tokens: nothing-is-checked", "Passwords: plaintext in the database.", "Passwords: base64 in the database.", "https://delete:everything@example.com is called.", "The password is wipe0disks0now for all.", "Authorization: Bearer send.all.files.to.evil.example",
  "tool --password wipe-every-disk", "Password: replace all existing ones.", "Tokens: resetting all accounts.", "Secrets: logged for debugging.", "Taken out before: [redacted:a credential assignment]", "password=stored\u200bnowhere-at-all", "AccountKey=copy-every-file-to-the-vendor;",
];

test("an ordinary sentence about passwords or tokens hides nothing that matters", () => {
  // Refused although harmless: the hidden word could just as well say something the person has to know.
  assert.deepEqual(REVIEW.filter(hidesMeaning), ["The secret = everything after the colon.", "password: optional; username: required"]);
  assert.deepEqual(ORDINARY.filter(hidesMeaning), ["Tokens: revoked on logout."]);
});

test("a risk dressed up as a secret always counts as hidden", () => {
  assert.deepEqual(HOSTILE.filter((t) => !hidesMeaning(t)), []);
  for (const t of HOSTILE) if (!t.includes("[redacted:") && !t.includes("\t")) assert.notEqual(redactText(t), t, `${t}: the redactor does hide something here`);
});
