# Phase 2 — Scoring + verdict

Governing spec for this phase. Agents have no other context; implement exactly what is below.

## Goal
Turn Phase 1's frozen, offline `ForecastEvaluation` evidence into a computed, trustworthy
verdict: calibration measured against realised price (never a forecaster's own quantile head),
a one-sided Diebold-Mariano (DM) significance test against the naive last-value baseline,
segmented per token, and a frozen `pass`/`fail`/`abstain` `ComputedGateVerdict` with listed
reasons that no caller-supplied boolean can set. This phase also closes a gap left open by
Phase 1's own red-team findings: Phase 1's `per_token_rows`/`per_regime_rows`/`aggregate_row`
are currently computed on raw close-price differences, which is not scale-invariant across
tokens of very different price levels (R2) — Part A fixes this first, because calibration and DM
must be built on the corrected, scale-invariant error from the start rather than inheriting the
same flaw. No TimesFM, no optional-dependency packaging, no README update — those are Phase 3.

## Scope
- Modify `mizan/crypto/gate/evaluate.py` (Part A): redefine the per-observation error used to
  build every `ForecastErrorRow` from raw price difference to **percentage error**,
  `(predicted - realised) / realised`. This is a bugfix against Phase 1's own red-team finding
  R2, not scope creep: `ForecastErrorRow`'s field names/types are unchanged, only the computed
  semantics of `mae`/`rmse`/`mean_error` change (from price units to a unitless percentage). None
  of Phase 1's 14 existing tests assert a specific numeric scale, so all stay green unmodified.
- New modules `mizan/crypto/gate/calibration.py` (Part A) and `mizan/crypto/gate/diebold_mariano.py`
  (Part B) — numeric engine, `numpy` + stdlib only (no `scipy` in Part A; Part B promotes `scipy`
  for the DM path's t/chi-square distributions — see Spec assumptions).
- New module `mizan/signal/gate_scoring.py` (Part B) — pure-Pydantic/stdlib scorer:
  `score_verdict` + `require_passing_measured_gate`. **No** `numpy`/`scipy`/`timesfm`/`torch`
  import inside `mizan/signal/` (unchanged frozen guard).
- Extend `mizan/signal/gate_models.py` with new frozen types (Part A: `PITBin`,
  `ReliabilityBin`, `CalibrationEvidence`; Part B: `DieboldMarianoResult`, `GateReason`,
  `ComputedGateVerdict`). Still pure Pydantic, still no `numpy`.
- `pyproject.toml`: Part B adds `scipy` (exact pin, Python-3.11 compatible, verified on PyPI) to
  `[project].dependencies`.
- New tests `tests/test_gate_calibration.py`, `tests/test_gate_scoring.py`,
  `tests/test_gate_diebold_mariano.py`; extend `tests/test_gate_evaluate.py` (scale-invariance)
  and `tests/test_gate_scope.py` (new forbidden-import checks). New doc
  `docs/crypto/gate/SCORING.md`; correct `docs/crypto/gate/ENGINE.md`'s now-stale "not in this
  phase" bullets for calibration/DM/verdict.
- **Do not** modify any equity-era module, `mizan/data/db.py`, `mizan/crypto/models.py`,
  `mizan/signal/contract.py`, `mizan/crypto/gate/splits.py`, `mizan/crypto/gate/forecaster.py`,
  `mizan/crypto/gate/candles.py`, `mizan/crypto/gate/regimes.py`, or `tests/test_phase1_scope.py`.
  **Do not** touch the existing `mizan/signal/validation_gate.py` (`GateCriteria`/`gate_passed`/
  `require_passing_gate` stay exactly as they are — the measured path is new and additive). **Do
  not** write the literal token `SignalAdapter` anywhere under `mizan/`. **Do not** import
  `timesfm`/`torch` anywhere. **Do not** call `require_passing_measured_gate` (or the existing
  `require_passing_gate`) from any `mizan/crypto/*.py` or `mizan/backtest/*.py` file — allocation
  wiring stays out of scope.

## Part A (first agent)

### Files
- `mizan/crypto/gate/evaluate.py` — modify only the error computation (see below); no signature
  changes.
- `mizan/crypto/gate/calibration.py` — new.
- `mizan/signal/gate_models.py` — add `PITBin`, `ReliabilityBin`, `CalibrationEvidence`.
- Tests: extend `tests/test_gate_evaluate.py` with a scale-invariance test; new
  `tests/test_gate_calibration.py`, `tests/test_gate_models.py` additions for the three new
  frozen types.

### Interfaces and behaviour

**Error-metric fix in `evaluate.py`** (AC-R2): replace the current
`error = predicted - realised` with
```python
error = (predicted - realised) / realised
```
for every OOS observation, feeding `per_token_rows`, `per_regime_rows`, `aggregate_row`, and the
`oos_*` tuples' downstream consumers unchanged in shape. `realised` is always `> 0` (`CandleBar`'s
own `close: float = Field(gt=0.0)` validator, unchanged from Phase 1), so no zero-division guard
is needed. `oos_realised`/`oos_predicted`/`oos_baseline_predicted` themselves stay as raw prices
(Phase 1's contract) — only the *error* fed into `ForecastErrorRow` changes; Part B's DM path
recomputes percentage error from these same raw tuples using the identical formula, so the two
engines never disagree on what "error" means.

`mizan/signal/gate_models.py` additions (frozen, pure Pydantic, tuples not lists):
```python
class PITBin(MizanBaseModel):
    nominal_cumulative: float = Field(ge=0.0, le=1.0)  # q in {0.1, 0.2, ..., 1.0}
    observed_cumulative: float = Field(ge=0.0, le=1.0)  # fraction of PIT values <= q
    n: int = Field(ge=0)

class ReliabilityBin(MizanBaseModel):
    bin_lower: float = Field(ge=0.0, le=1.0)
    bin_upper: float = Field(ge=0.0, le=1.0)
    count: int = Field(ge=0)   # PIT-histogram bin count (same bins as ReliabilityBin, paired per Gneiting & Raftery)

class CalibrationEvidence(MizanBaseModel):
    n_bins: int = Field(ge=2)
    min_history: int = Field(ge=1)
    n_total: int = Field(ge=0)           # OOS points with enough history to be scored
    n_skipped_warmup: int = Field(ge=0)  # OOS points dropped for lacking prior history
    pit_curve: tuple[PITBin, ...]        # length n_bins, nominal_cumulative ascending
    reliability_bins: tuple[ReliabilityBin, ...]  # length n_bins, bin_lower ascending
```
(Naming note: `ReliabilityBin` here IS the PIT histogram bin — see "Spec assumptions" for why
this phase treats the reliability diagram and the PIT histogram as two views of the same PIT
values rather than two independently-modelled quantities.)

`mizan/crypto/gate/calibration.py`:
```python
def compute_calibration(
    evaluation: ForecastEvaluation, *, min_history: int = 10, n_bins: int = 10,
) -> CalibrationEvidence: ...
```
Takes **only** the already-computed `ForecastEvaluation` — never a live `Forecaster` — so it is
structurally impossible for this function to read a forecaster's quantile/interval head (AC 3):
`Forecaster.forecast` (Phase 1) returns only a point-forecast tuple; no quantile method exists on
the protocol to call even if this function wanted to.

Algorithm, per symbol (partition `oos_symbols`/`oos_realised`/`oos_predicted` by symbol,
preserving each symbol's original relative order — contiguous and ascending-`t` by construction
of `evaluate_forecaster`, but partition defensively by value rather than assuming contiguity):
for the `k`-th OOS point of that symbol (`k` = 0-indexed position within the symbol's own
sub-sequence), using `pct_error = (predicted - realised) / realised`:
- If `k < min_history`: skip this point (counts toward `n_skipped_warmup`); there is not enough
  prior same-symbol history to estimate a predictive spread.
- Else: `sigma = population_stdev(pct_error for the symbol's points at index 0..k-1)` (causal:
  only strictly-earlier-in-the-symbol points, never point `k` itself or later). If `sigma == 0.0`
  (degenerate — e.g. a perfectly repeating forecaster), skip this point too (also counts toward
  `n_skipped_warmup`) rather than dividing by zero.
- Else: `z = pct_error / sigma`; `pit = 0.5 * (1.0 + math.erf(z / math.sqrt(2.0)))` (standard
  normal CDF, pure stdlib `math`, no `scipy` in this module); clamp `pit` to `[0.0, 1.0]` against
  floating-point overshoot before it is pooled.

Pool every symbol's kept `pit` values into one global multiset (order does not matter for
histogram/curve construction, but iterate symbols in `sorted()` order and points in ascending `k`
for determinism). Build:
- `pit_curve`: for `q` in `(1/n_bins, 2/n_bins, ..., 1.0)` (ascending, `n_bins` points),
  `PITBin(nominal_cumulative=q, observed_cumulative=(count of pooled pit <= q) / n_total,
  n=n_total)`. If `n_total == 0`, every `observed_cumulative` is `0.0`.
- `reliability_bins`: `n_bins` equal-width bins over `[0.0, 1.0]` (`[0, 1/n_bins)`,
  `[1/n_bins, 2/n_bins)`, ..., last bin closed on the right at `1.0`); `count` = number of pooled
  `pit` values landing in that bin.
- `n_total` = total pooled PIT count; `n_skipped_warmup` = total skipped across all symbols.

### Tests (Part A)
- `tests/test_gate_evaluate.py` (new test, AC-R2): build `build_in_memory_candles` for two
  symbols, run `evaluate_forecaster` once normally and once with one symbol's entire close series
  (and therefore that symbol's synthetic-candle OHLC) scaled by a constant factor (e.g. `100.0`,
  rebuilding candles with prices multiplied before `upsert_candles`, not by re-seeding); assert
  `aggregate_row.mae`, `aggregate_row.rmse`, and every `per_regime_rows` row are numerically
  unchanged (`pytest.approx`) between the two runs, proving the aggregate/regime error is scale
  invariant now that it is a percentage, not a raw price difference.
- `tests/test_gate_models.py` additions: `PITBin`/`ReliabilityBin`/`CalibrationEvidence` are
  frozen (mutation raises `ValidationError`); `CalibrationEvidence` rejects an extra key.
- `tests/test_gate_calibration.py`:
  - On a `ForecastEvaluation` built from `evaluate_forecaster` against synthetic candles and
    `StubForecaster`, `compute_calibration` returns `len(pit_curve) == len(reliability_bins) ==
    n_bins`, `sum(bin.count for bin in reliability_bins) == n_total`, and `pit_curve`'s
    `nominal_cumulative` values are strictly ascending ending at `1.0`.
  - Determinism: two calls on the same `ForecastEvaluation` return identical `CalibrationEvidence`
    (`model_dump_json()` byte-identical).
  - Causality: appending one additional later OOS point to a symbol's tail (by re-running
    `evaluate_forecaster` with one extra period of synthetic candles and taking the prefix
    evaluation's `pit_curve`/`reliability_bins` for only the shared earlier OOS points — asserted
    by re-deriving calibration from a manually truncated `ForecastEvaluation`, since
    `ForecastEvaluation` is frozen and constructible from its own `model_dump()`) does not change
    any earlier point's own `pit` value, i.e. a monkeypatched/instrumented variant of
    `compute_calibration` (or a white-box unit test directly against the internal per-symbol
    helper) proves point `k`'s `sigma`/`pit` never reads index `>= k`.
  - Warmup: a `ForecastEvaluation` with fewer than `min_history` OOS points for a symbol produces
    `n_total == 0` and `n_skipped_warmup == n` for that symbol's points, not a `ZeroDivisionError`.
  - No quantile/interval token: `tests/test_gate_scope.py` (see Part B) asserts
    `calibration.py`'s source never references a quantile/interval concept by name.

## Part B (second agent)

### Files
- `pyproject.toml` — add `scipy` (exact pin, Python-3.11 compatible, verified on PyPI) to
  `[project].dependencies`.
- `mizan/crypto/gate/diebold_mariano.py` — new.
- `mizan/signal/gate_models.py` — add `DieboldMarianoResult`, `GateReason`, `ComputedGateVerdict`.
- `mizan/signal/gate_scoring.py` — new.
- Tests: `tests/test_gate_diebold_mariano.py`, `tests/test_gate_scoring.py`; extend
  `tests/test_gate_scope.py`.
- Docs: new `docs/crypto/gate/SCORING.md`; edit `docs/crypto/gate/ENGINE.md`'s "Not in this
  phase" section to remove the now-shipped calibration/DM/verdict bullets and point at
  `SCORING.md`, and to note the error-metric unit change from Part A.

### Interfaces and behaviour

`mizan/signal/gate_models.py` additions (frozen, pure Pydantic):
```python
class DieboldMarianoResult(MizanBaseModel):
    scope: Literal["token", "combined"]
    key: str = Field(min_length=1)          # symbol, or "ALL" for the combined row
    n: int = Field(ge=0)
    statistic: float                        # HLN-corrected one-sided DM statistic
    p_value: float = Field(ge=0.0, le=1.0)  # one-sided: candidate strictly better than baseline
    comparison_name: str = Field(min_length=1)  # e.g. "naive_last_value"

class GateReason(MizanBaseModel):
    code: str = Field(min_length=1)   # UPPER_SNAKE_CASE, e.g. "DM_NOT_SIGNIFICANT"
    message: str = Field(min_length=1)

class ComputedGateVerdict(MizanBaseModel):
    outcome: Literal["pass", "fail", "abstain"]
    reasons: tuple[GateReason, ...]   # non-empty whenever outcome != "pass"
    evaluation: ForecastEvaluation
    calibration: CalibrationEvidence
    dm_vs_naive: tuple[DieboldMarianoResult, ...]       # per-token rows + one "combined" row
    dm_vs_comparison: tuple[DieboldMarianoResult, ...] | None  # None unless a second forecaster was supplied
```

`mizan/crypto/gate/diebold_mariano.py`:
```python
def diebold_mariano(
    evaluation: ForecastEvaluation, *, comparison_predicted: tuple[float, ...] | None = None,
    comparison_name: str = "naive_last_value", alpha: float = 0.05,
) -> tuple[DieboldMarianoResult, ...]: ...
```
`comparison_predicted` defaults to `evaluation.oos_baseline_predicted` (the naive baseline,
position-aligned with `oos_realised`/`oos_predicted`) when `None`; passing an explicit
position-aligned tuple is how a second comparison (AC 5's "against zero-shot TimesFM") is wired —
Phase 2 exercises this parameter with a second `StubForecaster` instance's predictions computed
over the same `ForecastEvaluation`'s contexts, since no TimesFM adapter exists yet (Phase 3 wires
the real one through the same parameter; nothing here is TimesFM-specific).

Algorithm, segmented by `evaluation.oos_symbols` (R3): for each distinct symbol (iterate
`sorted(set(oos_symbols))` for determinism), take that symbol's position-aligned slice of
`oos_realised`, `oos_predicted`, and `comparison_predicted`; compute per-point squared percentage
error for each of candidate and comparison (`((predicted - realised) / realised) ** 2` — same
percentage-error convention as Part A's fix, so DM and the error rows never disagree about
units), then the loss differential `d_k = loss_candidate_k - loss_comparison_k`. One-sided
Diebold-Mariano, alternative "candidate strictly better" (`mean(d) < 0`):
- `n = len(d)`; `d_bar = mean(d)`.
- Newey-West long-run variance with `horizon - 1` lags: `gamma_0 = population_variance(d)`;
  for `lag` in `1 .. horizon - 1`: `gamma_lag = (1/n) * sum((d[k]-d_bar)*(d[k-lag]-d_bar) for k in
  range(lag, n))`; `long_run_var = gamma_0 + 2 * sum(gamma_lag for lag in 1..horizon-1)`.
  (`horizon=1` → zero lag terms → `long_run_var == gamma_0`, the plain sample variance.)
- `dm_stat = d_bar / sqrt(long_run_var / n)`.
- Harvey-Leybourne-Newbold small-sample correction:
  `correction = sqrt((n + 1 - 2*horizon + horizon*(horizon-1)/n) / n)`; raise
  `ValueError` if the quantity inside the outer `sqrt` is `<= 0` (too few OOS points for this
  `horizon` — surface as an `abstain` reason in `gate_scoring.py`, not a crash) rather than
  letting `math.sqrt` raise `ValueError` opaquely.
  `corrected_stat = dm_stat * correction`.
- One-sided p-value (lower tail, "candidate better"): `p = scipy.stats.t.cdf(corrected_stat, df=n
  - 1)`.
- Emit one `DieboldMarianoResult(scope="token", key=symbol, n=n, statistic=corrected_stat,
  p_value=p, comparison_name=comparison_name)` per symbol.

Combine the per-symbol p-values into one `scope="combined", key="ALL"` row via Fisher's method
(explicit combination, not a pooled HAC re-run across the concatenation — satisfies R3's
either/or by choosing the explicit-combination branch): `chi_sq = -2 * sum(math.log(p) for p in
per_symbol_p_values)`; `combined_p = 1.0 - scipy.stats.chi2.cdf(chi_sq, df=2 * k)` where `k` is
the number of symbols combined; `n` on the combined row is the sum of per-symbol `n`.

`mizan/signal/gate_scoring.py` (pure stdlib + Pydantic; **no** `numpy`/`scipy` import):
```python
class GateBlockedError(ValueError): ...

def score_verdict(
    *, evaluation: ForecastEvaluation, calibration: CalibrationEvidence,
    dm_vs_naive: tuple[DieboldMarianoResult, ...],
    dm_vs_comparison: tuple[DieboldMarianoResult, ...] | None = None,
    alpha: float = 0.05, min_calibration_points: int = 50,
) -> ComputedGateVerdict: ...

def require_passing_measured_gate(verdict: ComputedGateVerdict) -> None:
    """Raise GateBlockedError listing every reason when verdict.outcome != "pass"."""
```
`score_verdict` reasons (every computed criterion must pass for `"pass"`; AC 1, AC 6):
1. **Abstain** (checked first, takes priority over fail) when `calibration.n_total <
   min_calibration_points` (`GateReason(code="INSUFFICIENT_CALIBRATION_HISTORY", ...)`) or when
   any `dm_vs_naive` row's `n` is `0` (`code="INSUFFICIENT_DM_HISTORY"`) — there is not enough
   evidence yet to compute a meaningful pass/fail, so the honest answer is "don't know," never a
   default pass.
2. **Fail** reasons, each independently checked and all listed if multiple fire (not just the
   first): the `scope="combined"` row of `dm_vs_naive` has `p_value >= alpha`
   (`code="DM_NOT_SIGNIFICANT_VS_NAIVE"` — candidate not shown better than the naive baseline);
   if `dm_vs_comparison is not None`, its combined row's `p_value >= alpha`
   (`code="DM_NOT_SIGNIFICANT_VS_COMPARISON"`); a chi-square goodness-of-fit check of
   `calibration.reliability_bins` against the uniform-PIT expected count
   (`expected = n_total / n_bins` per bin) failing to reject miscalibration at `alpha`
   (`code="CALIBRATION_REJECTS_UNIFORMITY"` — note: this one chi-square call is the only numeric
   computation in this otherwise numpy/scipy-free module; it must call
   `mizan.crypto.gate.diebold_mariano`'s re-exported `chi_square_goodness_of_fit` helper rather
   than importing `scipy` directly, so the "no `numpy`/`scipy`/`timesfm`/`torch` inside
   `mizan/signal/`" guard stays mechanically true).
3. **Pass**: `reasons == ()` only when none of the abstain/fail conditions above fired.
`require_passing_measured_gate` raises `GateBlockedError(", ".join(r.message for r in
verdict.reasons))` when `verdict.outcome != "pass"`; is a no-op otherwise.

### Tests (Part B)
- `tests/test_gate_diebold_mariano.py`:
  - Segmentation (R3): construct a `ForecastEvaluation` spanning 3 symbols; assert
    `diebold_mariano` returns one `scope="token"` row per distinct symbol plus exactly one
    `scope="combined"` row, and that each token row's `n` equals that symbol's own OOS count (not
    the pooled total) — proving segmentation, not one HAC run over the concatenation.
  - Scale invariance (R2, carried into DM): scaling one symbol's entire `oos_realised`/
    `oos_predicted`/`comparison_predicted` triple by a constant factor leaves that symbol's
    `statistic`/`p_value` unchanged (percentage-error squared loss is scale-invariant).
  - `horizon=1` reduces to the plain (non-HAC-lagged) one-sided DM statistic; a hand-computed
    small fixture (≤ 10 points, exact expected `d_bar`/variance/statistic worked out in the test)
    checks the formula end to end, not just shape.
  - The HLN-correction guard: a fixture with `n` too small relative to `horizon` raises
    `ValueError` rather than propagating a `math`/`numpy` domain error.
  - Determinism: two calls on identical inputs return identical results.
- `tests/test_gate_scoring.py` (AC 1, AC 6):
  - A `ForecastEvaluation`/calibration/DM combination engineered (via `StubForecaster` with a
    favourable drift and enough history) to pass every criterion yields `outcome="pass"` and
    `reasons == ()`.
  - Flipping exactly one criterion to fail (e.g. feeding a `dm_vs_naive` combined row with
    `p_value=0.9`) yields `outcome="fail"` with a `reasons` tuple containing the matching
    `GateReason.code` and no others changed — proving each criterion is checked independently.
  - Too little history (`calibration.n_total` below `min_calibration_points`) yields
    `outcome="abstain"`, even when the DM rows alone would otherwise "pass" — abstain takes
    priority over a thin-evidence pass.
  - `require_passing_measured_gate` raises `GateBlockedError` with every reason's `message`
    present in `str(exc)` for a fail/abstain verdict, and returns `None` for a pass verdict.
  - No code path accepts a caller-supplied `bool`/`outcome` argument into `score_verdict` or
    `ComputedGateVerdict.__init__` other than through the frozen model's own computed
    construction — a static test asserts `score_verdict`'s signature has no `bool` parameter and
    `ComputedGateVerdict` is never constructed with a literal `outcome=` keyword anywhere outside
    `gate_scoring.py` (grep-style, mirroring `test_gate_scope.py`'s existing pattern).
- `tests/test_gate_scope.py` additions: `mizan/signal/gate_scoring.py` contains no `numpy`/
  `scipy`/`timesfm`/`torch` import line; `mizan/crypto/gate/calibration.py` and
  `mizan/crypto/gate/diebold_mariano.py` contain no `httpx`/`requests`/`socket` import line;
  `mizan/crypto/gate/calibration.py`'s source contains none of the case-insensitive tokens
  `quantile`, `interval` (the structural proof for AC 3); no file outside `contract.py` contains
  the `SignalAdapter` token (existing check, still green).

### Doc (Part B)
`docs/crypto/gate/SCORING.md`: what Phase 2 computes (percentage-error fix, PIT/reliability
calibration from realised price only, segmented one-sided HAC-corrected Diebold-Mariano vs the
naive baseline and optionally a second comparison forecaster, the frozen pass/fail/abstain
verdict and its exact criteria/thresholds), worked numeric intuition for one fixture, and an
explicit note that the Fisher's-method combination across symbols assumes each symbol's DM
statistic is independent, which is optimistic for market-wide-correlated crypto moves (see
Red-team finding R5 below) — state this caveat plainly, do not silently assume independence is
safe. Update `docs/crypto/gate/ENGINE.md`: remove the "Calibration/DM/verdict — Phase 2" bullets
from "Not in this phase" (replace with a pointer to `SCORING.md`), and add one sentence noting
that `ForecastErrorRow.mae`/`rmse`/`mean_error` are percentage error as of this phase, not raw
price difference as Phase 1 originally shipped them.

## Acceptance-criteria mapping (Phase 2 portion)
- **AC 1** (verdict computed from data; no caller boolean sets it) → `ComputedGateVerdict` +
  `score_verdict` + `test_gate_scoring.py`'s signature/grep tests.
- **AC 3** (calibration from realised price; quantile head never used) → `calibration.py` taking
  only `ForecastEvaluation` as input (no live `Forecaster`/quantile method exists to call) +
  `test_gate_scope.py`'s token check + `test_gate_calibration.py`.
- **AC 5** (one-sided DM vs naive; second DM vs a supplied comparison forecaster) →
  `diebold_mariano.py`'s `comparison_predicted` parameter + `test_gate_diebold_mariano.py`
  (exercised here with a second stub; wired for TimesFM in Phase 3).
- **AC 6** (`require_passing_measured_gate` blocks unless every criterion passes, with reasons) →
  `gate_scoring.py` + `test_gate_scoring.py`.
- **AC 12** (565+ tests pass; mypy --strict / ruff / pytest clean; frozen Pydantic) → all new
  models subclass `MizanBaseModel`; existing Phase 1 tests (602) stay green unmodified except the
  one new scale-invariance addition to `test_gate_evaluate.py`.
- **R2** (Phase 1 red-team finding: scale-invariant cross-token error) → Part A's percentage-error
  fix + its scale-invariance test, and the identical convention reused by DM.
- **R3** (Phase 1 red-team finding: DM segmented by symbol, not pooled HAC) →
  `diebold_mariano.py`'s per-symbol loop + Fisher combination + its segmentation test.
- ACs 2, 4, 9, 10, 11-partial, 13 → already satisfied by Phase 1; unaffected by this phase.
- ACs 7, 8, 14, 15 → Phase 3.

## Documentation sources
- https://docs.scipy.org/doc/scipy/reference/stats.html
- https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.t.html
- https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.chi2.html
- https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.chisquare.html
- https://docs.python.org/3/library/math.html#math.erf
- https://pydantic.dev/docs/validation/latest/concepts/unions/
- https://mypy.readthedocs.io/en/stable/command_line.html
- https://docs.astral.sh/ruff/configuration/
- https://docs.pytest.org/en/stable/getting-started.html

## Out of scope for this phase
The TimesFM adapter, `torch`/`timesfm` optional extra, the pinned-model-id test, the reproducible
offline verdict *run* with TimesFM as the candidate, the README "what is not built" update, and
recording the open/unverified items (all Phase 3). Wiring `require_passing_measured_gate` (or the
pre-existing `require_passing_gate`) into `run_crypto_backtest` or any other crypto/backtest call
site. Any live-data run, exchange access, real orders, or `pandas` usage. Deleting or modifying
the existing caller-attested `GateCriteria`/`gate_passed`/`require_passing_gate` path.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- The percentage-error fix (R2) changes `ForecastErrorRow.mae`/`rmse`/`mean_error`'s *units*, not
  its *field names or shape* — a true in-place correction of an unmet Phase 1 acceptance
  criterion, not a new feature. It is deliberately done in Part A, before calibration/DM are
  built on top of it, so neither new engine inherits the price-level scale problem.
  `oos_realised`/`oos_predicted`/`oos_baseline_predicted` stay raw prices (unchanged contract);
  only the derived *error* changes.
- Reliability diagram and PIT histogram are modelled as two views of the *same* pooled PIT values
  (a cumulative curve and a binned histogram) rather than as two independently-estimated
  quantities, because PIT values are the one calibration-relevant statistic this phase can derive
  purely from realised price and a point forecast without inventing a second, parallel notion of
  "reliability" that risks disagreeing with the PIT histogram — Gneiting & Raftery's point that
  the two must be read together is satisfied by construction, not by coincidence.
- The predictive distribution behind PIT is Gaussian, centred at the point forecast, with a scale
  estimated causally and per-symbol from strictly-earlier same-symbol OOS percentage errors
  (expanding, leave-current-and-future-out). This is the simplest distributional assumption that
  (a) needs no `scipy`/fitting machinery in Part A, (b) is causal, and (c) never reads a
  forecaster's own quantile head. It is a modelling choice, not a measured fact about the true
  error distribution, and is recorded in `SCORING.md` as such.
- `scipy` is promoted to a pinned base dependency in Part B for the t/chi-square distribution CDFs
  the one-sided, HLN-corrected DM test needs; `statsmodels` is deliberately **not** added, even
  though `context.md`'s stack listing mentions it alongside `scipy` — stable `statsmodels`' own DM
  implementation is two-sided only, so using it would still require this same one-sided/HLN
  derivation on top, buying nothing for the extra dependency weight. `pandas` stays the unused,
  forward-declared `data` extra, same as Phase 1.
- Fisher's method is the explicit per-symbol-p-value combination rule for the `scope="combined"`
  DM row (R3's "combined explicitly" branch), chosen over a pooled single HAC run across the
  symbol concatenation specifically because the latter is the leakage/spurious-autocorrelation
  failure mode R3 was raised to avoid.
- Calibration's minimum-evidence gate (`min_calibration_points`, default `50`) and DM's
  per-symbol minimum (`n > 0`, surfaced via the HLN-correction `ValueError` guard) are the two
  structural reasons `score_verdict` can return `"abstain"`; abstain is checked before fail so
  thin evidence is reported honestly rather than defaulting to either a false pass or false fail.
- `alpha=0.05` is the default significance level for both the DM comparison(s) and the
  calibration goodness-of-fit check, matching the baby-PRD's `[risky]` assumption
  ("0.05 significance level unless configured otherwise"); both are caller-overridable keyword
  arguments, never hardcoded past the function boundary.
- `gate_scoring.py`'s one chi-square call is routed through a `diebold_mariano.py`-owned helper
  re-export rather than importing `scipy` directly from the seam module, so the frozen
  `mizan/signal/` purity guard (extended in this phase to also forbid `scipy`) stays mechanically
  checkable by a source-grep test exactly like the existing `numpy`/`timesfm`/`torch` check.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to
the spec; the locked PRD is unchanged.

### Additional acceptance criteria

I1. A test proves `score_verdict` is a pure function of its evidence arguments (same
`ForecastEvaluation`/`CalibrationEvidence`/DM-result inputs → byte-identical `ComputedGateVerdict`
across two calls, including `reasons` order), so the verdict's reproducibility claim extends past
Phase 1's evidence-reproducibility into the scoring layer itself. _(reproducibility: Phase 1 only
proved `ForecastEvaluation` was reproducible; nothing yet proves the Phase 2 scorer built on top
of it doesn't introduce its own nondeterminism, e.g. via an unordered `reasons` list built from
dict iteration.)_

### Explicitly out of scope

- `score_verdict`'s thresholds (`alpha`, `min_calibration_points`) are fixed, sane-default,
  caller-overridable numbers, not independently calibrated against any historical track record of
  what significance level actually predicts live out-of-sample profitability for this gate — that
  validation is a later, separate research effort and must not be read as implied by this phase.
  _(user-impact)_

## Red-team findings

Weaknesses found by an adversarial review of this spec before it is built. This section only adds
to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

R5. `docs/crypto/gate/SCORING.md` states plainly, and a code comment next to the Fisher's-method
combination states, that the combined DM p-value assumes each symbol's per-symbol DM statistic is
independent of the others; a test using two symbols built from the *same* underlying synthetic
price path (so their loss differentials are maximally correlated, not independent) demonstrates
that the combined p-value is anti-conservative relative to a single-symbol run repeated as if it
were two independent draws, by direction (combined p-value is markedly smaller than either single
symbol's own p-value) — proving the documented caveat is real, not theoretical. _(high,
signal-validation: crypto tokens move together in market-wide regimes; Fisher's method treats
every symbol's DM evidence as an independent vote, so a gate verdict can read as far more
statistically significant than the number of genuinely independent observations supports —
"good for the wrong reason," the same failure class as Phase 1's R2.)_

R6. A test proves `score_verdict` never reads `verdict.outcome`/any `bool` from a parameter of
its own call signature to decide the result — i.e. the only inputs to the pass/fail/abstain
decision are the evidence objects' own numeric fields (`p_value`, `n_total`, bin counts), checked
by asserting `inspect.signature(score_verdict)` has no parameter of type `bool` or `Literal["pass",
"fail", "abstain"]`. _(medium, integrity: AC 1's "no code path lets a caller-supplied boolean set
the verdict" is currently proven only by the absence of such a parameter in this spec's prose;
without a mechanical signature test, a future edit could add an innocuous-looking
`force_outcome: str | None = None` escape hatch and nothing in the test suite would catch it.)_

R7. The HLN small-sample correction's `ValueError` guard (triggered when `n + 1 - 2*horizon +
horizon*(horizon-1)/n <= 0`) is reachable with realistic Phase-1 defaults when a symbol has very
few OOS points and `horizon` is not `1`; a test exercises exactly this boundary (small `n_obs`,
`horizon=3`, `n_folds` kept at the Phase 1 default) and asserts `score_verdict` reports
`"abstain"` with a listed reason for that symbol rather than the whole evaluation crashing with an
uncaught exception propagated out of `diebold_mariano`. _(medium, robustness: Phase 1's own
`InsufficientCandleHistoryError` guard prevents *too few folds*, but says nothing about *too few
OOS points for a given horizon's HLN correction* once folds exist — a gap between the two
phases' error-handling boundaries that a caller could hit silently.)_

### Explicitly out of scope

- The chi-square goodness-of-fit calibration check treats the `n_bins` reliability-bin counts as
  if they were drawn from independent, identically-distributed uniform draws; it does not correct
  for the same cross-symbol correlation concern raised in R5 for the DM path. Correcting
  calibration's own effective-sample-size for cross-symbol correlation is deliberately deferred —
  record it as a known limitation in `SCORING.md`, do not attempt a fix in this phase.
  _(maintenance)_

### Noted, no action

- The Gaussian predictive-distribution assumption behind PIT (Spec assumptions, above) is a
  deliberate simplification; real OOS percentage-error distributions for crypto are typically
  fat-tailed, which would bias PIT toward the tails even for an otherwise well-specified
  forecaster. This phase's PIT/reliability output should be read as "calibration under a Gaussian
  working assumption," not as a distribution-free calibration certificate; no distribution-free
  alternative (e.g. empirical-CDF PIT) is substituted in this phase. _(medium, statistics)_
