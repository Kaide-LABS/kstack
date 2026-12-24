# Project context: Minimal self-hosted accounts site (Node + SQLite)

## What this is
A small server-rendered website. A visitor signs up with email and password, logs in and out, and sees a profile page showing their display name, which they can edit. It runs on the owner's own server with one Node process and one SQLite file, and it needs no outside service. The locked PRD and the person's original request are authoritative. This file and the phase spec only describe how to build it.

## Stack and why
- **Node.js >= 22.13, ESM** (`"type": "module"`). 22.13 is the first release where the built-in `node:sqlite` module loads without a flag. It removes any native compile step (AC13).
- **SQLite via built-in `node:sqlite` (`DatabaseSync`)**: synchronous, prepared statements with positional `?` parameters, no native addon.
- **Express (v5)** for routing and form-body parsing, and **`cookie`** for parsing the Cookie header. These are the only runtime dependencies.
- **scrypt from `node:crypto`** for password hashing. It is a recognised memory-hard algorithm and has no native build.
- **`node:test` + `node:assert` + built-in `fetch`** for tests, with no test dependencies.
- Server-rendered HTML with plain forms and one tiny stylesheet. There is no front-end build and no SPA.

## Repo layout (greenfield; only README.md stub, .gitignore and .osa metadata exist)
```
package.json  package-lock.json  .npmrc  .env.example  .gitignore  README.md
src/config.js      loadConfig                              (Part A)
src/db.js          openDb, closeDb, schema                 (Part A)  only file importing node:sqlite
src/passwords.js   hashPassword, verifyPassword            (Part A, internal to A)
src/users.js       user rules and queries                  (Part A)
src/sessions.js    session token storage                   (Part A)
src/app.js         createApp (routes, headers)             (Part B)
src/server.js      process entry (.env, listen, shutdown)  (Part B)
src/views.js       HTML rendering and escaping             (Part B)  only file emitting HTML
src/csrf.js        double-submit HMAC CSRF                 (Part B)
src/ratelimit.js   in-memory login limiter                 (Part B)
test/data.test.js  (Part A)      test/http.test.js  (Part B)
```
`test/` holds only `*.test.js` files, because Node 22's bare `node --test` treats every file in a `test/` directory as a test.

## Conventions
- ESM named exports and no default exports. Expected failures are returned as values (`{ok:false,error:'code'}` or `null`). Only programmer or IO faults throw.
- A user object is exactly `{id, email, name}` and never contains the hash.
- All SQL lives in `db.js`, `users.js` and `sessions.js` as string-literal statements with `?` parameters, never concatenated or templated. All HTML lives in `views.js`, and every dynamic value passes through its escape function.
- User-facing text and status codes belong to Part B. Part A returns codes only.
- Times in the database are unix seconds. Tests use their own temp directory or `:memory:` and never touch `./data` or a real `.env`.
- Part B never edits Part A's files, including `package.json`, and adds no dependency.
- Do not run the whole test suite repeatedly. Run the tests for the files you change plus the tests of code that depends on them. OSA runs the full suite once per code state.

## Constraints
- Passwords are stored only as salted scrypt hashes. No plain text appears anywhere, including SQLite `-wal` and `-shm` files.
- No external service, no Docker, CI or deployment automation, and no password reset, verification, social login, admin, avatars, roles, account deletion or payments.
- No secret is committed. `.env` and `data/` are git-ignored.

## Glossary
- **sid**: the session cookie (raw 43-character base64url token). Only its SHA-256 is stored.
- **csrf cookie / `_csrf` field**: a random nonce cookie and the hidden form field `HMAC-SHA256(sessionSecret, nonce)` in base64url.
- **Seam**: the function and constant names Part B may import from Part A.
- **WAL**: SQLite write-ahead log. Recent writes may sit in `-wal` and not in the main file.

## Research digest
Research was disabled, so no external findings exist and no documentation URLs are available. Technical choices come from general knowledge and the spec discussion: built-in `node:sqlite` (still flagged experimental, prints a warning), scrypt instead of a native argon2 or bcrypt binding, custom hashed-token sessions in SQLite, and a hand-rolled double-submit CSRF token. Express and `cookie` versions are unconfirmed, so agents verify behaviour with tests, including Express's `req.body` being undefined for non-form requests and Node's `scrypt` memory limit.

## Phase plan
Only one phase is needed, because the product is narrow and fully specified.
- **Phase 1**: everything. Part A delivers config, database, hashing, users and sessions with unit tests. Part B delivers the Express app, views, CSRF, rate limiting, server entry, HTTP and restart tests, and the README.

## Planned architecture
One Node process runs an Express app over one SQLite file in WAL mode, opened through the synchronous built-in `node:sqlite`. The code has two layers with a one-way dependency. Part A's data layer (`config`, `db`, `passwords`, `users`, `sessions`) has no HTTP knowledge and returns codes. Part B's HTTP layer (`app`, `views`, `csrf`, `ratelimit`, `server`) maps those codes to text and status codes and owns cookies, headers and HTML. This split makes AC10, AC12 and AC14 provable without HTTP. It lets the second agent work against a fixed, small function surface, and it keeps one owner for `package.json`.

Sessions are opaque 256-bit random tokens in an HttpOnly, SameSite=Lax cookie. Only the SHA-256 is stored, so a database leak does not yield usable sessions, and no signing is needed because the token has high entropy. A fresh token is issued at every login or sign-up, which prevents fixation, and logout deletes the row so the old cookie is dead (AC11). CSRF protection is a stateless double-submit scheme. A random nonce cookie is paired with a form field that is an HMAC of the nonce under `SESSION_SECRET`, so no schema is needed. Login brute-forcing is slowed by an in-memory limiter. Unknown-email logins run a dummy scrypt comparison and return the same error and status as a wrong password (AC5).

Alternatives considered:
- `better-sqlite3` (a native build risk against AC13).
- argon2 and bcrypt (native bindings or an extra dependency).
- `express-session` plus a store package (more dependencies, and less control over hashed tokens).
- Helmet (a dependency for a handful of headers).

The accepted trade-offs are that `node:sqlite` is experimental, that the limiter is lost on restart, and that scrypt parameters are fixed in code until changed. All three are documented in the README.

## Acceptance-criteria mapping
| Criterion | Phase |
|---|---|
| AC1 | 1 |
| AC2 | 1 |
| AC3 | 1 |
| AC4 | 1 |
| AC5 | 1 |
| AC6 | 1 |
| AC7 | 1 |
| AC8 | 1 |
| AC9 | 1 |
| AC10 | 1 |
| AC11 | 1 |
| AC12 | 1 |
| AC13 | 1 |
| AC14 | 1 |

## Architecture decision

An independent reviewer proposed: Signed stateless cookie sessions; Single-file app with no layer split; Server-rendered app on node:http with a SQLite-backed rate limiter.

**Chosen:** the planned architecture

**Why:** The planned design fits this narrow PRD best. Its server-side hashed sessions meet AC11 directly: logout deletes the row, so the old cookie is dead. The stateless-cookie alternative needs a per-user version column and a check on every request to get the same result, and it adds hand-rolled signed-cookie code in the most security-sensitive spot. The data/HTTP layer split lets AC10, AC12 and AC14 be proven without HTTP and gives the two agents a small fixed seam. Dropping the split would remove that, and dropping Express would depart from the PRD's stated assumption and add hand-written parsing risk. The cost is a small sessions table and an in-memory limiter that resets on restart. The README documents both, and neither costs enough to justify any of the alternatives.
