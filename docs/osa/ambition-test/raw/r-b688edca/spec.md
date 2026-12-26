# Phase 1: Website down notifier

## Goal
A script, run every few minutes by cron, that checks a list of web addresses and tells the owner once when one stops answering and once when it comes back.

## Scope
`check.py`, `test_check.py`, `README.md`, `urls.example.txt` and `.gitignore`. Python 3.8 or newer, standard library only.

Parts are not independent.
Reason: One small script: checking, state and messages share one list and one down set.

Build Part A first and Part B after it. The parts share no interface between builders. Every interface below belongs to Part A.

## Part A (first agent)

### Files
- `check.py`: the whole script.
- `test_check.py`: all tests.

Commit only these two files, by name. Do not commit caches.

### Interfaces
Run as `python3 check.py [LIST]`. There are no flags. `LIST` defaults to `urls.txt` in the script's own directory, not the current one.

```python
TIMEOUT = 10  # seconds

def main(argv) -> int: ...  # argv excludes the program name; returns the exit code
```

The file ends with `if __name__ == "__main__": sys.exit(main(sys.argv[1:]))`.

`TIMEOUT` is read when `main` runs, so that a test which changes `check.TIMEOUT` takes effect.

### Behaviour

**List**
- UTF-8, BOM allowed, one address per line, stripped.
- Blank lines and lines starting with `#` are ignored.
- A line without `://` gets `https://` in front. This is the normalised address.
- Duplicates (after normalising) count once, at their first position.
- Bytes that are not valid UTF-8 are replaced. They do not make the list unreadable.

**State**
- The file `LIST` + `.down` (by default `urls.txt.down`), UTF-8, holding only the addresses now down, one per line, as normalised.
- A missing state file means nothing is down.

**Probe**
- A GET request with the User-Agent `site-down-notifier`. The body is not read.
- Up means any HTTP status below 500. An `HTTPError` carries such a status and is judged by its code, so 401, 403, 404 and an unfollowed 308 are up.
- Down means status 500 or higher, or no HTTP status at all: connection refused, DNS failure, TLS failure, malformed address or any other exception.
- A redirect that is followed is judged by the final status.
- Only `http` and `https` addresses can be up. Any other scheme gives no HTTP status and is down.

**Request URL**
- Built inside the probe's error handling, so a malformed address is down and never crashes the run.
- The host part is IDNA-encoded. Path and query are percent-encoded with `urllib.parse.quote(x, safe=string.punctuation)`, which keeps existing `%XX` sequences.
- State and messages keep the address as normalised, not the encoded form.

**Deadline**
- One daemon thread per address, all started together.
- All are joined against one shared deadline of `TIMEOUT` seconds. This is not `TIMEOUT` per thread.
- A probe that has not finished by then is down. A result that arrives later is ignored and prints nothing.
- A socket timeout alone is not enough: it limits each read, not the whole reply or the name lookup.

**Compare**
- DOWN for addresses that are now down but not in the state.
- UP for listed addresses that are in the state but not down now.
- Addresses no longer listed leave the state silently.

**Tell**
- `DOWN <address>` or `UP <address>` on stdout, one line each, in list order.
- No change prints nothing.

**Save**
- Only after printing and flushing.
- Write a temporary file beside the state file, then `os.replace` it over the state file.

**Exit codes and errors**

| Situation | Result |
|---|---|
| Check completed, even with addresses down | exit 0 |
| List missing or unreadable | message on stderr, exit 2, state untouched |
| State exists but cannot be read | message on stderr naming the file, exit 2, state untouched |
| State cannot be saved | message on stderr naming the file, exit 2, old state kept |
| More than one argument | usage message on stderr, exit 2, nothing checked |

A list with no addresses is a completed check: no output, exit 0.

### Tests (`test_check.py`)
Use `unittest` with real local servers on 127.0.0.1, port 0, and no internet. Most tests import `check`, set `check.TIMEOUT` to 0.5, call `check.main([path])` on a temporary list and capture stdout. Restore changed values afterwards. Set `no_proxy` to `127.0.0.1` so that an environment proxy cannot answer for a local server. Shut down the servers and sockets after each test.

Each of AC1 to AC4 has a test whose name identifies it.

- **AC1**
  - Comments and blank lines are ignored.
  - A bare `127.0.0.1:port` is reported as `https://...`.
  - An address added to the file is checked on the next run.
- **AC2**
  - An up server gives no output. After it switches to 503: one `DOWN` line, then silence on the next run. After it recovers: one `UP` line, then silence.
  - 401, 404 and a 308 redirect are silent. The 308 case must pass whether or not the Python version follows it.
  - A server answering 401 that is then closed gives one `DOWN` line, and silence on the next run.
  - Removing a down address from the list is silent.
- **AC3**
  - A socket that never replies is `DOWN` within 2 × `TIMEOUT`.
  - A server that drips its headers, at intervals shorter than `TIMEOUT` and for longer than 2 × `TIMEOUT`, is `DOWN` within 2 × `TIMEOUT`.
  - Five different never-answering addresses finish together in under 2 × `TIMEOUT`.
- **AC4**
  - A malformed address, a closed port and a hanging address are listed before a good one. Only the three bad ones are reported, in list order.
  - A non-UTF-8 byte in a comment line does not stop the other addresses from being checked.
- **Other**
  - A `/café` path on a 200 server is silent.
  - A missing list exits 2 and keeps the state file.
- **Subprocess** (runs the script the way cron does): copy `check.py` into a temporary directory with a `urls.txt` holding a closed port, and run it by full path from a different working directory with no argument. Expect one `DOWN` line, exit 0 and `urls.txt.down` beside the script. This covers the default list path, the `__main__` guard and argument passing.

`python3 -m unittest -v` passes in under 10 seconds.

## Part B (second agent)

Starts from Part A's commits.

### Files
- `urls.example.txt`: comment lines only, explaining the list format (one address per line, `#` comments, blank lines, `https://` assumed when no scheme is given). Example addresses appear only inside comments.
- `.gitignore`: ignores `urls.txt`, `urls.txt.down` and `__pycache__/`.
- `README.md`: the contents listed below.

Do not create a tracked `urls.txt`. An update must never overwrite the owner's list.

### README contents
- **Setup**: needs Python 3.8 or newer and nothing to install. Copy `urls.example.txt` to `urls.txt` and add addresses.
- **Hand run**: `python3 check.py`, or with a list path as the only argument.
- **Scheduling**: crontab lines with a `MAILTO` placeholder address, a 5-minute schedule, and absolute paths to `python3` and `check.py`.
- **How the owner is told**: cron mails the `DOWN` and `UP` lines. A host with no working mail discards them, and they are not sent again. The owner must confirm that cron mail arrives, for example with a temporary crontab line that only prints a test message, removed once the mail is received.
- **What counts as down**: the rules from Part A, including that 401, 403 and 404 count as up, that 5xx bot protection or rate limiting can be reported as down, and that there are no retries.
- **Behaviour between runs**: the meaning of the `.down` file, that an address already down on the first run is reported, and that removed addresses are forgotten silently.
- **Errors**: a missing list (for example, the copy step was skipped) is reported on every run and nothing is checked until it is fixed.
- **Credentials**: do not put `user:password@` in an address. It is not supported, and the address would appear in the mail and in the state file.
- **Tests**: `python3 -m unittest -v`.

### Behaviour and fixes
Add no module, flag, file or feature beyond those listed. If verification shows that `check.py` departs from Part A's behaviour, fix the defect in `check.py`.

### Tests and verification
Part B adds no test code of its own. It must:
- Run `python3 -m unittest -v` and fix whatever fails, without weakening or removing tests.
- Confirm that `git check-ignore urls.txt urls.txt.down` prints both names.
- Confirm that `git ls-files` lists `check.py`, `test_check.py`, `README.md`, `urls.example.txt` and `.gitignore`, and no `urls.txt`, state file or cache.
- In a temporary directory, run a copy of `check.py` with `urls.example.txt` copied to `urls.txt`: no output, exit 0.
- Check that every command and statement in the README matches what the script does.

## Acceptance-criteria mapping
- AC1: the owner edits `urls.txt` (or a given path), read afresh on every run (Part A). The example file and README explain it (Part B). Proven by the AC1 tests and the subprocess test.
- AC2: the saved down set and the compare step give one `DOWN` and one `UP` per change (Part A). Delivery through cron mail is documented (Part B). Proven by the AC2 tests.
- AC3: the shared `TIMEOUT` deadline (Part A). Proven by the silent-socket, header-drip and five-address tests.
- AC4: one thread per address with every failure contained in its probe (Part A). Proven by the AC4 tests.

## Documentation sources
- None available: research was disabled, so there are no URLs to cite.

## Out of scope for this phase
- Sending email, chat or SMS from the script itself, and any credentials.
- A built-in scheduler, daemon mode or installer for the crontab.
- Retries, per-address time limits, settings files and command-line flags.
- Checking page content, response times or certificate expiry.
- History, logs, dashboards or a web interface.
- Locking against overlapping runs.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] The owner is told by lines printed to stdout, which cron mails to `MAILTO`. The script sends no email or chat message itself and holds no credentials. On a host without working cron mail the notice is lost, and because the state is still saved it is not repeated.
- [risky] A server "answers" if it returns any HTTP status below 500 in time, including 401, 403 and 404. A removed or blocked page is therefore not reported.
- [risky] Status 500 or higher, a refused connection, a failed name lookup, a bad certificate or a malformed address counts as down. A site whose bot protection or rate limit replies 5xx may be reported down although browsers can open it.
- [defaulted] The time limit is 10 seconds for the whole check of an address, set as a constant in the script.
- [defaulted] One failed check is enough to report DOWN, with no retries, so a brief blip gives a DOWN and then an UP message.
- [defaulted] An address already down on the first run is reported once. An address removed from the list is forgotten without a message.
- [defaulted] An address written without a scheme is checked over https.
- [defaulted] The list is `urls.txt` beside the script unless a path is given. A missing list is reported as an error on every run until fixed.
- [defaulted] Bytes in the list that are not valid UTF-8 are replaced rather than making the whole list unreadable, so one bad line does not stop the others.
- [defaulted] The script is written in Python 3 (3.8 or newer), standard library only, for Linux or macOS.
- [defaulted] The script checks once and exits. The README schedules it with cron every 5 minutes.
- [safe] There is no lock against overlapping runs, because a run lasts about 10 seconds, far less than the 5-minute schedule.
- [safe] An unreadable state file, or a failed state save, is reported on stderr with exit code 2 and the old state is left as it was.
- [safe] Messages are printed before the state is saved, so a crash in between repeats a message rather than losing it.
- [safe] The owner's `urls.txt` is never tracked by git, and an example file is shipped instead.
- [defaulted] More than one command-line argument is a usage error (stderr, exit code 2).
- [defaulted] All test code belongs to Part A. Part B owns the README, the example list and `.gitignore`, and adds no test code of its own.
- [risky] A final HTTP status of 400 or higher counts as down, although the server did reply. A page that needs a login (401 or 403) is therefore reported down.
- [risky] A server error (status 500 to 599), a refused connection, a failed name lookup or a bad certificate counts as down, as the owner of a down notifier would expect. Any other HTTP status, including 401, 403 and 404, counts as answering.
- [defaulted] was risky (against-the-ask): The owner is told by lines printed to stdout, which cron emails to MAILTO. The script sends nothing itself, so a host without working cron mail delivers no notice.
- [defaulted] was risky (against-the-ask): The owner is told through the script's standard output, which cron mails to MAILTO (or the owner pipes it to their own notifier). The script sends no email or chat message itself and holds no credentials. It needs working mail or a pipe target on the owner's machine.
- [safe] An address already down the first time it is checked is reported once. One removed from the list while down is forgotten without a message.
- [safe] Cron does the scheduling and the script does a single pass. A run that starts while another is still going exits silently, so one change is not reported twice.
- [defaulted] On the first run, addresses already down are reported and working ones are silent. An address removed from the list is forgotten without a message.
- [defaulted] The list is urls.txt beside the script unless a path is given. A missing list is reported as an error on every run until fixed, since nothing is being watched.
- [defaulted] The owner may write an address without http:// or https://, and https:// is assumed. A typo that cannot be opened is reported once as DOWN with the reason, so it does not go unnoticed.
- [defaulted] The script is written in Python 3 (3.8 or newer) with the standard library only, since the repository has no existing language or dependencies.
- [defaulted] The script targets Python 3 on Linux or macOS with the standard library only.
- [defaulted] The time limit is 10 seconds, set as a constant in the script. One failed check counts as down, with no retries.
- [defaulted] The time limit is a 10 second constant in the script. One failed check is enough to report DOWN, with no retries, so a brief blip gives a DOWN and then an UP message.
