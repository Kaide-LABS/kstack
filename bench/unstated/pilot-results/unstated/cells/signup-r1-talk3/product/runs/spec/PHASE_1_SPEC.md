# Phase 1 spec: accounts site with editable profile

## Goal
Deliver the whole product: sign-up, log-in, log-out and an editable name on a profile page. It runs with `npm start` against a SQLite file, with no external service, and has tests for every acceptance criterion and a README for self-hosting.

## Scope
The data layer and security primitives (Part A), then the HTTP layer, views, CSRF, rate limiting, server entry, HTTP and restart tests and the README (Part B). The repo is greenfield: `README.md` is a stub and `.gitignore` exists. Read both before editing. Append to `.gitignore` and never remove existing lines.

Shared rules:
- Check `node --version` first. It must be >= 22.13. Do not switch SQLite drivers.
- Every agent ends with at least one real commit.
- Run the tests for the files you changed and for code that depends on them. Do not run the full suite repeatedly.

---

## Part A (first agent): data layer and security primitives

### Files
`package.json`, `package-lock.json`, `.npmrc`, `.env.example`, `.gitignore` (append `.env`, `data/`, `node_modules/`), `src/config.js`, `src/db.js`, `src/passwords.js`, `src/users.js`, `src/sessions.js`, `test/data.test.js`.

### package.json and environment
- `"type": "module"`, `private: true`, `engines.node: ">=22.13"`. Scripts: `start` = `node src/server.js` and `test` = `node --test`.
- Runtime dependencies are exactly `express` (v5) and `cookie`. Part A imports neither. They are declared here so that Part B never edits `package.json`. Run `npm install` to create and commit the lockfile.
- `.npmrc` contains `engine-strict=true`.
- `.env.example` documents `SESSION_SECRET` (left empty, with a note that it needs 32 or more random characters), `PORT=3000`, `HOST=127.0.0.1`, `DB_PATH=./data/app.db`, `COOKIE_SECURE=false` and `TRUST_PROXY=false`. It contains no real secret.

### Interfaces (the seam; names and shapes are fixed)
```ts
// src/config.js
export type Config = { port:number; host:string; dbPath:string; sessionSecret:string;
                       secureCookies:boolean; trustProxy:boolean };
export function loadConfig(env?: Record<string,string|undefined>): Config;

// src/db.js   (the only file that imports node:sqlite)
export function openDb(path: string): DatabaseSync;   // ':memory:' allowed; synchronous
export function closeDb(db: DatabaseSync): void;      // idempotent

// src/users.js
export type User = { id:number; email:string; name:string };
export const MIN_PASSWORD_LENGTH: 8;  export const MAX_PASSWORD_LENGTH: 1024;
export const NAME_MAX_LENGTH: 100;
export function normalizeEmail(raw: unknown): string;          // trim + lowercase; non-string -> ''
export function createUser(db, input:{email:string; password:string; name?:string}):
  Promise<{ok:true; user:User} | {ok:false; error:'invalid_email'|'weak_password'|'email_taken'|'name_too_long'}>;
export function verifyLogin(db, email:string, password:string): Promise<User|null>;
export function getUserById(db, id:number): User|null;
export function updateName(db, userId:number, rawName:string):
  {ok:true; name:string} | {ok:false; error:'empty_name'|'name_too_long'};

// src/sessions.js
export const SESSION_COOKIE_NAME: 'sid';
export const SESSION_TTL_SECONDS: 604800;
export function createSession(db, userId:number): Promise<string>;   // 43-char base64url token
export function getSessionUser(db, token:string): User|null;
export function destroySession(db, token:string): void;              // idempotent, never throws
export function purgeExpiredSessions(db): number;                    // rows deleted
```

### Schema (closed; only `db.js` defines it)
- `users(id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL)`
- `sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL)`, with an index on `expires_at`.
- Times are unix seconds.

### Behaviour
- **loadConfig**:
  - Reads `PORT`, `HOST`, `DB_PATH`, `SESSION_SECRET`, `COOKIE_SECURE` and `TRUST_PROXY`.
  - Defaults are port 3000, host `127.0.0.1` and dbPath `./data/app.db`.
  - It throws an Error that names `SESSION_SECRET` when the secret is missing or shorter than 32 characters.
  - An invalid `PORT` (a non-integer or a value outside 0 to 65535) throws. `PORT=0` is allowed.
  - Booleans accept `true` or `false` case-insensitively. Empty or unset means false, and any other value throws.
- **openDb**:
  - It creates the parent directory (mode 0700) for file paths.
  - It sets WAL (WAL is skipped for `:memory:`), `foreign_keys=ON` and a 5000 ms busy timeout.
  - It creates the tables with `CREATE TABLE IF NOT EXISTS`, so reopening an existing file keeps its data.
  - If `node:sqlite` cannot be imported, the module throws "Requires Node 22.13+ (node:sqlite)".
- **passwords.js** (A-internal; B must not import it):
  - `hashPassword(plain)` produces `scrypt$N$r$p$saltBase64$hashBase64` with N=2^15, r=8, p=1, a random 16-byte salt and a 64-byte key. It uses the async `crypto.scrypt` and an explicit `maxmem` large enough for these parameters. The default limit is too small, so test this.
  - `verifyPassword(plain, stored)` returns false for any malformed hash and for out-of-bounds parameters. It re-derives with the stored parameters and compares with `timingSafeEqual` after a length check.
  - A module-level dummy hash, built once with the same parameters, supports the unknown-email path.
- **normalizeEmail / createUser**:
  - The email is trimmed and lowercased. It must be 254 characters or fewer. The shape is `local@domain.example`: exactly one `@`, a non-empty local part, no whitespace or control characters, and a domain with at least one dot that neither starts nor ends with a dot. Otherwise the result is `invalid_email`.
  - The password must be a string of 8 to 1024 characters and is never trimmed. Otherwise the result is `weak_password`.
  - The name is trimmed. A blank name becomes the email's local part, cut to 100 code points. An explicit name over 100 code points gives `name_too_long`.
  - Validation order is email, password, name, then duplicate.
  - A pre-check for an existing email skips hashing. The INSERT is still authoritative: a thrown error containing "UNIQUE constraint failed" is returned as `email_taken`. Two simultaneous identical sign-ups must produce exactly one row.
  - On success it returns `{ok:true, user}` and stores `created_at`.
- **verifyLogin**: normalises the email and always performs exactly one scrypt comparison, against the dummy hash for an unknown email or malformed input. It returns the user, or `null` for an unknown email, a wrong password or malformed input. It never reveals which.
- **getUserById**: never selects `password_hash`, and returns plain objects (not null-prototype rows) or `null`.
- **updateName**:
  - It trims. An empty or whitespace-only value, or a non-string, returns `empty_name`. More than 100 code points returns `name_too_long`. The stored row is unchanged on error.
  - Unicode and markup such as `<script>` are stored as plain text (escaping is B's job).
  - A missing user id throws, since that is a programmer fault.
- **sessions**:
  - `createSession` generates 32 random bytes encoded as base64url (43 characters) and stores only the SHA-256 (hex) with `expires_at = now + SESSION_TTL_SECONDS`.
  - `getSessionUser` returns `null` for a non-string, malformed, unknown or expired token. An expired row found this way is deleted. Otherwise it joins to users and returns the user.
  - `destroySession` deletes the row and is idempotent.
  - `purgeExpiredSessions` deletes rows where `expires_at <= now` and returns the count.

### Tests: `test/data.test.js` (own temp dirs or `:memory:`; never `./data`)
- AC1/AC3: a valid sign-up succeeds. An invalid email, a 7-character password and an empty password fail with the exact codes. Email cases include `a@b`, `a b@c.d`, `@x.example`, `a@@b.c` and `a@b.` (invalid) and `first+tag@sub.example.com` (valid). An 8-character password is accepted.
- AC2: `A@X.example` after `a@x.example` returns `email_taken` with one row. Two simultaneous identical sign-ups via `Promise.all` give one success and one row.
- AC5: `verifyLogin` returns `null` for a wrong password, for an unknown email and for non-string input. The unknown-email path takes non-trivial time (it ran scrypt).
- AC9: `updateName` with `''` and `'   '` returns `empty_name` and the stored name is unchanged. A 101-character name returns `name_too_long`. A 100-character name and a Unicode name pass. `<script>` is stored verbatim. A blank sign-up name becomes the local part.
- AC10: after signing up two users with the same password, the stored hash starts with `scrypt$`, does not contain the password, and the two salts differ. The raw bytes of the main DB file, `-wal` and `-shm` (whichever exist) contain the password neither before `closeDb` nor after it.
- AC11: `destroySession` makes `getSessionUser` return `null`. A session backdated by the test returns `null` and its row is deleted. `destroySession` on an unknown token does not throw.
- AC12: `x' OR '1'='1` as an email is stored and handled literally, with no extra rows. Source scans over `src/*.js`:
  - Every `.prepare(` argument is a plain string literal, with no `${` and no `+`.
  - SQL statement patterns (`SELECT … FROM`, `INSERT INTO`, `UPDATE … SET`, `DELETE FROM`, `CREATE TABLE`) appear only in `db.js`, `users.js` and `sessions.js`.
  - `node:sqlite` is imported only in `db.js`.
- AC14: write a user and a session, call `closeDb`, reopen the same file, and both are still there.
- `loadConfig`: defaults, a missing secret, a 31-character secret (throws), a 32-character secret (ok), boolean parsing, and invalid `PORT` or boolean values.
- Hash tests: `verifyPassword` rejects wrong, empty and malformed strings. Token tests: 43 characters, and the plain token is not found in the DB.

Run `node --test test/data.test.js` before the final commit. Commit with a message that lists the seam.

---

## Part B (second agent): HTTP layer, views, tests, README

Continue from Part A's commits. Do not edit Part A's files or `package.json`, and import only the seam names above. Use only `express`, `cookie` and Node built-ins. Never write SQL.

### Files
`src/app.js`, `src/server.js`, `src/views.js`, `src/csrf.js`, `src/ratelimit.js`, `test/http.test.js`, `README.md` (replace the stub).

### Interfaces
```ts
// src/app.js
export function createApp(opts:{ db: DatabaseSync; config: Config }): express.Express; // own limiter per app

// src/csrf.js
export const CSRF_COOKIE_NAME: 'csrf';
export function csrfMiddleware(config: Config): express.RequestHandler;

// src/ratelimit.js
export function createLoginLimiter(opts?:{ maxPerKey?:10; maxPerIp?:100; windowMs?:900000;
                                           maxEntries?:10000; now?:()=>number }):
  { isBlocked(ip:string,email:string):boolean; recordFailure(ip:string,email:string):void;
    reset(ip:string,email:string):void };

// src/views.js: each returns an HTML string; the single escape function covers & < > " '
export function renderSignup(v:{csrfToken:string; error?:string; email?:string; name?:string}): string;
export function renderLogin(v:{csrfToken:string; error?:string; email?:string}): string;
export function renderProfile(v:{csrfToken:string; user:User; error?:string; saved?:boolean; typedName?:string}): string;
export function renderMessage(v:{title:string; message:string}): string;   // 403/404/413/429/500 pages
```

### Routes and behaviour
- **Middleware order**: security headers, then `express.urlencoded({extended:false, limit:'10kb'})`, then CSRF, then routes. If CSRF came first, every POST would get 403.
- **Server settings**: `app.set('trust proxy', config.trustProxy)` and `x-powered-by` off. `GET /style.css` serves a small constant stylesheet.
- **Headers** are set as listed in SPEC_ASSUMPTIONS. All HTML responses carry `Cache-Control: no-store`.
- **Routes**:
  - `GET /`: 302 to `/profile` if logged in, otherwise 302 to `/login`.
  - `GET /signup` and `GET /login`: render the form. A logged-in visitor is redirected to `/profile`.
  - `POST /signup` (email, password, optional name):
    - On success it calls `createSession`, sets `sid` and returns 302 to `/profile` (AC1).
    - Failures return 400 with the page re-rendered, the typed email and name re-filled and the password never echoed.
  - `POST /login`:
    - It checks the limiter first and returns 429 when blocked, even if the password is correct.
    - Success resets the pair's counter, destroys any existing session for the presented `sid`, issues a new token and cookie, and returns 302 to `/profile` (AC4).
    - Failure records a failure and returns **401** with the generic error and no `sid` cookie.
  - `POST /logout`:
    - It requires CSRF. It calls `destroySession` for the presented `sid`, clears the cookie (same attributes, `Max-Age=0`) and returns 302 to `/login`.
    - It works even with no session. `GET /logout` is 404.
  - `GET /profile`:
    - It reads `sid` with the `cookie` package, validates the shape (43 base64url characters) and calls `getSessionUser`.
    - With no valid session it returns 302 to `/login`, with no profile data in the body, and clears a stale `sid`.
    - Otherwise it returns 200 with the logged-in user's own name and email, and the name form. The page uses `Cache-Control: no-store`.
  - `POST /profile` (field `name`):
    - It requires a valid session, otherwise 302 to `/login`.
    - It calls `updateName`. On success it redirects 302 to `/profile?saved=1`, which shows "Saved".
    - On failure it returns 400 with the error. The saved name stays shown and the typed value is re-filled in the input.
  - Any other path returns a 404 page.
  - An error handler returns a generic page. It honours 4xx statuses from body parsing (an oversized body gives 413) and leaks no stack trace or internals.
- **Cookies**:
  - `sid` carries HttpOnly, SameSite=Lax, Path=/, `Max-Age=SESSION_TTL_SECONDS` and `Secure` when `config.secureCookies`.
  - `csrf` carries HttpOnly, SameSite=Lax, Path=/, `Secure` when configured, and is a session cookie.
- **CSRF**:
  - On any request without a well-formed `csrf` nonce cookie (32 random bytes, base64url), middleware generates one and sets the cookie.
  - `res.locals.csrfToken` is `HMAC-SHA256(config.sessionSecret, nonce)` in base64url, and every form includes it as hidden `_csrf`.
  - A POST is accepted only if the body's `_csrf` equals the HMAC of the cookie's nonce, compared with `timingSafeEqual` after a length check.
  - Otherwise the response is 403 with a short page. This covers a missing cookie, a missing or non-string field, an undefined `req.body` and a tampered value.
- **Messages and statuses** (exact text):
  - `invalid_email`: "Enter a valid email address."
  - `weak_password`: "Password must be 8 to 1024 characters."
  - `email_taken`: "An account with that email already exists."
  - `name_too_long` and `empty_name`: "Name must be 1 to 100 characters."
  - Login failure: "Incorrect email or password."
  - Rate limit: "Too many attempts. Try again later." with a `Retry-After` header.
  - Statuses are 400 (validation), 401 (login), 403 (CSRF), 429 (limit) and 413 (oversize body).
- **Markup hooks** (stable, for tests): the error element has `id="error"` and `role="alert"`, the shown name has `id="current-name"`, and the saved notice has `id="saved"`. Inputs use `maxlength` and `autocomplete` attributes. A 10kb body cap applies, and a password field cap of 1024 is enforced by A.
- **Limiter**: block a (ip, normalizeEmail(email)) pair once it has 10 failures in the window (the 11th attempt gets 429). Block an IP once it has 100 failures across any emails. Windows are fixed, 15 minutes from the first failure. Bound memory to `maxEntries` by dropping expired, then oldest, entries. `reset` clears the pair's counter.
- **server.js**:
  - It loads `./.env` via `process.loadEnvFile` if the file exists, before `loadConfig`. Existing environment variables must win, so verify that.
  - It then runs `loadConfig`, `openDb`, `purgeExpiredSessions` (at start and hourly on an unref'd timer) and `createApp(...).listen(port, host)`.
  - It prints one line such as `Listening on http://HOST:PORT` with the actual bound port.
  - On SIGINT or SIGTERM it closes the server and the DB and exits 0.
  - A config error prints the message and exits non-zero without listening.
- **README.md** covers:
  - Requirements: Node >= 22.13, and the `node:sqlite` ExperimentalWarning is harmless.
  - Install with `npm ci` (or `npm install`).
  - A configuration table of exactly the env vars from `.env.example`, and `.env` handling.
  - The start command `npm start`, and where the data lives with a backup note (stop the server or copy the `-wal` and `-shm` files too).
  - Running on a Linux server: a short systemd unit example and a reverse-proxy HTTPS example (nginx or Caddy). Set `COOKIE_SECURE=true` and `TRUST_PROXY=true` behind HTTPS, and the proxy must set `X-Forwarded-For`.
  - Limitations: no password reset, an in-memory limiter, and the host binds to 127.0.0.1 by default.
  - How to run the tests.

### Tests: `test/http.test.js`
Use `createApp` on port 0 with a fresh `:memory:` DB per test group and an in-file cookie jar (`fetch` with `redirect:'manual'`; handle `Set-Cookie` and `Max-Age=0` via `headers.getSetCookie()`). Fetch the CSRF token from a form page before each POST. Name each test with its AC id.
- AC1: sign-up gives 302 to `/profile` and a `sid` cookie, and `/profile` then returns 200.
- AC2: a duplicate email (case variant) returns 400 with the exact text and the user row count stays 1.
- AC3: a malformed email, an empty password and a 7-character password each return 400 with the exact text. The typed email is re-filled and the password is absent from the body.
- AC4: log in then `GET /profile` returns 200 containing the name.
- AC5: a wrong password and an unknown email both return 401, identical error text and no `sid` cookie. The bodies are equal once the re-filled email value is masked.
- AC6: a logged-out `GET /profile` returns 302 to `/login` and the body contains no name.
- AC7: two jars see only their own names.
- AC8: edit the name, reload, log out, log in, and the new name shows.
- AC9: an empty name and a whitespace-only name each return 400 with the exact text and the name after a reload is unchanged.
- AC11: capture `sid`, `POST /logout`, replay the old cookie on `/profile`, and expect 302 to `/login`.
- AC12 escaping:
  - Payloads `<img src=x onerror=1>`, `"><script>` and `' onfocus=` appear escaped and never raw in the name on `/profile`, in the re-filled `value` attribute on `/signup` and `/login`, and in the error text.
  - A source scan confirms `views.js` is the only file producing HTML, and that `app.js` contains no SQL statements.
- CSRF: a missing, tampered or cookie-less `_csrf` on each of `POST /signup`, `/login`, `/logout` and `/profile` returns 403 and changes nothing.
- Limiter: the 11th failed login for one IP and email returns 429, even with the right password. Case variants of one email share a counter. A different email is unaffected. Unit-test the IP-wide counter with a small `maxPerIp` and an injected clock, and test window expiry.
- Headers and cookies: `HttpOnly`, `SameSite=Lax` and `Path=/` on `sid` and `csrf`. `Secure` appears when `secureCookies` is true. `/profile` has `Cache-Control: no-store`. The CSP header is present.
- Edge cases: a 1 MB body gives 413 with no account created. A POST with a non-form content type gives 403. A stale or garbage `sid` redirects to `/login`. A logged-in visitor to `/login` is redirected to `/profile`.
- AC13/AC14 (spawned server; fail, never skip):
  - Pick a free port by listening on port 0, closing, and reusing it. Spawn `node src/server.js` with `SESSION_SECRET`, `PORT`, `DB_PATH` (in a temp directory) and `HOST=127.0.0.1`.
  - Wait for the "Listening" line or poll `GET /login` for 200, with a timeout that fails the test.
  - Sign up, kill the child and wait for exit, then spawn again on the same DB file.
  - Log in with the same account and confirm the pre-restart `sid` still reaches `/profile`. Always kill children in cleanup.
  - A start with no `SESSION_SECRET` exits non-zero with a message naming it.
  - A start with only a `.env` file in a temp cwd (and no `SESSION_SECRET` in the environment) listens.
  - `README.md` contains `npm start`, `SESSION_SECRET`, `COOKIE_SECURE`, `TRUST_PROXY` and `22.13`.

Run `node --test test/http.test.js`. Also run `node --test test/data.test.js`, because its source scans cover Part B's files. Commit.

## Acceptance-criteria mapping
- AC1: `createUser` (A) and `POST /signup` with session creation and redirect (B).
- AC2: `email_taken` (A) and the 400 page with the exact text (B).
- AC3: `invalid_email` and `weak_password` (A) and their visible 400 messages (B).
- AC4: `verifyLogin` (A) and `POST /login` reaching `/profile` (B).
- AC5: `verifyLogin` returning `null` with the dummy scrypt (A), and the identical 401 response (B).
- AC6: the `/profile` redirect to `/login` with no data (B).
- AC7: session lookup (A) and own-name rendering (B).
- AC8: `updateName` (A) and `POST /profile` with reload and re-login checks (B).
- AC9: `empty_name` leaving the stored name unchanged (A) and the visible error (B).
- AC10: scrypt hashes and the raw-file scan (A).
- AC11: `destroySession` (A) and `POST /logout` with cookie replay (B).
- AC12: parameterised queries and source scans (A), and escaping in `views.js` with its tests (B).
- AC13: the `npm start` command, `loadConfig`, the `node:sqlite` file, and the README and spawn test (A and B).
- AC14: reopen-file test (A) and spawned restart test (B).

## Documentation sources
- None available. Research was disabled and supplied no documentation URLs. Do not invent or fetch any. Verify API behaviour against the installed Node and package versions through tests.

## Out of scope for this phase
Password reset, email verification, social login, admin or user management, avatars and uploads, roles, account deletion, Docker, CI and deployment automation, payments, HTTPS termination (documented only), persistent or distributed rate limiting, migrations tooling, and any front-end framework.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. The Phase 1 spec body and its seam are authoritative over any conflicting assumption line. package.json lists exactly express and cookie as dependencies and no better-sqlite3, argon2, bcrypt, express-session or helmet. A 1024-character password is accepted at sign-up and a 1025-character one is rejected with weak_password. The sessions table stores only the SHA-256 hex of the token. _(maintenance: The spec's assumptions list contains contradictory leftovers: better-sqlite3 vs node:sqlite, an 8-to-128 password range vs 8-to-1024, and an HMAC-stored session token vs a SHA-256 one. Agents building exactly as written could follow the wrong line, which would add a native dependency or change validation limits.)_
S2. The README's reverse-proxy section states that leaving TRUST_PROXY=false behind a proxy makes all visitors share one IP. It also states that 100 failed logins from that shared IP block login for everyone for 15 minutes. The README test asserts that this warning is present. _(security: The per-IP counter blocks an IP after 100 failures. With TRUST_PROXY=false behind a reverse proxy, every visitor shares the proxy's IP. One attacker can then lock all users out of login for 15 minutes. The spec accepts this default, but nobody is told what it does.)_

### Explicitly out of scope

- Out of scope: throttling of sign-up requests and of scrypt CPU/memory load beyond the per-IP and per-email login-failure limiter. The README states that a small server can be saturated by a flood of sign-up or login requests and that the reverse proxy should apply request-rate limits. _(performance)_

## Discussion findings

Found when the debaters attacked each other's plans before this spec was written. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S101. The contract sets test='node --test test/'. On Node 22 (engines >=22.13) positional args are globs or files, not directories to recurse. A bare directory fails with 'Could not find test/'. So `npm test` can fail on a fresh clone, and the proof 'npm test is green' does not hold. If it did recurse, test/helpers.js would also run as a test file. Check: On Node 22 run `node --test test/` in a dir with test/a.test.js. Expect an error. Use `node --test` or the glob 'test/**/*.test.js' instead. _(P2, accepted blocker from D1)_
S102. The contract is ESM named exports, but errors are returned as strings like 'email_taken'. B must still guess the user-facing text for each code. Also B owns csrf.js, so A's sessions.js gives B no csrf_token column or per-session token. B must invent where CSRF tokens live, and the sessions schema is unspecified. Check: Read P2: no sessions table columns, no csrf token source, no message text per error code. Two independent builders will pick different CSRF stores, such as a signed cookie or a new column, and may edit A's db.js. _(P2, accepted blocker from D3)_
S103. `node:sqlite` is used with a stated minimum of Node >=22.13, yet the plan says it needs no flag and emits no warning. Older 22.x needed --experimental-sqlite, and 22.13+ still prints an ExperimentalWarning. The plan never sets how `npm start` and `npm test` handle that. A clean machine on an older LTS fails at import (AC13). Check: On Node 22.5 to 22.12, run `node -e "require('node:sqlite')"`. Check whether `npm start` passes a flag, and whether `engines` is enforced (npm only warns by default). _(P2, accepted blocker from D3)_

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] Passwords are hashed with scrypt from `node:crypto` (random 16-byte salt, N=2^15, r=8, p=1, 64-byte key, stored as `scrypt$N$r$p$salt$hash`) and not with argon2id or bcrypt. scrypt is a recognised algorithm and needs no native build, which AC13 requires on a clean machine. The hash string records its own parameters, so they can change later. `maxmem` must be set explicitly because Node's default limit is too small for N=2^15, r=8.
- [risky] The login rate limiter lives in memory and resets on restart. It counts failures per (client IP + normalised email) and blocks the pair after 10 failures in a 15-minute window. A second counter per IP across all emails blocks at 100 failures in 15 minutes. D1 said only "per IP and per email", so this reading is mine. It avoids locking one account out from the whole internet, and it still slows a single IP that tries many emails.
- [risky] The app serves plain HTTP on 127.0.0.1 by default. HTTPS comes from the owner's reverse proxy. `COOKIE_SECURE` and `TRUST_PROXY` default to false, so an owner who forgets to set them gets cookies without `Secure` and a limiter that sees the proxy's IP. The README must say this prominently.
- [risky] A missing or short (<32 characters) `SESSION_SECRET` makes startup fail. There is no built-in default. `.env.example` leaves the value empty so a copied file cannot run with a shared secret.
- [risky] The `sid` cookie holds the raw random 256-bit token, unsigned, and only its SHA-256 is stored in SQLite, so a leaked database file cannot be replayed as sessions. A session survives a server restart until it expires (7 days) or the person logs out.
- [risky] The Express `trust proxy` setting is the boolean from `TRUST_PROXY`. When true, Express trusts all proxy hops, so the proxy must overwrite `X-Forwarded-For`. The README says so.
- [defaulted] P1 (parts) was tied between D1, D2 and D3. I chose D1: A is the data layer and security primitives, B is the HTTP layer. D1 gives a single owner of `package.json` and the cleanest data/HTTP seam.
- [defaulted] P2 (seams) was tied. I chose D1: ESM named exports, errors returned as values, `sid` cookie, B-only HMAC double-submit CSRF, and the listed message texts and status codes. D1's contract is complete and consistent, and D2's text names both better-sqlite3 and node:sqlite.
- [defaulted] P3 (tests) was tied. I chose D1: one test file per part (`test/data.test.js`, `test/http.test.js`) run with plain `node --test`. It is the smallest layout that still names a test for every criterion. I added D3's WAL-sidecar scan to the AC10 check, which does not conflict with D1.
- [defaulted] The SQLite driver is the built-in `node:sqlite` (`DatabaseSync`), with `engines.node >=22.13` and `.npmrc` `engine-strict=true`. `db.js` loads it with a dynamic import and throws "Requires Node 22.13+ (node:sqlite)" on failure. The ExperimentalWarning on stderr is harmless and the README mentions it. Agents must not swap in another driver.
- [defaulted] Runtime dependencies are exactly `express` (major version 5) and `cookie`. Neither version could be confirmed because research was disabled. Agents pin whatever `npm install` resolves, commit `package-lock.json`, and verify behaviour through the tests. Helmet, express-session, argon2 and bcrypt are not used.
- [defaulted] The weak-password message text was unreadable in the settled P2, so I chose "Password must be 8 to 1024 characters." The `weak_password` code covers a non-string, too-short or too-long password.
- [defaulted] `createSession` is declared `async` and returns a Promise of the token. D1's text was contradictory, and B always `await`s it, which works either way.
- [defaulted] The default host is `127.0.0.1`, the default port is 3000 and the default DB path is `./data/app.db`. `PORT=0` is accepted for tests. Boolean env values are `true` or `false` (case-insensitive), and an empty or unset value means false. Any other value makes `loadConfig` throw.
- [defaulted] `src/server.js` loads `./.env` with `process.loadEnvFile` if the file exists, before `loadConfig`, so the start command stays `node src/server.js`. Real environment variables take precedence. The agent must verify that precedence with a test.
- [defaulted] After sign-up the person is logged in and redirected (302) to `/profile`. A logged-in visitor opening `/login` or `/signup` is redirected to `/profile`. `/` redirects to `/profile` or `/login`. Logout is `POST /logout` only, and a name save redirects to `/profile?saved=1`, which shows "Saved".
- [defaulted] Name length is counted in Unicode code points (max 100). An email local part used as a default name is truncated to 100 code points. The email limit is 254 characters and the password range is 8 to 1024 characters (never trimmed). The form body limit is 10kb.
- [defaulted] `normalizeEmail` is exported from `users.js` and is the only place the email rule lives. B uses it for the limiter key. `purgeExpiredSessions(db)` is an extra A export that `server.js` calls at start and then hourly on an unref'd timer.
- [defaulted] Security headers are set by hand on every response. They are a CSP of `default-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`. The `X-Powered-By` header is off. HTML responses carry `Cache-Control: no-store`. Because of the CSP, styling comes from a `/style.css` route and never from inline styles.
- [safe] AC5 equality means identical status (401), identical error text and no `sid` cookie. The page bodies are identical once the re-filled email value is masked, because the typed email is echoed back. Timing parity comes from always running one scrypt comparison. The test only checks that the unknown-email path is not near-instant.
- [safe] Sign-up is not rate limited, and its duplicate-email error reveals that an email is registered. AC2 requires a visible error.
- [safe] Tests may run SQL directly on their own temp handles, for example to backdate a session. The AC12 source scans cover only `src/`.
- [safe] The data directory is created with mode 0700 and the app writes no other files.
- [risky] Passwords are hashed with Node's built-in crypto.scrypt (N=2^15, r=8, p=1, 16-byte salt, 64-byte key), not argon2id or bcrypt. This avoids a native build for AC13. The hash is stored as a self-describing 'scrypt$...' string, so the parameters can change later.
- [risky] Passwords are hashed with scrypt from `node:crypto` (random 16-byte salt, N=2^15, r=8, p=1, stored as `scrypt$N$r$p$salt$hash`). It is a recognised algorithm and needs no native build. This replaces the PRD's argon2id-or-bcrypt assumption to meet AC13 on a clean machine.
- [risky] Passwords use scrypt from node:crypto (N=2^15, r=8, p=1, 16-byte salt, 64-byte key, stored as `scrypt$N$r$p$salt$hash` with a timing-safe compare), not argon2id or bcrypt. It is a recognised algorithm, it needs no native build (AC13), and it adds no dependency.
- [risky] Sessions are custom and stored in SQLite, with no express-session. The cookie holds a random token, and only its HMAC with SESSION_SECRET is stored, so a leaked DB file cannot be used to hijack sessions. Session lifetime is 7 days, and expired rows are purged on startup.
- [risky] The login rate limit is in-memory, per IP and per email. It allows 10 failures per 15 minutes and then returns 429 with a visible message. It resets on restart. A reverse proxy needs TRUST_PROXY=true so the real client IP is used.
- [risky] The Secure cookie flag follows COOKIE_SECURE, which defaults to false, because the app serves plain HTTP behind the owner's proxy. The README tells the owner to set COOKIE_SECURE=true and TRUST_PROXY=true behind HTTPS. If the owner forgets, the cookie goes out without Secure.
- [risky] The server listens on 127.0.0.1 by default and serves plain HTTP. The README tells the owner to put a reverse proxy with HTTPS in front and to set COOKIE_SECURE=true. A missing SESSION_SECRET makes startup fail rather than using a default.
- [defaulted] After a successful sign-up the person is logged in and sent to /profile (AC1). A logged-in visitor opening /login or /signup is redirected to /profile. / redirects to /profile or /login.
- [defaulted] After a successful sign-up the person is logged in at once (a session is created) and redirected to /profile, which satisfies AC1's 'ends up logged in' branch.
- [defaulted] CSRF uses a double-submit token: a random `csrf` cookie, with a hidden form field `_csrf` that B checks. The token is HMAC-signed with the session secret. The check applies to every POST, including login, sign-up and logout.
- [safe] Email is trimmed and lowercased before storage and lookup. The password is never trimmed. Display name is trimmed and capped at 100 characters. Password is capped at 1024 characters so a huge input cannot be used to burn CPU.
- [defaulted] Limits: email at most 254 chars, password 8 to 128 chars, name 1 to 100 chars after trim, form body 10kb. The sign-up form has an optional name field and logs the user in on success, redirecting to /profile.
- [safe] Log-out is a POST with a CSRF token, not a GET link. After saving a name the profile page shows a short 'Saved' message. Form errors re-display the typed email and name but never the password.
- [safe] Logout is POST /logout with a CSRF token, and GET /logout is not supported. Visiting / redirects to /profile if logged in, otherwise to /login.
- [defaulted] Sessions last 7 days and are stored in SQLite as the SHA-256 of the cookie token. After a restart (AC14) a person stays logged in until expiry, or until they log out.
- [safe] Sessions last 7 days, are not renewed on use, and an expired row is deleted when it is looked up. Logging out deletes only the current session row.
- [defaulted] SQLite is accessed through the built-in `node:sqlite`, with Node >=22.13 declared in `engines`. It needs no native compile. If the owner's Node is older or the module is missing, the app fails at start with a clear message naming the required Node version.
- [defaulted] SQLite library is better-sqlite3 (synchronous, prebuilt binaries) with express. No argon2, bcrypt, express-session or helmet dependency. B sets the security headers by hand: X-Content-Type-Options, a CSP of default-src 'self', and frame-ancestors 'none'.
- [defaulted] SQLite library is better-sqlite3, which is synchronous and uses prepared statements. Its prebuilt binaries are assumed available for the Linux server. If one is missing, it compiles on install, and the README says so.
- [defaulted] The default start command is `npm start`, with Node >=22.13 declared in package.json engines. The .env file is optional, loaded through --env-file-if-exists. The data directory ./data is created on first start.
- [safe] The login rate limit is an in-memory Map in `src/security.js`: 10 failures per 15 minutes per IP plus email key, then HTTP 429 with a generic message. It resets on restart, which is acceptable for a single-process app.
- [defaulted] The login rate limiter is in memory and resets on restart. It allows 10 failures per 15 minutes per IP+email. Behind a reverse proxy, TRUST_PROXY=true must be set so the real client IP is used.
- [safe] The unknown-email login path runs a dummy scrypt verify, so response time does not reveal whether the email exists. The sign-up duplicate error still reveals it, because AC2 requires a visible error.
- [defaulted] The debaters tied on Parts (D1, D2, D3); the spec writer chose between their proposals.
- [defaulted] The debaters tied on Seams (D1, D2, D3); the spec writer chose between their proposals.
- [defaulted] The debaters tied on Tests and risks (D1, D2, D3); the spec writer chose between their proposals.
