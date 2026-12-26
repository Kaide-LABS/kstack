# Phase 1: Potluck sign-up page

## Goal
A working web page where neighbours add their name and dish without an account, see one shared up-to-date list, change or remove their own entry, and get a message when the name or dish is empty.

## Scope
The whole product: saved list, web page, tests and README. It runs as one Node 20+ process with no packages.

## Build order
Parts are not independent.
Reason: Parts are not independent.

Build Part A first and Part B after it. Part B may fix defects in Part A's files, but the signatures and result shapes below stay as listed.

## Part A (first agent)

The rules: what an entry is, what is refused and with which message, who may change it, and saving it to disk.

### Files
- `package.json`: `"type": "module"`, scripts `start` (`node src/server.js`) and `test` (`node --test`), no dependencies.
- `.gitignore`: lists `data/`.
- `src/store.js`
- `test/store.test.js`

`start` points at `src/server.js`, which Part B creates.

### Interfaces (owned by Part A, used by Part B)

`src/store.js` is an ES module with the named export `openStore`. It uses only Node built-ins.

```ts
type Entry = { id: string; name: string; dish: string; owner: string };
type Fields = { name: unknown; dish: unknown; owner: string };

export function openStore(filePath: string): {
  list(): Entry[];
  add(fields: Fields):
    | { ok: true; entry: Entry }
    | { ok: false; reason: 'invalid'; error: string };
  update(id: string, fields: Fields):
    | { ok: true; entry: Entry }
    | { ok: false; reason: 'invalid' | 'not-found' | 'not-owner'; error: string };
  remove(id: string, owner: string):
    | { ok: true }
    | { ok: false; reason: 'not-found' | 'not-owner'; error: string };
};
```

**`openStore`**
- `openStore(filePath)` is synchronous.
- A missing file means an empty list. The parent folder is created (recursively) on the first write.
- A file that is not valid saved data throws and is left untouched. This includes an empty file, bad JSON, a wrong shape, and read errors other than "file not found".

**`Entry`**
- `id` comes from `crypto.randomUUID()`.
- `owner` is an opaque visitor token and is never empty.

**`list`**
- `list()` returns all entries, oldest first, as copies. Changing a returned value does not change the store. Entries returned by `add` and `update` are copies too.

**`add`**
- Both fields are trimmed before checking and saving.
- A missing or non-string `name` or `dish` counts as empty.
- Each field holds at most 100 characters (code points) after trimming.
- If an entry with the same owner, name and dish (after trimming) exists, `add` returns it and adds nothing.
- An empty or non-string `owner` throws.

**`update`**
- Uses the same field and `owner` rules as `add`.
- Checks existence, then ownership, then fields.
- Keeps the entry's `id` and position.
- Never creates an entry.

**`remove`**
- `remove(id, owner)` deletes the entry only if `owner` matches.

**`error`**

`error` is plain text, not HTML, ready to show to the visitor.

| Case | `error` |
|---|---|
| Name empty | `Please enter your name.` |
| Dish empty | `Please enter a dish.` |
| Both empty | `Please enter your name and a dish.` |
| Name too long | `Name must be 100 characters or fewer.` |
| Dish too long | `Dish must be 100 characters or fewer.` |
| Both too long | `Name and dish must be 100 characters or fewer.` |
| `not-found` | `That entry is no longer on the list.` |
| `not-owner` | `Only the person who added this entry can change or remove it.` |

If one field is empty and the other too long, show the message for the empty field.

**Saving and `data/entries.json`**
- The file is a UTF-8 JSON array of `Entry` objects.
- Each change is saved before the call returns: write a temporary file in the same folder, flush it to disk, then rename it over the data file.
- A failed write throws and leaves both memory and the file as before.
- A refused call changes nothing in memory or on disk.
- The default data file is `data/entries.json` in the project folder. Part B resolves it from the location of `src/server.js` (below), never from the working directory.

### Edge cases and tests (`test/store.test.js`, run with `node --test`, temporary files only)
- `add` then `list` returns the entry. Assert each result shape.
- Fields are trimmed.
- Missing, non-string, empty and whitespace-only fields give `invalid` with the exact `error` (name, dish, both). This applies to `add` and `update` (AC4).
- 101 characters is refused and 100 is accepted.
- Same owner, name and dish twice gives one entry. Another owner gives two.
- `add` with an empty `owner` throws.
- `update` and `remove` work for the owner and give `not-owner` for anyone else (AC3).
- An unknown id gives `not-found` and creates nothing.
- Refused calls leave the file bytes unchanged.
- Reopening keeps entries, order, accents and emoji (AC2).
- A damaged file makes `openStore` throw, and its bytes are unchanged.
- Failed write on `add`: open the store on `tmp/d/e.json`, then put a regular file at `tmp/d`. `add` throws and `list()` stays `[]`.
- Failed write on change and removal: add an entry first, then replace folder `d` with a regular file. `update` and `remove` throw and `list()` is unchanged.

## Part B (second agent)

What people see and do: the server, the page, the HTTP tests and the README.

### Files
- `src/server.js`
- `src/page.js`
- `test/server.test.js`
- `README.md`

### Interface (owned by Part B, used by Part A's `start` script)
`src/server.js` is the entry point run by `node src/server.js`.

### Server behaviour
**Startup**
- The data file is `DATA_FILE`, used as given, when set and non-empty. Otherwise it is `fileURLToPath(new URL('../data/entries.json', import.meta.url))`.
- `PORT` defaults to 3000. `PORT=0` must pick a free port, not fall back to 3000.
- The server listens on all interfaces and prints `Listening on http://localhost:<actual port>`.
- It opens the store with `openStore` before listening. If that throws, it prints the reason and exits non-zero.

**Routes**

| Request | Action | Success |
|---|---|---|
| `GET /` | render the page from `list` | 200 |
| `POST /entries` | `add` | 303 to `/` |
| `POST /entries/<id>` | `update` | 303 to `/` |
| `POST /entries/<id>/delete` | `remove` | 303 to `/` |

- Forms are `application/x-www-form-urlencoded` with fields `name` and `dish`. The owner always comes from the cookie, never from the form.
- `invalid` answers 400, `not-owner` 403 and `not-found` 404. Each still renders the list with the store's `error` on the page. The server holds no validation rules or refusal texts of its own.
- A refused add keeps the typed values in the add form. A refused change keeps them in that entry's inputs.
- If the store throws, answer 500 with a page saying the change was not saved, keeping the typed values. Log the fault on the server. Send no stack trace or file path to the browser.
- Any other path or method answers 404.
- A body over 10 KB answers 413 and changes nothing.
- A malformed request must not crash the server.

**Visitor cookie**
- Name `visitor`, value from `crypto.randomUUID()`.
- Attributes: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=31536000`.
- Issued on any request that arrives without a valid one (missing or malformed), including POST responses such as the 303. The new token is used for that same request.
- A valid cookie is not replaced.
- A token is always in hand before rendering, so a missing cookie can never match an entry.

### Page behaviour (`src/page.js`)
- UTF-8, with a viewport meta tag, usable on a phone. Long words wrap.
- Responses carrying the page send `Cache-Control: no-store`.
- An add form with labelled `name` and `dish` inputs.
- The list, oldest first, all entries. With no entries it says nobody has signed up yet.
- Own entries show pre-filled `name` and `dish` inputs with **Save** and **Remove** buttons. Other people's entries are text only.
- No `required` or `maxlength` attributes, so the store's message is what the visitor sees.
- Every name, dish, typed value and message is escaped for both text and attribute positions (`&`, `<`, `>`, `"`, `'`).
- `owner` is never written into HTML.

**Stale-tab script**
- Only the normal `GET /` page (200) carries it, as one small inline script. Refused and error pages carry none, so messages and typed values stay.
- When the tab becomes visible again, and every 30 s while visible, it calls `location.reload()`.
- It does not reload if any input has focus, or if any input's value differs from its `defaultValue`.
- AC1 to AC4 work with scripting off.

### README
Cover:
- The start and test commands and the Node version (20 or newer; prefer a currently supported release).
- `PORT`, `DATA_FILE` and the default file location.
- Run one instance on a persistent disk and back up the data file. A damaged file stops startup and must be repaired or moved aside by hand.
- Ownership is per browser cookie, with no organiser override.
- Anyone with the address can read and add. There is no spam protection, and HTTPS is the host's job.

### Edge cases and tests (`test/server.test.js`)
Start the real server as a child process with `PORT=0` over real HTTP, without following redirects automatically. Act as two neighbours, each with a separate cookie. Set `DATA_FILE` to a temporary file, except in the default-path test. Stop every child process afterwards.

- An empty list shows its message.
- AC1: visitor 1 adds without any login and gets 303.
- AC2: visitor 2 sees the entry, with no buttons for it. It survives a server restart. A change and a removal by visitor 1 show up for visitor 2.
- AC3: visitor 2's change and removal get 403 and alter nothing. Visitor 1's succeed. A forged id gets 404.
- AC4: empty name, empty dish and both, on add and on change (whitespace-only included): 400, the store's `error` text in the page, typed values kept, nothing saved.
- `<script>`, quotes and `&` are escaped in list text and in pre-filled input values.
- No `owner` token appears in any page.
- A double-submitted add gives one entry.
- 200 entries are all shown.
- Cookie: the first response's `Set-Cookie` has `HttpOnly`, `SameSite=Lax`, `Path=/` and `Max-Age=31536000`. Sending it back gets no new one. A POST without a cookie gets one.
- Saving or removing from an old tab after removal: 404, and nothing is recreated.
- Unknown path: 404. Oversized body: 413.
- Write fault: start the server with `DATA_FILE` inside a folder, **then** put a regular file where that folder should be. POST gives 500, and a following GET omits the entry.
- A damaged data file: the server exits non-zero and the file is unchanged.
- Default path: copy `package.json` and `src/` to a temporary folder, start it from another folder without `DATA_FILE`, and add an entry. The file is at `<copy>/data/entries.json`.
- Script: present on `GET /`, absent on a 400 page. Run it in `node:vm` against stubs: it reloads when the page is untouched, and not when a field is focused or changed.

Run `test/server.test.js`, plus `test/store.test.js` if you change the store. `node --test` must pass with no installed packages.

## Acceptance-criteria mapping
| Criterion | Satisfied by | Proof |
|---|---|---|
| AC1 | `add`, add form, `POST /entries` | Part B: add without login |
| AC2 | one saved list, `list`, `GET /`, stale-tab script | Part A: reopen; Part B: two visitors, restart, script |
| AC3 | `update`, `remove`, visitor cookie, own-entry controls | Part A: ownership; Part B: two visitors |
| AC4 | store validation and `error`, 400 page | Part A: exact messages; Part B: add and change over HTTP |

## Documentation sources
- None. Research was disabled, so there are no documentation sources to cite.

## Out of scope for this phase
- Accounts, passwords, invite links, PINs or edit links.
- Organiser or admin tools, moderation, list reset.
- Several potlucks, event details, categories, sorting or search.
- Live push, a JSON API, a separate front end.
- HTTPS, hosting and deployment, backups.
- Rate limiting, spam protection, cross-site defences beyond `SameSite=Lax`.
- Translations.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] A visitor's "own" entry is one added from the same browser, recognised by a one-year cookie and checked on the server. Clearing cookies, private browsing or another device loses the ability to change or remove it, and there is no PIN, edit link or organiser override.
- [risky] The list is a JSON file kept by one long-running process on a persistent disk, with no backups. Ephemeral-disk or serverless hosting would lose it, and several instances would show different lists or overwrite each other.
- [risky] If the data file is damaged or unreadable, the server refuses to start and leaves the file untouched. It does not begin an empty list over it.
- [risky] Anyone who has the address can read the list and add to it. There is no password, invite link, rate limit or other spam protection.
- [risky] The app serves plain HTTP and leaves HTTPS to whoever hosts it, so the visitor cookie has no `Secure` flag.
- [risky] There is no cross-site request defence beyond `SameSite=Lax`. Another website could make a visitor's browser submit an unwanted add, and the reply could replace their cookie, so they lose control of their earlier entries.
- [defaulted] "Up-to-date" means current on every page load and after the visitor's own action. An open, untouched tab also reloads when it becomes visible and every 30 seconds. There is no live push.
- [defaulted] Name and dish are trimmed, a whitespace-only field counts as empty, and each is limited to 100 characters (Unicode code points). Invisible non-whitespace characters are not specially filtered.
- [defaulted] One person may sign up several dishes and two people may bring the same dish. Only an exact repeat from the same browser (a double tap) is stored once.
- [defaulted] There is one potluck and one list, oldest first, all on one page, with no event date, categories or reset control.
- [defaulted] The app is Node 20 or newer with built-in modules only, with no framework, database or build step. Choosing a host, and a currently supported Node release, is left to whoever runs it.
- [defaulted] Page text and messages are in English.
- [safe] `update` checks that the entry exists and belongs to the visitor before it checks the fields.
- [safe] Request bodies over 10 KB are refused with status 413.
- [safe] Route paths, the cookie name `visitor` and the startup log line are internal choices made in this spec.
- [risky] The list is saved in a file on the server and survives restarts. If that file is damaged the server refuses to start instead of beginning an empty list over it.
- [risky] The page runs as one long-running Node process with a persistent local disk, keeping the list in a JSON file. On serverless or ephemeral-disk hosting, or with several instances, the list would be lost or would differ between visitors.
- [risky] "Own entry" means added from this browser, remembered by a one-year cookie and enforced by the server. Clearing cookies, private browsing or another device loses the ability to change it, and there is no organiser override.
- [risky] A visitor's 'own' entry means one added from the same browser, recognised by a cookie and checked on the server. No PIN, edit link or organiser override, so a lost cookie means that entry cannot be changed or removed in the page.
- [risky] Anyone who can reach the page may read the list and add entries; there is no invite code or rate limit. The app serves plain HTTP and leaves TLS to whatever hosts it, so the cookie has no Secure flag.
- [defaulted] A field of only spaces counts as empty. Name and dish are trimmed and limited to 100 characters each, with a message when longer.
- [defaulted] An already-open page refreshes its list every 5 seconds, so 'up-to-date' does not depend on a manual reload.
- [defaulted] Anyone who has the address can read the list and add to it; there is no password or invite link, and no spam protection.
- [defaulted] It runs as a single Node 20+ process with no packages. Choosing where to host it, and HTTPS, are left to whoever runs it.
- [defaulted] Node 18 or newer with built-in modules only; no framework, database or build step.
- [defaulted] One potluck, one list. A visitor may add several entries, and duplicate names or dishes are allowed.
- [defaulted] There is one potluck and one list, oldest first, all shown on one page, with no event date, categories or reset control.
- [defaulted] Up-to-date means current each time the page is loaded or after your own action. There is no live push or timed refresh, which also avoids wiping what someone is typing.
