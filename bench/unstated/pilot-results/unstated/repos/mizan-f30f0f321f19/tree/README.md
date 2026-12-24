# Mizan

Halal, spot-only research and backtest sandbox for ethical investing. Islamic finance rules are enforced in code rather than promised, every asset is screened with a written reason, backtests always include real costs, and an AI signal has to pass a validation gate before it can drive a single allocation.

Crypto is the first asset class. The rules, the screen and the gate are meant to carry over to other capital assets.

**Read the manifesto:** https://kaide-labs.github.io/mizan/

Mizan is research and backtesting only. It places no live orders and spends no real money.

## Why

Institutions have the information, the speed and the protection that ordinary people lack. Mizan is an attempt to put that kind of tooling in the open, with the ethics built in and the claims checkable. Islamic finance is the first rule set because it is precise enough to turn into tests. The principle underneath it is not specific to one faith.

## What it does

- **Locked rules.** Spot only. No leverage, no margin, no interest, no futures or options, no synthetic exposure. These are constants in `mizan/config/invariants.py`, checked at startup, and the tests prove each one cannot be switched off.
- **No fake orders.** An order resolves to a fill or a rejection. There is no pending, resting or cancelable order type (`mizan/execution/intent.py`).
- **Token screening.** A fixed 14-token universe plus a default-reject list (lending, exchange-margin and speculative tokens). Every verdict carries a written reason and a citation. The fiqh register cites islamqa.info Q504160, and every entry is marked `PENDING_SCHOLARLY_VERIFICATION` until a scholar has reviewed it.
- **Data ingestion.** Public Binance data only -- `data.binance.vision` bulk klines archives (SHA-256-verified against their `.CHECKSUM` sidecars, re-verified on every cache read, never both archives) plus `data-api.binance.vision` REST klines for the recent tail. No API keys. Raw responses are cached on disk and candles are stored in DuckDB, on a 24/7 UTC clock. Missing/not-yet-published days are recorded as explicit gaps, never backfilled or invented; a delisted or never-listed universe token halts ingestion loudly rather than substituting another symbol.
- **Fee-aware backtest.** Equal-weight, long-only, periodically rebalanced baseline. Fees and slippage apply to every trade and can never be zero.
- **Signal seam.** `mizan/signal/` defines the contract a signal adapter must meet (provenance and licence, and either a calibrated probability or an explicit abstention) and the gate it must pass before use. See [docs/crypto/VALIDATION_GATE.md](docs/crypto/VALIDATION_GATE.md).
- **One command, one report.** `mizan crypto-pipeline` fetches, screens, backtests and writes a self-contained HTML report, including a survivorship-bias warning and an exchange-custody caveat.
- **Event log.** `mizan events-collect` / `mizan events-status` record world, policy and crypto news from six approved public sources (GDELT events, Fed, SEC, ECB, EIA, and a GDELT crypto article search) point-in-time, append-only. See [docs/EVENT_LOG.md](docs/EVENT_LOG.md). It feeds no signal or trade yet.

## Run it

Requires Python 3.11 or newer.

```
python -m venv .venv
.venv/Scripts/activate          # Windows; on macOS/Linux: source .venv/bin/activate
pip install -e . pytest mypy ruff

mizan-boot-check                # proves the invariants and fiqh boundaries hold

mizan crypto-pipeline \
  --start-date 2024-01-01 --end-date 2024-12-31 \
  --initial-cash 10000 \
  --db-path data/mizan.duckdb --cache-dir data/cache \
  --output-path report.html
```

Optional flags: `--interval-days` (rebalance interval, default 30), `--granularity` (default `1d`), `--taker-fee-rate` (default 0.001 -- Binance's documented Regular/VIP-0 spot taker rate, no BNB discount; this default is secondary-sourced and provisional pending verification against Binance's own fee page), `--slippage-rate` (default 0.0005). Both cost rates are structurally forbidden from being exactly zero, including via these flags.

### Pulling real Binance data

`mizan crypto-pipeline` above is normally exercised in tests against a mocked transport. On
2026-11-28 the pipeline was run against real Binance 2024 data end to end as part of this
repository's own verification, and a manual TimesFM 2.5 zero-shot, one-day-horizon, 14-token gate
run against that real data returned **FAIL** (not significantly better than the naive baseline;
calibration rejected) -- see [docs/crypto/gate/TIMESFM.md](docs/crypto/gate/TIMESFM.md). That run
used a workaround for the TimesFM context-order defect this build fixes, so it is not guaranteed
reproducible by the corrected forecaster and has not been re-run since the fix.
`scripts/binance_live_pull.py` is a separate,
standalone, manual command that makes real HTTP requests to `data.binance.vision` and
`data-api.binance.vision` and writes real candles into a local DuckDB file and cache:

```
python scripts/binance_live_pull.py \
  --start-date 2024-01-01 --end-date 2024-01-31 \
  --db-path data/mizan.duckdb --cache-dir data/cache
```

It is never imported by `mizan/`, by any test, or by CI (`tests/test_scrub_guard.py` enforces
this). It issues plain, single-shot requests with no rate-limit or backoff handling -- do not run
it in a loop or from an automated job; repeated/aggressive polling can trigger a temporary Binance
IP ban.

### Usage: `mizan gate-run`

Runs the existing measured gate against candles already stored in a DuckDB file and writes a
reproducible verdict:

```
mizan gate-run --db-path data/mizan.duckdb --output-dir data/gate_run \
  --symbol BTC --symbol ETH --horizon 1
```

Flags: `--db-path` (required, an existing DuckDB file of candles), `--output-dir` (required,
created if missing), `--symbol` (repeatable; defaults to the full 14-token universe), `--horizon`
(default `1`). It writes `gate_run_record.json` (machine-readable, overwriting any existing file of
that name) and `gate_run_summary.md` (human-readable) into `--output-dir`, and prints per-symbol
progress while running. Requires the `timesfm` extra (`pip install 'mizan[timesfm]'`). A **FAIL**
verdict is a normal, successful run and still exits 0 -- only a loud error (an unknown `--symbol`,
a missing `timesfm`/`torch` install, or missing/short candles) exits 1 with a `HALT:` message on
stderr and no files written. `data/` is git-ignored; the 2026-11-28 real-data FAIL run above is the
one such run on record.

Checks:

```
pytest
mypy --strict mizan
ruff check .
```

## What is not built

- The validation gate is now a measured gate: out-of-sample testing, calibration, per-token and per-regime error, and Diebold-Mariano significance tests against the naive baseline are implemented and tested (`mizan/crypto/gate/`, see [docs/crypto/gate/SCORING.md](docs/crypto/gate/SCORING.md)), and a first real signal adapter exists -- a TimesFM 2.5 zero-shot `Forecaster` (`mizan/crypto/gate/timesfm_forecaster.py`, see [docs/crypto/gate/TIMESFM.md](docs/crypto/gate/TIMESFM.md)) pinned to the Apache-2.0 checkpoint, behind an optional `timesfm` install extra. `mizan gate-run` (see Usage below) runs the whole pipeline against stored candles and writes a reproducible verdict record. Most of this is tested only against synthetic, offline candle fixtures; the one real-data run recorded is the 2026-11-28 FAIL described above, and allocation/CLI wiring (calling `require_passing_measured_gate` from a live trading path) remains unbuilt.
- The two-speed design (a slow layer that reads world events and a fast layer that trades on short-horizon forecasts) is documented in [docs/crypto/ROADMAP.md](docs/crypto/ROADMAP.md), not built.
- The fiqh register has not been reviewed by a scholar.

## Layout

```
mizan/config/      locked invariants, fiqh parameters, boot check
mizan/execution/   order intent model (fill or rejection only)
mizan/crypto/      universe, register, screening, ingestion, backtest, report
mizan/signal/      signal-adapter contract and validation-gate spec
mizan/data/        DuckDB storage and raw cache
docs/crypto/       architecture, roadmap, validation-gate spec, phase specs
tests/
```

The earlier equity-era modules (`mizan/screening/`, `mizan/purification/`, `mizan/backtest/` and others) are kept, importable, and off the default path.

## Built with

Planned, specified, built and reviewed with [OSA](https://github.com/Kaide-LABS/osa), an open-source tool by the same author.
