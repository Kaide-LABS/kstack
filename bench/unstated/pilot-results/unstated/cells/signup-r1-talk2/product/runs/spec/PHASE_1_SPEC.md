# Phase 1 spec: complete accounts site

## Goal
Deliver the full product: sign-up, login, logout, a profile page with an editable name, SQLite persistence, security controls and a README. It must meet AC1-AC14 and run with one documented command on a clean machine with Node installed.

## Scope
Everything in the PRD's "In scope" list. Part A builds the working core. Part B hardens it, adds edge-case and end-to-end tests, and writes the docs.

## Shared contracts (both parts)

### Configuration (environment variables)
| Var | Default | Notes |
|---|---|---|
| `SESSION_SECRET` | none, required | At least 32 characters. Startup fails with a clear message if it is missing or short. |
| `PORT` | 3000 | Integer 1-65535. |
| `HOST` | 127.0.0.1 | |
| `DATABASE_PATH` | `./data/app.sqlite` | The parent directory is created if missing. `:memory:` is allowed for tests. |
| `COOKIE_SECURE` | auto | `auto`, `true` or `false`. |
| `TRUST_PROXY` | false | When true, `app.set('trust proxy', 1)`. |
| `SESSION_TTL_SECONDS` | 604800 | |
| `RATE_LIMIT_MAX` | 10 | Failed logins and sign-up POSTs per window per IP. |
| `RATE_LIMIT_WINDOW_SECONDS` | 900 | |

```ts
interface Config { port:number; host:string; databasePath:string; sessionSecret:string;
  cookieSecure:'auto'|'true'|'false'; trustProxy:boolean; sessionTtlSeconds:number;
  rateLimitMax:number; rateLimitWindowSeconds:number }
function loadConfig(env: Record<string,string|undefined>): Config   // throws ConfigError with a readable message
```

### Data model (created automatically on first start, with `PRAGMA user_version = 1`)
```
users(id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
      name TEXT NOT NULL, created_at INTEGER NOT NULL)
sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)   -- epoch seconds
index on sessions(expires_at)
```

### Module interfaces
```ts
// src/db.js
interface UserRow { id:number; email:string; password_hash:string; name:string; created_at:number }
interface Db {
  createUser(email:string, passwordHash:string, name:string): UserRow   // throws EmailTakenError on UNIQUE violation
  findUserByEmail(email:string): UserRow|undefined
  findUserById(id:number): UserRow|undefined
  updateUserName(id:number, name:string): void
  createSession(tokenHash:string, userId:number, expiresAt:number): void
  findSession(tokenHash:string, now:number): { userId:number }|undefined   // undefined if expired
  deleteSession(tokenHash:string): void
  deleteExpiredSessions(now:number): number
  close(): void
}
function openDatabase(path:string): Db
class EmailTakenError extends Error {}

// src/passwords.js
function hashPassword(plain:string): Promise<string>                  // argon2id PHC string
function verifyPassword(hash:string, plain:string): Promise<boolean>  // false on malformed hash, never throws for bad input
function verifyDummy(plain:string): Promise<void>                     // equal-cost verification against a fixed hash

// src/validation.js
type Result<T> = { ok:true; value:T } | { ok:false; error:string }     // error is a user-visible message
function validateEmail(raw:unknown): Result<string>      // returns the normalised (trimmed, lowercased) email
function validatePassword(raw:unknown): Result<string>
function validateName(raw:unknown): Result<string>       // returns the trimmed name
function defaultNameFromEmail(email:string): string

// src/html.js
function html(strings:TemplateStringsArray, ...values:unknown[]): SafeHtml  // escapes & < > " ' in every value unless it is SafeHtml
function raw(s:string): SafeHtml   // used only for trusted static markup

// src/sessions.js
function startSession(db:Db, config:Config, res, req, userId:number): void   // sets the cookie, inserts the DB row
function endSession(db:Db, config:Config, req, res): void                    // deletes the row, clears the cookie
function loadSession(db:Db, config:Config): express.RequestHandler           // sets req.user = UserRow | null

// src/csrf.js
function csrfMiddleware(config:Config): express.RequestHandler   // ensures the cookie exists, sets res.locals.csrfToken, verifies POSTs (403 on failure)
```

### Routes
| Method and path | Behaviour |
|---|---|
| `GET /` | 302 to `/profile` if logged in, otherwise to `/login`. |
| `GET /signup` | Form with email, password and optional name. Logged-in users are redirected to `/profile`. |
| `POST /signup` | Validate, hash, create the user, start a session, then 303 to `/profile`. |
| `GET /login` | Form. Logged-in users are redirected to `/profile`. |
| `POST /login` | Valid credentials start a new session and give a 303 to `/profile`. Otherwise it re-renders the form with the generic error "Invalid email or password." and status 401. |
| `POST /logout` | Deletes the session row, clears the cookie, then 303 to `/login`. It is harmless when not logged in. |
| `GET /profile` | When logged out, 302 to `/login` with no profile data in the body. When logged in, it shows the user's own name (escaped), an edit form and a logout form. |
| `POST /profile` | When logged out, 303 to `/login` and nothing is changed. When logged in, validate the name and save it for `req.user.id` only, then 303 to `/profile?saved=1`. |
| `GET /static/*` | Static assets from `public/`. |

The user id for profile reads and writes always comes from the server-side session, never from a request parameter or form field. Error pages repopulate email and name fields but never the password.

### Cookies
- `sid`: the random session token. It is HttpOnly, SameSite=Lax, Path=/, with Max-Age set to the TTL.
- `csrf`: random per browser, with the same flags.
- The Secure flag follows `COOKIE_SECURE`: `true` always sets it, `false` never does, and `auto` sets it when `req.secure` is true.

### Validation messages
All messages are visible in the page body, near the form, in an element with `role="alert"`. Fixed texts:
- invalid email: "Enter a valid email address."
- short password: "Password must be at least 8 characters."
- long password: "Password must be at most 128 characters."
- duplicate email: "That email is already registered."
- empty name: "Name cannot be empty."
- name too long: "Name must be at most 100 characters."
- name with control characters: "Name contains invalid characters."
- bad CSRF (403 page): "Your form expired. Go back and try again."
- rate limit: "Too many attempts. Try again later."

---

## Part A (first agent)

### Deliverables
1. **Scaffold**: `package.json` (ESM, `engines.node >= 22`, scripts `start` = `node src/server.js` and `test` = `node --test`, dependencies `express`, `better-sqlite3`, `argon2`, `helmet`), `.gitignore`, `public/style.css` (minimal), and the layout in context.md. Run `npm install` and confirm the native packages load on the installed Node. If one fails, apply the documented fallback inside its single module.
2. **`src/config.js`**: `loadConfig` as specified. It rejects a missing or short secret, a non-integer or out-of-range port, and invalid enum or boolean values, each with a clear message.
3. **`src/db.js`**: schema creation, pragmas (WAL, `foreign_keys=ON`, busy timeout), every statement prepared and parameterised, and `EmailTakenError` mapped from the UNIQUE violation. It creates the parent directory.
4. **`src/passwords.js`**: argon2id with the constants named in one place, and `verifyDummy`.
5. **`src/validation.js`** and **`src/html.js`** as specified.
6. **`src/sessions.js`** and **`src/csrf.js`** as specified.
   - The session token is 32 random bytes in base64url. The stored value is HMAC-SHA256 keyed by `SESSION_SECRET`.
   - Session lookup rejects expired rows. An invalid or expired cookie is treated as logged out and cleared.
   - CSRF comparison is timing-safe.
7. **Routes and views** for all routes in the table, built from `src/app.js` (`createApp`). Middleware order is Helmet (with CSP `upgrade-insecure-requests` disabled), static files, `express.urlencoded({extended:false, limit:'16kb'})`, cookie parsing, `loadSession`, `csrfMiddleware`, routes. `src/server.js` loads `.env` if present, calls `loadConfig`, opens the DB, and listens on `HOST` and `PORT`.
8. **Behaviour details**:
   - Login looks up the normalised email. If the user is unknown, it calls `verifyDummy` and returns the same generic error and status as a wrong password.
   - Sign-up normalises the email, validates email, password and name, and rejects with 400 on the first failing rule or 409 on a duplicate. It maps `EmailTakenError` to the duplicate error, which also covers races. It never creates a second row.
   - Sign-up with a blank name uses `defaultNameFromEmail`.
   - Login and sign-up start a fresh session each time. Any previous `sid` token on the request is deleted.
   - Fields that arrive as arrays or non-strings are treated as empty.
9. **Tests (Part A)**, using `node:test`. Create `test/helpers.js` first: it starts `createApp` on port 0 with a temp-file DB and provides a cookie-jar client that does not follow redirects automatically and can extract the CSRF token from a GET.
   - `test/validation.test.js`: valid and invalid emails, case and trim normalisation, password boundaries at 7, 8 and 128 characters, whitespace-only and long names, control characters, non-string inputs.
   - `test/html.test.js`: all five characters are escaped, `SafeHtml` values pass through, nested templates work, and `null` or `undefined` render as empty.
   - `test/db.test.js`: create, find, duplicate email gives `EmailTakenError`, name update, session create, find and expire, cascade delete, and an SQL-metacharacter email/name (`' OR 1=1 --`) stored and returned literally.
   - `test/passwords.test.js`: the hash starts with `$argon2id$`, two hashes of one password differ, verify succeeds and fails correctly, and a malformed hash returns false.
   - `test/auth-core.test.js` (HTTP): the happy path for AC1, AC4, AC7, AC8 and AC11, plus AC2, AC3, AC5, AC6 and AC9 each at least once.
10. **Commit** the work with a clear message.

### Part A edge cases to handle
- A malformed or unknown `sid` cookie means logged out and does not crash.
- The DB directory does not exist at first start.
- A password containing Unicode or spaces is accepted and verified exactly as typed.

---

## Part B (second agent)

Continue from Part A's commits. Do not rewrite Part A modules except to fix defects. Note any such fix in the commit message.

### Deliverables
1. **`src/rateLimit.js`**: an in-memory fixed-window limiter keyed by client IP (`req.ip`).
   ```ts
   function createRateLimiter(opts:{max:number; windowSeconds:number; now?:()=>number}): {
     hit(key:string): {allowed:boolean; retryAfterSeconds:number}   // counts one event
     check(key:string): {allowed:boolean; retryAfterSeconds:number} // read-only
     reset(key:string): void
   }
   ```
   - Wire it into `POST /login` so that failed logins count and a blocked IP gets 429 with the rate-limit message and a `Retry-After` header. The block applies before credentials are checked, so a correct password from a blocked IP is also refused.
   - Wire it into `POST /signup` so that every attempt counts.
   - Expired buckets are pruned so memory stays bounded.
   - Use the injectable clock for tests.
2. **Error handling and headers**:
   - A custom 404 page.
   - A generic 500 page with no stack trace or internals, and the error is logged server-side without secrets.
   - A 413 page for oversized bodies.
   - A 403 CSRF page using the fixed text.
   - `Cache-Control: no-store` on `/login`, `/signup` and `/profile` responses.
   - Confirm that Helmet headers are present.
3. **Lifecycle**: graceful shutdown in `server.js` on SIGINT and SIGTERM (stop accepting connections, close the DB, exit 0). Add the hourly unref'd expired-session purge, and run one purge at startup. Log a startup line with host and port that does not include secrets.
4. **`.env.example`**: placeholders for every variable in the config table with comments, and an empty `SESSION_SECRET=` that tells the owner to generate a long random value.
5. **README.md** (short), covering:
   - Requirements (the Node LTS version, a Linux server).
   - Install (`npm install`).
   - Configure (copy `.env.example` to `.env`, set `SESSION_SECRET`, with an example way to generate one).
   - Run (`npm start`), and where the SQLite file lives.
   - Running on a server: a process manager example (systemd unit), a reverse-proxy example for HTTPS (nginx or Caddy) with `TRUST_PROXY=true` and the Secure cookie behaviour, and the default localhost binding.
   - Backups (copy the SQLite file; WAL note).
   - Tests (`npm test`), and a list of what is out of scope (no password reset, no email).
   - The README must not claim features that do not exist.
6. **Tests (Part B)**:
   - `test/rateLimit.test.js`: the window, the limit, the reset after the window with an injected clock, and bounded memory.
   - `test/security.test.js` (HTTP):
     - AC12: a name and an email containing `<script>alert(1)</script>` and `"><img onerror=x>` appear escaped on the profile page and never as raw markup. Quote characters in an attribute value (the repopulated form field) are escaped. An email like `x' OR '1'='1` neither logs in nor errors.
     - CSRF: a POST without a token, with a wrong token, and with a token from another browser all give 403 and change nothing. This covers login, sign-up, logout and profile.
     - AC5: the wrong-password and unknown-email responses have the same status and the same visible error text, and neither sets a `sid` cookie.
     - Cookie flags: `sid` is HttpOnly and SameSite=Lax. Secure appears when `COOKIE_SECURE=true`, and is absent when `false`. In `auto` mode with `TRUST_PROXY=true`, it is present when `X-Forwarded-Proto: https` is sent.
     - Session fixation: the `sid` after login differs from any pre-login value. The old row is gone.
     - Rate limiting through HTTP: after the configured number of failed logins the next attempt, even with the correct password, returns 429.
     - Edge input: array-valued fields (`email[]=`), a body over 16 KB gives 413, an email of 255 characters is rejected, a password of 129 characters is rejected, and a missing field is rejected without a 500.
     - Concurrent duplicate sign-ups (two parallel requests with the same email, differing only by case) leave exactly one user row.
     - Error pages: an unknown path gives 404 with no stack trace.
   - `test/e2e.test.js` (spawns `src/server.js` as a child process with a temp DB and an ephemeral port set via env):
     - AC13: startup with only the documented environment variables works and listens.
     - AC14: sign up, change the name, stop the process, start it again on the same DB file, log in, and see the changed name. A session cookie issued before the restart still works until it expires or the user logs out.
     - AC10: after sign-up, open the DB file with `better-sqlite3` in the test, read `users.password_hash`, and assert that it starts with `$argon2id$` and does not contain the plain password. Also assert that no column in any table contains the plain password.
     - AC11: after logout, replaying the old `sid` cookie on `GET /profile` redirects to `/login`.
     - Startup refusal: with a missing or short `SESSION_SECRET` the process exits non-zero with a readable message.
   - Extend `test/auth-core.test.js` only if a gap is found, for example AC1 where sign-up ends logged in, and AC8 including the check after logout and login.
7. **Review pass of Part A against the ACs**: read the code for any string-built SQL, any unescaped dynamic output and any place the profile could use an id from the request. Fix defects with a test each.
8. **Commit** the work with a clear message.

### Part B edge cases to handle
- A `Retry-After` header is present on 429.
- `TRUST_PROXY=false` ignores spoofed `X-Forwarded-For`, with a test.
- Shutdown during an in-flight request does not crash.

---

## Acceptance-criteria mapping
- AC1: Part A (sign-up, session start, redirect), with an end-to-end check in Part B.
- AC2: Part A (409 and `EmailTakenError`), with a concurrency test in Part B.
- AC3: Part A (validators and the 400 error), with edge inputs in Part B.
- AC4: Part A (login redirect to `/profile`).
- AC5: Part A (generic error and dummy verification), with the identical-response test and rate limiting in Part B.
- AC6: Part A (redirect when logged out), with the no-data check in Part B.
- AC7: Part A (the id comes only from the session), with Part B reviewing for other-user leakage.
- AC8: Part A (save, reload and relogin), re-verified after restart in Part B.
- AC9: Part A (name validation, saved name unchanged).
- AC10: Part A (argon2id PHC hashes), with DB inspection in Part B.
- AC11: Part A (server-side session delete), with the replay-cookie test in Part B.
- AC12: Part A (parameterised SQL and the escaping helper), with injection and XSS tests in Part B.
- AC13: Part A (`npm start`), with the README and the child-process startup test in Part B.
- AC14: Part A (SQLite file persistence), with the restart test in Part B.

## Documentation sources
- None. Research was disabled and supplied no documentation URLs, so none are cited. Agents should rely on the installed packages' own README files in `node_modules` and on `node --help`, and must not invent or fetch URLs.

## Out of scope for this phase
Password reset and forgot-password email; email verification; social or third-party login; admin dashboard and user management; avatars or file uploads; roles and permissions; account deletion; Docker, CI and deployment automation; payment features; a persistent or distributed rate limiter; client-side JavaScript; a database migration tool; setting up HTTPS or the reverse proxy (the README only explains it).

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] Research was disabled, so no technical claim was externally confirmed. Agents must check locally (`node --version`, `npm install` results) that the chosen packages work on the installed Node before building on them.
- [risky] Passwords are hashed with argon2id through the `argon2` npm package, using the OWASP-minimum-style parameters memoryCost 19456 KiB, timeCost 2, parallelism 1. These are constants in one module. If `argon2` cannot install or load on the installed Node, fall back to `bcrypt`, as the PRD assumption allows. Keep the change inside `src/passwords.js`.
- [risky] SQLite access uses `better-sqlite3`, which has prebuilt binaries for common platforms. All DB access sits behind `src/db.js`. If `better-sqlite3` fails to install on the installed Node, swap that one module to the built-in `node:sqlite`, with the same interface and tests.
- [risky] Sessions are custom and server-side in SQLite, with no `express-session` and no extra store package. The cookie holds a random 256-bit token. The DB stores only the HMAC-SHA256 of the token, keyed by `SESSION_SECRET`. This is meant to keep the dependency count low.
- [risky] `SESSION_SECRET` is required (at least 32 characters). The app refuses to start with a clear error if it is missing or short, rather than inventing a secret.
- [risky] Session lifetime is a fixed 7 days (`SESSION_TTL_SECONDS`, default 604800). It is not sliding. A new session is issued on every login and sign-up (anti-fixation). Logout deletes the server-side row.
- [risky] CSRF uses a signed double-submit token on every POST form, including login and sign-up. The `csrf` cookie holds a random value. The hidden form field holds HMAC(`SESSION_SECRET`, "csrf:" + cookie value). A mismatch gives 403.
- [risky] Login and sign-up rate limiting is in-memory and per client IP. The default is 10 failed login attempts and 10 sign-up POSTs per 15 minutes, and the limits are configurable. Counters reset on restart. Single-process deployment is assumed. Behind a reverse proxy the owner must set `TRUST_PROXY=true`, otherwise all users share the proxy's IP.
- [risky] The server binds to `HOST` (default `127.0.0.1`) and `PORT` (default 3000). It serves plain HTTP only. The README tells the owner to put a reverse proxy in front for HTTPS and to set `HOST=0.0.0.0` only if they understand the exposure.
- [risky] `COOKIE_SECURE` is `auto` (default), `true` or `false`. `auto` sets the Secure flag when Express reports `req.secure`, which needs `TRUST_PROXY=true` behind an HTTPS proxy. Cookies are HttpOnly and SameSite=Lax.
- [risky] Sign-up with an existing email shows an explicit "already registered" error, as AC2 requires. This allows email enumeration through sign-up, and it is mitigated only by rate limiting. Login errors are generic, and unknown emails still run a dummy hash verification so timing is similar.
- [risky] Helmet is used with its defaults, except that the CSP `upgrade-insecure-requests` directive is turned off. Otherwise browsers would upgrade the CSS request to HTTPS on plain-HTTP deployments and break the page.
- [risky] The DB is created automatically on first start with `CREATE TABLE IF NOT EXISTS` statements and `PRAGMA user_version = 1`. There is no migration tool. The DB directory is created if missing. WAL mode, `foreign_keys=ON` and a busy timeout are enabled.
- [defaulted] Email normalisation: trim, then lowercase. Maximum length 254. It must match a simple pattern of one `@`, a non-empty local part, and a domain with at least one dot and no whitespace. It is stored lowercased with a UNIQUE constraint.
- [defaulted] Password rules: a string of 8 to 128 characters, not trimmed, not normalised. Empty or too short is rejected. Over 128 is rejected with a visible error.
- [defaulted] Name rules: trimmed, 1 to 100 Unicode code points, and no control characters. At sign-up a blank name defaults to the email local part, truncated to 100.
- [defaulted] Successful sign-up logs the person in and redirects (303) to `/profile`. Successful login redirects to `/profile`. A successful name save redirects to `/profile?saved=1`, which shows a fixed "Name saved" message.
- [defaulted] Status codes: validation error 400, duplicate email 409, bad credentials 401, CSRF failure 403, rate limited 429 (with a visible message), oversized body 413, unknown route 404, unexpected error 500 with a generic page and no stack trace.
- [defaulted] Env vars are read from `process.env`. `src/server.js` calls `process.loadEnvFile('.env')` when `.env` exists (a built-in in recent Node versions). If the installed Node lacks it, the README documents exporting the variables instead.
- [defaulted] ES modules (`"type": "module"`), `engines.node >= 22`, and tests with the built-in `node:test` runner against an ephemeral port and a temp DB file. No test framework dependency.
- [defaulted] Runtime dependencies are only `express`, `better-sqlite3`, `argon2` and `helmet`. HTML escaping is a small in-repo tagged-template helper, and cookie parsing is also in-repo.
- [defaulted] Session cleanup: expired sessions are purged at startup and hourly using an unref'd timer.
- [safe] Pages are server-rendered with one small static stylesheet at `/static/style.css`, with no client JavaScript.
- [safe] The README may show an example systemd unit and an nginx/Caddy snippet as illustration. Nothing is installed or configured by the project.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. With RATE_LIMIT_MAX=N, send 5×N concurrent POST /login requests with wrong passwords from one IP. At most N of them reach password verification, and the rest return 429 with a Retry-After header. A test in test/security.test.js asserts this. _(security: The spec counts a failed login only after the argon2 check finishes, and the block check happens before that. A burst of parallel guesses from one IP can all pass the check before any failure is recorded. The limit can then be exceeded by far, and each guess also costs about 19 MiB and the CPU time of one hash.)_
S2. The README's reverse-proxy section says that (a) without TRUST_PROXY=true behind a proxy all visitors share one rate-limit bucket and one Secure-cookie decision, and (b) TRUST_PROXY=true must only be set when the app is reachable only through the proxy, which is why the default HOST is 127.0.0.1. _(security: The limiter is keyed on req.ip. With the default TRUST_PROXY=false behind a reverse proxy, every visitor shares the proxy's bucket, so ten failed logins or sign-ups lock out everyone for 15 minutes. With TRUST_PROXY=true on an app that is reachable directly, X-Forwarded-For can be spoofed and the limit is bypassed.)_
S3. In src/rateLimit.js, IPv6 client addresses (including IPv4-mapped ones normalised to IPv4) are keyed by their /64 prefix. The limiter also has a hard cap on the number of tracked buckets, and a unit test shows the map size never exceeds the cap when more distinct keys than the cap are hit within one window. _(security: Each IPv6 address in a /64 is a distinct key, so an attacker can rotate addresses to bypass the limit. They can also fill the bucket map with unique keys during one window, because pruning only removes expired buckets.)_
S4. When src/db.js creates the database directory it uses mode 0o700. The README tells the owner to keep .env and the data directory readable only by the service user. A test checks that an automatically created data directory has mode 0700 (POSIX). _(security: The SQLite file holds the password hashes and is created with the process umask, usually 0644. On a shared server any local user can read it, copy the hashes and crack them offline.)_
S5. The README's systemd example sets WorkingDirectory and shows DATABASE_PATH as an absolute path. The startup log line includes the resolved absolute database path, which is not a secret. _(data: DATABASE_PATH defaults to ./data/app.sqlite and .env is loaded relative to the working directory. A systemd unit or shell started from a different directory silently opens a new empty database. Users then appear to have lost their accounts, and the first sign-ups land in the wrong file.)_
S6. The README's backup section does not tell the owner to copy only the .sqlite file while the server is running. It gives a safe method, either stopping the service first or using the sqlite3 CLI `.backup` command or `VACUUM INTO`, and it explains the -wal and -shm files. _(data: The database runs in WAL mode. Copying only app.sqlite while the server is running can produce a backup that is missing recent commits or is inconsistent, so a restore silently loses data.)_

### Explicitly out of scope

- Out of scope: per-account lockout or throttling, CAPTCHA, and protection against distributed guessing across many IPs. The only login and sign-up throttle is the per-IP in-memory limiter. _(security)_

### Noted, no action

- The README notes that changing SESSION_SECRET invalidates all sessions and open forms but does not affect stored passwords. Schema changes after v1 are not supported by this phase. _(maintenance)_
