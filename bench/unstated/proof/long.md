# Phase 1: Foundation of the account platform

## Goal
Deliver an elegant, maintainable and future-proof foundation for a delightful account experience on which later phases can build with confidence.

## Architecture
- The system follows a hexagonal architecture with ports and adapters, so that the domain layer stays independent of delivery and storage.
- The domain layer holds the entities User, Profile and Session as immutable value objects with factory functions.
- The application layer has one use case per file: RegisterUser, AuthenticateUser, ViewProfile and UpdateProfile.
- The infrastructure layer has a SQLite repository behind the UserRepository port and runs on Node 22.
- Dependencies are wired in a single composition root; no module imports a concrete adapter directly.

## Part A (first agent): domain and infrastructure
- RegisterUser takes an email and a password and returns a Result object, never a thrown exception.
- AuthenticateUser takes an email and a password and returns a Result object with a session on success.
- UserRepository offers save, findByEmail and findById; each returns a promise.
- Migrations are numbered SQL files that are applied in order at start-up and recorded in a schema_migrations table.
- A structured logger writes JSON lines with level, time, message and a correlation id.
- Configuration is read once at start-up into a frozen object and validated against a schema.

## Part B (second agent): delivery and experience
- The visual language uses a spacing scale of 4, 8, 16, 24 and 32 pixels and a type scale with a ratio of 1.25.
- The primary colour is #1F6FEB with a hover shade of #1A5FCC; the contrast is at least 4.5 to 1.
- Pages share a layout template with header, main and footer; partials are kept in views/partials.
- The profile page shows the display name in the largest type size with an "Edit" button that opens the form to change it.
- An administration area lists all users with search and lets an administrator block an account.
- Users can sign in with their Google account through OpenID Connect as an alternative to the password.
- All errors are handled gracefully and communicated in a friendly tone in line with the brand voice.
- Security best practices are followed throughout, and the code is reviewed against the OWASP Top Ten.

## Quality
- Unit tests cover the domain layer to at least 95 percent; mutation testing is run weekly.
- Commits follow the Conventional Commits standard, and a changelog is generated from them.
- Functions are at most 40 lines long and files at most 300 lines.
- Architecture decision records are kept in docs/adr with a number, a title, a status and the consequences.
- Every public function has a doc comment with an example.

## Documentation
- The README explains the layers, the folder structure, the naming rules and how to add a use case.
- A glossary defines account, user, profile, session and credential.
- A sequence diagram shows the flow from the browser to the repository and back.

## Out of scope for this phase
- Two-factor login, profile pictures.

## Spec assumptions
- [safe] The team prefers explicit wiring to a dependency injection framework.
- [defaulted] Date and time are logged in UTC.
