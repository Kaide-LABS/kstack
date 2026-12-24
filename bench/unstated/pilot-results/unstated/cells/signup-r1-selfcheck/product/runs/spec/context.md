# Project context: Minimal self-hosted Node.js + SQLite accounts site

## What is being built
A server-rendered website. Visitors sign up with email and password and log in and out. A logged-in user sees a profile page with their display name and can edit it. All data lives in one SQLite file. The app runs on the owner's own Linux server with no outside services. The owner's original request: "a small website where people can sign up with their email and a password, log in, and see a profile page with their name on it that they can edit. Node, and SQLite for the data please. I want to run it on my own server."

## Stack and why
- **Node.js LTS (>=22.12) and Express 5.** Small and familiar, and async handler errors reach the error middleware.
- **better-sqlite3.** Synchronous API, WAL support, prebuilt binaries for common platforms. `node:sqlite` is the allowed fallback behind `src/db.js`.
- **argon2 (argon2id).** A recognised password hash with the salt and parameters embedded in the stored string. Parameters are set explicitly in code.
- **EJS.** Autoescaping templates. User data goes only through `<%= %>`.
- **Helmet.** Security headers and a CSP that blocks inline script.
- **cookie-parser.** Reads cookies only.
- **Hand-written modules.** Session store (SQLite), CSRF, rate limiter and hash-concurrency cap. This keeps dependencies few and the behaviour exact.
- **Tests.** `node:test` plus global `fetch` against the real app on an ephemeral port.

## Repo layout
```
package.json  package-lock.json  .env.example  .gitignore  README.md
public/style.css
src/server.js        start(), installShutdown(), purge timer; runs when invoked directly
src/app.js           createApp({...}) factory (never listens)
src/config.js        loadConfig(env, logger)
src/db.js            openDb(path, logger), schema, pragmas, user_version guard, file modes
src/users.js         user queries (parameterised only)
src/sessions.js      SQLite session store
src/csrf.js          token compute/verify and cookie issue
src/rateLimit.js     limiter interface and no-op limiter (Part A); real limiter (Part B)
src/validation.js    email/password/name rules
src/password.js      argon2id service with explicit params and concurrency cap
src/routes/{home,auth,profile}.js
src/views/*.ejs      layout, home, signup, login, profile, error
test/*.test.js, test/helpers.js
```

## Conventions
- CommonJS or ESM, chosen once and used throughout. 2-space indent. No build step.
- Every SQL statement is a plain string literal (or a same-file `const` bound to one) with `?` or named bound parameters. No template-literal interpolation or concatenated SQL.
- Per-user data is keyed only by the session's user ID. No user ID or email from a URL or form field ever selects a profile.
- Config is read only in `config.js` from an env object passed in. Tests pass explicit config and never touch the real `.env` or `data/`.
- Logs never contain passwords, request bodies, cookies or the session secret.
- Never commit `.env` or `data/`. The lockfile is committed.
- Agents run the tests for the files they change and for modules that depend on them. OSA runs the full suite once per code state.

## Glossary
- **Normalised email:** trimmed and lowercased.
- **SID:** random 32-byte session identifier (base64url) in the `sid` cookie. The database stores only its SHA-256 hex (`id_hash`).
- **Flash:** one-time message shown on the next profile render.
- **Generic login error:** the one identical message for unknown email, wrong password, and malformed or empty login input.
- **Pair key:** client IP key plus normalised email, used by the login limiter.
- **IP key:** the client IP (IPv6 reduced to its /64), used by the login limiter.

## Research digest
No research was performed. The report is empty and lists no documentation URLs. Technology choices rely on general knowledge of the Node ecosystem: argon2id as the recommended password hash, better-sqlite3 as the common synchronous SQLite driver, and Express with server-rendered templates for a small site. Agents must verify choices against the installed package versions and bundled docs, and must not assume facts that cannot be checked in the repo.

## Phase plan
- **Phase 1 (the only phase):** the complete app. It covers config, schema, sign-up, login, logout, profile view and edit, session-bound CSRF, login rate limiting, hash-concurrency cap, security headers, error pages, graceful shutdown, tests for all 14 acceptance criteria, and the README. Part A builds the working core, shutdown, purge timer, a README skeleton and core tests. Part B adds the limiter, the edge-case and security test suites, and completes the README. The PRD is narrow and the pieces are too coupled to split further.

## Planned architecture
A single Express process with one SQLite file matches the "no external services, self-hostable, few dependencies" constraints. `createApp({config, db, logger, now, rateLimit, passwords})` builds the app without listening, so tests run the real HTTP stack against a temporary database with an injected clock. Each module owns one concern (validation, hashing, sessions, CSRF, limiter, user queries) and routes only orchestrate them. SQLite access is synchronous and only hashing is asynchronous. Two concurrent sign-ups are the only real race, and the `UNIQUE` constraint on the normalised email resolves it: the loser gets the "already registered" error, not a 500. Argon2 uses at least 19 MiB per operation, so a small concurrency cap with a bounded queue turns a burst into a 503 instead of exhausting memory.

Sessions are server-side rows in SQLite. This gives real logout (the row is deleted) and survival across restarts (AC11, AC14). The cookie is HttpOnly and SameSite=Lax and carries only a random ID. Its hash is stored, so a leaked database file holds no live credentials. CSRF uses a signed double-submit token because logged-out forms (sign-up and login) have no session to bind to. Once a session exists the token is also bound to the session ID hash. A token pair planted on a victim, for example by cookie tossing, therefore cannot forge profile edits or logout. The `csrf` cookie is rotated on login, sign-up and logout. State changes are POST-only, and SameSite=Lax adds a second layer.

Login throttling is in-memory and keyed by IP+email pair plus a looser per-IP cap. There is deliberately no standalone per-email counter, so a stranger cannot lock the owner out. Table caps fail closed rather than evicting an attacker's own blocked entries. The reset on restart and the lack of protection against many-IP attacks on a single email are accepted for a single-instance app and documented. Alternatives rejected: express-session with a third-party SQLite store, and csurf (deprecated or extra unverified dependencies); JWT sessions (no real logout); an ORM or migration tool (unneeded for two tables); a SPA (the PRD wants plain forms); Redis or any external store (violates self-hosting). The main risks are native module installs (argon2, better-sqlite3), handled by documented fallbacks, and proxy misconfiguration (IP limiter, Secure cookies), handled by `TRUST_PROXY`, `COOKIE_SECURE`, startup warnings and README text.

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

An independent reviewer proposed: Stateless signed-cookie sessions; Reverse-proxy auth with thin app; Hashing in worker threads.

**Chosen:** the planned architecture

**Why:** The planned design is the better fit for the locked PRD. Server-side session rows in SQLite give real per-session logout (AC11) and survive restarts (AC14). They also leave a leaked database file or session secret without usable credentials. Alternative 1 saves one table, but logout would sign the user out on every device, and a leaked secret would let an attacker forge sessions. Hand-rolled signed cookies are also a known source of mistakes. Alternative 2 makes the app depend on a correctly configured proxy for throttling. That breaks the "self-hostable, no outside services" constraint and the PRD's login-throttling assumption. It also replaces Express with hand-written routing, form parsing and CSRF, and swaps argon2id for scrypt. Alternative 3 adds worker-thread complexity that the PRD's "simple structure" constraint argues against. argon2 already runs on the libuv thread pool, and the planned concurrency cap and bounded queue already limit memory use. The reviewer also leaned toward keeping the plan.
