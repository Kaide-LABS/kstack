# Phase 1 — deterministic evaluation backbone

This document describes the offline, fully-deterministic scoring-machine backbone built in Phase
1 of the measured validation-gate rebuild. It covers only what Phase 1 ships: the walk-forward
splitter, the forecaster protocol/stub/baseline, the DuckDB candle reader and synthetic-candle
fixtures, causal regime labelling, and per-token/per-regime/aggregate out-of-sample (OOS) error
rows. No calibration, no Diebold-Mariano, no pass/fail/abstain verdict, and no TimesFM — those
are Phase 2 and Phase 3.

## What is computed

`evaluate_forecaster` (`mizan/crypto/gate/evaluate.py`) runs a `Forecaster` walk-forward against
each symbol's closing prices and emits a frozen `ForecastEvaluation`
(`mizan/signal/gate_models.py`):

- **`per_token_rows`** — one `ForecastErrorRow` per symbol (`scope="token"`).
- **`per_regime_rows`** — one `ForecastErrorRow` per distinct observed regime label
  (`scope="regime"`), as separate records, not folded into a single average.
- **`aggregate_row`** — one `ForecastErrorRow` keyed `"ALL"` (`scope="aggregate"`) across every
  symbol and fold.
- **`oos_symbols` / `oos_realised` / `oos_predicted` / `oos_baseline_predicted` / `oos_regime`** —
  position-aligned tuples of every individual OOS observation, carried forward for Phase 2's
  calibration and Diebold-Mariano computations.

Each `ForecastErrorRow` carries `n`, `mae`, `rmse`, and `mean_error` (signed bias), with every
numpy result converted to a builtin `float`/`int` before construction. As of Phase 2, the
per-observation error feeding these fields is **percentage error**, `(predicted - realised) /
realised` — a unitless, scale-invariant quantity, not the raw price difference Phase 1 originally
shipped (which was not comparable across tokens at very different price levels).

## Running an offline evaluation

Everything runs against an in-memory DuckDB connection populated with deterministic synthetic
candles — no network access, no real exchange data:

```python
from mizan.crypto.gate.candles import build_in_memory_candles
from mizan.crypto.gate.evaluate import evaluate_forecaster
from mizan.crypto.gate.forecaster import StubForecaster

con = build_in_memory_candles(["BTC-USD", "ETH-USD"], periods=120, seed=1)
evaluation = evaluate_forecaster(con=con, forecaster=StubForecaster(seed=1), symbols=["BTC-USD", "ETH-USD"])
```

`build_in_memory_candles` opens `duckdb.connect(":memory:")`, runs the existing (unmodified)
`mizan.data.db.ensure_schema`/`upsert_candles`, and writes deterministic geometric-random-walk
candles seeded per symbol (`seed + index`). The real candle reader, `read_closes`, works
identically against a populated on-disk `candles` table.

## Purge and embargo gap

`walk_forward_splits` (`mizan/crypto/gate/splits.py`) builds `n_folds` contiguous, ascending,
non-overlapping test blocks from an expanding training prefix. For each fold, `train_end =
test_start - (horizon + embargo)`: the **purge** (`horizon`) drops training rows whose label
window would otherwise overlap the test block, and the **embargo** widens that gap further to
remove residual serial-correlation leakage. `embargo` defaults to `horizon`; the training prefix
is always the unshuffled `range(0, train_end)` — this is walk-forward, never shuffled k-fold.

**Caveat on what the gap actually gates in Phase 1:** `evaluate_forecaster` builds each
forecaster's `context` directly as the causal prefix `closes[:t]`, and never consults a split's
`train_end`. For the stateless forecasters shipped in Phase 1 (`StubForecaster`,
`NaiveLastValueForecaster` — both pure functions of their input `context`, with no fitting step),
this means the *reported OOS error numbers are identical for `embargo=0` and a very large
embargo* — the gap only matters once a future, stateful/fitted forecaster's training routine
reads up to `train_end`. Read "leakage-safe walk-forward" in this phase as a property of the
splitter's boundary accounting, not as something that currently changes the stub/naive error
numbers.

## Regime vocabulary

`label_regime_at` (`mizan/crypto/gate/regimes.py`) labels index `i` using only `closes[: i + 1]`
(causal — appending future candles never changes a past label). The label is
`f"{trend}:{vol_bucket}"` from the fixed vocabulary:

- `trend` — `"up"` if `closes[i] >= closes[i - window]`, else `"down"`.
- `vol_bucket` — `"highvol"` if the trailing `window`-length log-return population stdev ending
  at `i` exceeds the causal median of that same statistic over origins `window..i`, else
  `"lowvol"` (degenerate/zero volatility also maps to `"lowvol"`).

The four possible labels are `up:highvol`, `up:lowvol`, `down:highvol`, `down:lowvol`.

## Not in this phase

Calibration, the Diebold-Mariano test, and the frozen pass/fail/abstain verdict now exist as of
Phase 2 — see `docs/crypto/gate/SCORING.md`.

- The TimesFM 2.5 zero-shot adapter, the `torch`/`timesfm` optional extra, and the pinned-model-id
  test — Phase 3.
- The README "what is not built" update — Phase 3.
- Recording the open/unverified items (gods-eye-view identity, islamqa references, Inkling 2
  calibration claims) — Phase 3.
- `min_regime_rows` (default `30`) is accepted by `evaluate_forecaster` and recorded here only as
  the Phase 2 reporting threshold; Phase 1 itself still emits every observed regime as a row
  regardless of how few observations it has.
