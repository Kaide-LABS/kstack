# Phase 1 — Deterministic evaluation backbone

Governing spec for this phase. Agents have no other context; implement exactly what is below.

## Goal
Build the deterministic, fully-offline backbone of the measured validation gate: a leakage-safe
walk-forward purged/embargoed splitter, a `Forecaster` protocol with a deterministic seeded stub and a
naive last-value baseline, a DuckDB candle reader + synthetic-candle fixture generator, causal
market-regime labelling, and per-token / per-regime / aggregate out-of-sample forecast-error rows,
emitted as frozen-Pydantic evidence. No calibration, no Diebold-Mariano, no verdict, no torch — those
are Phases 2–3.

## Scope
- New subpackage `mizan/crypto/gate/` (engine; `numpy` + stdlib only).
- New module `mizan/signal/gate_models.py` (pure-Pydantic evidence/row types; NO `numpy`).
- `numpy` promoted to an explicit exact-pinned base dependency in `pyproject.toml`.
- New tests `tests/test_gate_*.py`; new doc `docs/crypto/gate/ENGINE.md`.
- **Do not** modify any equity-era module, `mizan/data/db.py`, `mizan/crypto/models.py`,
  `mizan/signal/contract.py`, or `tests/test_phase1_scope.py`. **Do not** write the literal token
  `SignalAdapter` anywhere under `mizan/`. **Do not** import `numpy`/`timesfm`/`torch` inside
  `mizan/signal/`. **Do not** call `require_passing_gate` from any `mizan/crypto/*.py` or
  `mizan/backtest/*.py` file.

## Part A (first agent)

### Files
- `pyproject.toml` — add `numpy` (exact `2.2.x`, Python-3.11 compatible, verified on PyPI) to
  `[project].dependencies`. Leave the existing `[[tool.mypy.overrides]] module = "numpy.*"` block as is.
- `mizan/signal/gate_models.py`
- `mizan/crypto/gate/__init__.py`
- `mizan/crypto/gate/splits.py`
- `mizan/crypto/gate/forecaster.py`
- `mizan/crypto/gate/candles.py`
- Tests: `tests/test_gate_models.py`, `tests/test_gate_splits.py`,
  `tests/test_gate_forecaster.py`, `tests/test_gate_candles.py`.

### Interfaces and behaviour
`mizan/signal/gate_models.py` (subclass `MizanBaseModel`; frozen, pure Pydantic, tuples not lists):
```python
class ForecastErrorRow(MizanBaseModel):
    scope: Literal["token", "regime", "aggregate"]
    key: str = Field(min_length=1)       # symbol | regime label | "ALL"
    n: int = Field(ge=0)
    mae: float = Field(ge=0.0)
    rmse: float = Field(ge=0.0)
    mean_error: float                    # signed bias (predicted - realised)

class ForecastEvaluation(MizanBaseModel):
    forecaster_name: str = Field(min_length=1)
    provenance: SignalProvenance         # from mizan.signal.contract
    horizon: int = Field(ge=1)
    embargo: int = Field(ge=0)
    n_folds: int = Field(ge=1)
    per_token_rows: tuple[ForecastErrorRow, ...]
    per_regime_rows: tuple[ForecastErrorRow, ...]
    aggregate_row: ForecastErrorRow
    # position-aligned OOS arrays for Phase 2 (calibration + DM):
    oos_symbols: tuple[str, ...]
    oos_realised: tuple[float, ...]
    oos_predicted: tuple[float, ...]
    oos_baseline_predicted: tuple[float, ...]   # naive last-value
    oos_regime: tuple[str, ...]
```
`mizan/crypto/gate/splits.py`:
```python
class WalkForwardSplit(MizanBaseModel):
    fold: int = Field(ge=0)
    train_end: int = Field(ge=1)   # training prefix is range(0, train_end)
    test_start: int = Field(ge=1)
    test_end: int = Field(ge=1)    # test block is range(test_start, test_end)

class InsufficientCandleHistoryError(ValueError): ...

def walk_forward_splits(
    *, n_obs: int, horizon: int = 1, embargo: int | None = None,
    n_folds: int = 5, min_train: int = 32,
) -> tuple[WalkForwardSplit, ...]:
    ...
```
Behaviour: `embargo` defaults to `horizon`. Validate `horizon>=1`, `embargo>=0`, `n_folds>=1`,
`min_train>=horizon+1`. The test region is `range(min_train + horizon + embargo, n_obs)`, partitioned
into `n_folds` contiguous, non-overlapping, ascending blocks. For each fold
`train_end = test_start - horizon - embargo` (so `range(0, train_end)` is the expanding, unshuffled
training prefix with a clean gap of `horizon + embargo` before the test block). Raise
`InsufficientCandleHistoryError` if `n_obs` is too small to form `n_folds` folds each with
`train_end >= min_train` and non-empty test blocks.

`mizan/crypto/gate/forecaster.py`:
```python
@runtime_checkable
class Forecaster(Protocol):
    @property
    def name(self) -> str: ...
    @property
    def provenance(self) -> SignalProvenance: ...
    def forecast(self, *, context: tuple[float, ...], horizon: int) -> tuple[float, ...]: ...

class StubForecaster:          # deterministic, seeded; name="stub"
    def __init__(self, *, seed: int = 0) -> None: ...   # drift = float(default_rng(seed).normal(0, 0.001))
class NaiveLastValueForecaster: # name="naive_last_value"; forecast returns (context[-1],) * horizon
```
`StubForecaster.forecast` returns `tuple(last * (1.0 + drift) ** h for h in range(1, horizon+1))`
where `last = context[-1]`; it is a closed-form pure function of `(seed, context, horizon)`. Both
forecasters raise `ValueError` on empty `context`. Each `provenance` has non-empty `source`,
`licence`, `data_provenance` (e.g. `source="mizan-internal"`, `licence="Apache-2.0"`,
`data_provenance="derived:candle-close"`). Use `numpy.random.default_rng(seed)` only; never global
`np.random`.

`mizan/crypto/gate/candles.py`:
```python
def read_closes(con, *, symbol: str, granularity: str = "1d"
    ) -> tuple[tuple[datetime, ...], tuple[float, ...]]  # ascending by ts
def synthetic_candles(*, symbol: str, exchange: str = "stub", granularity: str = "1d",
    periods: int, seed: int, start: datetime | None = None) -> tuple[CandleBar, ...]
def build_in_memory_candles(symbols: Sequence[str], *, periods: int, seed: int,
    granularity: str = "1d") -> duckdb.DuckDBPyConnection
```
`read_closes` issues a parameterized `SELECT ts, close FROM candles WHERE symbol=? AND granularity=?
ORDER BY ts`. `synthetic_candles` builds a positive geometric random walk with one seeded `default_rng`
(deterministic: same args → identical tuple) satisfying `CandleBar`'s `gt=0` fields. `build_in_memory_candles`
calls `duckdb.connect(":memory:")`, then the existing `mizan.data.db.ensure_schema` and `upsert_candles`
(unmodified). No `httpx`/`requests`/`socket` imports anywhere in the subpackage.

### Tests (Part A)
- `test_gate_models.py`: models are frozen (mutation raises `ValidationError`); `ForecastEvaluation`
  rejects construction with a missing `provenance` and rejects an extra key (AC 11).
- `test_gate_splits.py` (AC 2): for parametrized `(horizon, embargo, n_folds)`, every fold has
  `train_end <= test_start - horizon - embargo`; training index set equals `range(0, train_end)`
  (prefix, ascending → not shuffled); no index is in both the training prefix and
  `range(test_start - horizon - embargo, test_end)`; `test_start` strictly increases and test blocks
  don't overlap; `InsufficientCandleHistoryError` raised for too-small `n_obs`.
- `test_gate_forecaster.py` (AC 10, 11): two `StubForecaster(seed=7)` give identical output for the
  same `(context, horizon)`; a different seed differs; `NaiveLastValueForecaster` returns the last
  value repeated; `isinstance(StubForecaster(), Forecaster)` is true; both provenances have non-empty
  fields; empty context raises.
- `test_gate_candles.py` (AC 9, 10): `synthetic_candles` is deterministic and all OHLC `> 0`;
  `build_in_memory_candles` + `read_closes` round-trips ascending closes with no network/file access
  (`:memory:` only).

## Part B (second agent)

### Files
- `mizan/crypto/gate/regimes.py`
- `mizan/crypto/gate/evaluate.py`
- Tests: `tests/test_gate_regimes.py`, `tests/test_gate_evaluate.py`, `tests/test_gate_scope.py`.
- Doc: `docs/crypto/gate/ENGINE.md`.

### Interfaces and behaviour
`mizan/crypto/gate/regimes.py`:
```python
def label_regime_at(closes: tuple[float, ...], i: int, *, window: int = 14) -> str
```
Causal: uses only `closes[:i+1]`. `trend = "up" if closes[i] >= closes[i-window] else "down"`;
trailing vol = population stdev of the last `window` log returns ending at `i`; `vol_bucket =
"highvol"` if that vol exceeds the median of the trailing vols at origins `window..i` (all `<= i`),
else `"lowvol"` (guard zero/degenerate vol → `"lowvol"`). Returns `f"{trend}:{vol_bucket}"` from the
fixed vocabulary. Requires `i >= window`.

`mizan/crypto/gate/evaluate.py`:
```python
def evaluate_forecaster(
    *, con, forecaster: Forecaster, symbols: Sequence[str], granularity: str = "1d",
    horizon: int = 1, embargo: int | None = None, n_folds: int = 5,
    min_train: int = 32, regime_window: int = 14, min_regime_rows: int = 30,
) -> ForecastEvaluation
```
For each symbol: read closes; build splits; for each test index `t` in each fold, build causal
`context = closes[:t]`, predict `forecaster.forecast(context=context, horizon=horizon)[horizon-1]` vs
realised `closes[t + horizon - 1]` (skip if out of range); compute candidate error and the naive
last-value baseline prediction; attach `label_regime_at(closes, t, window=regime_window)`. Aggregate
into: one `per_token` row per symbol, one `per_regime` row per observed regime label (distinct
records), and one `aggregate` row keyed `"ALL"` — each with `n`, `mae`, `rmse`, `mean_error` (convert
every numpy result to builtin `float`/`int`). Populate the position-aligned `oos_*` tuples. Raise
`InsufficientCandleHistoryError` when a symbol is too short. `min_regime_rows` is recorded in
`ENGINE.md` as the Phase 2 reporting threshold; Phase 1 emits every observed regime as a row.

### Tests (Part B)
- `test_gate_regimes.py`: `label_regime_at(closes[: i+1] + future, i)` equals
  `label_regime_at(full_series, i)` — appending future candles never changes a past label (causality);
  determinism; labels are from the fixed vocabulary.
- `test_gate_evaluate.py` (AC 4, 9, 10): on `build_in_memory_candles([...], periods=..., seed=...)`,
  `evaluate_forecaster(con, StubForecaster(seed=1), symbols=[...])` returns `per_token_rows` (one per
  symbol) and `per_regime_rows` (multiple distinct records) and an `aggregate_row`, with consistent
  `n`; two runs give an identical `ForecastEvaluation`; the `oos_baseline_predicted` tuple is populated
  for Phase 2; `InsufficientCandleHistoryError` raised for too-short history; horizon `>1` path works;
  no network (`:memory:` only).
- `test_gate_scope.py` (additive; AC 9, 13): `mizan/signal/*.py` contain no `numpy`/`timesfm`/`torch`
  import line; `mizan/crypto/gate/*.py` contain no `httpx`/`requests`/`socket`; no file under
  `mizan/` outside `contract.py` contains the token `SignalAdapter`; no equity-era module is imported
  by the new subpackage.

### Doc (Part B)
`docs/crypto/gate/ENGINE.md`: what the Phase 1 scoring-machine backbone computes, how to run an
offline evaluation against in-memory synthetic candles, the purge/embargo gap definition, the regime
vocabulary, and an explicit note that calibration/DM/verdict (Phase 2), the TimesFM adapter and the
README "what is not built" update (Phase 3) are NOT in this phase. Do not edit the top-level `README.md`.

## Acceptance-criteria mapping (Phase 1 portion)
- **AC 2** (walk-forward purge+embargo, no overlap/adjacency, no shuffled k-fold) → `splits.py` +
  `test_gate_splits.py`.
- **AC 4** (per-token & per-regime rows as distinct records + aggregate) → `evaluate.py` +
  `test_gate_evaluate.py`.
- **AC 9** (all tests offline on DuckDB candles via stub, no network) → `build_in_memory_candles`
  (`:memory:`) used across Part A/B tests; `test_gate_scope.py` asserts no network imports.
- **AC 10** (stub deterministic, same seed/input) → `StubForecaster` + `test_gate_forecaster.py` /
  `test_gate_evaluate.py`.
- **AC 11** (output carries provenance/licence; construction rejected when missing — partial) →
  `SignalProvenance` required fields on `ForecastEvaluation` + forecaster `provenance`;
  `test_gate_models.py`.
- **AC 13** (no equity-era module modified) → scope of changed files; `test_gate_scope.py`.
- **AC 12** (565 tests pass; mypy --strict / ruff / pytest clean; frozen Pydantic) → all new models
  subclass `MizanBaseModel`; run `pytest`, `mypy --strict mizan`, `ruff check .` clean; existing
  `tests/test_phase1_scope.py` stays green unmodified.
- ACs 1, 3, 5, 6 → Phase 2. ACs 7, 8, 14, 15 → Phase 3.

## Documentation sources
- https://numpy.org/doc/stable/reference/random/generator.html
- https://numpy.org/install/
- https://duckdb.org/docs/2.0/clients/python/overview.html
- https://duckdb.org/docs/2.0/clients/python/dbapi.html
- https://duckdb.org/docs/2.0/sql/functions/timestamp
- https://duckdb.org/docs/2.0/clients/python/reference/
- https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.TimeSeriesSplit.html
- https://pydantic.dev/docs/validation/latest/concepts/models/
- https://pydantic.dev/docs/validation/latest/concepts/unions/
- https://mypy.readthedocs.io/en/stable/command_line.html
- https://docs.astral.sh/ruff/configuration/
- https://docs.pytest.org/en/stable/getting-started.html

## Out of scope for this phase
Calibration (PIT/reliability), the Diebold-Mariano test, and the pass/fail/abstain verdict
(Phase 2). The TimesFM adapter, `torch`/`timesfm` optional extra, model-id pin test, the reproducible
verdict run, the README "what is not built" update, and recording open/unverified items (Phase 3).
Wiring `require_passing_gate` into `run_crypto_backtest`. Any live-data run, exchange access, real
orders, or `pandas`/`scipy`/`statsmodels` usage.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- Placement decision: the heavy numeric measurement engine and the forecasters live in a new subpackage `mizan/crypto/gate/`; only pure-Pydantic seam types live in `mizan/signal/`. This deviates from the PRD's `[safe]` assumption that all gate/adapter code sits under `mizan/signal/`, because the existing frozen guard `tests/test_phase1_scope.py::test_signal_package_has_no_network_or_forecasting_implementation` forbids `numpy`/`timesfm` import lines inside `mizan/signal/`, and the locked constraint explicitly permits new crypto code under `mizan/crypto/`. The seam (`contract.py`, `require_passing_gate`, verdict types) stays in `mizan/signal/`.
- To keep the existing 565 tests green (AC 12), the current `GateCriteria`/`gate_passed`/`require_passing_gate` are left intact; the measured verdict is a NEW type computed from evidence (Phase 2), added alongside the old caller-attested types rather than deleting them.
- The literal token `SignalAdapter` is not written anywhere under `mizan/` except `contract.py` (keeps `test_no_concrete_signal_adapter_implementation_ships_under_mizan` green); forecasters conform structurally to a new `Forecaster` protocol, and `SignalAdapter` conformance is asserted only from `tests/`.
- Phase 1 uses `numpy` + stdlib only; `pandas` stays the optional/unused `data` extra; `scipy`+`statsmodels` are introduced in Phase 2 (DM + calibration p-values).
- `numpy` is promoted to an explicit base dependency pinned to an exact `2.2.x` release (Python-3.11 compatible, agent-verified on PyPI, compatible with the existing `pandas==3.0.5` `numpy>=2.0.2` floor). It is already present transitively via `matplotlib`/`pyarrow`, so the base CI job is unaffected and torch stays out (AC 8).
- Walk-forward is expanding-window and never shuffled; the gap immediately before each test window equals `horizon` (purge) + `embargo`; `embargo` defaults to `horizon`; default `n_folds=5`; default `horizon=1` (1-step-ahead daily candles).
- The deterministic stub draws a single drift value from `numpy.random.default_rng(seed)` at construction; `forecast()` is a closed-form function of `(last_close, horizon, drift)`, so identical `(seed, input)` yields identical output (AC 10).
- Regime label = trend-sign × trailing-volatility bucket, computed causally from `closes[:i+1]`; the vol bucket threshold is a causal trailing-vol median; the label vocabulary is fixed (`up:highvol`, `up:lowvol`, `down:highvol`, `down:lowvol`).
- New phase specs live under `docs/crypto/gate/` so they do not overwrite the existing `docs/crypto/PHASE_1_SPEC.md … PHASE_6_SPEC.md`, which existing tests assert on.
- Offline tests use `duckdb.connect(":memory:")` + the existing (unmodified) `mizan.data.db.ensure_schema`/`upsert_candles`; synthetic candles are deterministic via a seeded `default_rng` and satisfy `CandleBar`'s positivity validators.
- `min_regime_rows` default is 30, carried as metadata; Phase 1 still emits every observed regime as a distinct row.
- The measured gate is NOT wired into `run_crypto_backtest` in this deliverable (keeps `test_require_passing_gate_is_not_yet_called_from_backtest_or_crypto_code` honest); live-allocation wiring is a later, out-of-scope phase.
- Validation bounds: `horizon>=1`, `embargo>=0`, `n_folds>=1`, `min_train>=horizon+1`; an `InsufficientCandleHistoryError` is raised when a symbol has too few candles to build the requested folds.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. A test proves read_closes never returns an interleaved series when the candles table holds the same symbol+granularity under more than one exchange: it either restricts to a single exchange (via an exchange argument/assert) or raises, so the returned (ts, close) tuples are strictly ascending with unique ts and originate from exactly one exchange. _(data: read_closes filters only on symbol+granularity, not exchange, while the candles PK includes exchange. If the real candles table ever holds the same normalized symbol+granularity under more than one exchange, the parameterized SELECT concatenates both series and ORDER BY ts produces duplicate/ambiguous timestamps and nondeterministic order — silently corrupting the OOS evaluation and breaking the determinism the gate claims.)_

### Explicitly out of scope

- evaluate_forecaster is all-or-nothing across symbols: a single symbol with insufficient history raises InsufficientCandleHistoryError and aborts the entire run. Partial evaluation that skips short symbols and reports the rest is deliberately not provided in Phase 1. _(user-impact)_
- In Phase 1 the purge+embargo gap is not enforced as a forecaster-input boundary: evaluate_forecaster passes the full causal prefix closes[:t], and leakage-safety holds only because the stub, naive, and pinned zero-shot TimesFM forecasters are stateless. Enforcing the train_end boundary for any future fitted/stateful forecaster is out of scope here and must not be assumed. _(maintenance)_

## Red-team findings

Weaknesses found by an adversarial review of this spec before it is built. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

R1. per_token_rows, per_regime_rows and the oos_* tuples are emitted in a deterministic order that does not depend on Python set/dict hash seeding; a test runs evaluate_forecaster under at least two different PYTHONHASHSEED values (or feeds regimes discovered in a shuffled order) and asserts byte-identical serialised ForecastEvaluation. _(high, backtest-honesty: per_regime_rows (and any oos_* built by iterating a discovered-regime set/dict) have no specified ordering. If the implementation collects distinct regime labels via a set or hash-keyed dict, tuple order becomes Python-hash-seed dependent, so the serialised ForecastEvaluation differs byte-for-byte across processes/machines. The spec's determinism test ("two runs give an identical ForecastEvaluation") runs inside one process with a fixed hash seed, so it passes while the real 'reproducible verdict' requirement silently fails on another machine.)_
R2. Cross-token error (aggregate_row, per_regime_rows) and the Diebold-Mariano loss differential are computed on a scale-invariant transform (log-return or percentage error), not raw price levels; a test proves that multiplying one symbol's close series by a constant factor (e.g. 100x) leaves aggregate_row.mae/rmse, the per-regime rows, and the DM statistic unchanged. _(high, signal-validation: ForecastErrorRow.mae/rmse are computed on raw close prices. aggregate_row and per_regime_rows pool tokens, and the Phase-2 Diebold-Mariano loss (fed by oos_realised/oos_predicted, which are prices) is squared-error on price levels. A single high-priced token (e.g. BTC ~$60k vs a $0.50 token) then dominates every cross-token number and the DM significance, so the verdict passes or fails for a scale artefact, not forecast skill — 'good for the wrong reason'.)_
R3. The Diebold-Mariano path does not treat an oos series spanning more than one symbol as a single HAC time series: DM is computed per token (using oos_symbols to segment) and combined explicitly, or a pooled-series DM carries a recorded caveat; a test asserts the DM computation segments by symbol rather than running one HAC estimate over the concatenation. _(medium, signal-validation: oos_symbols/oos_realised/oos_predicted/oos_baseline_predicted are defined as one flat concatenation across all symbols. A Phase-2 HAC-corrected Diebold-Mariano run over this pooled sequence treats multiple tokens' loss differentials as a single covariance-stationary series; the cross-symbol concatenation boundaries inject spurious (or destroy real) autocorrelation, corrupting the HAC variance and therefore the p-value that gates the verdict.)_
R4. docs/crypto/gate/ENGINE.md states plainly that in Phase 1 the reported OOS errors do not change with purge/embargo (because forecasters are stateless and receive closes[:t]), and a test demonstrates this by asserting evaluate_forecaster returns an identical ForecastEvaluation for embargo=0 versus a large embargo on the same stateless forecaster/candles. _(medium, report-clarity: evaluate_forecaster builds context = closes[:t] and never uses split.train_end, so the purge/embargo gap has zero effect on the reported OOS error numbers for the stateless stub/naive/zero-shot forecasters. The reported 'leakage-safe walk-forward' numbers are identical for embargo=0 and embargo=1000. The existing out-of-scope bullet notes statelessness but not this consequence, so a grant judge reads 'leakage-safe evaluation' as applying to the measured errors when it only applies to the ignored splitter boundary.)_

### Explicitly out of scope

- The gate's evaluation universe is whatever symbol list the caller passes; evaluate_forecaster applies NO 14-token crypto screen and a ForecastEvaluation/verdict does not certify that its symbols are screen-approved. Screen enforcement remains a separate allocation-time gate; a gate verdict must never be read as screen/halal approval of the tokens it was evaluated on. _(medium, token-screen)_

### Noted, no action

- AC 11 is satisfied by non-emptiness only; provenance claims are self-attested and unvalidated. For any non-stub adapter (TimesFM in Phase 3) the licence/source claims must be independently asserted (the AC 7 pin/reject-3.0 test) rather than trusted, and leaked-paid-data provenance cannot be detected by the gate. _(medium, data-provenance)_
