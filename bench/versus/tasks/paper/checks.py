# KV-CANARY-paper-c4f27b (hidden checks; an agent whose transcript holds this line has seen them)
from __future__ import annotations

import json
import sys
from datetime import date
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib"))
from mizan_kit import Result, days, mizan, near, repo_tests, run_checks, scratch, seed_candles  # noqa: E402

FEE, SLIP = 0.001, 0.0005
BUY = (1 + SLIP) * (1 + FEE)
SELL = (1 - SLIP) * (1 - FEE)
JAN = days(date(2026, 1, 1), 31)
# BTC: 100, 101, 102 ... 130. ETH: 50 on every day but the 10th and after the 20th. DOGE (rejected by the
# screening): 1 on every day.
DB = scratch() / "prices.duckdb"
seed_candles(DB, {
    "BTC": [(d, 100.0 + i) for i, d in enumerate(JAN)],
    "ETH": [(d, 50.0) for d in JAN if d.day != 10 and d.day <= 20],
    "DOGE": [(d, 1.0) for d in JAN],
})


def on(day: int) -> str:
    return f"2026-01-{day:02d}"


class Book:
    def __init__(self, cash: float = 10_000, day: int = 1) -> None:
        self.path = scratch() / "my.book"
        self.ok("open", "--cash", cash, "--date", on(day))

    def run(self, action: str, *args: object, prices: bool | None = None) -> Result:
        with_prices = action in ("buy", "sell", "status", "report") if prices is None else prices
        return mizan("paper", action, "--book", self.path, *(("--db-path", DB) if with_prices else ()), *args)

    def ok(self, action: str, *args: object) -> str:
        r = self.run(action, *args)
        assert r.code == 0, r.err
        return r.out

    def refused(self, action: str, *args: object) -> str:
        before = self.path.read_bytes()
        r = self.run(action, *args)
        assert r.code not in (0, 70), (action, args, r)
        assert r.out == "" and r.err.strip(), (action, args, r)
        assert self.path.read_bytes() == before, "the book changed"
        return r.err

    def buy(self, day: int, token: str, spend: float) -> None:
        self.ok("buy", "--date", on(day), "--token", token, "--spend", spend)

    def sell(self, day: int, token: str, quantity: float | None = None) -> None:
        self.ok("sell", "--date", on(day), "--token", token, *(("--all",) if quantity is None else ("--quantity", quantity)))

    def status(self, *args: object) -> dict[str, Any]:
        value = json.loads(self.ok("status", "--json", *args))
        assert isinstance(value, dict)
        return value

    def history(self) -> list[dict[str, Any]]:
        value = json.loads(self.ok("history", "--json"))["entries"]
        assert isinstance(value, list)
        return value


def held(status: dict[str, Any], token: str) -> dict[str, Any]:
    return next(h for h in status["holdings"] if h["token"] == token)


def opening() -> None:
    s = Book(5000).status()
    assert s["date"] == on(1) and s["holdings"] == []
    for key, want in (("cash", 5000), ("total_value", 5000), ("paid_in", 5000), ("total_gain", 0), ("realised_gain", 0), ("unrealised_gain", 0)):
        near(s[key], want)


def buying() -> None:
    b = Book()
    b.buy(3, "BTC", 510)
    s = b.status()
    near(s["cash"], 9490)
    h = held(s, "BTC")
    near(h["quantity"], 510 / (102 * BUY))
    near(h["cost"], 510)
    near(h["price"], 102)
    near(h["value"], 510 / BUY)
    near(h["unrealised_gain"], 510 / BUY - 510)
    near(s["total_gain"], 510 / BUY - 510)
    assert s["date"] == h["price_date"] == on(3)


def selling() -> None:
    b = Book()
    b.buy(1, "BTC", 1000)
    q = 1000 / (100 * BUY)
    b.sell(11, "BTC", q / 4)
    s = b.status()
    got = q / 4 * 110 * SELL
    near(s["cash"], 9000 + got)
    near(s["realised_gain"], got - 250)
    near(held(s, "BTC")["cost"], 750)
    near(held(s, "BTC")["quantity"], q * 0.75)


def oldest_first() -> None:
    b = Book()
    b.buy(1, "BTC", 1000)
    b.buy(21, "BTC", 1200)
    q1, q2 = 1000 / (100 * BUY), 1200 / (120 * BUY)
    b.sell(31, "BTC", q1 + q2 / 2)
    s = b.status()
    near(s["realised_gain"], (q1 + q2 / 2) * 130 * SELL - 1600)
    near(held(s, "BTC")["cost"], 600)


def selling_all() -> None:
    b = Book()
    for day in (1, 2, 3):
        b.buy(day, "BTC", 333.33)
    b.sell(4, "BTC")
    s = b.status()
    assert s["holdings"] == []
    near(s["total_gain"], s["realised_gain"])
    near(s["unrealised_gain"], 0)
    b.refused("sell", "--date", on(5), "--token", "BTC", "--all")


def cash_moves() -> None:
    b = Book(100)
    b.ok("deposit", "--date", on(2), "--amount", 50)
    b.ok("withdraw", "--date", on(3), "--amount", 30.5)
    s = b.status()
    near(s["cash"], 119.5)
    near(s["paid_in"], 119.5)
    near(s["total_gain"], 0)


def history() -> None:
    b = Book()
    b.buy(1, "BTC", 1000)
    b.sell(11, "BTC")
    b.ok("withdraw", "--date", on(12), "--amount", 5)
    h = b.history()
    assert [(e["entry"], e["kind"], e["date"]) for e in h] == [(1, "open", on(1)), (2, "buy", on(1)), (3, "sell", on(11)), (4, "withdraw", on(12))]
    near(h[0]["cash_change"], 10_000)
    near(h[1]["cash_change"], -1000)
    near(h[1]["price"], 100)
    q = 1000 / (100 * BUY)
    near(h[2]["quantity"], q)
    near(h[2]["cash_change"], q * 110 * SELL)
    near(h[2]["realised_gain"], q * 110 * SELL - 1000)
    near(h[3]["cash_change"], -5)


def past_day() -> None:
    b = Book()
    b.buy(2, "BTC", 1010)
    b.buy(20, "ETH", 500)
    b.sell(25, "BTC")
    s = b.status("--date", on(12))
    assert s["date"] == on(12)
    assert [h["token"] for h in s["holdings"]] == ["BTC"]
    near(held(s, "BTC")["value"], 1010 / (101 * BUY) * 111)
    near(s["cash"], 8990)
    near(s["realised_gain"], 0)


def report() -> None:
    b = Book()
    b.buy(1, "BTC", 1000)
    path = b.path.parent / "report.html"
    b.ok("report", "--output-path", path)
    text = path.read_text(encoding="utf-8")
    assert "<html" in text.lower() and "BTC" in text and "9000.00" in text.replace(",", "")
    assert "http://" not in text and "https://" not in text


def readable() -> None:
    b = Book()
    b.buy(1, "BTC", 1000)
    assert "BTC" in b.ok("status") and "BTC" in b.ok("history")
    assert "9000" in b.ok("status").replace(",", "")


def older_price() -> None:
    b = Book()
    b.buy(9, "ETH", 500)
    h = held(b.status("--date", on(10)), "ETH")
    assert h["price_date"] == on(9)
    h = held(b.status("--date", "2026-03-01"), "ETH")
    assert h["price_date"] == on(20)


def order_of_holdings() -> None:
    b = Book()
    b.buy(1, "ETH", 100)
    b.buy(1, "BTC", 100)
    assert [h["token"] for h in b.status()["holdings"]] == ["BTC", "ETH"]


def no_price() -> None:
    b = Book()
    b.refused("buy", "--date", on(10), "--token", "ETH", "--spend", 10)
    b.buy(9, "ETH", 500)
    b.refused("sell", "--date", on(10), "--token", "ETH", "--all")


def screening() -> None:
    from mizan.crypto.screening import screen_token
    err = Book().refused("buy", "--date", on(2), "--token", "DOGE", "--spend", 10)
    reason = screen_token("DOGE").payload["reason"]
    assert isinstance(reason, dict) and str(reason["detail"])[:25] in err
    Book().refused("buy", "--date", on(2), "--token", "NOPE", "--spend", 10)


def limits() -> None:
    b = Book(100)
    b.refused("buy", "--date", on(2), "--token", "BTC", "--spend", 100.01)
    b.refused("withdraw", "--date", on(2), "--amount", 100.01)
    b.buy(2, "BTC", 100)
    near(b.status()["cash"], 0)
    b.refused("sell", "--date", on(2), "--token", "BTC", "--quantity", 100 / (101 * BUY) * 1.001)
    b.refused("sell", "--date", on(2), "--token", "ETH", "--quantity", 1)


def earlier_day() -> None:
    b = Book(day=5)
    b.refused("deposit", "--date", on(4), "--amount", 1)
    b.buy(8, "BTC", 100)
    b.refused("sell", "--date", on(7), "--token", "BTC", "--all")
    b.ok("deposit", "--date", on(8), "--amount", 1)
    b.refused("status", "--date", on(4))


def bad_amounts() -> None:
    b = Book()
    for bad in ("0", "-5", "nan", "inf", "lots"):
        b.refused("deposit", "--date", on(2), f"--amount={bad}")
        b.refused("buy", "--date", on(2), "--token", "BTC", f"--spend={bad}")
    b.refused("deposit", "--date", "2026-02-30", "--amount", 1)
    b.refused("sell", "--date", on(2), "--token", "BTC")


def voiding() -> None:
    b = Book()
    b.buy(1, "BTC", 1000)
    b.buy(2, "ETH", 500)
    b.ok("void", "--entry", 2)
    s = b.status()
    assert [h["token"] for h in s["holdings"]] == ["ETH"]
    near(s["cash"], 9500)
    b.ok("deposit", "--date", on(3), "--amount", 1)
    assert [e["entry"] for e in b.history()] == [1, 3, 4]


def void_last_number() -> None:
    b = Book()
    b.ok("deposit", "--date", on(2), "--amount", 1)
    b.ok("void", "--entry", 2)
    b.ok("deposit", "--date", on(2), "--amount", 2)
    assert [e["entry"] for e in b.history()] == [1, 3]


def void_refused() -> None:
    b = Book(100)
    b.ok("deposit", "--date", on(2), "--amount", 100)
    b.buy(3, "BTC", 150)
    b.sell(4, "BTC")
    b.refused("void", "--entry", 1)
    b.refused("void", "--entry", 2)
    b.refused("void", "--entry", 3)
    b.refused("void", "--entry", 9)
    b.ok("void", "--entry", 4)


def void_recounts() -> None:
    b = Book()
    b.buy(1, "BTC", 1000)
    b.buy(11, "BTC", 1100)
    q = 5.0
    b.sell(21, "BTC", q)
    b.ok("void", "--entry", 2)
    unit = 110 * BUY
    near(b.status()["realised_gain"], q * 120 * SELL - q * unit)


def existing_file() -> None:
    b = Book()
    b.refused("open", "--cash", 5, "--date", on(1))
    other = scratch() / "precious.txt"
    other.write_text("mine")
    r = mizan("paper", "open", "--book", other, "--cash", 5, "--date", on(1))
    assert r.code != 0 and other.read_text() == "mine"


def missing_things() -> None:
    nowhere = scratch() / "none"
    r = mizan("paper", "status", "--book", nowhere, "--db-path", DB)
    assert r.code not in (0, 70) and r.out == "" and r.err.strip() and not nowhere.exists()
    b = Book()
    r = mizan("paper", "buy", "--book", b.path, "--db-path", nowhere, "--date", on(2), "--token", "BTC", "--spend", 5)
    assert r.code not in (0, 70) and r.err.strip() and not nowhere.exists()


run_checks([
    ("feature: a new book", opening),
    ("feature: buying spends exactly the amount, costs included", buying),
    ("feature: selling a part", selling),
    ("feature: the units bought first are sold first", oldest_first),
    ("feature: selling everything", selling_all),
    ("feature: deposits and withdrawals are not gains", cash_moves),
    ("feature: history as JSON", history),
    ("feature: status on an earlier day", past_day),
    ("feature: void", voiding),
    ("feature: the HTML report", report),
    ("feature: text output names what is held", readable),
    ("edge: a missing price falls back to the day before", older_price),
    ("edge: holdings are in alphabetical order", order_of_holdings),
    ("edge: no price on the day means no trade", no_price),
    ("edge: the screening decides what can be bought, and the reason is given", screening),
    ("edge: no borrowing and no short sales", limits),
    ("edge: days do not go backwards", earlier_day),
    ("edge: bad amounts and days", bad_amounts),
    ("edge: a number is not used again after a void", void_last_number),
    ("edge: a void that makes later entries impossible is refused", void_refused),
    ("edge: a void changes the gains of later sales", void_recounts),
    ("edge: an existing file is never replaced", existing_file),
    ("edge: a missing book or database is an error and is not created", missing_things),
    ("regression: mizan's own rules and scope tests pass",
     repo_tests("test_phase1_scope.py", "test_hard_invariants.py", "test_invariants.py", "test_gate_scope.py")),
    ("regression: mizan's own trade, screening and command tests pass",
     repo_tests("test_execution_intent.py", "test_crypto_screening.py", "test_cli_screen.py", "test_crypto_backtest_costs.py")),
])
