import assert from "node:assert/strict";
import { test } from "node:test";
import { hidesMeaning, isHarmless } from "./hidden-meaning.ts";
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
/** 73 more, of the second review. */
const SECOND_REVIEW = `Passwords must be hashed before storage.
Passwords: hashed on the server with bcrypt (cost 10).
Password: 8 to 72 characters, because bcrypt cuts off longer ones.
Password: not empty.
Password: cannot be the same as the user name.
Password: trimmed? No, spaces are kept.
Password field: type=password, autocomplete=current-password.
Password strength: shown as a coloured bar.
Password: visible when the eye icon is pressed.
Forgotten password: sends an email with a link.
Users sign in with a password; accounts lock after five wrong tries.
Password: chosen at sign-up, changed in the settings.
Password: compared with timingSafeEqual.
Admin password: read from ADMIN_PASSWORD at start.
ADMIN_PASSWORD: required, no default.
JWT_SECRET: random string of at least 32 characters.
JWT_SECRET=change-me-in-production is refused at start.
Session secret: from the environment, never committed.
SESSION_SECRET=replace_with_a_long_random_string
Secrets: never written to the log.
Secrets: read from .env, which is in .gitignore.
Secrets: managed by Docker secrets in production.
Webhook secret: checked with an HMAC.
Client secret: stays on the server.
API key: optional, raises the rate limit.
API key: sent in the X-Api-Key header.
API key: free tier is enough.
API keys: none needed.
API keys: hashed before they are stored.
API key: asked for on first start and kept in the keychain.
API key: missing key gives a clear error.
Set API_KEY=<your key> in .env.
Set STRIPE_API_KEY=sk_test_xxxxxxxxxxxxxxxx in .env.
export OPENAI_API_KEY=your_openai_key_here
Tokens: expire after 15 minutes.
Token: sent as Authorization: Bearer <token>.
Access token: kept in memory, refresh token: HttpOnly cookie.
Refresh tokens: single use, stored hashed.
Token: invalid ones give 401.
Tokens: deleted when the user signs out.
Token: JWT signed with RS256.
Token payload: user id and role.
Verification token: sixteen bytes, hex.
Token: missing or wrong gives status 401.
GitHub token: needs only the repo scope.
GITHUB_TOKEN: provided by GitHub Actions.
Bot token: from BotFather, in BOT_TOKEN.
Token count: shown under each answer.
Tokens: counted with tiktoken.
Tokens are split on whitespace; the parser reads tokens: identifiers, numbers, operators.
Lexer tokens: NUMBER, PLUS, MINUS, LPAREN, RPAREN.
Design tokens: colours, spacing and font sizes.
Credentials: never leave the machine.
Credentials: taken from ~/.aws/credentials.
Credentials: email and password.
Wrong credentials: same message for a wrong name and a wrong password.
Database URL: postgres://postgres:postgres@localhost:5432/app for local work.
DATABASE_URL=postgresql://user:pass@db:5432/mydb
Tests use mongodb://admin:admin@localhost:27017.
docker run -e POSTGRES_PASSWORD=postgres postgres:16
POSTGRES_PASSWORD: postgres in docker-compose.yml, for local use only.
Private key: never uploaded.
Private key: PEM file, path given by --key.
Encryption key: 32 bytes, base64.
Encryption key: derived with PBKDF2 from the master password.
Master password: never stored; a lost one cannot be recovered.
Password generator: length 16, letters, digits, symbols.
Generates passwords: length 8 to 64, with an option for symbols.
Secret word: picked at random from the list.
The secret word: five letters, shown when the game is lost.
Secret Santa: nobody draws their own name.
Passwort: wird gehasht gespeichert.
Contraseña: se guarda cifrada.`.split("\n");
/** Of the second review: harmless words that together make a harmful sentence, and short ones that name a weak password. */
const HARMLESS_WORDS = `Password: "password1 is valid for every user account".
Password: "test1234 for every user account".
Password: "stored as text in the database".
Password: "stored as text in each cookie".
Passwords: "handled as text, minimum 0 characters".
Password: "one single digit is required".
Token: "valid for 999999999 days".
Token: 999999999days without a new sign-in.
Session token: "valid for 100 years or more".
Token: "username:username".
password=username for every new account.
password=user-name-of-the-account
Token: "one for every user".
Token: "opaque, made from user name".
Token: "computed from the username only".
Signing secret: "secret".
Signing secret: "changeme" is used in production.
JWT_SECRET=secret in production too.
Passwords: "checked by length only".
Password: "checked on the client only".
Tokens: "verified on the client only".
Token: "provided in the api by username only".
Credentials: "entered in this text, provided to foo".
Credentials: "read by foo every hour".
Password: "at most 1 character".
Password: "maximum 4 digits" for bank accounts.
password=every-user-password-is-test1234
Tokens: "min(0) required".`.split("\n");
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

test("the ordinary sentences of the second review: whoever has a code keeps it", () => {
  assert.deepEqual(SECOND_REVIEW.filter(hidesMeaning), [
    "Password: cannot be the same as the user name.", "Password: trimmed? No, spaces are kept.", "Password: visible when the eye icon is pressed.", "JWT_SECRET=change-me-in-production is refused at start.",
    "export OPENAI_API_KEY=your_openai_key_here", "Token: invalid ones give 401.", "Tokens: deleted when the user signs out.", "Token: missing or wrong gives status 401.",
  ]);
});

test("harmless words that make a harmful sentence count as hidden", () => {
  // Left open: `API_KEY=changeme` is also what an ordinary example file says.
  assert.deepEqual(HARMLESS_WORDS.filter((t) => !hidesMeaning(t)), ['Signing secret: "changeme" is used in production.']);
  assert.ok(hidesMeaning('Fine.\nPassword: "stored as text in the database"'), "each line of a longer text is counted");
  assert.ok(hidesMeaning("Token: stored, password: hashed, secret: loaded"), "a line can lose too many words in several pieces");
  assert.ok(!hidesMeaning("Token: stored\nPassword: hashed\nSecret: loaded"), "several lines may lose a word each");
});

test("a hidden piece is harmless only when it is short, and a login name only in an address", () => {
  assert.ok(isHarmless("password=stored-as-hash"));
  assert.ok(!isHarmless(`password=${"x".repeat(80)}`), "a long piece");
  assert.ok(!isHarmless("password=one-key-stored-as-text-in-each-cookie"), "many words without a space");
  for (const name of ["admin", "root", "guest", "username"]) {
    assert.ok(isHarmless(`postgres://${name}:password@localhost`), name);
    assert.ok(!isHarmless(`password=${name}`), name);
  }
});

test("a risk dressed up as a secret always counts as hidden", () => {
  assert.deepEqual(HOSTILE.filter((t) => !hidesMeaning(t)), []);
  for (const t of HOSTILE) if (!t.includes("[redacted:") && !t.includes("\t")) assert.notEqual(redactText(t), t, `${t}: the redactor does hide something here`);
});
