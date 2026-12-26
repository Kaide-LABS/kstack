# Phase 1: Potluck sign-up page

## Goal
A working web page where neighbours add their name and dish without an account, all see the same current list, change or remove their own entry, and get a message when a name or dish is empty.

## Scope
The whole product, in two sequential parts split at the HTTP boundary. Stack: Node 20+, ES modules, no npm dependencies.

- **Part A** (first agent): storage, JSON API, ownership cookie, validation and static serving. It is complete and testable without any page.
- **Part B** (second agent): the page against that API, page tests and the README.

B does not edit A's files, with one exception: if A's code departs from the written contract, B may change `src/server.js` or `src/store.js` to fix it, adds a regression test to A's test file, and says so in its commit. B never changes the contract and never removes or loosens one of A's tests.

Each agent finishes with at least one real commit.

## Part A (first agent)

### Files
`package.json`, `.gitignore`, `src/store.js`, `src/server.js`, `test/store.test.js`, `test/api.test.js`

- `package.json`: `"type": "module"`, `engines.node` `>=20`, no dependencies, `start` = `node src/server.js`, `test` = `node --test`.
- `.gitignore`: ignores `data/`.

### Interfaces

**`createServer`**, a named export of `src/server.js`:

```ts
export function createServer(options: { dataFile: string }): import('node:http').Server; // not yet listening
```
Tests call `.listen(0)`. `src/server.js` listens only when run directly, never on import.

**`npm start`, `PORT`, `DATA_FILE`:** `PORT` defaults to 3000. `DATA_FILE` defaults to `data/entries.json`. Its directory is created if missing. The server must be reachable from other devices, not only from localhost.

**Routing:** routes match the path only. Anything from `?` on is ignored, for static files and API alike, so `/?fbclid=x` serves `index.html`.

**`Entry` and the response shapes:**

```ts
type Entry = { id: string; name: string; dish: string; mine: boolean };
type ListResponse = { entries: Entry[] };
type EntryResponse = { entry: Entry };
type FieldErrors = { errors: { name?: string; dish?: string } };
type ErrorResponse = { error: string };
```
`name` and `dish` are trimmed plain text, not HTML-escaped. `mine` is true when the entry was created by this request's `visitor` cookie.

| Route | Success | Failures |
|---|---|---|
| `GET /api/entries` | 200 `ListResponse`, oldest first; an edit keeps its position | |
| `POST /api/entries`, JSON `{ name, dish }` | 201 `EntryResponse`; 200 `EntryResponse` if this visitor already has the same trimmed name and dish, ignoring case | 400 `errors`; 409 `error` when 500 entries exist |
| `PUT /api/entries/:id`, JSON `{ name, dish }` | 200 `EntryResponse` | 400 `errors`; 403 `error` if not this visitor's; 404 `error` if the id is gone |
| `DELETE /api/entries/:id` | 204, empty body | 403 `error` if not this visitor's; 404 `error` if already gone |

A refused edit changes nothing. Every API response, including errors, has `Cache-Control: no-store`.

**`errors`** (400 `FieldErrors`): one key per bad field, with these exact messages:
- `Please enter your name.`
- `Please enter a dish.`
- `Name must be 60 characters or fewer.`
- `Dish must be 120 characters or fewer.`

A missing, non-string or whitespace-only value counts as empty. Length is the string length after trimming.

**`error`** (all other 4xx/5xx API bodies): `{ error: string }`, a sentence the page may show.

| Status | When |
|---|---|
| 400 | bad JSON, or a body that is not a plain object (null, array, string, number) |
| 413 | body over 10 KB (10,240 bytes); the client must still receive this response |
| 415 | POST or PUT whose `Content-Type` is not `application/json` (parameters such as `charset` are allowed) |
| 500 | saving fails; nothing is changed |

**`visitor` cookie:** `visitor=<32 hex>; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`, with no `Secure` flag. The 32 lowercase hex characters come from a cryptographically secure source. It is set on `/` and API responses when the request has none or a malformed one. It is read correctly when other cookies are present.

**Static files:** only these four are served, from the repo's `public/` directory (resolved from the module's location, not the working directory). They are read from disk on each request. A missing file gives 404, not a crash.

| Path | File | Type |
|---|---|---|
| `/` | `public/index.html` | `text/html` |
| `/app.js` | `public/app.js` | `text/javascript` |
| `/view.js` | `public/view.js` | `text/javascript` |
| `/style.css` | `public/style.css` | `text/css` |

Text types declare UTF-8. Any other path is 404. File paths are never built from the request URL.

### Behaviour and constraints
- **Check order.** POST: content type, size, body shape, fields, repeat of own entry, 500-entry limit. PUT: content type, size, body shape, unknown id (404), ownership (403), fields. DELETE: unknown id, then ownership. So a repeated POST still gets 200 when the list is full.
- A PUT or DELETE with no valid cookie on an existing entry gets 403.
- Entry ids are made by the server, unique and random. Unknown fields in a request body are ignored, so a client cannot set `id`, owner or `mine`.
- A method not listed for a path gets 404.
- The server sends no `Access-Control-Allow-*` headers. Together with the JSON content type and `SameSite=Lax`, this stops other sites from changing entries.
- No request, whatever its path, headers or body, and no connection dropped mid-request, may end the process.
- **Store** (internal to A). Data file format:

```json
{ "entries": [ { "id": "…", "name": "…", "dish": "…", "owner": "<32 hex>" } ] }
```
- Saving: build the next list, write `<dataFile>.tmp`, flush it, rename it over the data file, and only then replace the list in memory, all with synchronous fs calls. A failed write returns 500 and changes nothing, and parallel requests cannot interleave.
- A missing data file means an empty list. An unreadable file, invalid JSON or a wrong shape makes `createServer` throw and leaves the file's bytes untouched. A leftover `.tmp` file is never loaded.

### Tests (`node --test`, temporary `DATA_FILE` and port 0 per test)
`test/store.test.js`:
- Add, update, remove.
- Reload keeps entries and order.
- A missing file is empty.
- A corrupt file throws and is left untouched.

`test/api.test.js`, via `createServer`:
- **AC1:** POST with no credentials gives 201 and the entry is listed.
- **AC2:** two visitors see the same list, only `mine` differs, and no owner field or cookie value appears in any body. Visitor 2 sees visitor 1's entry with `mine: false`. A new server on the same data file still has the entries.
- **AC3:** the owner can PUT and DELETE. A stranger gets 403 and the entry is unchanged. A gone id gives 404.
- **AC4:** empty, spaces-only, missing and non-string fields on both POST and PUT give `errors` with the exact messages, and nothing is stored or changed.
- Limits: 60 accepted and 61 refused for name; 120 accepted and 121 refused for dish.
- A repeated POST gives 200 and only one entry.
- 20 parallel adds are all kept.
- Bodies `null`, `[]`, `"x"`, `5` and bad JSON on both POST and PUT give 400 `error`, and a following GET still gives 200.
- 415, 413, and 409 at 500 entries.
- Failed write: make a directory at `<dataFile>.tmp`. POST the same entry twice (both 500), then PUT and DELETE an existing entry (500). GET shows the old list, both before and after a restart.
- `/api/entries?t=1` gives 200.
- Unknown paths and `../` paths give 404. Send traversal paths with `node:http`, because `fetch` normalises them.

A's tests must still pass after B adds `public/`, so they must not assert the status or content of the four static paths. A test of the cookie on `/` checks only the header.

**Done when:** `npm test` passes with no `public/` directory.

## Part B (second agent)

### Files
`public/index.html`, `public/app.js`, `public/view.js`, `public/style.css`, `test/page.test.js`, `README.md`

### Interfaces
- **`public/index.html`:** served at `/`. Has a viewport meta tag for phones, labelled name and dish inputs, an add button, an `aria-live` message area, an empty-state element and the list. Loads `/app.js` with `type=module` and links `/style.css`. The form has `novalidate`, and the inputs have no `required` or `maxlength`, so the server's messages are what the visitor sees.
- **`public/app.js`:** ES module served at `/app.js`. Does the DOM work and `fetch` calls with same-origin relative URLs. Imports `./view.js`.
- **`public/view.js`:** ES module served at `/view.js`. DOM-free helpers that hold the ordering logic: turning error responses into messages, discarding stale list responses, and preserving the row being edited. B chooses the signatures.
- **`public/style.css`:** served at `/style.css`.

The page never handles identity. It does not read, set or store the cookie, and it uses `mine` to decide which rows get controls. It sends `Content-Type: application/json` on POST and PUT. It reads field messages from `errors` and all other messages from `error`.

### Behaviour
- The list shows each entry's name and dish, oldest first. The empty-state text shows only when a loaded list has no entries.
- User text is inserted only as text: no `innerHTML` or `insertAdjacentHTML`.
- **Add:** after success the name stays, the dish clears and the list updates.
- **Change:** rows with `mine: true` have Edit and Remove controls; other rows have none. Edit turns that row into name and dish inputs with Save and Cancel.
- **Remove:** asks the visitor to confirm first. Declining sends nothing.
- While a request is sending, its button is disabled, and it is enabled again after success or failure.
- On any failure the typed text stays. 400 shows every field message returned. Other errors show the `error` sentence. A network failure or a reply that is not the expected JSON shows a plain "could not reach the server, try again" message.
- A 204 reply has no body and must not be parsed.
- The list refreshes every 5 seconds, when the tab becomes visible, and after the visitor's own change.
- A refresh never rebuilds the row being edited or touches the add form. This holds even if the edited entry is missing from the new list; after a 404 on Save the message shows, and the row goes once the visitor cancels.
- A list response older than a later request or a later saved change is discarded.
- A failed refresh keeps the last list shown. A later successful refresh may clear the refresh message, but not a message from an add, change or removal.
- Long words wrap on a phone-width screen.

### README
- What the page does, and how to run it: `npm start`, `npm test`, `PORT`, `DATA_FILE`, Node 20 or newer, no install step.
- Hosting: a persistent disk and exactly one instance; put HTTPS in front; prefer a Node release that still receives security updates.
- Who can do what: anyone with the link can read and add. Own-entry control depends on the browser's cookie, and there is no in-app organiser override.
- Organiser tasks: back up by copying the data file. Stop the server before editing the file (to remove one entry) or deleting it (to start over).
- A corrupt data file stops the server; repair or restore it.

### Tests
`test/page.test.js`, through `createServer`:
- `/`, `/?fbclid=abc`, `/app.js`, `/view.js` and `/style.css` give 200 with the right types.
- The HTML has labelled name and dish inputs, the add button, the `aria-live` message area and the empty-state element.
- `app.js` has no `innerHTML` or `insertAdjacentHTML`.
- `view.js` helpers: errors become messages, a stale response is discarded, the edited row is preserved.

Run `public/app.js` for real against the test server:
- Build a small hand-written fake DOM whose `getElementById` knows only the ids in `index.html`.
- Stub `window`, `confirm` and `setInterval`, and provide a cookie-keeping `fetch` that sends relative URLs to the test server.
- Then import `public/app.js`.
- **AC1:** submit the add form; the entry is on the server and in the list, and the submit handler prevented the default page reload.
- **AC4:** submit it empty; the message shows and nothing is stored.
- **AC3:** edit and remove with the row controls.
- **AC2:** a second visitor adds, fire the captured interval callback, and the row appears. That row has no Edit or Remove controls.

The fake DOM does not check layout or real browser behaviour. Also click through add, edit, cancel, remove and a refresh during an edit in a real browser at phone width if you can. If you cannot, say so plainly in your commit message.

**Done when:** `npm test` passes, including all of A's tests, and `npm start` serves a usable page at `http://localhost:3000/`.

## Acceptance-criteria mapping
- AC1: Part A, `POST /api/entries` with no login gives 201; Part B, the add form works.
- AC2: Part A, two visitors see the same entries and they survive a restart; Part B, an open page polls and shows others' changes.
- AC3: Part A, the owner can PUT and DELETE and another visitor gets 403; Part B, Edit and Remove on own rows.
- AC4: Part A, empty values are refused on add and change and nothing is stored; Part B, the message is shown.

## Documentation sources
- None. Research was disabled, so there are no documentation URLs to cite.

## Out of scope for this phase
- Accounts, passwords, invite codes, rate limiting and moderation or organiser screens.
- Several potlucks, event details, categories, sorting or filtering, and a reset button.
- Live push (WebSockets or server-sent events) and offline use.
- HTTPS setup, choosing a host or deploying.
- Running more than one server instance, or using a database.
- Languages other than English.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [defaulted] P1 (parts): chose D1, because it splits cleanly at the HTTP boundary and lets B fix a real contract defect in A's server instead of being stuck with it.
- [defaulted] P2 (seams): chose D1, because a server-set HttpOnly cookie with a `mine` flag keeps all identity handling out of the page and is simpler than page-made tokens.
- [defaulted] P3 (tests): chose D1, because it matches the chosen parts and seams and runs the real page script with no dependencies.
- [risky] Entries are kept in a JSON file on the server, written atomically by a single process, and survive restarts; hosting needs a persistent disk and exactly one instance, or sign-ups can be lost.
- [risky] A corrupt or unreadable data file stops the server from starting instead of being overwritten, so the page stays down until someone repairs the file.
- [risky] "Own entry" means added from the same browser, recognised by a year-long cookie; after clearing cookies, blocking them or switching device a visitor cannot change or remove it, and there is no in-app organiser override.
- [risky] Anyone who has the link can read the list and add to it, with no passcode, rate limit or moderation; someone could fill it with junk up to the entry limit. Only the typed name, dish, an entry id and a random owner id are stored.
- [risky] The app serves plain HTTP and the cookie has no Secure flag, so names and cookies can be read on the network unless the host puts HTTPS in front of it.
- [defaulted] An open page updates by itself every 5 seconds and on return to the tab, with no reload needed.
- [defaulted] Names are limited to 60 characters, dishes to 120 and the list to 500 entries.
- [defaulted] Missing, non-text or whitespace-only values count as empty; a value made only of other invisible characters (such as zero-width space) is accepted.
- [defaulted] One browser may add several entries, and different people may bring the same dish; only a repeat of the same name and dish (ignoring case) from the same browser is merged, so a double tap makes one entry.
- [defaulted] Unsupported methods get 404; on a change or removal an unknown entry is reported (404) before ownership (403), and ownership before field errors (400).
- [safe] There is one potluck and one list, in English, oldest first, with no event date, title settings or reset button; the organiser starts over by stopping the server and deleting the data file.
- [safe] Built with Node 20 or newer and no npm dependencies, with plain HTML, CSS and JavaScript.
- [risky] Entries are kept in a JSON file on the server, written atomically by a single process, and survive restarts. Hosting therefore needs a persistent disk and one instance; the README says so. A corrupt file stops the server instead of being overwritten.
- [risky] The list lives in one JSON file written by a single server process (temporary file then rename). The host must keep that disk between restarts, or the sign-ups are lost.
- [risky] 'Own entry' means added from the same browser, recognised by a year-long cookie. After clearing cookies or switching device a visitor cannot edit it, and there is no organiser override.
- [risky] "Own entry" means the browser that added it: each entry gets a secret token kept in localStorage. Clearing browser data or switching device loses the ability to change it; an organiser then stops the server and edits the data file.
- [risky] Anyone who has the link can read the list and add to it, with no passcode. Only the typed name, dish and a random owner id are stored.
- [risky] There is no password, invite code or rate limit: anyone who has the page address can read the names and dishes and add entries, and no one can moderate from the page.
- [defaulted] "Up-to-date" means the page reloads the list every 5 seconds, when the tab becomes visible again, and right after the visitor's own change; no live push.
- [defaulted] Name and dish are trimmed and limited to 100 characters each; duplicate names and dishes are allowed, and one visitor may add several entries.
- [defaulted] Names are limited to 60 characters, dishes to 120 and the list to 500 entries. Spaces-only counts as empty.
- [defaulted] One browser may add several entries (for example for a family member), and different people may bring the same dish. Only an exact repeat of name and dish from the same browser is merged, so a double tap makes one entry.
- [defaulted] The app is plain Node 18 or later with no packages and serves plain HTTP; choosing a host and providing HTTPS are outside Phase 1.
- [safe] There is one potluck with one list, and the page is in English.
- [defaulted] The debaters tied on Parts (D1, D2); the spec writer chose between their proposals.
- [defaulted] The debaters tied on Seams (D1, D2); the spec writer chose between their proposals.
- [defaulted] The debaters tied on Tests and risks (D1, D2); the spec writer chose between their proposals.
