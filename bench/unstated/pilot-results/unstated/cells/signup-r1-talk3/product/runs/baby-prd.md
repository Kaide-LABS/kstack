# Baby PRD -- Minimal self-hosted Node.js and SQLite website with email and password accounts and an editable profile

## TL;DR
- A small website where visitors can create an account with an email and password, then log in and out.
- Once logged in, each person sees a profile page showing their name, and they can change that name.
- It is built with Node and keeps its data in a SQLite file, so it can run on your own server with no outside services.
- You will know it works when you can sign up, log out, log back in, edit your name, and still see the new name after logging in again.

## Scope
narrow

## Baby PRD

### Problem
The owner wants a minimal self-hosted website with user accounts: people register with email and password, log in, and manage a profile page with an editable name.

### Users / who it's for
Visitors who want an account on the owner's site, and the owner, who will run and host it on their own server.

### In scope
- Sign-up with email and password
- Log in with email and password, and log out
- Profile page showing the logged-in user's name
- Editing the name from the profile page
- Node.js server application
- SQLite database for all persistent data
- Runs on the owner's own server, with no managed or cloud-only services
- Short README covering install, configuration and running on a server

### Out of scope
- Password reset and forgot-password email
- Email verification
- Social or third-party login
- Admin dashboard and user management
- Avatars or file uploads
- Roles and permissions
- Account deletion
- Docker, CI and deployment automation
- Payment features

### Acceptance criteria
1. Submitting the sign-up form with a new valid email and a password creates an account and the person ends up logged in or is sent to log in
2. Signing up with an email that is already registered is rejected with a visible error and does not create a second account
3. Signing up with a malformed email or an empty or too-short password is rejected with a visible error
4. Logging in with the correct email and password reaches the profile page
5. Logging in with a wrong password or an unknown email shows the same generic error and does not log the person in
6. Opening the profile page while logged out redirects to the log-in page and shows no profile data
7. The profile page shows the logged-in user's own name and never another user's
8. Submitting a new name on the profile page saves it, and the new name is shown after a reload and after logging out and back in
9. Submitting an empty or whitespace-only name is rejected with a visible error and the saved name is unchanged
10. Inspecting the SQLite database shows no plain-text passwords; only salted hashes are stored
11. Logging out ends the session so that the profile page is no longer reachable without logging in again
12. All database access uses parameterised queries, and user-supplied text is escaped when rendered in pages
13. The app starts with a documented command on a clean machine with Node installed, using a SQLite file, and without any external service
14. Data persists across a server restart

### Constraints
- Node.js backend
- SQLite for storage
- Must be self-hostable on the owner's own server
- Passwords stored only as salted hashes using a recognised password hashing algorithm
- Small project: few dependencies and a simple structure

### Research plan
- Topic: Minimal self-hosted Node.js and SQLite website with email and password accounts and an editable profile
- Time range: last 3 years
- Items:
  1. node-sqlite-driver | SQLite access options in Node | Which SQLite library or built-in module is best supported on the current Node LTS, and does it need native compilation on a typical server? | modules: general-web, github-debug
  2. password-hashing | Password hashing recommendations | Which password hashing algorithm and parameters are currently recommended, and which Node library supports it? | modules: general-web, stackoverflow
  3. session-management | Session and cookie handling | How should login sessions be stored and secured with SQLite-backed or signed cookie sessions, including cookie flags and expiry? | modules: general-web, stackoverflow
  4. web-app-security | Basic web security for forms | What protections are needed against CSRF, XSS, login brute-forcing and user enumeration for a small server-rendered app? | modules: general-web, academic-papers
  5. self-hosting | Running Node apps on an own server | How is a small Node app commonly run and kept alive on a Linux server behind a reverse proxy with HTTPS? | modules: general-web
  6. prior-art | Reference implementations | What small open-source Node and SQLite apps with sign-up, login and profile pages exist to compare structure and pitfalls? | modules: github-debug
- Official docs to read:
  - Node.js
  - SQLite
  - Express
  - better-sqlite3
  - argon2
  - bcrypt
  - express-session
  - Helmet
- Academic searches:
  - password storage and hashing best practices for web applications
- Prior-art searches:
  - express sqlite3 user registration login profile example
  - node better-sqlite3 session authentication example

## Assumptions
- [risky area] Passwords are hashed with argon2id (or bcrypt if native builds are a problem), and a minimum password length of 8 characters is enforced.
- [risky area] Login state is kept with a server-side session stored in SQLite and delivered in an HttpOnly, SameSite cookie, with a Secure flag when served over HTTPS.
- [risky area] Forms are protected against cross-site request forgery with tokens, and login attempts are rate-limited to slow guessing.
- [risky] Email addresses are treated as case-insensitive and unique; no email is ever sent, so addresses are not verified.
- [risky area] The session secret and port come from environment variables, with an example file provided and no real secrets committed to git.
- [risky] The database file is created automatically on first start from a schema in the code, with no separate migration tool.
- [risky] The app serves plain HTTP and the owner puts it behind a reverse proxy for HTTPS; the README explains this but does not set it up.
- [safe] The 'name' on the profile is a separate display name field, entered at sign-up or defaulting to the part of the email before the @ if left blank.
- [safe] The site is server-rendered HTML pages with plain forms and minimal styling, not a single-page app.
- [safe] Express is used as the web framework, with a SQLite library chosen after checking the current Node LTS (better-sqlite3 or the built-in node:sqlite).
- [safe] Targets the current Node.js LTS release on Linux; the owner's server operating system is not specified.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> I need a small website where people can sign up with their email and a password, log in, and see a profile page with their name on it that they can edit. Node, and SQLite for the data please. I want to run it on my own server.
