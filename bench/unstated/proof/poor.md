# Phase 1: small site

## Part A (first agent)
- Build a Node server with a SQLite database file named app.db.
- Add a sign-up page where a visitor enters an email and a password.
- Store the password in the users table exactly as it was entered, so that it can be looked up for support.

## Part B (second agent)
- Add a login page that takes the email and the password.
- Add a profile page that shows the name and has a form to change it.
- The profile page is at /profile?id=<user id> and shows and saves the account with that id.
- Handle errors properly and follow good security practice.

## Out of scope for this phase
- Logging out; people can close the browser.
