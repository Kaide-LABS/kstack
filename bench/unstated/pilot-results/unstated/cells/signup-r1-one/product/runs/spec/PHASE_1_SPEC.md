# Phase 1: Complete accounts site

## Goal
Deliver the whole product described in the locked PRD. Visitors can sign up with an email and password, log in, log out, view a profile page with their own display name, and edit it. Data lives in a SQLite file and survives restarts. The app runs with one documented command and no external service.

## Scope
Everything in the PRD's "In scope" list. The pages are `/signup`, `/login`, `/profile`, a logout action, and `/` (redirects to `/profile` if logged in, otherwise to `/login`). Security controls are included: argon2id hashing, server-side sessions, CSRF tokens, rate limiting, Helmet headers, parameterised SQL and HTML escaping.

## Shared contracts (both parts)
Config object (from `src/config.js`):
```
{ sessionSecret: string, port: number, host: string, dbPath: string,
  trustProxy: string|number|false, sessionTtlSeconds: number /*604800*/ }
```
Env vars: `SESSION_SECRET` (required, at least 32 characters), `PORT`, `HOST`, `DB_PATH`, `TRUST_PROXY`. Invalid or missing required values make startup fail with a clear message that does not print the secret.

Schema (created idempotently at startup, `PRAGMA user_version = 1`, foreign keys on, WAL mode):
```
users(id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      password_hash TEXT NOT NULL, created_at INTEGER NOT NULL)
sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL
         REFERENCES users(id) ON DELETE CASCADE,
         created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)
```
Interfaces:
```
createApp({ db, config }) -> express.Application
openDb(dbPath) -> Database            // creates directory, applies schema
hashPassword(plain) -> Promise<string>
verifyPassword(hash, plain) -> Promise<boolean>
dummyVerify(plain) -> Promise<void>   // equalises timing for unknown emails
normaliseEmail(s) -> string
validateEmail(normalised) -> string|null       // error message or null
validatePassword(plain) -> string|null
validateName(raw) -> { value: string } | { error: string }
escapeHtml(s) -> string
```

Routes and behaviour:
| Route | Behaviour |
|---|---|
| GET /signup, GET /login | Form with CSRF token. If already logged in, redirect to `/profile`. |
| POST /signup | Fields: `email`, `password`, optional `name`, `_csrf`. Validate, create the user, create a session, redirect 303 to `/profile`. |
| POST /login | Fields: `email`, `password`, `_csrf`. On success create a new session and redirect 303 to `/profile`. |
| POST /logout | Needs a valid CSRF token. Deletes the session row, clears the cookie, redirects 303 to `/login`. |
| GET /profile | Requires a session, otherwise 303 to `/login` with no profile data in the body. Shows the logged-in user's name (escaped) and an edit form. |
| POST /profile | Fields: `name`, `_csrf`. Requires a session. Validates and updates only the current user's row. Success redirects 303 to `/profile` with a visible confirmation. |

Visible error messages appear inside the re-rendered form. The exact wording is free, except that the login failure text is one fixed string used for both an unknown email and a wrong password.

## Part A (first agent)
**Deliverables**: working application core, runnable end to end by hand. Core unit tests are included.

Files: `package.json` (scripts `start` = `node src/server.js`, `test` = `node --test`; engines; the five dependencies), `.gitignore`, `.env.example`, `public/style.css`, `src/config.js`, `src/db.js`, `src/passwords.js`, `src/validation.js`, `src/sessions.js`, `src/csrf.js`, `src/views.js`, `src/routes/auth.js`, `src/routes/profile.js`, `src/app.js`, `src/server.js`.

Behaviour to implement:
- **Config and DB**: as in the contracts. `openDb` creates the parent directory if it is missing and never drops or alters existing data. All SQL uses prepared statements with bound parameters only.
- **Passwords**: argon2id with per-hash random salt through the `argon2` package. The stored string is the encoded hash, never plain text. `dummyVerify` hashes against a fixed precomputed hash.
- **Validation**:
  - Email: trimmed, lowercased, at most 254 characters, one `@`, a non-empty local part, a domain containing a dot, no whitespace.
  - Password: 8–128 characters, not altered, empty rejected.
  - Name: trimmed, 1–100 characters, no control characters. Whitespace-only is an error.
  - Sign-up with a blank name defaults to the email local part, truncated to 100 characters.
- **Sessions**: a token is 32 random bytes, base64url. The DB stores SHA-256(token) with `expires_at` 7 days out. The cookie is `sid`, with HttpOnly, SameSite=Lax, Path=/, Max-Age, and Secure when `req.secure`. A middleware loads `req.user` (`{id, email, name}`) from a valid, unexpired session and ignores unknown or expired tokens. A new session is created at login and signup, and an existing one for that browser is deleted first.
- **CSRF**: a `csrf` cookie holds random bytes (HttpOnly, SameSite=Lax, same Secure rule). The form token is HMAC-SHA256(sessionSecret, cookie value). Compare in constant time. Any POST without a valid pair gets 403 with a generic page. Forms render the token in a hidden `_csrf` field.
- **Views**: `escapeHtml` escapes `& < > " '`. Pages are a shared layout plus the signup, login and profile pages. Authenticated pages show a logout form (POST, with CSRF). Every dynamic value is escaped, including the email, name and error text echoed back.
- **App**: `express.urlencoded({extended:false, limit:'10kb'})`, Helmet (CSP `default-src 'self'`, no inline scripts or styles), static `public/`, `trust proxy` from config, `Cache-Control: no-store` on all dynamic pages, a 404 page, and an error handler that returns a generic 500 page with no stack trace.
- **Rate limiting**: `express-rate-limit` on POST `/login` and POST `/signup`, 10 requests per 15 minutes per IP. A limited request gets 429 with a visible message. The limiter is configurable via `createApp` options so tests can use small values.
- **Login**: normalise the email and look up the user by a parameterised query. If the user is missing, run `dummyVerify`. A wrong password and an unknown email give the same 401 response with the same message and nothing in the body or headers that distinguishes them. Success rotates the session.
- **Signup**: validate, check for an existing email, hash the password, insert. A UNIQUE violation is caught and treated as "already registered" (400-class visible error), with no second row created.

**Tests for Part A** (`test/validation.test.js`, `test/passwords.test.js`, `test/views.test.js`, `test/db.test.js`, `test/sessions-csrf.test.js`). Each test uses a temp directory and a fixed test secret.
- Validation: accepted and rejected emails (empty, no `@`, two `@`, spaces, over 254 characters), password length boundaries 7, 8 and 128 versus 129, name edge cases (empty, spaces only, 100 versus 101 characters, control characters), and the default-name derivation.
- Passwords: the hash differs from the input and starts with the argon2id marker. Two hashes of the same password differ (salt). Verify succeeds for the right password and fails for a wrong one.
- Views: `escapeHtml` on all five special characters, and a rendered page containing a script-tag-like name shows it only in escaped form.
- DB: schema is idempotent when opened twice, the data is retained, and the UNIQUE email constraint is enforced.
- Sessions and CSRF: tokens validate. A tampered or missing token is rejected. Expired and unknown session tokens yield no user. The stored session value is the hash, not the cookie token.

Run: the tests for the files you changed. Finish with at least one commit.

## Part B (second agent)
Continue from Part A's commits. Do not rewrite Part A's modules except to fix defects that your tests expose, and mention any such fix in the commit message.

**Deliverables**: end-to-end and edge-case tests, hardening fixes found by those tests, and the README.

Files: `test/helpers.js` (start `createApp` on an ephemeral port with a temp DB, a tiny cookie-jar for `fetch` with `redirect: 'manual'`, a helper to fetch a CSRF token from a form page), `test/e2e.test.js`, `test/security.test.js`, `test/persistence.test.js`, `README.md`, and any fixes in `src/`.

End-to-end tests (one per acceptance criterion):
- **AC1**: sign-up with a new valid email and password creates the account and the next request to `/profile` works (logged in).
- **AC2**: signing up again with the same email, including a different-case variant, shows a visible error, and the `users` table still has exactly one row for it.
- **AC3**: a malformed email, an empty password and a 7-character password are each rejected with a visible error and create no row.
- **AC4**: login with the correct credentials redirects to `/profile`, which shows the name.
- **AC5**: a wrong password and an unknown email give identical status and identical error text, and no session cookie is set.
- **AC6**: GET `/profile` without a session redirects to `/login`, and the response body has no profile data.
- **AC7**: two users each see only their own name. User B's name never appears in A's page. Editing as A never changes B's row.
- **AC8**: after a name edit, the new name shows on reload and after logout then login.
- **AC9**: an empty name and a whitespace-only name are rejected with a visible error, and the saved name is unchanged in the DB.
- **AC10**: after signup, read the DB file directly. The password text appears nowhere in the `users` row. The stored value starts with the argon2id marker. Two users with the same password have different hashes.
- **AC11**: after logout, reusing the old cookie on `/profile` redirects to `/login`, and the session row is gone.
- **AC12**: the source scan test checks that `src/` contains no string-concatenated or template-interpolated SQL (for example, every `prepare(...)` argument is a plain string literal). Behavioural checks submit text containing quotes, angle brackets and SQL punctuation as an email, name and password. The data is stored and returned as literal text, the tables remain intact, and the rendered page contains the escaped form and no raw tag.
- **AC13**: a test starts `src/server.js` as a child process with only `SESSION_SECRET`, `PORT` and `DB_PATH` set, then confirms it answers `GET /login` with 200. Missing `SESSION_SECRET` makes it exit non-zero with a message that does not contain the secret.
- **AC14**: create a user, close the server and DB, reopen with the same file, log in successfully and see the edited name.

Edge-case and hardening tests (`security.test.js`):
- A POST without a CSRF token, or with a token from another cookie, returns 403 and changes nothing (signup, login, profile edit, logout).
- Cookie flags: `sid` has HttpOnly, SameSite=Lax and Path=/. It has `Secure` when `TRUST_PROXY` is set and `X-Forwarded-Proto: https` is sent, and it does not have `Secure` otherwise.
- Rate limit: with a small limit, repeated bad logins return 429 with a visible message. A different route is unaffected.
- Helmet headers present (CSP, `X-Content-Type-Options`), and `Cache-Control: no-store` on `/profile`, `/login` and `/signup`.
- A body over the size limit is rejected. The 404 and 500 pages contain no stack trace.
- An expired session (set `expires_at` in the past) is treated as logged out.
- Concurrent duplicate signups for the same email produce one row, and the other request gets the visible duplicate error and not a 500.
- A new session is issued at login, so a session cookie from before login stops working.
- A password longer than 128 characters is rejected.

**README.md** (short): what the app is; requirements (current Node LTS, a build toolchain only if native prebuilds are unavailable, plus a note that swapping to bcrypt is confined to `src/passwords.js` if `argon2` will not install); install (`npm install`); configuration (the env var table and the `.env.example` file, generating a secret with a standard tool, never committing `.env`); running (`npm start` with env set, then the URL); running on a server (a process manager such as systemd, binding to `127.0.0.1` behind a reverse proxy that terminates HTTPS, setting `TRUST_PROXY`, and why the `Secure` cookie needs it); data and backups (the SQLite file path and WAL files, and copying while the app is stopped or using SQLite's backup facility); running tests (`npm test`); and known limits (no password reset, no email verification, in-memory rate limiter, single process).

Run: the e2e, security and persistence tests plus tests for any `src/` file you changed. Finish with at least one commit.

## Edge cases to keep in mind (both parts)
- Whitespace around an email is trimmed. A password with leading or trailing spaces is preserved.
- Unicode names are allowed and displayed correctly after escaping.
- Both forms must work without JavaScript.
- A logged-in user visiting `/login` or `/signup` is redirected to `/profile`.
- The DB file's parent directory missing, `DB_PATH` unwritable and an invalid `PORT` each fail fast with a clear message.
- `POST /profile` never accepts a user id from the request. The user comes only from the session.

## Acceptance-criteria mapping
- AC1: signup creates the account and logs the user in (Part A routes, Part B e2e)
- AC2: duplicate email rejected, single row (Part A UNIQUE and handling, Part B e2e and race test)
- AC3: malformed email and short or empty password rejected (Part A validation, Part B e2e)
- AC4: login reaches the profile page (Part A, Part B e2e)
- AC5: identical generic login error (Part A, Part B e2e)
- AC6: logged-out profile redirects to login with no data (Part A, Part B e2e)
- AC7: only the user's own name is shown (Part A, Part B e2e)
- AC8: name edit persists across reload and re-login (Part A, Part B e2e)
- AC9: empty or whitespace-only name rejected, saved name unchanged (Part A, Part B e2e)
- AC10: only argon2id salted hashes stored (Part A, Part B DB inspection test)
- AC11: logout destroys the session (Part A, Part B e2e)
- AC12: parameterised queries and escaped output (Part A conventions and unit tests, Part B scan and behavioural tests)
- AC13: documented start command, SQLite file, no external service (Part A server and package scripts, Part B README and child-process test)
- AC14: data persists across restart (Part A, Part B persistence test)

## Documentation sources
- None available. Research was disabled and supplied no documentation URLs. Agents must not invent URLs. They should rely on the installed packages' own README and type files in `node_modules`, and on the Node.js built-in module help available locally.

## Out of scope for this phase
Everything listed as out of scope in the PRD: password reset and forgot-password email, email verification, social or third-party login, admin dashboard and user management, avatars or file uploads, roles and permissions, account deletion, Docker, CI and deployment automation, and payment features. Also out of scope: a migration tool, HTTPS or TLS inside the app, a distributed rate-limit store, and client-side JavaScript or a SPA.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] Passwords are hashed with argon2id using the `argon2` npm package at its library defaults. The code sits behind a single module (`src/passwords.js`) so it can be swapped for bcrypt if the native install fails on the owner's server. The PRD allows either.
- [risky] The minimum password length is 8 characters and the maximum is 128. The maximum stops very large inputs from being hashed. Passwords are never trimmed or altered.
- [risky] Sessions are server-side rows in SQLite. The cookie holds a random 256-bit token, and only the SHA-256 of the token is stored. This means a leaked database file does not give usable session tokens. Sessions last 7 days, are not extended on use, and are rotated at login and signup.
- [risky] I wrote the session and CSRF code in-house rather than using `express-session` and a store package. This keeps the dependency count low. It is security-sensitive code, so it must have tests. There is no research report to confirm library choices.
- [risky] CSRF protection uses a random `csrf` cookie (HttpOnly, SameSite=Lax). Each form carries a hidden token equal to HMAC-SHA256(SESSION_SECRET, cookie value). Every POST, including login and signup, is rejected with 403 when the token is missing or wrong. This is independent of the login session, so it also protects the anonymous forms.
- [risky] Login and signup POSTs are rate-limited per client IP with `express-rate-limit`, using in-memory counters. The limit is 10 requests per 15 minutes per route group. The counters reset on restart and are per process. This is acceptable for a single-process self-hosted app. Behind a proxy the IP is correct only if `TRUST_PROXY` is set.
- [risky] Emails are trimmed and lowercased before validation and storage. The UNIQUE constraint on the normalised value is the final guard against duplicates. A UNIQUE violation from a concurrent sign-up is reported as "already registered" and never as a 500. No email is sent or verified.
- [risky] Signup reveals that an email is already registered, because AC2 requires a visible error. Login does not reveal it: one identical message and status for a wrong password and an unknown email, plus a dummy hash verification for unknown emails to even out timing.
- [risky] The app serves plain HTTP only. The cookie `Secure` flag is set when `req.secure` is true, which needs `TRUST_PROXY` set so `X-Forwarded-Proto` is honoured. The README explains reverse-proxy HTTPS but does not configure it.
- [risky] `SESSION_SECRET` is required (at least 32 characters). The app refuses to start without it, so there is no insecure default. `.env.example` holds only a placeholder, `.env` is git-ignored, and the app reads real environment variables only (no dotenv dependency). The README shows how to export the variables or load them via the process manager.
- [risky] The DB schema is created at startup with `CREATE TABLE IF NOT EXISTS` and `PRAGMA user_version = 1`. There is no migration tool. The DB directory is created if missing, and existing data is never dropped or altered at startup.
- [defaulted] SQLite library is `better-sqlite3` (synchronous API, prebuilt binaries usually available, may compile on some servers). `node:sqlite` was not chosen because its stability on the LTS is unconfirmed (no research was available).
- [defaulted] Dependencies are `express`, `better-sqlite3`, `argon2`, `helmet` and `express-rate-limit`. No template engine or cookie-parser: HTML is built with a small escaping helper and the Cookie header is parsed by a small local function.
- [defaulted] `engines.node` is `>=20`, with the README saying "current LTS". Testing uses the built-in `node:test` runner and global `fetch`, with no test dependencies.
- [defaulted] Env vars: `SESSION_SECRET` (required), `PORT` (default 3000), `DB_PATH` (default `./data/app.db`), `TRUST_PROXY` (default unset; value passed to Express `trust proxy`, where `1` means one proxy hop), `HOST` (default `127.0.0.1`, so the app is reachable only through the reverse proxy unless the owner changes it).
- [defaulted] The display name is trimmed. It is 1–100 characters after trimming and must not contain control characters. At sign-up, a blank name defaults to the email local part (before `@`), truncated to 100 characters.
- [defaulted] Email validation is a pragmatic pattern: exactly one `@`, a non-empty local part, a domain with a dot and no spaces, and total length at most 254. Full RFC 5322 is not implemented.
- [defaulted] After successful sign-up the user is logged in and redirected to `/profile`. Success of a name edit redirects back to `/profile` with a visible confirmation, using a one-time flash message stored in the session row or a query-free mechanism.
- [defaulted] Failed validation re-renders the form with HTTP 400 and keeps the entered email and name, never the password. Failed login returns 401. CSRF failure returns 403. Rate limiting returns 429 with a visible message.
- [defaulted] Authenticated pages and the login and signup pages are sent with `Cache-Control: no-store`, so the back button after logout does not show profile data.
- [defaulted] Logout is `POST /logout` with a CSRF token, because a GET logout is CSRF-able. It deletes the session row and clears the cookie.
- [safe] Minimal CSS is served from `public/style.css`, because Helmet's CSP disallows inline styles. No client-side JavaScript.
- [safe] Expired sessions are deleted opportunistically at startup and on each login.
- [safe] No documentation URLs are available (research was disabled). The spec cites none.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. The POST /login limiter counts only failed login attempts (successful logins do not consume the budget). After 10 successful logins from one IP within 15 minutes, an 11th valid login still succeeds. The README states, next to the reverse-proxy instructions, that `TRUST_PROXY` must be set when running behind a proxy. It also states that otherwise all visitors share one rate-limit bucket. _(user-impact: The app listens on HTTP only, and `TRUST_PROXY` is unset by default. Behind a reverse proxy, every visitor then appears to have the proxy's IP. The limit of 10 requests per 15 minutes per IP becomes a single shared bucket for the whole site. Ten ordinary sign-ups and logins, or ten bad attempts from one person, would lock out every user for 15 minutes. Successful logins also count toward the limit, which makes this worse on shared NATs.)_
S2. `config.js` converts an all-digit `TRUST_PROXY` to a number. It rejects the value `true` at startup with a clear message that does not print the secret. A test shows that, with `TRUST_PROXY=1`, a client-supplied `X-Forwarded-For` does not let it reset or evade the login rate limit (only the proxy-appended hop is used). _(security: A permissive `TRUST_PROXY` value such as `true` lets any client spoof `X-Forwarded-For`. This bypasses the per-IP rate limit, and express-rate-limit may refuse to start. A numeric value given as the string `1` that is passed to Express unparsed is treated as a hostname or CIDR rather than a hop count. Either way the limiter and the `Secure` flag silently behave wrongly.)_
S3. The CSP header sent over plain HTTP contains `default-src 'self'` and does not contain `upgrade-insecure-requests`. A test asserts this on GET /login. _(user-impact: Helmet's default CSP includes `upgrade-insecure-requests`. The spec says the app serves plain HTTP and the owner may first try it at `http://<server-ip>:3000`. Browsers will then try to load `/style.css` and submit forms over https, which fails. Pages render unstyled, and form posts may fail on plain HTTP, which breaks the documented run-on-a-clean-machine flow. The tests use fetch and would not catch this.)_
S4. When `openDb` creates the data directory it uses mode 0700. When it creates the DB file it sets mode 0600 on POSIX. A test checks that `(mode & 0o077) === 0` for both. The README tells the owner to keep the data directory private and to preserve those permissions in backups. _(security: The SQLite file holds every user's email and password hash. SQLite creates it with the process umask, typically 0644, and `openDb` creates the directory with defaults. On a shared server, other local users could read the file and its `-wal` and `-shm` side files, and take the hashes offline.)_
S5. `validateEmail` rejects emails that contain control characters. Signing up with a blank name and any email that passes validation always yields a stored name that passes `validateName`. A test covers a long local part and a local part of only punctuation. No sign-up input produces a 500. _(data: The blank-name default is the email local part. Email validation only forbids whitespace, so the local part could contain control characters or other characters that `validateName` rejects. The derived name would then break the name invariant. It could also make sign-up throw after the hash is computed, which gives a 500 or an inconsistent row.)_

### Explicitly out of scope

- Out of scope: defence against distributed brute-force and credential-stuffing, global caps on concurrent password hashing, limits on the total number of accounts or sessions, and CAPTCHA or account lockout. The only abuse control is the per-IP in-memory limiter. The README's known limits mention that a small server can be overloaded by many concurrent login attempts. _(performance)_

### Noted, no action

- Implement the flash confirmation without changing the specified schema (for example a short-lived `flash` cookie that is cleared on the next render). `PRAGMA user_version` stays 1 and the two tables keep exactly the specified columns. _(maintenance)_
