# Phase 1 spec: complete accounts-and-profile site

## Goal
Deliver the whole app. Visitors can sign up, log in and out, view their profile and edit their display name. Data is in SQLite with safe defaults. The owner can start it with a documented command on a clean machine with Node installed.

## Scope
Everything in the PRD "In scope" list, defined below and split between two agents. Both agents must:
- Run only the tests for the files they change, plus tests of modules that depend on them. OSA runs the full suite once per code state.
- Finish with at least one real commit.
- Never read, print or commit the real `.env` or `data/`.
- Treat the repo state at the start as given. Part B continues from Part A's commits.

## Shared contracts

### Routes
| Method and path | Behaviour |
|---|---|
| `GET /` | Logged out: landing page linking to `/signup` and `/login`. Logged in: 302 to `/profile`. |
| `GET /signup`, `GET /login` | Form page. Logged in: 302 to `/profile`. |
| `POST /signup` | Fields `email`, `password`, `name` (optional), `_csrf`. |
| `POST /login` | Fields `email`, `password`, `_csrf`. There is never a `next` parameter. |
| `POST /logout` | Needs a CSRF token. Deletes the session row, clears the `sid` cookie (same attributes, Max-Age 0), rotates the `csrf` cookie and 303s to `/login`. With no session it still 303s to `/login` after a valid CSRF check. `GET /logout` is 404 and does not log out. |
| `GET /profile` | No valid session: 302 to `/login` with no profile data in the body. Otherwise shows the user's own name and email, an edit form, a logout form and any flash message. |
| `POST /profile` | Field `name`, `_csrf`. Order: auth gate (no session gives 302 to `/login`, even without a token), then CSRF, then validation. Success updates the name, sets the flash "Name updated." and 303s to `/profile`. |
| `GET /static/*` | Serves `public/` only, with no directory listing. |

Every other route returns the friendly 404 page.

**POST /signup order:**
1. A logged-in user gets 303 to `/profile` and the body is not processed. This runs before CSRF.
2. CSRF.
3. Validate email, then password, then name. Only the first error is shown.
4. If the normalised email exists, return 409.
5. Hash the password (503 if the hash queue is full).
6. Insert. A UNIQUE violation also gives 409.
7. Delete any session row named by an incoming `sid` cookie, create a new session, set the cookie, rotate the `csrf` cookie and 303 to `/profile`.

**POST /login order:**
1. A logged-in user gets 303 to `/profile` and nothing is processed. This runs before CSRF.
2. CSRF (403, not counted).
3. Limiter check (429 with `Retry-After`, not counted). It uses the IP key and, when the normalised email is non-empty and well-formed, the pair key. If the email is empty or malformed, only the IP key is checked.
4. If the email is malformed or empty, or the password is empty: return the generic error, and count one failure against the IP key only.
5. Look up the user by email only, with a bound parameter. Unknown email: `verifyDummy`, then count a failure against the pair and the IP, and return the generic error.
6. Wrong password: the same counting and the same generic error.
7. Success: clear that pair's counter (the IP counter is untouched), delete any session row named by an incoming `sid`, create a new session, rotate the `csrf` cookie and 303 to `/profile`.

A 503 busy response is never counted. Part A wires these steps to a limiter seam with a no-op limiter. Part B supplies the real one.

### Data shapes
```
users(id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL)
sessions(id_hash TEXT PRIMARY KEY,           -- sha256 hex of SID
         user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         created_at INTEGER NOT NULL,
         expires_at INTEGER NOT NULL,        -- epoch ms
         flash TEXT)
INDEX on sessions(expires_at). PRAGMA user_version = 1.
```
Pragmas on every open: `journal_mode=WAL`, `busy_timeout=5000`, `foreign_keys=ON`, `synchronous=NORMAL`.

### Module interfaces
```ts
type Result<T> = { ok: true; value: T } | { ok: false; error: string };
interface Logger { info(m: string): void; warn(m: string): void; error(m: string, err?: unknown): void }

// config.js
interface Config { nodeEnv: string; host: string; port: number; dbPath: string;
  sessionSecret: string; trustProxy: false | number;
  cookieSecure: 'auto' | boolean;            // from COOKIE_SECURE
  hashConcurrency: number; hashQueueMax: number;   // defaults 2 and 16
  sessionTtlMs: number /* 7 days */ }
loadConfig(env: Record<string,string|undefined>, logger?: Logger): Config   // throws ConfigError

// db.js
openDb(path: string, logger?: Logger): Database   // ':memory:' allowed
class DbVersionError extends Error {}

// validation.js (non-string input is treated as "")
normalizeEmail(raw: unknown): string
validateEmail(normalized: string): Result<string>
validatePassword(raw: unknown): Result<string>   // never trims
validateName(raw: unknown): Result<string>       // returns the trimmed value
defaultNameFromEmail(normalized: string): string

// password.js
const ARGON2_PARAMS = { memoryCost: 19456, timeCost: 2, parallelism: 1 }   // argon2id
interface PasswordService {
  hash(plain: string): Promise<string>;                  // argon2id encoded string
  verify(hash: string, plain: string): Promise<boolean>; // false on malformed hash
  verifyDummy(plain: string): Promise<void>;             // same params, lazily built, same queue
}
createPasswordService(opts?: { concurrency?: number; maxQueue?: number }): PasswordService
class BusyError extends Error { code: 'HASH_BUSY' }      // thrown when running + queued is full

// users.js
interface User { id: number; email: string; name: string; passwordHash: string; createdAt: number }
findByEmail(db, normalizedEmail): User | undefined
findById(db, id): User | undefined
create(db, u: { email: string; passwordHash: string; name: string; now: number }): User  // throws DuplicateEmailError
updateName(db, id: number, name: string): void

// sessions.js
createSession(db, userId, now, ttlMs): { sid: string; idHash: string; expiresAt: number }
getSession(db, sid, now): { userId: number; idHash: string; flash: string | null } | null
setFlash(db, sid, msg): void
takeFlash(db, sid): string | null
destroySession(db, sid): void
purgeExpired(db, now): number

// csrf.js
computeCsrfToken(secret: string, csrfCookie: string, sessionIdHash: string | null): string
// null => "anon" context; otherwise "session" context. The two use distinct domain-separation prefixes.

// rateLimit.js
interface RateLimiter {
  check(ip: string, email: string | null): { allowed: true } | { allowed: false; retryAfterSec: number };
  recordFailure(ip: string, email: string | null): void;  // email null => IP key only
  clearPair(ip: string, email: string): void;
}
createNoopLimiter(): RateLimiter                           // Part A
createRateLimiter(o: { max: number; ipMax: number; windowMs: number; maxEntries: number;
                       now: () => number }): RateLimiter   // Part B
ipKey(ip: string): string                                  // IPv6 -> /64; ::ffff:a.b.c.d -> a.b.c.d

// app.js
createApp(opts: { config: Config; db: Database; logger?: Logger; now?: () => number;
  rateLimit?: { max?: number; ipMax?: number; windowMs?: number; maxEntries?: number };
  passwords?: PasswordService }): express.Express

// server.js
start(config: Config, deps?: { logger?: Logger; now?: () => number; passwords?: PasswordService }):
  Promise<{ server: http.Server; db: Database; close(): Promise<void> }>
installShutdown(handle: { close(): Promise<void> },
  opts?: { logger?: Logger; exit?: (code: number) => void; forceMs?: number; proc?: NodeJS.Process }):
  (signal: string) => Promise<void>
```

### Validation rules
- **Email:** trim, then lowercase. At most 254 characters, with exactly one `@`, a non-empty local part, and a domain containing a dot with no empty labels. No code point in `\p{Z}`, `\p{Cc}`, `\p{Cf}` or `\p{Default_Ignorable_Code_Point}`. No deliverability check. Quotes and `+` are allowed.
- **Password:** 8 to 128 code points. Spaces and Unicode are allowed, and it is never trimmed or truncated.
- **Name:** trim, then in this order:
  1. No visible character gives "Name is required." A visible character is one that is not in `\p{Z}`, `\p{Cc}`, `\p{Cf}`, `\p{Default_Ignorable_Code_Point}` and is not U+2800.
  2. More than 100 code points gives the length error.
  3. Any `\p{Cc}` or bidi control (U+061C, U+200E, U+200F, U+202A-U+202E, U+2066-U+2069) gives "Name contains invalid characters."
- ZWJ and ZWNJ next to visible text are allowed.
- At sign-up, a name that fails only with "Name is required." falls back to `defaultNameFromEmail`: the local part truncated to 100 code points, or "User" if that fails name validation. On the profile edit form the same input is an error.

### Message strings (exact; tests assert them)
```
Enter a valid email address.
Password must be at least 8 characters.
Password must be at most 128 characters.
That email is already registered.
Name is required.
Name must be 100 characters or fewer.
Name contains invalid characters.
Incorrect email or password.                         (identical for unknown email, wrong password, malformed or empty input)
Too many attempts. Please try again later.           (429, with Retry-After seconds)
Your form expired or was invalid. Go back and try again.   (403)
The server is busy. Please try again shortly.        (503, Retry-After: 5)
Name updated.
```

### Status codes and form behaviour
- Validation errors and bad credentials return 422 with the form re-rendered. Duplicate email returns 409. CSRF failure returns 403. A body over 10 KB returns 413. Hash queue full returns 503. All are friendly HTML pages, never raw JSON.
- A missing or non-urlencoded body is treated as empty fields. Repeated fields (arrays) are treated as "".
- Email and name inputs are repopulated. The password input never is.
- Forms use `<label>`, `required`, `type=email` or `password`, and `autocomplete` of `email`, `new-password` (sign-up) or `current-password` (log-in).
- Pages have `<title>`, a viewport meta tag and the shared `/static/style.css`.
- On a failed profile edit the heading still shows the saved name and the input holds the submitted value.

### Security behaviour
- **Session cookie:** name `sid`, HttpOnly, SameSite=Lax, Path=/, Max-Age 604800, absolute expiry. The SID is 32 random bytes, base64url. A new SID is issued on every login and sign-up. An expired session, or one whose user no longer exists, counts as logged out.
- **CSRF cookie:** `csrf`, random value, HttpOnly, SameSite=Lax, Path=/, Max-Age 604800. It is set on any page that renders a form if absent, and rotated on sign-up, login and logout. The hidden `_csrf` field is `computeCsrfToken(secret, cookie, sessionIdHash or null)`. Authenticated requests use the session-bound form and logged-out requests use the anon form. Comparison is constant-time. Sign-up, login, logout and profile POSTs all verify it.
- **Secure flag (both cookies):** when `cookieSecure` is `'auto'` it equals `req.secure`. Otherwise it equals the configured boolean. In production with `trustProxy=false` and `cookieSecure='auto'`, `loadConfig` logs a warning saying cookies will not be Secure behind an HTTPS proxy unless `TRUST_PROXY` or `COOKIE_SECURE=true` is set. A production `COOKIE_SECURE=false` also logs a warning.
- **Headers:** Helmet defaults with a CSP that blocks inline script. `upgrade-insecure-requests` and HSTS are disabled. `Cache-Control: no-store` goes on all dynamic responses. `x-powered-by` is disabled. `trust proxy` comes from config. Body parsing is `express.urlencoded({extended:false, limit:'10kb'})` only.
- **Hashing:** explicit `ARGON2_PARAMS` with argon2id. Hash, verify and dummy verify share one concurrency cap and queue.
- **Database file:** on POSIX, `openDb` creates a missing parent directory as 0700 and a missing file as 0600. It does not change the permissions of existing paths, and it warns if an existing file is group- or world-readable. `openDb` reads `user_version` first, throws `DbVersionError` if it is above 1 without writing anything, and only then sets pragmas and creates the schema.
- **Config warnings:** outside production a missing `SESSION_SECRET` gives a random per-process secret and a logged warning.
- **Errors:** the 500 page shows no stack trace or SQL. The server logs the error message but never request bodies, cookies or secrets.

## Part A (first agent)
Build the working core, shutdown handling, a README skeleton and the core tests.

**Deliverables**
1. `package.json` with `engines.node >=22.12.0`, scripts `start` (`node --env-file-if-exists=.env src/server.js`) and `test` (`node --test`). Dependencies: express, better-sqlite3, argon2, ejs, helmet, cookie-parser. The lockfile is committed. Also `.gitignore` (`node_modules`, `.env`, `data/`, `*.db*`) and `.env.example` with placeholders only (`SESSION_SECRET=replace-with-a-long-random-string`, `PORT`, `HOST`, `DB_PATH`, `NODE_ENV`, `TRUST_PROXY`, `COOKIE_SECURE`, `HASH_CONCURRENCY`, `HASH_QUEUE_MAX`).
2. `config.js`:
   - Defaults are PORT 3000, HOST 127.0.0.1 and DB_PATH `./data/app.db`.
   - PORT must be an integer from 1 to 65535.
   - TRUST_PROXY is unset, `false`, `0` or a positive integer. Anything else is an error.
   - COOKIE_SECURE is `auto`, `true` or `false`.
   - HASH_CONCURRENCY and HASH_QUEUE_MAX are positive integers.
   - In production a missing, short (<32) or placeholder SESSION_SECRET throws a `ConfigError` naming `SESSION_SECRET`.
   - The warnings described under Security behaviour.
3. `db.js` with the user_version guard and file modes. `users.js` and `sessions.js` per the contracts. `create` surfaces a UNIQUE violation as `DuplicateEmailError`.
4. `validation.js` and `password.js` per the contracts. `ARGON2_PARAMS` is explicit, and the dummy hash is built with the same parameters. The service has a concurrency cap and a bounded queue, and throws `BusyError` when full. If bcrypt is substituted, document it.
5. `csrf.js` and the `app.js` stack: Helmet, cookie-parser, body parser, no-store, static, session loader, CSRF. Then `routes/` following the POST orders above, and EJS views with minimal `public/style.css`. User data is output only with `<%= %>`. `rateLimit.js` contains the `RateLimiter` interface and `createNoopLimiter`, and the login route calls the limiter at the specified steps. `BusyError` maps to the 503 page.
6. Error handling: friendly 404, 403, 413, 500 and 503 pages through `error.ejs`, with no internals leaked.
7. `server.js`:
   - `start()` opens the database and listens. It runs `purgeExpired` once at startup and then on an unref'd hourly timer.
   - `close()` stops accepting connections, closes idle connections, clears the timer and closes the database.
   - `installShutdown` handles SIGTERM and SIGINT by calling `handle.close()`. It exits 0 on success, and also exits 0 if the database close error is logged. A forced exit after `forceMs` (default 10000) logs a message and exits with code 1.
   - The module runs `start` and `installShutdown` when invoked directly, and logs the listening address.
8. `README.md` skeleton with:
   - Requirements: the Node version, and build tools only if no prebuilt binary exists for argon2 or better-sqlite3.
   - Install steps.
   - The config variables table, including `SESSION_SECRET` generation advice.
   - The exact start command.
   - The database file location.

**Part A tests**
- `helpers.js` starts the app on port 0 with a temp-dir SQLite file and an explicit test config with a fixed secret. It provides a fetch client with a cookie jar (`redirect:'manual'`, using `getSetCookie()`), a form-token extractor, an optional `X-Forwarded-For` setter and a cleanup function.
- Unit tests:
  - **`config`:** defaults, production refusal naming `SESSION_SECRET`, invalid PORT, TRUST_PROXY, COOKIE_SECURE and HASH_* values, the non-production random-secret warning, and the production no-trust-proxy `Secure` warning.
  - **`validation`:**
    - Email at 254/255 characters.
    - Password at 7/8/128/129 code points.
    - Name at 100/101.
    - Whitespace-only, control-character and array-valued input.
    - Invisible-only names (U+200B, U+3164, U+2800, U+202E alone, and mixes of them) give "Name is required.".
    - A bidi control mixed with visible text gives "Name contains invalid characters.".
    - A ZWJ/ZWNJ name with visible text passes.
    - `defaultNameFromEmail` fallback to "User".
  - **`password`:**
    - The hash starts with `$argon2id$`.
    - m, t and p parsed from the encoded hash equal `ARGON2_PARAMS`, for both a real hash and the dummy hash.
    - Two hashes of one password differ.
    - `verify` returns false on a malformed hash.
    - With `concurrency` 1 and `maxQueue` 1, the third simultaneous call rejects with `BusyError`, and later calls work again.
  - **`sessions`:** create, get, expire, destroy and purge with an injected clock.
  - **`db`:**
    - Schema idempotence when called twice on one file.
    - `user_version` is 1.
    - A file with `user_version` 2 throws `DbVersionError` and is not modified.
    - On POSIX, a created directory is 0700 and a created file is 0600, and existing permissions are untouched.
- `shutdown.test.js`: `installShutdown` with injected `exit` and small `forceMs`:
  - A normal close exits 0.
  - A close that never resolves exits 1 with a logged message.
  - A close that throws is logged and exits 0.
- `csrf.test.js` (AC1-AC4, AC8, AC11 safety):
  - For each of the four POST routes, a missing, tampered or other-cookie token gives 403 with the friendly page and no side effect.
  - An authenticated POST `/profile` or `/logout` using a valid logged-out (anon) token and matching cookie gives 403.
  - A token from another session gives 403.
  - The `csrf` cookie has Max-Age 604800 and its value changes after login, sign-up and logout.
  - A logged-in POST to `/login` or `/signup` gives 303 to `/profile` without a token and has no side effect.
- `auth-flow.test.js` (happy paths over HTTP):
  - Sign-up logs in and lands on `/profile` (AC1).
  - Log out, then `/profile` redirects to `/login` (AC6, AC11).
  - Log in reaches `/profile` (AC4).
  - Edit the name and reload (AC8).
  - Log out and in again, and the new name persists (AC8).
  - Two users each see only their own name (AC7).
  - A blank sign-up name defaults to the email local part.

## Part B (second agent)
Continue from Part A's commits. Add the real limiter, test the edge cases and finish the docs.

**Deliverables**
1. `rateLimit.js`: `createRateLimiter` and `ipKey`, wired as the default limiter in `createApp` (overridable via `opts.rateLimit`, with the shared injectable clock).
   - Counters are fixed windows that start at the first failure.
   - Defaults: pair 10 failures, IP 50 failures, 15-minute window, 10,000 entries per table.
   - A key at or over its limit gives `allowed:false` with `retryAfterSec` of at least 1.
   - There is no standalone per-email key.
   - `recordFailure` with a null email counts the IP key only.
   - `clearPair` removes only the pair counter.
   - When a table is full: drop expired entries first, then drop the oldest entries still below the limit. If every entry is at or over the limit, `check` for an unseen key returns not allowed until an entry expires (fail closed). Never evict a blocked entry to make room.
   - `ipKey` maps IPv6 to its /64 prefix and IPv4-mapped IPv6 to the IPv4 address.
   - Wiring: a 429 returns the message and a `Retry-After` header without verifying the password.
2. `README.md` completion, adding to Part A's skeleton:
   - **Reverse proxy and HTTPS:** TRUST_PROXY, COOKIE_SECURE and the Secure cookie, the warning that a missing TRUST_PROXY makes all clients share one IP so the limiter can lock everyone out, and setting HSTS at the proxy. Include a sample systemd unit and a Caddy or nginx snippet as text only.
   - **Persistence and backup:** one SQLite file in WAL mode. Back up while the app is stopped and copy the `-wal` and `-shm` files too, or use `VACUUM INTO` or the `sqlite3` shell's `.backup` for an online copy. Verify the chosen method against the installed SQLite. Say the data directory is created 0700 and the file 0600. Say WAL needs a local filesystem, not NFS.
   - **Limiter:** per IP+email and per IP only, in memory, reset on restart, single-instance only. Many-IP attacks on one email are only slowed by argon2, and this is deliberate.
   - **Other notes:**
     - A double-click on sign-up can show "already registered" even though the account was created.
     - There is no password reset, email verification or account deletion.
     - The hash concurrency cap returns 503 when busy.
     - Any library substitution made.
3. Fix anything found while writing the tests below.

**Part B tests** (AC IDs noted)
- `rateLimit.test.js` (unit, injected clock):
  - Fixed window and expiry.
  - Pair and IP independence.
  - Null email counts IP only.
  - `clearPair` leaves the IP counter.
  - `ipKey` for IPv6 /64 and IPv4-mapped.
  - With a tiny `maxEntries`, expired entries are evicted first, below-limit entries are evicted oldest first, blocked entries are never evicted, and a full table of blocked entries denies unseen keys.
- `signup.test.js`:
  - A duplicate email in a different case with surrounding spaces gives 409 with "That email is already registered." and one DB row (AC2).
  - Two concurrent identical sign-ups give one 303 and one 409, never a 500, and one row (AC2).
  - A malformed email, a 7-character password, an empty password and a 129-character password each give 422 with the right message and no row (AC3).
  - A bad email and a short password together show only the email error, and a bad password and a bad name together show only the password error (AC3).
  - Repeated form fields do not cause a 500 (AC3).
  - A blank or invisible-only sign-up name falls back to the email local part.
  - A full hash queue gives 503 with `Retry-After`, using an injected small `PasswordService` (AC13 robustness).
- `login.test.js`:
  - Wrong password and unknown email give identical status and message and no `sid` cookie (AC5).
  - Malformed or empty input gives the same generic error.
  - A wrong-password login does not grant `/profile` access (AC5).
  - An unknown-email login calls `verifyDummy`, checked with an injected spying `PasswordService`.
  - Limiter tests use `TRUST_PROXY=1` and `X-Forwarded-For` to fake IPs:
    - After the configured failures from one IP for one email, the next attempt gets 429 with `Retry-After` even with the correct password, and the password is not verified.
    - After 10 bad guesses from IP X against an email, that email's real owner can still log in from IP Y.
    - The per-IP cap (small `ipMax`) blocks one IP using many emails.
    - Malformed or empty emails count against the IP only and never against a pair.
    - CSRF failures and 503s are not counted.
    - A success clears that pair's counter.
    - An injected clock expires the window.
- `profile.test.js`:
  - A logged-out `GET /profile` and `POST /profile` redirect to `/login` with no name or email in the body (AC6).
  - The user ID and email cannot be forced via query string or form fields (AC7).
  - Empty, whitespace-only, invisible-only (U+200B, U+3164, U+202E), 101-character and control-character names return 422. The saved name is unchanged, verified by reload and by DB, and the heading still shows the saved name (AC9).
  - A reload after a successful edit does not resubmit it (303, then a GET with the flash shown once) (AC8).
  - A deleted user with a live session is treated as logged out (AC6).
- `logout.test.js` (AC11):
  - After `POST /logout` the old cookie value fails on `/profile`.
  - The session row is gone.
  - `GET /logout` is 404 and does not log out.
  - A missing CSRF token on logout gives 403.
  - Authenticated responses have `Cache-Control: no-store`.
  - **Session expiry:** after an injected 7 days plus 1 ms the session is rejected and `/profile` redirects to `/login`.
- `security.test.js`:
  - A name of `<script>alert(1)</script>` and one of `"><img src=x onerror=alert(1)>` appear escaped in the body, `<title>` and the input attribute, never raw (AC12).
  - The CSP header is present, and no template contains an inline `<script>` (AC12).
  - **Static SQL scan (AC12):** the scan walks `src/**/*.js` and extracts the complete argument expression of every `.prepare(`, `.exec(` and `.pragma(` call, including multi-line ones. It fails unless the argument is a single plain string literal (a template literal without `${` counts), or an identifier bound by a same-file `const` to such a literal.
  - **Runtime injection check (AC12):** sign up with `o'brien+x@example.com` and log in with `' OR 1=1 --`. Check that the tables are intact and the login is rejected.
  - Cookie flags: `HttpOnly; SameSite=Lax; Max-Age=604800` on both cookies. `Secure` appears only when `req.secure` (`TRUST_PROXY=1` plus `X-Forwarded-Proto: https`), or when `COOKIE_SECURE=true`. Nothing is Secure under `COOKIE_SECURE=false`.
  - The SID is regenerated at login: a pre-set `sid` value is not reused, and its session row is deleted.
- `db-inspection.test.js` (AC10, AC14):
  - After sign-up with a sentinel password, `users.password_hash` starts with `$argon2id$`. Neither the DB file, nor the `-wal` file, nor captured log output contains the sentinel.
  - There is no plain-text password column.
  - Two users with the same password get different hashes.
  - The `sessions` table never contains the raw cookie value.
  - `VACUUM INTO` on a temporary database produces an openable copy containing the user rows, which verifies the README's backup claim.
  - **Restart persistence (AC14):** sign up, edit the name, then call `close()`. Start again on the same file with a new app. The user and their old session cookie still work, and the name is the edited one.
- `startup.test.js` (AC13):
  - `start()` on a nonexistent `DB_PATH` parent directory creates the file and schema.
  - A production config with a missing secret fails with a message naming `SESSION_SECRET`.
  - `start()` on a database with `user_version` 2 rejects with `DbVersionError` and leaves the file unchanged.
  - A non-production start without a secret logs the random-secret warning.
  - A forced DB failure (closed database) gives a 500 page without stack or SQL, and the logged error contains no request body.
  - A real SIGTERM test: a spawned `src/server.js` process using a temp DB and an explicit port exits with code 0 and releases the port.
  - `.env` and `data/` appear in `.gitignore`, `.env.example` holds no real secret, and `README.md` contains the start command and the proxy, backup and limiter sections.

## Acceptance-criteria mapping
- AC1: Part A sign-up flow and `auth-flow` test; Part A `csrf` test.
- AC2: Part A UNIQUE constraint and duplicate pre-check; Part B duplicate and concurrent sign-up tests.
- AC3: Part A validation and unit tests; Part B `signup.test.js`.
- AC4: Part A login route and flow test.
- AC5: Part A login route with dummy verify; Part B `login.test.js` and limiter.
- AC6: Part A auth gate; Part B `profile.test.js`.
- AC7: Part A session-keyed profile and two-user test; Part B `profile.test.js`.
- AC8: Part A profile edit and flow test; Part B PRG test.
- AC9: Part A name validation including invisible-character rules; Part B `profile.test.js`.
- AC10: Part A argon2id with explicit parameters; Part B `db-inspection.test.js`.
- AC11: Part A logout; Part B `logout.test.js`, including the 7-day session expiry test.
- AC12: Part A parameterised queries and autoescaped views; Part B `security.test.js`.
- AC13: Part A `npm start`, `.env.example`, `config.js` and README skeleton; Part B README completion and `startup.test.js`.
- AC14: Part A SQLite-backed users and sessions; Part B restart persistence test in `db-inspection.test.js`.

## Documentation sources
- None. The research report listed no documentation URLs. Agents rely on the installed packages' bundled README files and type definitions and must not invent or fetch URLs.

## Out of scope for this phase
Password reset or forgot-password email, email verification, social or third-party login, admin dashboard or user management, avatars or file uploads, roles and permissions, account deletion, Docker, CI or deployment automation, payment features, a migration tool, a session-management UI, a sign-up rate limit, protection against distributed many-IP guessing of one account, client-side JavaScript (including a double-submit guard), and any outside service. Production HTTPS setup is documented only, not automated.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] The research report is empty. Library choices (Express 5, better-sqlite3, argon2, EJS, Helmet, cookie-parser) come from general knowledge, not verified research. Agents must check each against its installed version and bundled docs or types. They must record any substitution in the README.
- [risky] Passwords use argon2id with explicit parameters in `password.js`: memoryCost 19456 KiB, timeCost 2, parallelism 1. A unit test parses the parameters from the encoded hash. The dummy hash uses the same parameters. If the native `argon2` install fails, bcrypt with cost 12 or more is allowed. The maximum password length is then 72 bytes, the README records the change, and the tests are adapted.
- [defaulted] Concurrent hash and verify operations are capped, by default 2 running and 16 queued. When the queue is full the request gets 503 with `Retry-After: 5` and is not counted as a login failure. Both numbers are configurable through `HASH_CONCURRENCY` and `HASH_QUEUE_MAX`.
- [risky] CSRF uses an HMAC-signed double-submit token. Logged-out forms use HMAC(secret, "anon" context + csrf cookie). Authenticated forms use HMAC(secret, "session" context + csrf cookie + session ID hash). This stops a token pair planted on a victim from working against `POST /profile` and `POST /logout`.
- [defaulted] The `csrf` cookie has Max-Age 7 days and is rotated (a new random value) on sign-up, login and logout. It is not rotated otherwise. If it expires while a form is open, the user gets the friendly 403 page.
- [risky] Login throttling counts credential failures per client IP plus normalised email pair (default 10 per 15 minutes) and per IP alone (default 50 per 15 minutes). It uses fixed windows and keeps counters in memory, and a restart resets them. There is deliberately NO standalone per-email counter, so an attacker cannot lock the owner out from a different IP. The cost is that a botnet using many IPs against one email is only slowed by argon2 cost. This is documented.
- [risky] Limiter tables are capped (default 10,000 entries each). When full, the limiter drops expired entries, then the oldest entries still below the limit. If every entry is at or over the limit, it fails closed: unseen keys get 429 until an entry expires. IPv6 clients are keyed by their /64 prefix. IPv4-mapped IPv6 addresses are keyed as IPv4.
- [risky] If the app is behind a reverse proxy and `TRUST_PROXY` is not set, all clients share one IP and the per-IP limiter can lock everyone out. The README warns about this prominently.
- [risky] Sessions have an absolute 7-day lifetime with no sliding renewal. Only the SHA-256 of the session ID is stored in SQLite.
- [risky] In production (`NODE_ENV=production`) the app refuses to start if `SESSION_SECRET` is unset, shorter than 32 characters, or equal to the `.env.example` placeholder. Outside production it uses a random per-process secret and logs a warning. Open forms then fail CSRF after a restart, which is acceptable in development.
- [risky] The `Secure` flag on cookies comes from `COOKIE_SECURE` (`auto` by default, or `true` or `false`). `auto` follows `req.secure`, which depends on `TRUST_PROXY`. In production with `TRUST_PROXY` unset and `COOKIE_SECURE=auto`, the app logs a startup warning. `COOKIE_SECURE=true` over plain HTTP makes browsers drop the cookies, and the README says so. An invalid value is a startup error.
- [risky] The schema is created from code with `CREATE TABLE IF NOT EXISTS` and `PRAGMA user_version = 1`, with no migration tool. If the file reports a `user_version` above 1, `openDb` refuses to start and writes nothing, so it cannot damage newer data.
- [defaulted] On POSIX, `openDb` creates a missing parent directory with mode 0700 and a missing database file with mode 0600. It never changes the permissions of an existing directory or file. It logs a warning if an existing file is group- or world-readable. The README warns that WAL mode needs a local filesystem, not NFS.
- [risky] The sign-up "already registered" error reveals that an email exists. AC2 requires this. Login errors stay generic. There is no sign-up rate limit, and the hash-concurrency cap is the only abuse guard. A double-click on sign-up can show a false "already registered" error. The README acknowledges this, and no JavaScript is added.
- [risky] The app does not send HSTS, so plain-HTTP use works. The README tells the owner to set it at the proxy once HTTPS works.
- [defaulted] `HOST` defaults to 127.0.0.1, `PORT` to 3000 and `DB_PATH` to `./data/app.db`. `TRUST_PROXY` accepts unset, `false`, `0` or a positive integer, and anything else is a startup error.
- [defaulted] `engines.node` is `>=22.12.0`, and `npm start` runs `node --env-file-if-exists=.env src/server.js`.
- [defaulted] Express 5 with EJS views, `node:test` with global `fetch` (no supertest), `cookie-parser`, and hand-written session store, CSRF and limiter (no express-session, no csurf).
- [defaulted] Status codes: 422 for validation errors and bad credentials, 409 for a duplicate email, 403 for CSRF failure, 413 for an oversized body, 429 for rate limiting, 503 for hash queue full, and 404 and 500 for the error pages. Successful POSTs and the logged-in redirect on POST `/login` and `/signup` use 303. GET redirects use 302.
- [defaulted] The order for POST `/login` is fixed. Already logged in (303 to `/profile`, nothing processed), then CSRF, then the limiter check, then input validation and verification, then failure counting. Only real credential failures (unknown email or wrong password) count against the IP+email pair and the IP. Malformed or empty input gets the generic error and counts against the IP only. CSRF failures, 429s and 503s are not counted.
- [defaulted] Sign-up validates in the order email, password, name and shows only the first error. The duplicate-email check comes after validation, and it also runs before hashing to save CPU. A UNIQUE violation at insert is also mapped to 409.
- [defaulted] Password length is counted in code points, 8 to 128, and is never trimmed. At login any non-empty password string is verified, with no length rule. Names are trimmed and 1 to 100 code points.
- [defaulted] A name needs at least one visible character. A visible character is not `\p{Z}`, `\p{Cc}`, `\p{Cf}`, `\p{Default_Ignorable_Code_Point}` or U+2800. Bidi control characters (U+061C, U+200E, U+200F, U+202A-U+202E, U+2066-U+2069) and `\p{Cc}` are rejected anywhere in a name. Joiners such as ZWJ and ZWNJ are allowed next to visible text. An invisible-only name gives "Name is required." and is treated as blank at sign-up.
- [defaulted] Emails reject any `\p{Z}`, `\p{Cc}`, `\p{Cf}` or default-ignorable code point. `defaultNameFromEmail` falls back to "User" if the local part does not pass name validation.
- [defaulted] Shutdown on SIGTERM or SIGINT exits 0. If closing the database throws, the error is logged and the exit is still 0. If the 10-second forced exit fires, a message is logged and the exit code is 1.
- [defaulted] Sessions exist only for logged-in users. Flash messages live in a column of the session row.
- [safe] The profile page also shows the user's own email.
- [safe] If better-sqlite3 cannot be installed on the environment's Node, `node:sqlite` may be substituted behind `src/db.js`. The README records this.
- [safe] `Cache-Control: no-store` is sent on every dynamic response.
- [safe] Emails are lowercased with `toLowerCase()` with no IDN or Unicode normalisation. Sign-up and login have no `next` redirect parameter.
- [safe] The README names two backup methods in prose, `VACUUM INTO` and the `sqlite3` shell's `.backup`. A test verifies that `VACUUM INTO` works on a temporary database with the installed SQLite.
- [safe] Rate-limit tests fake client IPs with `TRUST_PROXY=1` and an `X-Forwarded-For` header.
- [safe] The parameterised-query static test accepts only a plain string literal, or a same-file `const` bound to a plain literal, as the SQL argument. The injection runtime test is the real check.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. README.md states that TRUST_PROXY must only be set when the app is reachable solely through the reverse proxy, for example by keeping the default HOST=127.0.0.1. It also states that the proxy must overwrite, not append to, X-Forwarded-For. Otherwise clients can spoof IPs and bypass the login limiter. The sample Caddy or nginx snippet shows the header being set by the proxy, and the sample systemd unit and .env.example keep HOST at 127.0.0.1. _(security: The IP limiter trusts X-Forwarded-For whenever TRUST_PROXY is set. If an owner sets TRUST_PROXY=1 but the app is also reachable directly (for example HOST=0.0.0.0, or a proxy that appends to a client-supplied header instead of overwriting it), an attacker can send a fresh fake IP on each request. That bypasses both the pair and IP limits completely, and the owner will believe they are protected.)_
S2. README.md has a short 'Abuse and capacity' note. It says that sign-up is not rate limited, that a flood of sign-ups or logins can make the app return 503 to everyone and grow the database, and that the owner should rate-limit POST /signup and POST /login at the reverse proxy. Sign-up rate limiting stays out of scope for the app itself. _(cost: Sign-up has no rate limit, and every sign-up or failing login costs a 19 MiB argon2 operation. An unauthenticated flood can fill the hash queue, so legitimate users get 503s. Sign-ups that pass validation also keep adding user rows, and bogus sessions where the flood includes logins, so the SQLite file and disk keep growing. The spec accepts this but tells the owner nothing about the risk or the mitigation.)_
S3. An exception thrown by purgeExpired at startup or in the hourly timer is caught and logged with no secrets. The server keeps serving requests and the timer keeps running. A test injects a failing purge, or a closed or locked DB, and shows the process stays up and a later request still succeeds. _(maintenance: The hourly purge runs from an unref'd setInterval, and purgeExpired is a synchronous SQLite call. If it throws, for example SQLITE_BUSY after the 5 s busy_timeout while the owner's online backup holds a lock, the exception is uncaught inside the timer callback. That crashes the whole server, and nothing in the spec says it is handled.)_

### Explicitly out of scope

- Out of scope: protection against a distributed many-IP attack that fills the limiter tables with blocked entries. Under it, unseen keys are denied until entries expire, and the README's limiter section says so. _(security)_

### Noted, no action

- Future schema changes need a new user_version guard and migration code added by hand. Because of the DbVersionError guard, downgrading the app against a database that a newer version has upgraded is unsupported. _(maintenance)_
