# Project context — Mizan crypto follow-up (TimesFM context fix, gate-run CLI, Binance month-end sourcing, housekeeping)

## What this is
Four small, well-scoped fixes to **Mizan**, an existing halal, spot-only crypto research-and-backtest sandbox (research only — it never places real trades). This is a follow-up build on a mature codebase, not a greenfield project. The work is deliberately narrow; see `PHASE_1_SPEC.md`.

## Stack and why
- **Python ≥3.11,<3.15** — the repo's existing floor (`pyproject.toml`).
- **argparse (stdlib)** for the CLI — every existing verb (`ingest`, `screen`, `backtest`, `report`, `crypto-pipeline`, …) self-registers via `add_subparser(subparsers)` + `parser.set_defaults(handler=run)` in `mizan/cli/`; `gate-run` matches that exactly. No Click/Typer is introduced.
- **DuckDB (`duckdb==1.5.5`)** for candle storage — candles live in one `candles` table read via `mizan/crypto/gate/candles.py::read_closes`.
- **Pydantic v2 (`2.13.5`)** for frozen evidence/record models (`MizanBaseModel`).
- **TimesFM 2.5** zero-shot forecaster (optional `timesfm` extra: `torch==2.15.0`, `timesfm[torch]==2.0.2`) pinned to the Apache-2.0 checkpoint `google/timesfm-2.5-200m-pytorch`. torch/timesfm are imported lazily so the base install and the whole non-timesfm test suite stay light.
- **httpx** for Binance public-data fetching (bulk Vision zips + market-data REST), already present.
- Tooling gate: **mypy --strict**, **ruff**, **pytest** — all must pass, all tests offline.

Versions above are the repo's current pins; they are not changed by this build. The research report's newer upstream versions (DuckDB 2.0, mypy 2.4, etc.) are informational only — do not upgrade pins.

## Repo layout (relevant parts)
- `mizan/crypto/gate/timesfm_forecaster.py` — TimesFM 2.5 adapter (fix #1 target).
- `mizan/crypto/gate/evaluate.py` — walk-forward engine (`evaluate_forecaster`; gains a `progress` hook).
- `mizan/crypto/gate/run_gate.py` — one-call gate composition → `ComputedGateVerdict`.
- `mizan/crypto/gate/candles.py` — `read_closes`, synthetic-candle fixtures (`build_in_memory_candles`).
- `mizan/signal/gate_models.py` — frozen Pydantic evidence types (`ComputedGateVerdict`, `ForecastEvaluation`, `ForecastErrorRow`, `CalibrationEvidence`, `DieboldMarianoResult`, `GateReason`).
- `mizan/crypto/ingest_binance.py` — Binance sourcing (fix #3 target: `fetch_binance_candles`).
- `mizan/crypto/universe.py` — locked 14-token `CRYPTO_UNIVERSE`.
- `mizan/cli/main.py`, `mizan/cli/crypto.py` — CLI entrypoint + the closest existing subcommand pattern.
- `mizan/data/db.py` — `connect`, `ensure_schema`, `upsert_candles`.
- `tests/` — mirrors modules; `tests/test_gate_timesfm.py`, `tests/test_crypto_ingest_binance.py`, `tests/test_gate_run_gate.py` already exist and are extended here.
- New in this build: `mizan/cli/gate.py`, `mizan/crypto/gate/gate_run.py` (record builder/summary), `tests/test_cli_gate.py`, `tests/test_gate_run_record.py`, `tests/test_housekeeping.py`.

## Conventions
- CLI subcommand = module in `mizan/cli/` exposing `add_subparser(subparsers: argparse._SubParsersAction[argparse.ArgumentParser]) -> None` and `run(args: argparse.Namespace) -> int`; 0 = clean run, 1 = any loud failure. Per-item failures print `HALT [item]: ExceptionType: message`; whole-run failures print `HALT: ExceptionType: message` to stderr.
- `from __future__ import annotations` at top of every module; `TYPE_CHECKING` guards for type-only imports (`duckdb`, `collections.abc`).
- torch/timesfm are NEVER imported at module scope — only lazily inside the forecaster's `forecast()`/`_load_model()`.
- Frozen evidence crosses the numeric→model boundary as builtin `float`/`int`/`str` (gate_models.py must never import numpy/torch/timesfm).
- Offline-only tests: use `httpx.MockTransport`, `duckdb.connect(":memory:")`, synthetic candles, and fake-model `sys.modules` injection; no network, no real model download.

## Constraints
- Research only: no live orders, no allocation wiring; the measured verdict is never overridden by a flag.
- `mypy --strict mizan/` (config already `strict=true`, `files=["mizan","tests"]`), `ruff`, full `pytest` all pass; every test offline.
- Forecaster construction imports neither torch nor timesfm.
- Keep the pinned Apache-2.0 checkpoint `google/timesfm-2.5-200m-pytorch`.
- Invent no result figures beyond the stated 2026-11-28 FAIL run.

## Glossary
- **Gate / run_gate** — the measured quality check: walk-forward evaluation → calibration → Diebold-Mariano vs the naive last-value baseline → pass/fail/abstain verdict.
- **Context** — the history array fed to the forecaster for one forecast step.
- **Ceiling** — the fixed compile-time `max_context` the model is compiled once against (16384 here).
- **Monthly/daily/REST layering** — Binance sourcing order: completed-month bulk zip → (daily) → market-data REST tail.
- **Verdict (ComputedGateVerdict)** — frozen outcome + reasons + evaluation + calibration + DM rows.

## Research digest (one paragraph)
TimesFM 2.5's native API compiles once via `model.compile(timesfm.ForecastConfig(max_context=…, max_horizon=…, …))`; `forecast()` keys its truncate-to-most-recent/zero-pad behaviour off `forecast_config.max_context` (set by the last `compile()`), not the current call's length — so the Mizan bug (compiling `max_context=max(len(context),1)` and recompiling only on horizon change) freezes the ceiling at the first call's length and silently shrinks every later context, making the forecast order-dependent. The fix the checkpoint is designed for is to compile once at a fixed ceiling and recompile only on horizon change; the checkpoint's documented supported maximum context is 16384 (a multiple of the patch size 32), and for a context at/under the ceiling a fixed-ceiling compile reproduces the exact-length result because padded positions are masked out of normalization. TimesFM never logs/raises on context overflow, so the explicit truncation surfacing must live in Mizan's wrapper. Mizan's CLI is stdlib argparse (one self-registering module per verb). Candles are a single DuckDB `candles` table read by `read_closes`; `run_gate(con, candidate=…, symbols=…, horizon=1)` returns a `ComputedGateVerdict` whose fields (outcome, `GateReason` code/message, per-token/per-regime `ForecastErrorRow`, `CalibrationEvidence`, `DieboldMarianoResult` rows) already match the record's required content — only an envelope (data window, symbols, horizon, provenance, code version) is new. Binance monthly archives for month M publish on the first Monday after M; a month is "completed for bulk sourcing" when its last calendar day is on/before the window end, which the current `next_month <= end_date` gate gets wrong at a month-end boundary.

## Phase plan
This is a **single-phase** build (narrow scope, four fixes). Phase 1 delivers all of it, split across two coding agents:
- **Part A (first agent):** the core of all three code fixes plus the CLI happy path — TimesFM fixed-ceiling compile + explicit truncation surfacing (with order-independence and compile-count fake-model tests), the Binance month-end boundary one-line fix (with its offline boundary test), and the `gate-run` command writing the JSON record + Markdown summary over synthetic candles (with the `evaluate_forecaster` progress hook and record/summary builders).
- **Part B (second agent):** everything that depends on Part A — `gate-run` loud-error paths (missing extra, missing candles, bad subset) and their tests, the context-overflow truncation test + TIMESFM doc note, the `.gitignore data/` entry, the docs corrections recording the 2026-11-28 FAIL run, confirmation that the existing checksum/layering tests still pass, end-to-end CLI test, README/usage docs, and the final mypy/ruff/pytest green.

## Planned architecture
Each fix is confined to the module that already owns the behaviour, so the blast radius stays minimal and reviewable. **Fix #1** stays entirely inside `TimesFM25Forecaster`: a module constant `_MAX_CONTEXT_CEILING = 16384` replaces the per-call `max_context=max(len(context),1)`; `compile()` is still guarded by `self._compiled_horizon` so it runs once per horizon and the ceiling never drifts with input length; a pre-check logs and truncates contexts above the ceiling so truncation is explicit and in Mizan's control (never TimesFM's silent path). This makes the forecast a function of `(context, horizon)` alone, independent of call order — the exact acceptance target — and is fully testable with a fake model because construction and the import remain lazy. **Fix #3** is a single predicate change in `fetch_binance_candles` plus a boundary test; it deliberately does not touch the checksum/fail-closed path or the layer set. **The `gate-run` command** is a thin argparse orchestrator (`mizan/cli/gate.py`) over the unchanged `run_gate`: it resolves/validates symbols, opens the DB read-only, runs the gate, and hands the resulting `ComputedGateVerdict` to a small pure module (`mizan/crypto/gate/gate_run.py`) that builds a Pydantic `GateRunRecord` envelope and renders the summary. Keeping record-building and summary-rendering out of the CLI module makes them unit-testable without argparse, and reusing `run_gate`/`read_closes`/`InsufficientCandleHistoryError` unchanged means the gate's scoring is untouched (a hard out-of-scope line) while the loud-error and reproducibility requirements are satisfied by the wrapper.

The main architectural judgement a reviewer will challenge is the **16384 ceiling**: an alternative is a smaller, runtime-motivated ceiling (e.g. 1024–4096) matching the daily-candle use case. We choose the documented supported maximum because the PRD names it the default, because for any context at/under the ceiling the masked forecast is numerically identical regardless of ceiling (so it cannot change correctness), and because the offline builder cannot gather the benchmark evidence the PRD requires before adopting a smaller ceiling "for runtime reasons." The runtime trade-off is documented in code/`TIMESFM.md`, leaving a smaller ceiling as a sanctioned future change. The second judgement is adding a `progress` callback to `evaluate_forecaster` rather than reimplementing evaluation in the CLI: it is the only way to surface genuine per-symbol progress during the ~44-minute run without duplicating or altering the gate engine, and it rides through `run_gate`'s existing `**evaluate_forecaster_kwargs`, so no gate-scoring code changes.
