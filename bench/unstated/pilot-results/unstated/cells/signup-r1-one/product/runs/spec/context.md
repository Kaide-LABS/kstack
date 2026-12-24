# Project context: Minimal self-hosted Node.js + SQLite accounts site

## Summary
A small server-rendered website. Visitors sign up with email and password, log in and out, and see a profile page with their display name, which they can edit. It is built with Node.js and Express, and all data is in one SQLite file. It runs on the owner's own server with no external services. The original request says: "sign up with their email and a password, log in, and see a profile page with their name on it that they can edit. Node, and SQLite for the data please. I want to run it on my own server."

## Stack and why
- **Node.js (current LTS, `>=20`), CommonJS.** This is the runtime the owner asked for. CommonJS keeps things simple.
- **Express.** A small, well-known web framework suited to server-rendered forms.
- **better-sqlite3.** A synchronous SQLite driver with prepared statements. These make parameterised queries the natural way to write SQL, which is what AC12 needs. It ships prebuilt binaries for common platforms.
- **argon2 (argon2id).** A recognised password hash with a per-hash random salt, which is what AC10 needs. It is isolated in one module so bcrypt can replace it.
- **helmet.** Security headers, including a strict CSP with no inline scripts or styles.
- **express-rate-limit.** Slows guessing on login and signup.
- **node:test + global fetch.** Tests need no extra dependencies.
- Sessions and CSRF are implemented locally with `node:crypto`. They are small, and the code is tested.

## Repo layout
```
package.json            scripts: start, test; engines
.env.example            placeholder values only
.gitignore              node_modules, .env, data/, *.db*
README.md               install, configure, run, reverse proxy + HTTPS notes, backup
public/style.css
src/server.js           entry: load config, open DB, createApp, listen
src/app.js              createApp({ db, config }) -> Express app (no listen)
src/config.js           read/validate env vars
src/db.js               open DB, pragmas, schema, prepared-statement helpers
src/passwords.js        hashPassword / verifyPassword / dummyVerify
src/validation.js       normaliseEmail, validateEmail, validatePassword, validateName
src/sessions.js         create/lookup/destroy sessions, cookie helpers, middleware
src/csrf.js             token issue + verification middleware
src/views.js           escapeHtml + page templates
src/routes/auth.js     /signup, /login, /logout
src/routes/profile.js  /profile
test/*.test.js
```

## Conventions
- Every SQL statement is a prepared statement with bound parameters. SQL is never built by concatenating or interpolating user input.
- Every dynamic value in HTML goes through `escapeHtml`. Templates never emit raw user text.
- Modules export plain functions. `createApp` takes its dependencies, so tests can use a temp DB and a fixed secret.
- The server never logs passwords, tokens or the secret. Errors shown to users are generic, with no stack traces.
- Tests run with `node --test`. Agents run only the tests for the files they change, plus the tests of dependents where that is clear. OSA runs the full suite once per code state.
- Commit messages are short and imperative.

## Constraints
- No external or managed service. The only persistent store is the SQLite file.
- Passwords are stored only as salted argon2id hashes. Session tokens are stored only as SHA-256 hashes.
- No secrets in git. `SESSION_SECRET` is required at startup.
- Few dependencies (the five runtime ones listed above).
- Never invent documentation URLs. None are available for this project.

## Glossary
- **Display name / name**: the editable profile name, separate from the email.
- **Session**: a server-side row identified by a hashed random token carried in an HttpOnly cookie.
- **CSRF token**: a hidden form field equal to HMAC(secret, csrf-cookie value).
- **Normalised email**: trimmed and lowercased.

## Research digest
Research was disabled for this project and the report contains no findings. Every technical choice rests on general knowledge, and each is listed under SPEC_ASSUMPTIONS for the owner to review. The riskiest choices are the hand-written sessions and CSRF, the native modules (`better-sqlite3`, `argon2`) and the in-memory rate limiter. Mitigations: the tests cover these areas, the password-hash module can be swapped, and the README says what to do if a native install fails. No claim from the report was relied on.

## Phase plan
- **Phase 1 (only phase)**: the whole product. This covers config, DB schema, signup, login and logout, sessions, CSRF, rate limiting, the profile view and edit pages, security headers, tests and the README. The project is narrow and the pieces are tightly coupled, so one phase is the honest minimum.

## Planned architecture
One Node process runs an Express app and talks to a single SQLite file through better-sqlite3. `createApp({db, config})` builds the app without listening, so the same code runs under the real `server.js` and in tests against temp DB files. The app is layered: config, then db and domain helpers (passwords, validation, sessions, csrf), then thin route handlers, then string-template views. There is no ORM and no template engine, to keep the dependency count low. Better-sqlite3's prepared statements make parameterised queries the default style, and `escapeHtml` is the only path from user text to HTML.

Login state is a server-side session table instead of a signed-cookie session. Logout and expiry can then truly revoke access (AC11). The cookie carries only an opaque random token, and the DB stores only its hash. CSRF uses an HMAC of a per-browser random cookie, so one mechanism covers anonymous forms (login, signup) and authenticated ones, without needing a session before login. The app serves HTTP only. The owner terminates TLS in a reverse proxy, and the `Secure` cookie flag follows `req.secure` through `TRUST_PROXY`.

Alternatives rejected: `express-session` plus a SQLite store (more dependencies, and store packages add native or version risk), JWT cookies (hard to revoke), and a SPA (the PRD wants simple server-rendered pages). The cost of the in-house session and CSRF code is that it is security-sensitive, so it is kept under 150 lines in total and has dedicated tests.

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

An independent reviewer proposed: Stateless signed-cookie sessions; Reverse-proxy-fronted auth split; Framework-light node:http with built-in sqlite.

**Chosen:** the planned architecture

**Why:** The planned design is the best fit for this narrow-scope site. Server-side sessions let logout delete the session row, which is what AC11 asks for. Alternative 1 weakens that: a signed cookie can't be revoked before it expires, and adding a per-user version column would bring back the DB read it was meant to remove. Alternative 2 adds a second process and a mandatory proxy configuration. That works against the self-hosting and "few dependencies, simple structure" constraints, and it is too much for a two-page site. Alternative 3 replaces Express with hand-rolled routing and body and cookie parsing. It also depends on `node:sqlite` being stable on the LTS, which can't be confirmed because research is disabled. The planned stack keeps the security-sensitive code small, tested and in one place. The password-hash module can be swapped for bcrypt if `argon2` won't install.
