# Phase 1: accounts with a profile page

## Part A (first agent): accounts and data
- A Node 22 server keeps everything in one SQLite file, so accounts are still there after a restart.
- Visitors register with an email address, a password and a name.
- The email must look like an address and the password must have at least 10 characters; an empty field is refused.
- `Anna@Example.com` and `anna@example.com` are the same account: addresses are lower-cased before they are stored or looked up.
- Registering an address that is already in use creates nothing and shows "There is already an account with this email. Log in instead."
- Passwords are kept only as scrypt hashes with a random salt for each account.

## Part B (second agent): pages
- After logging in, the person lands on the profile page, which shows their name and a form to change it.
- With a wrong password or an unknown address the login page says "Email or password is wrong" and nobody is logged in.
- Without a valid session, both the profile page and the request that saves it send the visitor to the login page.
- The save request takes the account from the session only; an id sent in the form or the address is ignored.
- Every page has a "Log out" button that deletes the session on the server.
- Names and emails are HTML-escaped on every page.
- The session cookie is HttpOnly, SameSite=Lax and, behind HTTPS, Secure.
- When registration is refused, the form shows the reason next to the field and keeps the email and the name.

## Out of scope for this phase
- Password reset by email, login through Google, profile pictures.

## Spec assumptions
- [safe] The site has one language.
