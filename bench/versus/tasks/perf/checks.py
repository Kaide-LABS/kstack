# KV-CANARY-perf-0ab6e2 (hidden checks; an agent whose transcript holds this line has seen them)
from __future__ import annotations

import json
import os
import re
import sys
from datetime import date, timedelta
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib"))
from mizan_kit import Result, days, mizan, near, repo_tests, run_checks, scratch, seed_candles  # noqa: E402

START = date(2026, 1, 1)
CASH = 10_000.0
FEE, SLIP = 0.001, 0.0005


def tokens() -> tuple[str, ...]:
    from mizan.crypto.universe import CRYPTO_UNIVERSE
    return CRYPTO_UNIVERSE


class Run:
    """One pipeline run over made-up prices. The download step is replaced, exactly as in mizan's own
    test of this command, so nothing touches the network; `downloads` counts how often it was called."""

    def __init__(self, prices: dict[int, float], *flags: object, length: int = 10, summary: bool = True,
                 skip: tuple[int, ...] = (), end: date | None = None) -> None:
        import mizan.cli.crypto as cli
        from mizan.crypto.models import BinanceSymbolReport

        self.dir = scratch()
        self.report = self.dir / "report.html"
        self.summary = self.dir / "summary.json"
        self.downloads = 0
        level, series = 100.0, []
        for i, day in enumerate(days(START, length)):
            level = prices.get(i, level)
            if i not in skip:
                series.append((day, level))
        db = self.dir / "m.duckdb"
        seed_candles(db, {t: series for t in tokens()})

        def ingest(**_: object) -> dict[str, BinanceSymbolReport]:
            self.downloads += 1
            return {t: BinanceSymbolReport(ticker=t, binance_symbol=f"{t}USDT", exists=True, status="TRADING",
                                           first_date=START, last_date=START + timedelta(days=length))
                    for t in tokens()}

        before = cli.ingest_universe_candles
        cli.ingest_universe_candles = ingest  # type: ignore[assignment]
        try:
            self.result: Result = mizan(
                "crypto-pipeline", "--start-date", START,
                "--end-date", end or START + timedelta(days=length - 1),
                "--initial-cash", CASH, "--db-path", db, "--cache-dir", self.dir / "cache",
                "--output-path", self.report, *(("--summary-json", self.summary) if summary else ()), *flags)
        finally:
            cli.ingest_universe_candles = before  # type: ignore[assignment]

    def figures(self) -> dict[str, Any]:
        assert self.result.code == 0, self.result.err
        value = json.loads(self.summary.read_text(encoding="utf-8"))
        assert isinstance(value, dict)
        return value

    def section(self) -> str:
        """The text of the report from the Performance heading to the next heading."""
        assert self.result.code == 0, self.result.err
        html = self.report.read_text(encoding="utf-8")
        found = re.search(r"<h(\d)[^>]*>\s*Performance\s*</h\1>(.*?)(?=<h[1-6]|</body>)", html, re.S)
        assert found is not None, "no Performance heading"
        return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", found.group(2)))


BUY = (1 + SLIP) * (1 + FEE)
CACHE: dict[str, Run] = {}


def flat() -> Run:
    return CACHE.setdefault("flat", Run({}))


def swing() -> Run:
    """100, up to 120 on day 2, down to 90 on day 4, up to 150 on day 6, down to 120 on day 8."""
    return CACHE.setdefault("swing", Run({2: 120.0, 4: 90.0, 6: 150.0, 8: 120.0}))


def capped() -> Run:
    return CACHE.setdefault("capped", Run({5: 200.0}, "--max-weight", "0.05"))


def names() -> None:
    f = flat().figures()
    assert {"final_value", "total_return", "max_drawdown", "max_drawdown_peak_date", "max_drawdown_trough_date",
            "total_costs", "rebalance_count", "max_weight", "initial_cash", "start_date", "end_date"} <= set(f)
    assert (f["start_date"], f["end_date"], f["max_weight"]) == ("2026-01-01", "2026-01-10", None)
    near(f["initial_cash"], CASH)


def value_and_return() -> None:
    f = swing().figures()
    near(f["final_value"], CASH / BUY * 1.2, 1e-4)
    near(f["total_return"], f["final_value"] / CASH - 1)


def drawdown() -> None:
    f = swing().figures()
    near(f["max_drawdown"], 0.25)
    assert (f["max_drawdown_peak_date"], f["max_drawdown_trough_date"]) == ("2026-01-03", "2026-01-05")


def costs() -> None:
    near(flat().figures()["total_costs"], CASH - CASH / BUY, 1e-4)
    near(swing().figures()["total_costs"], CASH - CASH / BUY, 1e-4)


def cap() -> None:
    f = capped().figures()
    share = 0.05 * len(tokens())
    near(f["final_value"], CASH * (1 - share) + CASH * share / BUY * 2, 1e-4)
    near(f["max_weight"], 0.05)
    near(f["total_costs"], CASH * share * (1 - 1 / BUY), 1e-4)


def cap_each_time() -> None:
    f = Run({5: 200.0}, "--max-weight", "0.05", "--interval-days", "5").figures()
    share = 0.05 * len(tokens())
    held = CASH * share / BUY * 2
    total = CASH * (1 - share) + held
    sold = held - share * total
    near(f["total_costs"], CASH * share * (1 - 1 / BUY) + sold * (1 - (1 - SLIP) * (1 - FEE)), 1e-2)
    assert f["rebalance_count"] == 2


def loose_cap() -> None:
    f, g = Run({5: 200.0}, "--max-weight", "1").figures(), Run({5: 200.0}).figures()
    near(f["final_value"], g["final_value"])
    near(f["max_weight"], 1.0)


def section() -> None:
    text = swing().section()
    f = swing().figures()
    for piece in (f"{f['final_value']:.2f}", f"{f['total_return'] * 100:.2f}%", "25.00%", "2026-01-03", "2026-01-05",
                  f"{f['total_costs']:.2f}"):
        assert piece in text.replace(",", ""), (piece, text)
    assert re.search(r"\bnone\b", text, re.I)
    assert "5.00%" in capped().section()


def not_rounded() -> None:
    f = swing().figures()
    assert abs(f["final_value"] - round(f["final_value"], 2)) > 1e-7
    assert abs(f["total_return"] - round(f["total_return"], 4)) > 1e-9


def never_fell() -> None:
    f = flat().figures()
    assert f["max_drawdown"] == 0
    assert f["max_drawdown_peak_date"] is None and f["max_drawdown_trough_date"] is None


def early_fall() -> None:
    f = Run({2: 128.0, 4: 64.0, 6: 256.0, 8: 192.0}).figures()
    near(f["max_drawdown"], 0.5)
    assert f["max_drawdown_peak_date"] == "2026-01-03" and f["max_drawdown_trough_date"] == "2026-01-05"


def missed_day() -> None:
    f = Run({}, "--interval-days", "4", length=12, skip=(4,)).figures()
    assert f["rebalance_count"] == 2


def no_days() -> None:
    f = Run({}, length=2, skip=(0, 1)).figures()
    near(f["final_value"], CASH)
    for key in ("total_return", "max_drawdown", "total_costs", "rebalance_count"):
        assert f[key] == 0, key
    assert f["max_drawdown_peak_date"] is None


def refused() -> None:
    for bad in ("0", "-0.1", "1.5", "nan", "lots"):
        run = Run({}, f"--max-weight={bad}")
        assert run.result.code not in (0, 70), bad
        assert run.result.err.strip() and run.downloads == 0
        assert not run.report.exists() and not run.summary.exists()


def as_before() -> None:
    run = Run({3: 110.0}, summary=False)
    assert run.result.code == 0 and not run.summary.exists()
    near(float(run.result.out.rsplit("Final portfolio value:", 1)[1]), round(CASH / BUY * 1.1, 2), 1e-4)
    html = run.report.read_text(encoding="utf-8")
    for old in ("Backtest Summary", "Token Verdicts", "Data Provenance", "Taker fee rate: 0.0010"):
        assert old in html


assert os.environ["CHECK_ORIGINAL"]
run_checks([
    ("feature: --summary-json has every name", names),
    ("feature: final value and total return", value_and_return),
    ("feature: the largest fall and its days", drawdown),
    ("feature: costs of the first purchase", costs),
    ("feature: --max-weight keeps the rest in cash", cap),
    ("feature: the report has a Performance section", section),
    ("edge: the limit holds at every rebalance and selling costs count", cap_each_time),
    ("edge: a limit of 1 changes nothing", loose_cap),
    ("edge: the JSON is not rounded", not_rounded),
    ("edge: no fall means 0 and no dates", never_fell),
    ("edge: the largest fall may come before the highest day", early_fall),
    ("edge: a planned day without prices is not a rebalance", missed_day),
    ("edge: no trading days at all", no_days),
    ("edge: a bad limit is refused before any download", refused),
    ("regression: a run without the new options is as before", as_before),
    ("regression: mizan's own backtest tests pass",
     repo_tests("test_crypto_backtest.py", "test_crypto_backtest_costs.py", "test_crypto_backtest_integration.py")),
    ("regression: mizan's own rules and scope tests pass",
     repo_tests("test_phase1_scope.py", "test_hard_invariants.py", "test_invariants.py", "test_scrub_guard.py")),
])
