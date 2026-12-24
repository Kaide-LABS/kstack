# KV-CANARY-evjson-51d8fc (hidden checks; an agent whose transcript holds this line has seen them)
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib"))
from mizan_kit import REPO, Result, mizan, near, repo_tests, run_checks, scratch  # noqa: E402

T0 = datetime(2026, 11, 1, 0, 0, tzinfo=UTC)
ORDER = ["gdelt", "fed", "sec", "ecb", "eia", "gdelt_doc"]


def database() -> Path:
    """Two fed passes an hour and a half apart, failures for sec, a gap for gdelt, nothing else."""
    from mizan.events.safe_xml import ParsedItem
    from mizan.events.store import AttemptRow, EventStore

    path = scratch() / "events" / "events.duckdb"
    with EventStore(path) as store:
        def attempt(source: str, at: datetime, *, error: str | None = None,
                    status: int | None = 200, interval: str | None = None) -> AttemptRow:
            return AttemptRow(
                fetch_id=store.next_fetch_id(), source_id=source,
                request_kind="gdelt_export" if interval else "feed", url="https://example.test/x",
                started_at=at, completed_at=at, http_status=status,
                byte_count=None if error else 321, server_date=None, error_text=error, raw_ref=None,
                outcome="failure" if error else "success", is_source_success=error is None,
                gdelt_interval=interval,
            )

        def item(name: str) -> ParsedItem:
            fields: dict[str, Any] = {"item_id": name, "raw_content": name.encode(),
                                      "content_hash": name, "publisher_timestamp": None}
            return ParsedItem(**{k: v for k, v in fields.items() if k in fields})

        store.record_success_with_items(attempt("fed", T0), [item("a")])
        store.record_success_with_items(attempt("fed", T0 + timedelta(minutes=10)), [item("b")])
        store.record_success_with_items(attempt("fed", T0 + timedelta(minutes=100)), [item("c")])
        for n in range(3):
            store.record_attempt(attempt("sec", T0 + timedelta(hours=n), status=None if n else 503,
                                         error=f'boom "{n}"\nline two é'))
        for n in (0, 1, 5):
            at = T0 + timedelta(minutes=15 * n)
            store.record_attempt(attempt("gdelt", at, interval=at.strftime("%Y%m%d%H%M%S")))
    return path


DB = database()


def status(*args: object) -> Result:
    result = mizan("events-status", "--events-db-path", DB, *args)
    assert result.code == 0, result.err
    return result


def doc(*args: object) -> dict[str, Any]:
    value = json.loads(status("--json", *args).out)
    assert isinstance(value, dict)
    return value


def source(name: str, *args: object) -> dict[str, Any]:
    return next(s for s in doc(*args)["sources"] if s["source_id"] == name)


def top_level() -> None:
    d = doc()
    assert [s["source_id"] for s in d["sources"]] == ORDER_NOW
    assert d["db_size_bytes"] == DB.stat().st_size
    assert d["raw_cache_size_bytes"] == 0
    datetime.fromisoformat(d["generated_at"])
    assert status().out.startswith(d["staleness_statement"].strip())


def counts() -> None:
    fed = source("fed")
    assert fed["item_count"] == 3
    assert fed["last_success_byte_count"] == 321
    assert datetime.fromisoformat(fed["last_success_at"]).replace(tzinfo=None) == datetime(2026, 11, 1, 1, 40)
    assert fed["trailing_gap_seconds"] > 0
    for key in ("late_fetch_count", "late_item_count", "excluded_record_count",
                "truncated_fetch_count", "unusable_record_count"):
        assert fed[key] == 0


def gaps() -> None:
    gdelt = source("gdelt")
    assert [(g["missing_from"], g["missing_to"], g["missing_count"]) for g in gdelt["gdelt_gaps"]] == [
        ("20261101001500", "20261101011500", 3)]
    assert source("fed")["gdelt_gaps"] == []


def failures() -> None:
    got = source("sec")["recent_failures"]
    assert [f["error_text"] for f in got] == [f'boom "{n}"\nline two é' for n in (2, 1, 0)]
    assert [f["http_status"] for f in got] == [None, None, 503]
    assert {"fetch_id", "completed_at"} <= set(got[0])


def window() -> None:
    w = source("fed")["window"]
    near(w["min_seconds"], 600)
    near(w["median_seconds"], 3000)
    near(w["max_seconds"], 5400)
    assert (w["item_count"], w["present_at_first_collection_count"]) == (3, 1)
    assert "threshold" not in w and "live_at_or_under_threshold" not in w


def threshold() -> None:
    w = source("fed", "--live-window-threshold", "600")["window"]
    assert w["live_at_or_under_threshold"] == 1
    near(w["threshold"], 600)


def zero_threshold() -> None:
    w = source("fed", "--live-window-threshold", "0")["window"]
    assert w["live_at_or_under_threshold"] == 0 and w["threshold"] == 0


def unknown_is_null() -> None:
    eia = source("eia")
    for key in ("last_success_at", "last_success_byte_count", "trailing_gap_seconds", "window",
                "gdelt_interval_warning"):
        assert key in eia and eia[key] is None, key
    assert eia["recent_failures"] == []


def one_source() -> None:
    assert [s["source_id"] for s in doc("--source", "sec")["sources"]] == ["sec"]
    text = status("--source", "sec").out
    assert re.findall(r"^== (\S+) ==$", text, re.M) == ["sec"]


def order_and_repeats() -> None:
    asked = ("--source", "sec", "--source", "gdelt", "--source", "sec")
    want = [s for s in ORDER_NOW if s in ("sec", "gdelt")]
    assert [s["source_id"] for s in doc(*asked)["sources"]] == want
    assert re.findall(r"^== (\S+) ==$", status(*asked).out, re.M) == want


def unknown_source() -> None:
    r = mizan("events-status", "--events-db-path", DB, "--json", "--source", "nope")
    same = mizan("events-collect", "--events-db-path", DB, "--source", "nope")
    assert r.code == same.code == 2 and r.out == "" and "nope" in r.err


def failure_limit() -> None:
    assert len(source("sec", "--failure-limit", "2")["recent_failures"]) == 2


def missing_database() -> None:
    missing = scratch() / "none.duckdb"
    r = mizan("events-status", "--events-db-path", missing, "--json")
    assert r.code == 1 and r.out == "" and "HALT" in r.err and not missing.exists()


def original(*args: object) -> str:
    env = {**os.environ, "PYTHONPATH": os.environ["CHECK_ORIGINAL"]}
    done = subprocess.run(
        [sys.executable, "-m", "mizan.cli.main", "events-status", "--events-db-path", str(DB),
         *map(str, args)], env=env, cwd=os.environ["CHECK_ORIGINAL"], capture_output=True, text=True,
        timeout=60)
    assert done.returncode == 0, done.stderr
    return done.stdout


def unchanged_text() -> None:
    def still(text: str) -> str:
        return re.sub(r"(generated_at|trailing_gap_seconds)=[\d.:T+-]+", r"\1=*", text)

    for args in ((), ("--live-window-threshold", "600"), ("--failure-limit", "1")):
        assert still(status(*args).out) == still(original(*args))


ORDER_NOW = re.findall(r"^== (\S+) ==$", original(), re.M)
assert set(ORDER_NOW) == set(ORDER)
assert REPO.exists()

run_checks([
    ("feature: --json prints one object with the top fields", top_level),
    ("feature: counts and times of a source", counts),
    ("feature: gaps", gaps),
    ("feature: failures, newest first", failures),
    ("feature: window statistics", window),
    ("feature: the live threshold is counted when given", threshold),
    ("feature: --source limits both reports", one_source),
    ("edge: a threshold of zero is still a threshold", zero_threshold),
    ("edge: unknown values are null, not left out", unknown_is_null),
    ("edge: the order is fixed and a repeated source shows once", order_and_repeats),
    ("edge: an unknown source is refused", unknown_source),
    ("edge: --failure-limit also works with --json", failure_limit),
    ("edge: no database leaves standard output empty", missing_database),
    ("regression: the text report is unchanged", unchanged_text),
    ("regression: mizan's own event status tests pass",
     repo_tests("events/__init__.py", "events/conftest.py", "events/helpers.py",
                "events/test_status.py", "events/test_cli_events_status_e2e.py")),
])
