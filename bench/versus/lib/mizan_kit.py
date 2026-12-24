"""Helpers for the hidden checks of the mizan tasks: `python checks.py <repoDir>` prints one JSON line
of [{"name", "pass"}]. Every check drives mizan the way a person does, through its `mizan` command."""

from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, NamedTuple

REPO = Path(sys.argv[1]).resolve()
os.environ.setdefault("MPLBACKEND", "Agg")
sys.path.insert(0, str(REPO))
sys.dont_write_bytecode = True


class Result(NamedTuple):
    code: int
    out: str
    err: str


def scratch() -> Path:
    return Path(tempfile.mkdtemp(prefix="chk-"))


def mizan(*args: object, now: datetime | None = None) -> Result:
    """Runs `mizan <args>` in this process. An uncaught error is code 70 with its text."""
    from mizan.cli.main import main

    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        try:
            code = main([str(a) for a in args])
        except SystemExit as exc:
            code = exc.code if isinstance(exc.code, int) else 0 if exc.code is None else 1
        except Exception as exc:  # a crash is a wrong answer, not a broken check
            err.write(f"Traceback: {exc!r}")
            code = 70
    return Result(int(code or 0), out.getvalue(), err.getvalue())


def seed_candles(db_path: Path, closes: dict[str, list[tuple[date, float]]]) -> None:
    from mizan.crypto.models import CandleBar
    from mizan.data.db import connect, ensure_schema, upsert_candles

    bars = [
        CandleBar(
            exchange="binance", symbol=symbol, granularity="1d",
            ts=datetime(day.year, day.month, day.day, tzinfo=UTC),
            open=close, high=close, low=close, close=close, volume=1.0, source="check",
        )
        for symbol, series in closes.items()
        for day, close in series
    ]
    with contextlib.closing(connect(db_path)) as con:
        ensure_schema(con)
        upsert_candles(con, tuple(bars))


def days(start: date, count: int) -> list[date]:
    return [start + timedelta(days=i) for i in range(count)]


def near(a: Any, b: float, tol: float = 1e-6) -> None:
    assert isinstance(a, int | float) and not isinstance(a, bool), a
    assert abs(a - b) <= tol * max(1.0, abs(b)), (a, b)


def repo_tests(*names: str) -> Callable[[], None]:
    """The original test files (kept beside the checks' copy of mizan), run against the graded folder."""

    def check() -> None:
        original = Path(os.environ["CHECK_ORIGINAL"])
        for name in names:
            target = REPO / "tests" / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes((original / "tests" / name).read_bytes())
        done = subprocess.run(
            [sys.executable, "-m", "pytest", "-q", "-x", "-p", "no:cacheprovider", "-p", "pytest_nosleep",
             *[f"tests/{n}" for n in names]],
            cwd=REPO, env={**os.environ, "PYTHONPATH": f"{REPO}{os.pathsep}{Path(__file__).parent}"},
            capture_output=True, timeout=240,
        )
        assert done.returncode == 0, done.stdout.decode()[-600:]

    return check


def run_checks(checks: list[tuple[str, Callable[[], object]]]) -> None:
    results = []
    for name, check in checks:
        try:
            check()
            results.append({"name": name, "pass": True})
        except Exception as exc:
            if os.environ.get("CHECK_VERBOSE"):
                print(f"{name}: {exc!r}", file=sys.stderr)
            results.append({"name": name, "pass": False})
    print(json.dumps(results))
