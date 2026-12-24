# Project context: Minimal self-hosted Node.js + SQLite accounts site

## Goal
A small server-rendered website. Visitors sign up with email and password, log in and out, and see a profile page showing their name, which they can edit. It uses Node.js and a single SQLite file. It runs on the owner's own server with no external services. The locked PRD and its acceptance criteria are authoritative. The owner's original words were: "a small website where people can sign up with their email and a password, log in, and see a profile page with their name on it that they can edit. Node, and SQLite for the data please. I want to run it on my own server."

## Stack and why
- **Node.js (current LTS, Linux)** with ES modules. It is required by the PRD.
- **Express**: the PRD's chosen web framework. It is small and well known.
- **better-sqlite3**: a synchronous SQLite driver that suits a small single-process app. It uses parameterised prepared statements. The fallback is built-in `node:sqlite`, isolated behind `src/db.js`.
- **argon2 (argon2id)**: the PRD's recommended password hash. It stores a PHC string that includes the salt. The fallback is `bcrypt`, isolated in `src/passwords.js`.
- **helmet**: security headers.
- **Custom server-side sessions in SQLite**, custom CSRF tokens, an in-memory rate limiter and a custom HTML escaper. These replace extra packages to keep dependencies to four.
- **node:test** for tests, using real HTTP requests against the app.

## Research digest
Research was disabled for this project, so no external findings exist, no documentation URLs are available, and nothing in this spec depends on a research claim. Technical choices come from the PRD's own assumptions and general practice. Agents must verify package installation and behaviour locally and must not fetch or run anything outside normal `npm install` of the four dependencies.

## Repo layout
```
package.json            scripts: start, test; engines; "type":"module"
.env.example            placeholders only, no real secrets
.gitignore              node_modules, .env, data/, *.sqlite*
README.md               install, configure, run, reverse proxy/HTTPS, backup note
public/style.css
src/server.js           boot: load env file, loadConfig, openDatabase, listen, graceful shutdown
src/app.js              createApp({config, db}) -> Express app (no listen)
src/config.js           loadConfig(env)
src/db.js              schema + all SQL (parameterised only)
src/passwords.js        hash/verify, dummy verify
src/sessions.js         session token + cookie helpers, loadSession middleware
src/csrf.js             token issue/verify, middleware
src/validation.js       email/password/name validators + normalisers
src/html.js             escaping tagged template
src/rateLimit.js        in-memory limiter
src/routes/auth.js      /signup /login /logout
src/routes/profile.js   /profile
src/views/layout.js, src/views/pages.js
test/helpers.js         start app on port 0 with temp DB, cookie-jar fetch client
test/*.test.js
```

## Conventions and constraints
- Every SQL statement uses bound parameters. String concatenation or interpolation of user input into SQL is forbidden. All SQL lives in `src/db.js`.
- Every dynamic value in HTML goes through the escaping helper. No raw-HTML pass-through of user-derived data.
- Never log passwords, session tokens, CSRF tokens or `SESSION_SECRET`.
- Passwords are stored only as argon2id PHC strings. No plain-text or reversible storage anywhere, including logs and error pages.
- No secrets in git. `.env` is ignored, and `.env.example` has placeholders only.
- All state-changing actions are POST with a CSRF token. Logout is POST.
- Auth and profile pages send `Cache-Control: no-store`.
- No external network services at runtime. Fonts, CDNs and analytics are not allowed.
- Keep the code simple and dependencies few. Do not add runtime dependencies beyond the four listed without a strong reason.
- Run the tests for the files you change and for code that depends on them (`node --test test/<file>.test.js`). Do not repeatedly run the whole suite, because OSA runs it once per code state.
- Every agent ends with at least one real commit.

## Glossary
- **Session token**: a random 32-byte base64url value in the `sid` cookie. The DB stores only its HMAC.
- **CSRF token**: the HMAC-signed value in a hidden form field, paired with the random `csrf` cookie.
- **Name**: the user's editable display name, separate from the email.
- **PHC string**: the self-describing hash format, `$argon2id$...`, containing parameters, salt and hash.

## Phase plan
- **Phase 1 (the only phase)** delivers the whole product:
  - Part A is the core: config, DB, hashing, sessions, CSRF, validation, escaping, routes and views, and unit and core tests.
  - Part B is rate limiting, headers and error handling, edge-case and end-to-end tests (including restart persistence and DB inspection), `.env.example`, README and graceful shutdown.

## Planned architecture
A single Node process runs an Express app created by `createApp({config, db})`. A separate `server.js` handles environment loading, listening and shutdown. Separating the factory from the boot code lets tests start the real app on an ephemeral port with a temp SQLite file and drive it with real HTTP requests. The pipeline is Helmet, static assets, a size-limited urlencoded parser, cookie parsing, session loading (which sets `req.user`), CSRF verification on POST, route handlers, then 404 and error handlers. Pages are server-rendered strings built with an escaping-by-default tagged template. Choosing this over a templating dependency or an SPA keeps the dependency count at four and makes XSS handling testable in one place.

Persistence is one SQLite file, accessed only through `src/db.js`. That module owns the schema (`users`, `sessions`), pragmas (WAL, foreign keys, busy timeout) and every prepared, parameterised statement. Isolating the driver means the fallback to `node:sqlite` touches one file, which matters because research was disabled and driver compatibility with the installed Node is unverified. Sessions are server-side rows. The cookie carries an opaque random token and the DB stores only its keyed hash, so a leaked DB cannot be replayed as cookies. Server-side rows also make logout real, because deleting the row ends the session immediately, which AC11 needs. A signed double-submit CSRF token works for anonymous forms (login, sign-up) as well as authenticated ones, with no server-side CSRF storage. The alternative, per-session synchroniser tokens, would need a pre-login session.

Security posture is aimed at the small, single-process, behind-a-reverse-proxy case. Argon2id with a PHC-embedded salt covers AC10. Login returns one generic error for unknown email and wrong password, and unknown emails run a dummy verification to even out timing. An in-memory per-IP limiter slows brute force. It is knowingly non-persistent, since a persistent or distributed limiter is over-engineering for this scope. The server binds to localhost by default and speaks HTTP, and the README tells the owner to terminate TLS at a reverse proxy and set `TRUST_PROXY` and `COOKIE_SECURE` accordingly.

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
