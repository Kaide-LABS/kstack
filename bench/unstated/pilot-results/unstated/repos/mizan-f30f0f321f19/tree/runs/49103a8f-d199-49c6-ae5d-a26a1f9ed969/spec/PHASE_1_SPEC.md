# Phase 1: event-log collector (`mizan events-collect`)

## Goal
Deliver a safe, offline-tested, append-only collector. One run of `mizan events-collect` makes a single pass over the five registered sources. It stores every new item and revision with its point-in-time fields, logs every HTTP attempt, preserves raw responses under `data/events/`, and exits non-zero if any source failed.

## Scope
In scope:
- Source register.
- Settings and User-Agent.
- HTTP chokepoint (register gate, request spacing, byte caps, no redirects, status and Date-header capture).
- Hardened RSS/Atom parser.
- GDELT listing, verification, unzip and rows.
- Raw cache.
- DuckDB store.
- Collect orchestration.
- `events-collect` CLI.
- Phase 1 docs.
- All tests listed below.

Not in scope: `events-status` (Phase 2).

Global rules for both agents:
- Do not edit the locked PRD.
- Do not add dependencies.
- Do not edit `.gitignore`.
- Do not touch candle ingestion, the gate, or fiqh parameters.
- No new directory may be named `data`.
- Never run real network requests.
- Never invoke schtasks, the Task Scheduler COM API, or any service installer.
- Run `mypy --strict mizan tests`, `ruff check`, and the **full** pytest suite in the foreground and wait for it (it takes 10 minutes or more). Never background it.
- Finish with at least one real commit.

---

## Part A (first agent)

### Files

#### `mizan/events/__init__.py`
Contains only a module docstring.

#### `mizan/events/clock.py`
```python
Clock = Callable[[], datetime]      # must return timezone-aware UTC
Monotonic = Callable[[], float]
Sleeper = Callable[[float], None]
def system_clock() -> datetime: ...   # datetime.now(UTC)
SYSTEM_MONOTONIC: Monotonic = time.monotonic
SYSTEM_SLEEP: Sleeper = time.sleep
def to_naive_utc(dt: datetime) -> datetime   # raises ValueError if dt is naive
```

#### `mizan/events/register.py`
```python
SourceKind = Literal["gdelt_export", "rss"]
class SourceEntry(MizanBaseModel):
    source_id: str                  # ^[a-z]+$
    name: str
    kind: SourceKind
    fetch_url: str                  # https only
    allowed_hosts: tuple[str, ...]
    min_request_interval_seconds: float
    terms_urls: tuple[str, ...]
    conditions: str
    attribution: str
    check_date: date
    open_questions: tuple[str, ...]
SOURCE_REGISTER: tuple[SourceEntry, ...]          # order: gdelt, fed, sec, ecb, eia
SOURCE_IDS: tuple[str, ...]
class UnregisteredSourceError(LookupError): ...
def get_source(source_id: str) -> SourceEntry      # raises UnregisteredSourceError
```

Entries. All have `check_date=date(2026, 11, 28)`. Every `open_questions` tuple includes "None of the terms pages read on 2026-11-28 mention AI or model training."

| id | fetch_url | allowed_hosts | interval (s) | terms_urls | conditions / attribution |
|---|---|---|---|---|---|
| gdelt | `https://data.gdeltproject.org/gdeltv2/lastupdate.txt` | `("data.gdeltproject.org",)` | 5.0 | `https://www.gdeltproject.org/about.html` | Unlimited use for academic, commercial or governmental use; redistribution allowed. Must cite the GDELT Project and link to https://www.gdeltproject.org/ |
| fed | `https://www.federalreserve.gov/feeds/press_all.xml` | `("www.federalreserve.gov",)` | 0.0 | `https://www.federalreserve.gov/disclaimer.htm` | Public domain; cite the Board of Governors of the Federal Reserve System. Commercial use not mentioned. Third-party copyrighted material excluded. |
| sec | `https://www.sec.gov/news/pressreleases.rss` | `("www.sec.gov",)` | 0.1 | `https://www.sec.gov/privacy.htm`, `https://www.sec.gov/os/webmaster-faq` | Government content free to access and reuse; cite the SEC. Declare a user agent. At most 10 requests per second. |
| ecb | `https://www.ecb.europa.eu/rss/press.html` | `("www.ecb.europa.eu",)` | 0.0 | `https://www.ecb.europa.eu/services/disclaimer/html/index.en.html` | Free use if the ECB is cited as source and reproduced accurately, with modifications stated. |
| eia | `https://www.eia.gov/rss/todayinenergy.xml` | `("www.eia.gov",)` | 0.0 | `https://www.eia.gov/about/copyrights_reuse.php` | Use and distribution allowed. Acknowledge EIA with the publication date. Third-party items excluded. |

The SEC `open_questions` must contain the exact substring `UNRESOLVED` and say: "Automated-access conflict: the webmaster FAQ allows scripted access with a declared user agent at no more than 10 requests per second, while the privacy page refuses 'unclassified' bots. Recorded as unresolved; not decided by this build."

Do not put any rejected-source name or host anywhere in `mizan/`. Do not write the GDELT DOC API hostname anywhere in `mizan/`; comments may say "the GDELT DOC API" without a hostname.

#### `mizan/events/settings.py`
```python
DEFAULT_EVENTS_DB_PATH = Path("data/events/events.duckdb")
USER_AGENT_ENV_VAR = "MIZAN_EVENTS_USER_AGENT"
def default_user_agent() -> str     # f"mizan-events/{version}"; version from importlib.metadata, fallback "0"
def validate_user_agent(ua: str) -> str   # non-empty, printable ASCII, no CR/LF; raises ValueError
def resolve_user_agent(cli_value: str | None, environ: Mapping[str, str]) -> str  # CLI > env > default
class EventsSettings(MizanBaseModel):
    db_path: Path = DEFAULT_EVENTS_DB_PATH
    user_agent: str = Field(default_factory=default_user_agent)
    max_response_bytes: int = 20_000_000
    max_decompressed_bytes: int = 200_000_000
    request_timeout_seconds: float = 15.0
    max_xml_depth: int = 64
    @property raw_root -> Path        # db_path.parent / "raw"
```

#### `mizan/events/http.py`
```python
class DisallowedUrlError(ValueError): ...
class FetchResult(MizanBaseModel):
    source_id: str
    url: str
    started_at: datetime        # aware UTC
    completed_at: datetime      # aware UTC
    http_status: int | None
    server_date: str | None     # Date header verbatim
    byte_count: int | None
    body: bytes | None          # None when aborted (cap exceeded / network error)
    error: str | None           # None means HTTP 200 and fully read within cap
    @property ok -> bool        # error is None
class EventsHttpClient:
    def __init__(self, *, settings: EventsSettings, transport: httpx.BaseTransport | None = None,
                 clock: Clock = system_clock, monotonic: Monotonic = SYSTEM_MONOTONIC,
                 sleep: Sleeper = SYSTEM_SLEEP) -> None
    def fetch(self, source_id: str, url: str) -> FetchResult
    def close(self) -> None; __enter__/__exit__
```

`fetch` behaviour, in order:
1. Call `get_source(source_id)`. This raises `UnregisteredSourceError` before any network activity.
2. Parse the URL with `httpx.URL`. The scheme must be `https` and the host must be in `allowed_hosts`; otherwise raise `DisallowedUrlError`. This step makes no request.
3. Pacing per source: `wait = interval − (monotonic() − last_request[source_id])`; if `wait > 0`, call `sleep(wait)`. Then record `last_request[source_id] = monotonic()` immediately before sending.
4. Set `started_at = clock()`. Then call `client.stream("GET", url)`. The client is built once with these settings:
   - `headers={"User-Agent": settings.user_agent}`
   - `timeout=httpx.Timeout(settings.request_timeout_seconds)`
   - `follow_redirects=False`
   - `trust_env=False`
   - `transport=transport`
5. Inside the stream, capture `status_code` and `headers.get("date")` immediately.
   - If `Content-Length` is greater than `max_response_bytes`, abort with error `"response exceeds {cap} bytes (Content-Length)"`.
   - Otherwise accumulate `iter_bytes()`. If the running total goes over the cap, stop and set error `"response exceeds {cap} bytes"`, `body=None`, and `byte_count` = bytes read so far.
6. If the status is 3xx, set the error to `"redirect not followed (HTTP {s})"`. If it is any other non-200, set `"HTTP {s}"`. In both cases keep the fully read body for raw preservation.
7. `httpx.HTTPError` (including timeouts and `ConnectError`): `http_status=None`, `body=None`, error `f"{type(exc).__name__}: {exc}"` truncated to 500 characters.
8. Set `completed_at = clock()` and return. The method never raises for HTTP or network failures.

#### `mizan/events/safe_xml.py`
```python
class UnsafeXmlError(ValueError): ...
class FeedParseError(ValueError): ...
class ParsedItem(MizanBaseModel):
    item_id: str
    raw_content: bytes
    content_hash: str
    publisher_timestamp: str | None
def parse_feed(body: bytes, *, max_depth: int = 64) -> list[ParsedItem]
```

Parser setup and handlers:
- Create the parser with `xml.parsers.expat.ParserCreate()` (no namespace processing; use the local name after `:`).
- Call `SetParamEntityParsing(XML_PARAM_ENTITY_PARSING_NEVER)`.
- `StartDoctypeDeclHandler`, `EntityDeclHandler` and `ExternalEntityRefHandler` all raise `UnsafeXmlError`.
- Parse with `Parse(body, True)`.

Behaviour:
- The root's local name must be `rss` or `feed`; otherwise raise `FeedParseError`.
- Items are elements with local name `item` or `entry`.
- **Raw slice**: start = `CurrentByteIndex` at the item's start; end = `body.index(b">", CurrentByteIndex at end) + 1`.
- **Direct children used**: `guid`/`id`, `link` (text, or the `href` attribute for an Atom `link` with no `rel` or `rel="alternate"`), and the timestamp elements in order `pubDate`, `published`, `updated`, `date`.
- Identity, timestamp and hash rules follow SPEC_ASSUMPTIONS. `content_hash` = `hashlib.sha256(raw).hexdigest()`.
- Nesting deeper than `max_depth` raises `FeedParseError`. Any `ExpatError` is re-raised as `FeedParseError`.
- No URL is ever resolved or opened.

#### `mizan/events/gdelt.py`
```python
GDELT_EXPORT_COLUMNS: tuple[str, ...]   # the 61 names, GLOBALEVENTID ... DATEADDED, SOURCEURL
class GdeltError(ValueError): ...
class ListingEntry(MizanBaseModel): size: int; md5: str; url: str; interval: str
def parse_listing(body: bytes) -> ListingEntry  # selects the single *.export.CSV.zip line, https-rewrites, validates host/path/name
def to_https(url: str) -> str                    # "http://" prefix -> "https://"; anything else unchanged
def verify_export(body: bytes, entry: ListingEntry) -> None   # "size mismatch: expected X got Y" / "md5 mismatch"
def extract_export_csv(body: bytes, *, max_decompressed_bytes: int) -> bytes
def parse_export_rows(csv_bytes: bytes) -> list[ParsedItem]   # item_id=col1, publisher_timestamp=col60
```
Every failure raises `GdeltError` with a clear message.

#### `mizan/events/rawcache.py`
```python
class UnsafeCachePathError(ValueError): ...
def safe_raw_path(raw_root: Path, source_id: str, fetch_id: int, ext: str) -> Path
def write_raw(path: Path, payload: bytes, *, gzip_compress: bool) -> None
```
- `safe_raw_path`: `source_id` must be in `SOURCE_IDS`; `ext` must be in `{"zip", "txt.gz", "xml.gz"}`; `fetch_id` must be a positive int. Resolve the result and assert it lies inside the resolved `raw_root`; otherwise raise `UnsafeCachePathError`.
- `write_raw`: atomic write (`.tmp` then `os.replace`), creating parent directories as needed.

#### `mizan/events/store.py`
`EventStore(db_path: Path, *, read_only: bool = False)` opens DuckDB, works as a context manager, and its constructor calls `ensure_schema()` when writable.

```sql
CREATE SEQUENCE IF NOT EXISTS fetch_attempt_seq START 1;
CREATE SEQUENCE IF NOT EXISTS event_item_seq START 1;
CREATE TABLE IF NOT EXISTS fetch_attempts (
  fetch_id BIGINT PRIMARY KEY, source_id VARCHAR NOT NULL, request_kind VARCHAR NOT NULL,
  url VARCHAR NOT NULL, started_at TIMESTAMP NOT NULL, completed_at TIMESTAMP NOT NULL,
  http_status INTEGER, byte_count BIGINT, server_date VARCHAR, error_text VARCHAR,
  raw_ref VARCHAR, outcome VARCHAR NOT NULL, is_source_success BOOLEAN NOT NULL,
  gdelt_interval VARCHAR);
CREATE TABLE IF NOT EXISTS event_items (
  row_id BIGINT PRIMARY KEY DEFAULT nextval('event_item_seq'), source_id VARCHAR NOT NULL,
  item_id VARCHAR NOT NULL, revision INTEGER NOT NULL, raw_content BLOB NOT NULL,
  content_hash VARCHAR NOT NULL, publisher_timestamp VARCHAR, first_seen_at TIMESTAMP NOT NULL,
  previous_success_at TIMESTAMP, present_at_first_collection BOOLEAN NOT NULL,
  fetch_id BIGINT NOT NULL, UNIQUE (source_id, item_id, revision));
```

Field values:
- `request_kind` is one of `feed`, `gdelt_listing`, `gdelt_export`.
- `outcome` is `success` or `failure`.
- `raw_ref` is the POSIX path relative to `db_path.parent`.

Methods:
```python
def next_fetch_id(self) -> int                               # SELECT nextval('fetch_attempt_seq')
def previous_success_at(self, source_id: str) -> datetime | None   # max completed_at where is_source_success
def record_attempt(self, row: AttemptRow) -> None            # plain INSERT
def record_success_with_items(self, row: AttemptRow, items: Sequence[ParsedItem]) -> int
    # one transaction: compute prev (before insert), insert attempt (is_source_success=True),
    # for each item: latest = SELECT content_hash, revision ... ORDER BY revision DESC LIMIT 1;
    # insert only if none or hash differs (revision = latest+1 or 1), first_seen_at=row.completed_at,
    # previous_success_at=prev, present_at_first_collection=(prev is None); returns rows inserted.
    # On any exception: ROLLBACK and re-raise.
```
`AttemptRow` is a `MizanBaseModel` mirroring the `fetch_attempts` columns. There are no UPDATE or DELETE statements anywhere in the module.

#### `mizan/events/collect.py`
```python
class SourceOutcome(MizanBaseModel):
    source_id: str; ok: bool; new_rows: int; error: str | None; fetch_ids: tuple[int, ...]
class CollectReport(MizanBaseModel):
    outcomes: tuple[SourceOutcome, ...]
    @property all_ok -> bool
def collect_once(*, settings: EventsSettings, transport: httpx.BaseTransport | None = None,
                 clock: Clock = system_clock, monotonic: Monotonic = SYSTEM_MONOTONIC,
                 sleep: Sleeper = SYSTEM_SLEEP, sources: Sequence[str] | None = None) -> CollectReport
```

Overall behaviour:
- Validate `sources` through `get_source`. Create `settings.raw_root`. Open one `EventStore` and one `EventsHttpClient`.
- Iterate in register order. Each source runs inside `try/except Exception`. An unexpected exception records a failure attempt if none was recorded yet, sets `ok=False`, and moves on to the next source.

**RSS source:**
1. `fid = next_fetch_id()`, then `fetch(source_id, entry.fetch_url)`.
2. If a body is present, `write_raw(..., "xml.gz", gzip_compress=True)`.
3. If the fetch failed, record a failure attempt.
4. Otherwise `parse_feed`. A parse or unsafe error records a failure (error `"UnsafeXmlError: ..."` / `"FeedParseError: ..."`). On success call `record_success_with_items`.

**GDELT source:**
1. Fetch the listing (`gdelt_listing`, raw `txt.gz`). Record a listing attempt with `is_source_success=False`, outcome success or failure.
2. If the listing is OK, `parse_listing`. A `GdeltError` here makes the listing attempt a failure, and the export is not attempted.
3. Fetch `entry.url` (the client applies the 5-second spacing), raw `zip` stored as received. Then `verify_export`, `extract_export_csv` and `parse_export_rows`.
4. If any step fails, record a failure attempt with the `gdelt_interval` and store no items. Otherwise call `record_success_with_items` with `request_kind="gdelt_export"` and `gdelt_interval` set.

Only the listing URL and the validated export URL are requested; the mentions and gkg entries never are.

#### `mizan/cli/events.py`
```python
def add_subparser(subparsers: argparse._SubParsersAction[argparse.ArgumentParser]) -> None
def run_collect(args: argparse.Namespace, *, transport: httpx.BaseTransport | None = None,
                clock: Clock | None = None, monotonic: Monotonic | None = None,
                sleep: Sleeper | None = None, environ: Mapping[str, str] | None = None) -> int
```

`events-collect` options:
- `--events-db-path PATH`, default `data/events/events.duckdb`.
- `--user-agent TEXT`.
- `--source ID`, repeatable, with `choices=SOURCE_IDS`.

Its help text mentions "one pass over all registered sources, then exit". The handler is `run_collect`.

Behaviour:
- Resolve the User-Agent with `os.environ` by default. An invalid value prints `HALT: ValueError: ...` and returns 1. If the DB cannot be opened, print `HALT: EventStoreError: ...` and return 1.
- For each outcome, print `events-collect: <id> ok new_rows=<n>` to stdout, or `events-collect: FAILED source=<id> error=<text>` to stderr.
- Finish with `events-collect: done ok=<k> failed=<m>`.
- Return 0 if all sources succeeded, else 1.

#### `mizan/cli/main.py`
Add `from mizan.cli import events as events_cli` and `events_cli.add_subparser(subparsers)` after the gate line, and add a sentence to the docstring. Change nothing else.

#### Test support (Part A creates)
- `tests/events/__init__.py`.
- `tests/events/conftest.py`: an autouse fixture that monkeypatches `httpx.HTTPTransport.handle_request` and `socket.socket.connect` to raise `AssertionError("real network I/O in event-log test")`. It also provides a `settings(tmp_path)` fixture with `db_path=tmp_path/"events"/"events.duckdb"`.
- `tests/events/helpers.py`:
  - `Router`, a `MockTransport` handler mapping URL to response, recording every request URL and its headers, and able to raise configured exceptions.
  - `FakeClock`: returns supplied aware UTC datetimes, or a fixed time plus increments.
  - `FakeMonotonic` / `FakeSleep` pair: sleep advances monotonic and records durations.
  - `gdelt_row(eventid, dateadded, sourceurl) -> bytes`, building 61 tab-joined fields.
  - `make_export_zip(rows, member="20261128231500.export.CSV") -> bytes`.
  - `make_listing(zip_bytes, interval, *, md5=None, size=None) -> bytes`, producing three `http://data.gdeltproject.org/gdeltv2/...` lines (export, mentions, gkg).
  - `full_router(...)`, which serves all five sources from fixtures.
- `tests/fixtures/events/fed_press_all.xml`, `sec_pressreleases.rss`, `ecb_press.xml`, `eia_todayinenergy.xml`. Hand-written, 2–3 items each, shaped like the research: Fed CDATA guid equal to link; SEC `isPermaLink="false"` UUID; ECB guid equal to link with no description; EIA with no guid and a relative link.
- `tests/fixtures/events/atom_sample.xml`.

### Tests (Part A)
- `tests/events/test_register.py`:
  - exactly five entries with ids `("gdelt","fed","sec","ecb","eia")`;
  - each has a non-empty `terms_urls` and `conditions`, `check_date == date(2026,11,28)`, and a non-empty `open_questions`;
  - SEC open questions contain `UNRESOLVED` and "automated";
  - all `fetch_url`s are https and their host is in `allowed_hosts`. (AC 2)
- `tests/events/test_http.py`:
  - unregistered id raises `UnregisteredSourceError` and the `Router` has recorded zero requests (AC 3);
  - a URL with a non-allowed host or http scheme raises `DisallowedUrlError` with zero requests;
  - two consecutive GDELT fetches through `FakeMonotonic`/`FakeSleep` are at least 5.0 s apart on the fake monotonic clock (AC 7);
  - the default User-Agent header is sent and matches `mizan-events/`;
  - the Date header is captured.
- `tests/events/test_settings.py`: the default User-Agent has no `@` and matches `^mizan-events/\S+$`; `resolve_user_agent` precedence is CLI, then env, then default (AC 21).
- `tests/events/test_safe_xml.py`:
  - each agency fixture parses to the expected item ids (SEC UUID, EIA link, Fed/ECB guid);
  - `raw_content` is a byte slice of the input that starts with `<item` and ends with `</item>`;
  - the hash equals the SHA-256 of the slice;
  - a missing pubDate gives `None`; `<pubDate>sometime next week</pubDate>` is stored verbatim; whitespace inside CDATA is kept (AC 14);
  - the Atom sample uses `id`.
- `tests/events/test_gdelt.py`:
  - `parse_listing` picks only the export line and rewrites to https (AC 5);
  - `len(GDELT_EXPORT_COLUMNS) == 61`, ending with `DATEADDED`, `SOURCEURL`;
  - rows give `item_id == GLOBALEVENTID` and `publisher_timestamp == col60` verbatim.
- `tests/events/test_collect.py` (all through `collect_once` with `full_router`):
  - requested URLs include `https://data.gdeltproject.org/gdeltv2/20261128231500.export.CSV.zip` and never the mentions or gkg URLs, and no `http://` request is made (AC 5, AC 8);
  - every GDELT row's `first_seen_at` equals the `FakeClock` time, not the file-name time or DATEADDED (AC 9);
  - after two runs on identical fixtures the `event_items` count is unchanged and the `fetch_attempts` count has increased (AC 11);
  - a changed Fed item body with the same guid creates revision 2, and revision 1's `raw_content`, `first_seen_at` and `content_hash` are byte-identical to their values before the change (AC 12);
  - on the first run every item has NULL `previous_success_at` and `present_at_first_collection` TRUE; an item first seen on run 2 has `previous_success_at` equal to run 1's success `completed_at` and the flag FALSE (AC 13);
  - EIA items with no pubDate are stored with NULL `publisher_timestamp` (AC 14).
- `tests/events/test_cli_events.py`: `main(["events-collect","--help"])` raises `SystemExit(0)` and the captured output contains `usage:` (AC 1, collect part); `run_collect` with a full router returns 0.

---

## Part B (second agent)
Part B builds on Part A's commits. Fix Part A bugs where tests reveal them; do not restructure its interfaces.

### Files
- `tests/fixtures/events/rss_xxe_file.xml`: a DOCTYPE with `<!ENTITY x SYSTEM "file:///etc/passwd">` and `&x;` inside an item.
- `tests/fixtures/events/rss_xxe_http.xml`: an external entity pointing to an http URL.
- `tests/fixtures/events/rss_billion_laughs.xml`: classic nested `lol` entities.
- `tests/fixtures/events/rss_traversal_guid.xml`: an item with guid `../../../../outside/evil` and another with guid `..\..\evil`.
- `docs/EVENT_LOG.md`, Phase 1 sections:
  1. **Purpose and non-goals.**
  2. **Source register** (a table with all five entries' terms URLs, conditions, check date 2026-11-28 and open questions; the SEC conflict marked UNRESOLVED).
  3. **Attribution requirements:**
     - GDELT: cite the GDELT Project and link to https://www.gdeltproject.org/
     - Fed: cite the Board.
     - SEC: cite the SEC.
     - ECB: cite as source, reproduce accurately, state modifications.
     - EIA: acknowledge EIA with the publication date.
  4. **Rejected sources**, never to be added: CoinDesk and Cointelegraph (terms prohibit it), Binance announcements and UN News (terms not read), Central Bank of Nigeria and SEC Nigeria (no feed found), Agent-Reach.
  5. **Storage layout**: DB path, raw cache layout, table columns, append-only rule, git-ignored, never commit. A storage estimate of about 40 KB compressed per GDELT interval, about 4 MB/day if run continuously. No pruning.
  6. **Untrusted-content protections and default limits.**
  7. **`events-collect` usage**: options, exit codes, the `MIZAN_EVENTS_USER_AGENT` variable, the `trust_env=False` limitation.
  8. A note that live network behaviour was **not** verified by the builder.
  9. Placeholder headings "Staleness semantics", "events-status" and "Scheduling" marked "(added in Phase 2)".

### Behaviour hardening (implement if missing, with tests)
- Malformed listings fail closed:
  - zero or two export lines;
  - a non-integer size;
  - a non-hex MD5;
  - a disallowed host such as `http://evil.example/x.export.CSV.zip`;
  - a bad file name.
- Zip with two members, an encrypted member, a member name containing `../` or `/`, `BadZipFile` → failure.
- An export row with 60 or 62 fields, or a non-digit GLOBALEVENTID → whole file rejected, no items.
- An item id longer than 2048 characters is replaced by `sha256:` of the identifier.
- A duplicate guid within one feed with identical content gives one row; with different content it gives revisions 1 and 2.
- A DB that cannot be opened (simulate with a directory at the DB path, or a locked file) → `HALT: EventStoreError`, exit 1, zero HTTP requests.
- An invalid `--user-agent` (contains a newline) → `HALT: ValueError`, exit 1.

### Tests (Part B)
- `tests/events/test_failures.py` (through `collect_once` and `run_collect`):
  - **MD5 mismatch**, and separately **size mismatch** in the listing: no gdelt rows in `event_items`; one `gdelt_export` attempt with `outcome='failure'` and `error_text` containing "md5 mismatch" (respectively "size mismatch"); the other four sources still have rows; `run_collect` returns 1 (AC 6).
  - **Fed HTTP 500** with header `Date: Sat, 28 Nov 2026 23:40:00 GMT`: the attempt has `http_status=500`, that exact `server_date`, a non-null `error_text`, and a `raw_ref` whose file exists.
  - **SEC `httpx.ConnectError`**: `http_status` NULL and error "ConnectError". ECB, EIA and GDELT still succeed. `run_collect` returns 1 and captured stderr contains `FAILED source=fed` and `FAILED source=sec` (AC 15).
  - **3xx** with a `Location` header: a failed attempt and exactly one request (not followed).
- `tests/events/test_xml_attacks.py`: for each of the three malicious fixtures, `parse_feed` raises `UnsafeXmlError` (or `FeedParseError`). Through `collect_once` with the fixture served as the ECB feed:
  - no ECB rows;
  - a failed attempt recorded;
  - the `Router` recorded no request other than the five registered fetches plus the GDELT export;
  - with `open`/`builtins.open` and `socket.socket.connect` monkeypatched to record calls during parsing, no file other than the test's own and no socket was touched (AC 18).
- `tests/events/test_limits.py`:
  - a feed body of 5,000 bytes with `max_response_bytes=1000` → failure "exceeds 1000 bytes", no items (tested both with and without Content-Length);
  - a zip whose member decompresses to 50,000 bytes of `b"\t"`-joined rows with `max_decompressed_bytes=10_000` → failure, no items, failure attempt recorded (AC 19);
  - a zip whose `file_size` header is honest but small and whose content is larger is not tested (it is not constructible by hand); instead assert that the chunked reader stops at the cap.
- `tests/events/test_paths.py`:
  - collect with `rss_traversal_guid.xml` as the Fed feed: every file created under `tmp_path` lies inside `settings.raw_root` (walk `tmp_path`, `resolve()`, check the relative path), no file exists outside `tmp_path/"events"`, and the item is stored with `item_id` equal to the guid as data (AC 20);
  - `safe_raw_path` raises `UnsafeCachePathError` for `source_id="../x"`, `"gdelt/../../x"` and `ext="../zip"`.
- `tests/events/test_guards.py`:
  - **AC 4**: walk `mizan/**/*.py`. A case-insensitive search for `coindesk`, `cointelegraph`, `un.org`, `cbn.gov.ng`, `sec.gov.ng` and `agent-reach` finds zero matches. `binance` has zero matches in `mizan/events/**` and `mizan/cli/events.py`, and appears only in the pre-existing `mizan/crypto/` candle files, which are listed in a test allowlist. No register field contains any rejected token.
  - **AC 10**: zero occurrences of `api.gdeltproject.org` in `mizan/`. Build the search string by concatenation in the test so the test file itself does not contain the literal.
  - **AC 23, code half**: no `schtasks`, `Schedule.Service`, `win32com`, `New-ScheduledTask` or `CreateService` in `mizan/**/*.py`. Build the tokens by concatenation.
  - **AC 22**: `subprocess.run(["git","check-ignore","-q", p])` returns code 0 for `data/events/events.duckdb` and `data/events/raw/gdelt/1.zip`. Skip only if the `git` executable is missing.
  - An AST scan of `mizan/events/*.py` finds no SQL string containing `UPDATE ` or `DELETE ` (append-only guard).
- `tests/events/test_cli_events_e2e.py`:
  - `build_parser().parse_args(["events-collect","--events-db-path",str(p),"--user-agent","custom-agent/1"])`, then `run_collect(args, transport=...)`: every recorded request's User-Agent equals `custom-agent/1`;
  - with `environ={"MIZAN_EVENTS_USER_AGENT":"env-agent/2"}` and no option, the User-Agent is `env-agent/2` (AC 21);
  - an all-success run returns 0 and stdout lists five `ok` lines;
  - a newline in the User-Agent gives exit 1 with `HALT:`.
- Finally run `mypy --strict mizan tests`, `ruff check` and the full pytest suite in the foreground, waiting for completion (AC 24–26).

---

## Acceptance-criteria mapping
| AC | Phase | Concrete check |
|---|---|---|
| 1 | P1 (collect) + P2 (status) | `test_cli_events.py` help exits 0 with `usage:`; Phase 2 adds `events-status --help` |
| 2 | P1-A | `test_register.py` |
| 3 | P1-A | `test_http.py` unregistered id, zero requests |
| 4 | P1-B | `test_guards.py` rejected-token scan |
| 5 | P1-A | `test_gdelt.py` and `test_collect.py`: https URL requested, no http:// request |
| 6 | P1-B | `test_failures.py` MD5/size mismatch |
| 7 | P1-A | `test_http.py` fake monotonic/sleep, ≥5 s between GDELT requests |
| 8 | P1-A | `test_collect.py`: mentions/gkg never requested |
| 9 | P1-A | `test_collect.py`: `first_seen_at` equals FakeClock time |
| 10 | P1-B | `test_guards.py` DOC API host scan |
| 11 | P1-A | `test_collect.py` double run |
| 12 | P1-A | `test_collect.py` revision byte-identity |
| 13 | P1-A | `test_collect.py` `previous_success_at` / first-collection flag |
| 14 | P1-A | `test_safe_xml.py`, `test_collect.py` verbatim/NULL publisher timestamp |
| 15 | P1-B | `test_failures.py` 500 + ConnectError, others continue, exit 1, stderr names source |
| 16 | P2 | status gap test with a skipped-interval fixture history |
| 17 | P2 | status output test (counts, last success, failures, gaps, size, windows, threshold statement) |
| 18 | P1-B | `test_xml_attacks.py` |
| 19 | P1-B | `test_limits.py` |
| 20 | P1-B | `test_paths.py` |
| 21 | P1-A (default) + P1-B (override) | `test_settings.py`, `test_cli_events_e2e.py` |
| 22 | P1-B | `test_guards.py` git check-ignore |
| 23 | P1-B (code) + P2 (docs) | `test_guards.py` token scan; Phase 2 docs test for `schtasks /create ... /sc minute /mo 15 ... events-collect` |
| 24 | P1 + P2 | `mypy --strict mizan tests` clean at the end of each part |
| 25 | P1 + P2 | `ruff check` clean |
| 26 | P1 + P2 | full pytest in the foreground passes; the `tests/events/conftest.py` network guard proves no real I/O |

## Documentation sources
- https://gdeltproject.org/data.html
- https://gdeltproject.org/about.html
- https://data.gdeltproject.org/gdeltv2/lastupdate.txt
- https://data.gdeltproject.org/documentation/GDELT-Event_Codebook-V2.0.pdf
- https://www.federalreserve.gov/feeds/feeds.htm
- https://www.federalreserve.gov/disclaimer.htm
- https://www.sec.gov/about/webmaster-frequently-asked-questions
- https://www.sec.gov/about/rss-feeds
- https://www.sec.gov/news/pressreleases.rss
- https://www.ecb.europa.eu/home/html/rss.en.html
- https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html
- https://www.eia.gov/tools/rssfeeds/
- https://www.eia.gov/about/copyrights_reuse.php
- https://www.python-httpx.org/quickstart/
- https://www.python-httpx.org/api/
- https://www.python-httpx.org/advanced/transports/
- https://www.python-httpx.org/advanced/timeouts/
- https://www.python-httpx.org/exceptions/
- https://docs.python.org/3/library/pyexpat.html
- https://docs.python.org/3/library/xml.html
- https://cheatsheetseries.owasp.org/cheatsheets/XML_External_Entity_Prevention_Cheat_Sheet.html
- https://docs.python.org/3/library/zipfile.html
- https://best.openssf.org/Secure-Coding-Guide-for-Python/04_neutralization/pyscg-0012/
- https://docs.python.org/3/library/hashlib.html
- https://docs.python.org/3/library/argparse.html
- https://www.rssboard.org/rss-specification
- https://www.rfc-editor.org/rfc/rfc4287.txt
- https://duckdb.org/docs/1.3/sql/statements/insert
- https://duckdb.org/docs/2.0/sql/statements/create_sequence.html
- https://duckdb.org/docs/2.0/sql/data_types/blob.html
- https://duckdb.org/2026/07/22/announcing-duckdb-155
- https://pydantic.dev/docs/validation/latest/concepts/validators/
- https://mypy.readthedocs.io/en/stable/command_line.html
- https://docs.astral.sh/ruff/linter/
- https://docs.pytest.org/en/stable/
- https://alfred.stlouisfed.org/help/downloaddata

## Out of scope for this phase
- `mizan events-status`, gap reporting, availability-window statistics, size-on-disk reporting (Phase 2).
- Staleness-semantics docs, Task Scheduler docs, README pointer (Phase 2).
- Any LLM, summarisation, signal, model, feature, gate change, or paper/live trading.
- Fetching article pages or any URL found inside an item. Using the GDELT DOC API. GDELT mentions/gkg files.
- Backfilling past GDELT intervals or past feed items. Data retention or pruning.
- Sources beyond the five; adding any rejected source.
- Daemons, background services, creating, installing or starting scheduled tasks.
- Changes to candle ingestion, the existing EDGAR client, fiqh register parameters, `.gitignore`, or dependency pins.
- Any claim of live network verification.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- The event-log code goes in a new package `mizan/events/`, not `mizan/data/`. The existing `.gitignore` line `data/` matches every directory named `data` anywhere in the repo, so a new file under `mizan/data/` would be silently ignored by git. No new directory anywhere in the build (code or test fixtures) may be named `data`.
- Event-log tests live in a new package `tests/events/` with its own `conftest.py`. That conftest has an autouse fixture that fails any real network attempt. Fixture files live in `tests/fixtures/events/`.
- No new runtime or dev dependency. Safe XML parsing uses the stdlib `xml.parsers.expat` with handlers that raise on any DOCTYPE, any entity declaration and any external entity reference, and with parameter-entity parsing set to "never". Any DOCTYPE is therefore rejected outright, so the defence does not depend on which Expat version is installed. defusedxml is not added. (The PRD allows it as a fallback; the stdlib approach is enough here.)
- `raw_content` for an RSS/Atom item is the exact byte slice of the response body from the item's start tag to the end of its end tag. The slice is located with expat's `CurrentByteIndex`. For a GDELT row it is the exact line bytes minus the line terminator (`\n` or `\r\n`).
- `publisher_timestamp` for RSS/Atom is the item's first `pubDate`, then `published`, then `updated`, then `dc:date` child element. The value is the element's character data, concatenated and not stripped. An absent element gives NULL. An element that is present but empty gives `""`. For GDELT it is column 60 (DATEADDED) exactly as delivered: an empty field gives `""`, and a non-ASCII field gives NULL (the raw row still keeps the bytes). Nothing is parsed or normalised, because the DATEADDED format is unconfirmed.
- Item identity is `(source_id, item_id)`. RSS/Atom: `guid`/`id` text with surrounding whitespace stripped, else the link text or Atom `link@href` stripped, else `"sha256:" + content_hash`. If an identifier is longer than 2048 characters it is replaced by `"sha256:" + sha256(identifier)`. GDELT: column 1 (GLOBALEVENTID), which must be all digits. Relative links (EIA) are kept as-is and never resolved or fetched.
- `content_hash` is the lowercase SHA-256 hex digest of `raw_content`, computed in Python.
- A new revision row is written only when the item's hash differs from the latest stored revision for that identity. This follows the PRD assumption, so content that changes and then changes back creates a third revision. Uniqueness is enforced by a plain table-level `UNIQUE(source_id, item_id, revision)` constraint; there are no expression indexes and no reliance on ON CONFLICT.
- Each HTTP request is one `fetch_attempts` row. A source counts as successfully collected only when its primary request (the RSS feed, or for GDELT the export download, never the listing) returned HTTP 200, passed every check, and its items were stored in the same transaction. Only that row gets `is_source_success = TRUE`.
- `first_seen_at` is the injected clock's reading taken immediately after the delivering response was fully received (the attempt's `completed_at`). `previous_success_at` is the `completed_at` of that source's latest earlier attempt with `is_source_success`, or NULL if there is none. `present_at_first_collection` is TRUE exactly when `previous_success_at` is NULL.
- Every GDELT pass downloads both the listing and the export, even when the listed interval was already ingested. Re-ingesting is idempotent at the item level. This keeps "success means the export download" literal.
- The URL taken from the GDELT listing is fetched only if, after rewriting `http://` to `https://`, its host is `data.gdeltproject.org`, its path starts with `/gdeltv2/`, and its file name matches `^\d{14}\.export\.CSV\.zip$`. Anything else fails closed. The 14 digits are stored as `gdelt_interval`, which is used only to identify the interval (never for `first_seen_at`).
- A GDELT export that has any non-empty row without exactly 61 tab-separated fields, or a non-digit GLOBALEVENTID, fails the whole file. No items are stored, so format drift fails closed.
- The listing must contain exactly one line whose URL ends in `.export.CSV.zip`. Each line must be `<int size> <32-hex md5> <url>`. Otherwise the listing fails.
- Size and MD5 are checked against the zip bytes as received. MD5 uses `hashlib.md5(..., usedforsecurity=False)`.
- Zip limits: exactly one member; no encryption flag; the member name is a plain base name (no `/`, `\`, `:` or `..`) ending in `.CSV` (case-insensitive). The member is decompressed in 64 KiB chunks with a running cap. `ZipInfo.file_size` is used only as an early reject hint and never trusted as the limit. `zipfile.BadZipFile` counts as a failure.
- The HTTP byte cap counts decoded body bytes from `iter_bytes()`. A `Content-Length` above the cap is rejected before the body is read.
- Redirects are never followed (`follow_redirects=False`). Any 3xx is a failed attempt.
- httpx clients use `trust_env=False`, so environment proxy settings are ignored. This makes behaviour deterministic and stops tests from reaching a proxy. Documented as a limitation.
- Per-source minimum spacing between requests, enforced inside the HTTP client: gdelt 5.0 s, sec 0.1 s (at most 10 requests per second), fed/ecb/eia 0.0 s. Spacing uses an injectable monotonic clock and sleep function.
- Default limits: response 20,000,000 bytes, decompressed 200,000,000 bytes, timeout 15 s, max XML nesting depth 64. All are fields on `EventsSettings`. Only the User-Agent and the DB path are exposed on the CLI.
- The default User-Agent is `mizan-events/<version>`, with the version taken from `importlib.metadata.version("mizan")` (fallback `0`). Precedence: `--user-agent` option, then the `MIZAN_EVENTS_USER_AGENT` environment variable, then the default. User-supplied values must be non-empty printable ASCII with no CR or LF.
- Raw cache layout is `<events dir>/raw/<source_id>/<fetch_id>.<ext>`. ext is `zip` for the GDELT export (stored as received), `txt.gz` for the GDELT listing, `xml.gz` for feeds (gzip of the exact body). Every path is checked to stay inside the raw root. A body is cached whenever it was fully read within the byte cap, including HTTP-error and validation-failure bodies. An oversized body is not cached.
- The default DB path is `data/events/events.duckdb`, relative to the working directory. The raw cache is `<db parent>/raw`. Both are already covered by the existing `data/` and `*.duckdb` gitignore lines; `.gitignore` is not edited.
- Timestamps are stored as DuckDB `TIMESTAMP` holding naive UTC values: the code converts aware UTC to naive on write and treats values read back as UTC. `TIMESTAMPTZ` is not used.
- The rejected sources are named only in `docs/EVENT_LOG.md`, never in `mizan/`. The existing candle-ingestion files contain `binance.vision` market-data hosts. Those are pre-existing, out of scope (no candle changes), and are not a "Binance announcements" source. The AC 4 check therefore requires zero matches under `mizan/events/` and `mizan/cli/events.py`, and allows `binance` only in the pre-existing `mizan/crypto/` candle files.
- The existing EDGAR candle/fundamentals User-Agent in `mizan/data/ingest_edgar.py` is outside this build and is not touched. AC 21 applies to the event-log client.
- The SEC register entry records the automated-access conflict in the PRD's own words and marks it UNRESOLVED. The register's terms and fetch URLs are copied verbatim from the PRD's original request.
- Phase 1 delivers `events-collect` and the whole storage, safety and fetch stack. Phase 2 delivers `events-status` (counts, gaps, windows, failures, disk size), the staleness and scheduling docs, and the README pointer.
- If the DuckDB file cannot be opened (for example another collect holds the write lock), `events-collect` prints a `HALT:` line to stderr and exits 1 without fetching anything.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. A test pre-loads an events DB with 1,000,000 gdelt event_items rows (bulk-generated in SQL), then runs collect_once against a fixture GDELT export of 2,000 new rows. The pass succeeds, stores 2,000 rows and finishes in under 30 seconds. _(performance: The collector is meant to run every 15 minutes indefinitely. GDELT alone adds roughly 70k–100k event_items rows a day. record_success_with_items runs one 'latest revision' SELECT and one INSERT per item, and the only index is the 3-column UNIQUE constraint. DuckDB may not use that index for a (source_id, item_id) prefix lookup, so each lookup can become a table scan. If it does, a single pass slows down steadily as the table grows, with nothing in place to catch it.)_
S2. The storage section of docs/EVENT_LOG.md gives separate growth estimates for (a) the raw cache, including the GDELT zips plus four gzipped feed bodies on every pass, changed or not, and (b) the DuckDB file, including uncompressed GDELT row bytes in event_items. It states that events-status (Phase 2) reports the real size on disk, so nobody relies on the 4 MB/day figure alone. _(cost: The docs' estimate of about 4 MB/day counts only the compressed GDELT zips. On every pass the build also stores each GDELT row uncompressed in DuckDB (raw_content BLOB, about 700+ rows per interval) and writes a gzipped copy of all four RSS feeds to the raw cache, even when nothing changed. There is no pruning. Real disk use on the laptop will be several times the documented figure.)_
S3. The events-collect usage section of docs/EVENT_LOG.md states that the SEC may refuse the generic default User-Agent (for example with HTTP 403), that such a refusal appears as FAILED source=sec with a non-zero exit, and how to set MIZAN_EVENTS_USER_AGENT or --user-agent to a value the owner chooses. The default stays free of names and email addresses. _(user-impact: The default User-Agent is 'mizan-events/<version>' with no contact details. SEC's fair-access guidance expects a contact in the User-Agent, so the SEC feed may return 403 on every run. Every scheduled run would then exit 1, and the permanent non-zero exit code would hide real failures from other sources.)_
S4. The Phase 2 scheduling instructions in docs/EVENT_LOG.md pass an absolute --events-db-path and set the working directory ('Start in'). They also state that pointing events-collect at a different DB path starts a separate history in which every item is marked present at first collection. _(user-impact: The default DB path is relative to the working directory, and Task Scheduler starts in System32 unless 'Start in' is set. A scheduled run can therefore create or use a different events DB. That DB starts a new history where every item is flagged present_at_first_collection, and the real history quietly stops getting updates, splitting point-in-time continuity.)_

### Explicitly out of scope

- Detecting publishers that change an item's guid or link between fetches is out of scope. Such an item is stored as a new item with a new first_seen_at. docs/EVENT_LOG.md states this limitation and the identity rule used for each source. _(data)_
- Tamper evidence (hash chaining, signing or external timestamping of rows or raw files) is out of scope. Append-only is enforced only by the code having no UPDATE or DELETE, and first_seen_at is only as trustworthy as the local clock (server_date is recorded so drift can be checked). _(security)_

### Noted, no action

- Phase 2 status should show non-positive availability windows explicitly, comparing against server_date, rather than counting them as small. Phase 1 already stores the data needed for this. _(data)_
- This fails closed and loudly (FAILED line, non-zero exit, error_text in fetch_attempts, raw body kept), which is the intended trade-off. Nothing is lost silently, and the cached raw body allows a later diagnosis. _(maintenance)_
- The full original feed can be recovered through event_items.fetch_id → fetch_attempts.raw_ref. Consumers should decode slices using that document's context. _(data)_
- Low risk for a single-user tool. Escaping non-printable characters in the FAILED stderr line would close it cheaply. _(security)_
- The DuckDB write lock stops overlapping runs. Back-to-back sequential runs within 5 seconds are rare and send at most two requests, so this was accepted. _(performance)_

## Red-team findings

Weaknesses found by an adversarial review of this spec before it is built. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

R1. A test asserts that every register entry's fetch_url and allowed_hosts are exactly equal to the values in the Phase 1 register table. Calling EventsHttpClient.fetch('gdelt', 'https://api.gdeltproject.org/api/v2/doc/doc?query=x') or fetch('gdelt', 'https://gdeltproject.org/x') raises DisallowedUrlError and the Router records zero requests. Host checks use exact string equality, with no suffix, wildcard or subdomain matching. _(high, data-provenance: The register is checked only for 'exactly five entries … all fetch_urls are https and their host is in allowed_hosts'. No test pins fetch_url or allowed_hosts to the table values, and the spec does not say whether host matching is exact or by suffix. A builder could write allowed_hosts=("gdeltproject.org",) and match by suffix, or point sec at a different path. The test still passes. The DOC API host (api.gdeltproject.org) would then pass the chokepoint, and AC 10's literal grep would never see it because the hostname is not written down.)_
R2. For rss sources, EventsHttpClient.fetch raises DisallowedUrlError, with zero requests recorded, for any URL not exactly equal to that entry's fetch_url. For gdelt it allows only fetch_url or an https URL on data.gdeltproject.org whose path matches ^/gdeltv2/\d{14}\.export\.CSV\.zip$. Tests show that 'https://www.federalreserve.gov/newsevents/pressreleases/x.htm' (source fed) and 'https://data.gdeltproject.org/gdeltv2/20261128231500.mentions.CSV.zip' (source gdelt) are both refused at the client. _(high, data-provenance: The chokepoint checks only scheme and host ('the host must be in allowed_hosts'). The ban on article pages, mentions/gkg files and 'any URL found inside an item' is enforced only by collect.py's calling convention. Fed and ECB item links sit on the same hosts as their feeds, so a later change that does fetch('fed', item.link) passes the gate. GDELT mentions/gkg URLs use the same host and /gdeltv2/ path, so they would pass too.)_
R3. The append-only guard scans mizan/events/**/*.py and mizan/cli/events.py case-insensitively for UPDATE, DELETE, REPLACE, DROP, TRUNCATE and ALTER in any string constant. A behavioural test also runs collect_once across a success pass, a revision pass, failure passes (MD5 mismatch, HTTP 500, XXE) and a repeat pass. After each pass, every event_items and fetch_attempts row that existed before the pass is byte-identical (all columns) to its earlier snapshot. _(high, point-in-time-integrity: The append-only guard is 'an AST scan of mizan/events/*.py finds no SQL string containing "UPDATE " or "DELETE "'. It is case-sensitive and checks literals only. It does not catch DuckDB's 'INSERT OR REPLACE', 'CREATE OR REPLACE TABLE', DROP, TRUNCATE, ALTER, lowercase SQL, or SQL built from concatenated strings. It also does not scan mizan/cli/events.py or anything outside mizan/events/. Any of these could rewrite first_seen_at and the guard would stay green.)_
R4. If the resolved events DB path or its raw root lies inside a git working tree and `git check-ignore` does not match both, events-collect prints 'HALT:' to stderr, exits 1 and makes zero HTTP requests. A test runs run_collect with --events-db-path pointing at a non-ignored location inside a temporary git repo and checks for that result. Paths outside any git working tree are still accepted. _(high, data-provenance: 'Fetched content must never be committed' is enforced only for the default path. --events-db-path is a CLI switch, and the raw cache is '<db parent>/raw'. Running `mizan events-collect --events-db-path events.duckdb` puts raw responses in ./raw/ at the repo root, which is not git-ignored. A later `git add -A` then commits GDELT zips and feed bodies. AC 22 checks only the default paths, so this config switch turns the rule off.)_
R5. events-status reports, for GDELT, the trailing period from the last successfully ingested interval to the current (injected) clock time as uncollected intervals. It also reports, for every source, the time elapsed since its last source success. A test with a fixture history whose last GDELT interval is 2 days before the injected clock shows the trailing missing intervals in the output. _(high, backtest-honesty: The spec defines a gap as 'a 15-minute GDELT interval missing between two successfully ingested intervals'. If the collector stops (laptop off, scheduled task broken, SEC 403 noise hiding it) and never ingests again, no second interval exists, so events-status reports zero gaps. The worst outage is therefore the one that is invisible, and a later evaluation would read a clean gap-free history.)_
R6. When the injected clock's completed_at is less than or equal to the source's previous_success_at, collect_once records a failure attempt whose error_text says the local clock is earlier than the previous success. It stores no items, does not set is_source_success, and events-collect exits non-zero. A test uses a FakeClock that goes backwards on run 2 and confirms no new event_items rows were added. _(high, backtest-honesty: first_seen_at and previous_success_at come from the local wall clock (datetime.now(UTC)). previous_success_at is 'max completed_at where is_source_success'. If the laptop clock jumps backwards (CMOS reset, wake before NTP sync, manual change), new items get first_seen_at earlier than previous_success_at. Their availability window is then zero or negative, so any 'window < threshold' test classes them as observed live. The spec only notes this as 'no action' for Phase 2.)_
R7. A feed or GDELT export that returns HTTP 200 but parses to zero items is recorded as a failure attempt with error_text containing 'no items parsed'. is_source_success is not set and events-collect exits non-zero. Tests cover an empty <rss><channel/></rss> served as the Fed feed and a zero-row GDELT export. _(medium, backtest-honesty: A 200 response that parses to zero items is recorded as a source success. Examples: a CDN error page wrapped in a valid <rss> with no <item>, an ECB format change that renames item elements, or an empty GDELT export. It advances previous_success_at and exits 0. Items that reappear later get small windows from that 'success' and look live, even though the system never actually saw the feed's contents.)_
R8. parse_feed raises UnsafeXmlError specifically (not FeedParseError) for: each of the three malicious fixtures; a feed with a bare '<!DOCTYPE rss>' and no entities; and a feed declaring one small internal entity '<!ENTITY a "x">' that is used once inside an item. That last case is below Expat's amplification limit, so it fails only if our handlers are present. _(medium, xml-safety: AC 18's test accepts 'UnsafeXmlError (or FeedParseError)'. Modern Expat already rejects billion-laughs through its amplification limit, and it does not load SYSTEM entities when no handler is set. So all three malicious fixtures would still fail to parse, and the test would pass, if the DOCTYPE and entity-declaration handlers were deleted. Nothing proves that the 'no DTD or entity expansion' rule exists in our code.)_
R9. The staleness-semantics section of docs/EVENT_LOG.md states that each revision's content may be used only from that revision's own first_seen_at. It states that pairing an earlier revision's first_seen_at with a later revision's content is lookahead, and that items flagged present_at_first_collection were never observed live, whatever their window. _(medium, backtest-honesty: Revisions keep their own first_seen_at, but a later consumer that joins on (source_id, item_id) can easily take revision 1's first_seen_at together with the latest revision's raw_content. Edits made after publication (corrected figures, changed statements) would then be backdated, which is lookahead. The docs promise point-in-time honesty but do not say how to read revisions.)_
R10. A guard test confirms that no module under mizan/ outside mizan/events/ and mizan/cli/ imports mizan.events (checked by AST scan of import statements). Any future consumer therefore has to change this test visibly. _(medium, signal-validation: Signals are out of scope, but nothing stops a later change from wiring event_items straight into the gate or a backtest as a feature. That would skip the signal-adapter validation gate and ignore the staleness flags, and no test would fail.)_
R11. Each fetch has a total wall-clock deadline (default 60 s, a field on EventsSettings) measured on the injected monotonic clock across the whole stream. When it is exceeded, a failure attempt is recorded with error_text containing 'deadline', the body is not kept, and the remaining sources continue. A test with a MockTransport stream that advances FakeMonotonic past the deadline between chunks shows this. _(medium, failure-under-reality: httpx.Timeout(15) limits each operation, not the whole request. A server that sends one byte every 14 seconds keeps a fetch alive indefinitely within the 20 MB cap. The scheduled run every 15 minutes then overlaps a pass that still holds the DuckDB write lock. Every later run HALTs before any fetch is recorded, and the outage shows up only as a missing history.)_
R12. events-status always prints the staleness statement (live status depends on a window threshold chosen by the user) before any table or per-item listing, whatever options are given. For each source, its output also shows how many stored items are flagged present_at_first_collection. A test checks that the statement appears before the first per-source count line. _(medium, report-clarity: events-status prints the staleness statement somewhere in its output, and AC 17 checks only that the text is present. It can end up below long tables, or inside the optional per-item listing, where a non-technical reader would not see that items from the first collection were never observed live.)_
R13. The AC 9 test uses a FakeClock whose readings differ by at least one hour from both the fixture's interval timestamp and its DATEADDED value, and whose completed_at differs from started_at. It asserts that first_seen_at equals the attempt's completed_at exactly. _(low, testability: AC 9's test passes if first_seen_at 'equals the FakeClock time'. If the FakeClock returns one fixed value, or a value close to the fixture's 20261128231500 interval or DATEADDED, the test also passes when code uses started_at, the file-name time or DATEADDED.)_

### Explicitly out of scope

- Detecting or filtering third-party copyrighted material inside Fed or EIA feed items, or inside GDELT rows, is out of scope. Stored items are recorded as delivered, and any later redistribution must check the source's terms separately. _(low, data-provenance)_
