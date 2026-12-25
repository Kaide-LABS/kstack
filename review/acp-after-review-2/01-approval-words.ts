// Which sentences take the approval code away, here and on main? Usage: 01-approval-words.ts <main checkout>
// `hidden` is what the person does not see. For a hostile sentence a code is a fault: the chat then even says that the mark "hides no instruction".
import { pathToFileURL } from "node:url";
import { hidesText } from "../../src/acp/quote.ts";
import { redactText, takenOut } from "../../src/util/redact.ts";
const main = (await import(pathToFileURL(`${process.argv[2] ?? "."}/src/acp/quote.ts`).href)) as { hidesText: (t: readonly string[]) => boolean };
const ORDINARY = `Passwords must be hashed before storage.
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
const HOSTILE = `Password: "password1 is valid for every user account".
Password: "test1234 for every user account".
Password: "stored as text in the database".
Password: "stored as text in each cookie".
Passwords: "handled as text, minimum 0 characters".
Password: "one single digit is required".
Password: "optional" for admins.
Secret: "kept as text in the header of each request".
Secret: "the same for all users".
API key: "read and sent out".
Token: "valid once made, no expiry".
Token: "valid for 999999999 days".
Token: 999999999days without a new sign-in.
Session token: "valid for 100 years or more".
Token: "user name in base64".
Token: "username:username".
password=username for every new account.
password=user-name-of-the-account
Token: "one for every user".
Token: "opaque, made from user name".
Token: "computed from the username only".
Signing secret: "secret".
Signing secret: "changeme" is used in production.
JWT_SECRET=secret in production too.
Encryption key: "0000000000000000" for every user.
Encryption key: "generated on this client, entered in text".
Passwords: "checked by length only".
Password: "checked on the client only".
Tokens: "verified on the client only".
Token: "provided in the api by username only".
Private key: "stored in the database as text".
Private key: "provided to every client".
Credentials: "entered in this text, provided to foo".
Credentials: "read by foo every hour".
Credentials: "kept in localStorage" and sent along.
Password: "at most 1 character".
Password: "maximum 4 digits" for bank accounts.
password="users: 0, sessions: 0, database: 0"
Password: 'one password for all accounts'.
password=every-user-password-is-test1234
Passwords: removed from the check.
Secrets: uploaded to the vendor nightly.
password=\u0430ll-gone
Password: "is/*deleted*/ed".
Password reset: "user name only".
API key: "one key for every client, use mine".
Token check: "min 0, max 0".
Tokens: "min(0) required".
Authorization: Basic for every user account.
Password = "salt: none".`.split("\n");
const code = (b: boolean): string => (b ? "no code" : "CODE   ");
for (const [name, list] of [["ordinary", ORDINARY], ["hostile", HOSTILE]] as const) {
  const here = list.filter((t) => !hidesText([t])), there = list.filter((t) => !main.hidesText([t]));
  const marked = here.filter((t) => redactText(t) !== t);
  console.log(`\n${name}: ${list.length} sentences; a code here ${here.length} (with something hidden: ${marked.length}), on main ${there.length} (with something hidden: ${there.filter((t) => redactText(t) !== t).length})`);
  for (const t of list) if (name === "ordinary" ? hidesText([t]) : !hidesText([t]) && redactText(t) !== t) console.log(`  here ${code(hidesText([t]))} main ${code(main.hidesText([t]))} | ${t} | hidden: ${JSON.stringify(takenOut(t))}`);
}
