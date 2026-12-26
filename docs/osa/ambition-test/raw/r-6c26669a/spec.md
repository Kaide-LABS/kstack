# Phase 1 spec: Website down notifier

## Goal
"A script that runs every few minutes, checks a list of web addresses and tells the owner when one stops answering." It also tells the owner when the address comes back.

## Scope
The whole product: an editable address list, a timed check per address, down/up memory between runs, notification, and usage docs. Python 3.9+, standard library only, flat layout. See `context.md` for conventions.

## Part A (first agent)

### Files
`checker.py`, `urls.txt`, `tests/test_checker.py`. Part A keeps no state and never notifies.

### Interfaces
```python
# checker.py (first statement after the docstring: from __future__ import annotations)
def load_urls(path: str) -> list[str]: ...
def check_url(url: str, timeout: float) -> str | None: ...   # None = up, str = down reason
```

`urls.txt` format: UTF-8 text, one address per line. Blank lines and lines starting with `#` are ignored. There are no inline comments. The committed example holds comment lines and `https://example.com`.

### `load_urls` behaviour
- Decodes with `utf-8-sig` and `errors='replace'`.
- Strips each line, skips empty lines and lines starting with `#`, and drops duplicates keeping first order.
- Does not validate or normalise. Returns `[]` for an empty file.
- Raises `OSError` only, when the file cannot be read. It never fails because of the file's content.
- A stray non-UTF-8 byte in a comment is ignored with the comment. In an address line it leaves a replacement character, and that address is passed on like any other.

### `check_url` behaviour
- Never raises for any `str`. Returns `None` or a non-empty, one-line reason.
- **Fails closed.** The result starts as the down reason `no answer within the time limit`. Only a received HTTP status below 500, including one raised as `HTTPError`, sets it to `None`.
- Returns within about `timeout` seconds of wall time, DNS included. The `urllib` timeout alone is not enough, so the request runs in a daemon thread that is joined for `timeout`.
- The worker thread catches every `Exception` and turns it into a one-line reason (use the exception type if its message is empty). A thread that is unfinished or has died reads as down.
- An address without `://` is treated as `https://`.
- Only `http` and `https` are allowed. Reject any other scheme before opening anything, including `file:`, `data:` and `ftp:`.
- Sends a GET, follows redirects and does not read the body. TLS certificates are verified as by default.
- Down covers: 5xx, timeout, DNS, connect, TLS, garbled reply, bad address, any unexpected error and any unfinished request.
- A valid non-ASCII address is judged by what its server answers. For the request only, encode a non-ASCII host as IDNA and percent-encode non-ASCII characters and spaces in the path and query, keeping existing `%` escapes.

### Edge cases and tests (`tests/test_checker.py`)
Use real local sockets bound to 127.0.0.1 port 0; do not mock the network. At module level, before any request, set `no_proxy=127.0.0.1,localhost` and remove any HTTP, HTTPS and all-proxy variables (both cases) from the test process, so no case reaches a proxy.

- AC1: `load_urls` with comments, blank lines, surrounding spaces, a BOM and a duplicate; an empty file gives `[]`; a missing file raises `OSError`.
- AC3: a socket that accepts and never replies, and one that trickles header bytes, each with timeout 0.5, give a reason in under 2 s.
- AC4: each of `''`, `'http://['`, `'http://a..b'`, `'ftp://x'`, `'file:///etc/hosts'`, a closed port and a server replying `b'garbage\r\n\r\n'` gives a string without raising.
- AC4: a file with byte `0xE9` in a comment still returns its addresses.
- Status handling: 200, a redirect to 200 and 404 give `None`; 500 and 503 give a reason.
- An address without `://` attempts TLS (the local socket receives a TLS handshake).
- A local server reached through a path with a non-ASCII character, a space and an existing `%20` gives `None`.

Run `python3 -m unittest discover -s tests -p test_checker.py`. It must pass with only `checker.py` present. Commit.

## Part B (second agent)

### Files
`notifier.py`, `tests/test_notifier.py`, `README.md`, `.gitignore`. Do **not** edit Part A's files. Use `import checker` and call `checker.load_urls(...)` and `checker.check_url(...)` through the module.

### Interfaces
```python
# notifier.py (uses from __future__ import annotations)
NOTIFY_TIMEOUT = 30                                  # seconds; read at call time so tests can patch it
def main(argv: list[str] | None = None) -> int: ...  # the return value is the process exit status
```

| Flag | Meaning | Default |
|---|---|---|
| `--urls PATH` | address list | `urls.txt` in the directory of `notifier.py` |
| `--state PATH` | state file | `state.json` in the directory of `notifier.py` |
| `--timeout SECONDS` | per-address limit | 10 |
| `--notify-cmd STRING` | command that receives each message | none (stdout) |

The defaults never depend on the current directory. A `--timeout` that is not a finite number above 0 is a usage error.

```text
state file:  {"down": ["<address>", ...]}      addresses whose DOWN alert was delivered
messages:    DOWN <address> (<reason>)
             UP <address>
lock file:   <state path>.lock
```

`<address>` is the exact string `load_urls` returned, never a normalised form, both in messages and in state.

### Run behaviour
1. Take a non-blocking `fcntl.flock` on the lock file. If another run holds it, exit 0 silently and check nothing. Any other lock-file error: one stderr line, exit 1.
2. Load the list. If it cannot be read: stderr message, exit 1, state untouched.
3. Load the state. A missing file means empty, silently. A damaged or unreadable file (bad JSON, bad bytes, wrong shape) gives a warning on stderr, is treated as empty, and is replaced with a valid state during this run.
4. Drop state entries that are no longer in the list, silently, and persist that.
5. For each address in list order, call `check_url` and act on the change:

| State | Result | Action |
|---|---|---|
| not down | reason | send DOWN; if delivered, add to state |
| down | `None` | send UP; if delivered, remove from state |
| down | reason (even a different one) | nothing |
| not down | `None` | nothing |

6. Save the state atomically (temporary file in the same directory, then `os.replace`) after each delivered change.

### Delivery
- **Without `--notify-cmd`:** write the line to stdout and flush at once. The script writes nothing else to stdout.
- **With `--notify-cmd`:** split it with `shlex`, run it without a shell, and give it the line plus newline as UTF-8 on stdin, limited to `NOTIFY_TIMEOUT`. The command is killed on timeout. Its own output is not captured. The address is never added to the arguments.
- Delivery succeeds only if the write and flush succeed, or the command exits 0.
- Any exception (missing program, timeout, bad quoting, empty command, write error) or non-zero exit is a failed delivery: one stderr line, state unchanged, the loop continues, and the run ends non-zero. The next run retries.
- A failing stdout must not produce a traceback or an "Exception ignored" message, including from the interpreter's flush at exit, and the exit status stays non-zero.

### Other error handling
- If `check_url` raises despite its contract, write one stderr line, leave that address's state unchanged, continue with the others and end non-zero.
- If the state cannot be saved, write one stderr line, continue and end non-zero. The alert may then repeat next run.
- Exit status is 0 when no failure occurred. A site being down is not itself a failure.

### Edge cases and tests (`tests/test_notifier.py`)
Call `main(argv)` repeatedly against temporary list and state files, as cron would. Patch `checker.check_url` to script results, except where noted. Apply the same proxy setup as Part A's tests, also for subprocesses.

- AC2: results up, down, down, up, up over five calls print exactly one DOWN and one UP, in the exact message format. An address down on the first run is announced once.
- AC2: failed delivery with `--notify-cmd` set to a command exiting non-zero, to `/no/such/bin`, and to a sleeping command with `NOTIFY_TIMEOUT` patched small. With two dead addresses both are checked, state stays empty, there is no traceback, the exit status is non-zero, and a later working run sends each once.
- A succeeding `--notify-cmd` with arguments receives the message on stdin, and nothing is written to stdout by the script.
- AC4: when the first address raises or is down, later ones are still checked and reported.
- AC1: a line added to the list is picked up on the next run; a removed one leaves the state silently. A down address that stays listed is not announced again.
- AC3 and AC4 with the real `checker`: a list holding a closed local port and a live local server prints DOWN for the dead one only.
- Unreadable list: exit 1, state unchanged. Held lock: no checks, no output, exit 0. Corrupt state: the run completes and leaves valid state. State save failure: stderr line, non-zero exit, later addresses still handled. Invalid `--timeout`: rejected.
- Subprocess: copy `notifier.py`, `checker.py` and a `urls.txt` holding a closed local port into a temporary directory and run from another directory without `--urls` or `--state`. DOWN is printed and `state.json` appears beside the script.
- Subprocess with stdout on `/dev/full` (skip if absent): the address is not in state, the exit status is non-zero and stderr meets the no-traceback rule.

### README and `.gitignore`
- `README.md` covers: how to edit `urls.txt`; the flags; what counts as down; a cron line that runs every 5 minutes (`*/5 * * * *`) with absolute paths; receiving alerts through cron mail (`MAILTO`), which needs a working mail setup; a `--notify-cmd` example that reads the message from stdin; the crontab need to escape `%`; and a plain warning that **without working cron mail or `--notify-cmd`, alerts reach nobody**.
- It also states the limits: one failed check reports DOWN; an outage that ends before its alert could be delivered is not reported; do not put credentials in addresses; Linux or macOS only.
- `.gitignore` covers the state file, the lock file and the temporary state file.

Run `python3 -m unittest discover -s tests -p test_notifier.py`. Commit.

## Acceptance-criteria mapping
- AC1: `urls.txt` and `load_urls` (Part A); edits picked up on the next run (Part B).
- AC2: state file, transition table and delivery rules (Part B).
- AC3: wall-clock deadline in `check_url` (Part A), with `--timeout` (Part B).
- AC4: `check_url` never raises and `load_urls` tolerates any content (Part A); the loop continues past any failure (Part B).

## Documentation sources
- none (research was disabled, so no documentation URLs are available)

## Out of scope for this phase
- Built-in email, SMS or chat senders, and any credential storage.
- A daemon, built-in scheduler or automatic crontab installation.
- Retries, failure thresholds, parallel checking, history, dashboards, or checking page content.
- Windows support and packaging.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] The owner is told by one line on stdout (which cron can mail) or by their own `--notify-cmd` command. No email, SMS or chat sender is built in and no credentials are stored, so without working cron mail or `--notify-cmd` alerts reach nobody (the README must say so).
- [risky] A failed delivery is not recorded and is retried on the next run. If the site recovers before any DOWN alert got through, neither DOWN nor UP is sent, so that outage goes unreported.
- [defaulted] Any HTTP status below 500, including 401, 403 and 404, counts as answering. A 5xx status, DNS, connection or TLS error, garbled reply or invalid address counts as down.
- [defaulted] One failed check reports DOWN, with no retries or failure threshold, so a flapping site alerts on every change.
- [defaulted] The time limit is 10 seconds per address, changeable with `--timeout`, and addresses are checked one after another.
- [defaulted] The target is Linux or macOS with Python 3.9+ and cron, using the standard library only. Windows is not supported. The script makes one pass and exits, and does not schedule itself.
- [defaulted] The list is `urls.txt` and the state is `state.json`, both beside the script. There is one address per line, `#` starts a comment line, and an address without `://` is treated as https.
- [defaulted] On the first run, addresses that are up produce no message and addresses already down are announced once.
- [defaulted] An empty list is treated like any other edit: nothing is checked and all remembered down addresses are forgotten.
- [defaulted] Addresses with embedded credentials (`user:password@host`) are not supported and may read as down.
- [defaulted] The standard proxy settings of the environment are honoured, so behind a proxy its reply is what gets judged.
- [safe] An address removed from the list is dropped from state without a message, and starts fresh if added again.
- [safe] Non-ASCII addresses are encoded for the request only. Messages and state keep the string exactly as listed.
- [safe] A damaged state file is warned about and treated as empty, which may repeat a DOWN alert once.
- [risky] The owner is told by one line on stdout, which cron mails via MAILTO, or by a command the owner supplies with --notify-cmd. No built-in email, SMS or chat sender and no stored credentials. On a machine without working cron mail and without --notify-cmd, alerts reach nobody; the README must say so.
- [risky] The owner is told through stdout (which cron can mail) or, if --notify-command is given, by running that command with the message on stdin. The README must say that cron mail needs a working mail setup and give a command example, or the owner may never hear anything. Address text is never put into the command line.
- [safe] A failed delivery is not recorded and is retried on the next run; if the site recovers before any DOWN alert got through, neither DOWN nor UP is sent.
- [defaulted] An address is down on no reply within the limit, a DNS, connection or TLS error, an invalid address, or HTTP status 500 and above. Any status below 500, including 401, 403 and 404, counts as answering.
- [safe] An address removed from the list is dropped from state without a message; if added again it starts fresh.
- [defaulted] An HTTP status below 500, including 401, 403 and 404, counts as answering; 5xx counts as down.
- [defaulted] On the first run, addresses that are up produce no message and addresses that are already down are announced once.
- [defaulted] One failed check is enough to report down; there are no retries or consecutive-failure thresholds. The default time limit is 10 seconds, changeable with --timeout.
- [defaulted] One failed check is enough to report DOWN; there is no retry or consecutive-failure threshold.
- [defaulted] The default time limit is 10 seconds per address, changeable with --timeout; addresses are checked one after another.
- [defaulted] The list is urls.txt beside the script, one address per line, # for comments, bare hosts treated as https. Duplicates are checked and reported once.
- [defaulted] The target is Linux or macOS with cron and Python 3.8 or later, with no third-party packages. Overlap protection uses fcntl, so Windows is not supported.
- [defaulted] The target is Linux or macOS with Python 3.9+ and cron; the script does one pass and exits, and does not schedule itself.
