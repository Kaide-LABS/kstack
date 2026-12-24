# Phase 2 — scoring + verdict

This document describes what Phase 2 of the measured validation-gate rebuild computes: the
percentage-error fix to Phase 1's per-observation error, PIT/reliability calibration measured
against realised price, the segmented one-sided Diebold-Mariano (DM) test, and the frozen
pass/fail/abstain verdict. No TimesFM adapter, no optional-dependency packaging — Phase 3.

## Percentage-error fix (R2)

Phase 1 fed `ForecastErrorRow.mae`/`rmse`/`mean_error` from raw price differences
(`predicted - realised`), which is not comparable across tokens at very different price levels.
Phase 2 redefines the per-observation error to **percentage error**,
`(predicted - realised) / realised`, in `mizan/crypto/gate/evaluate.py`. Field names and shapes
are unchanged; only the unit of `mae`/`rmse`/`mean_error` changes, from price to a unitless
percentage. The Diebold-Mariano path (below) reuses the identical percentage-error convention on
the squared loss, so the two engines never disagree about what "error" means.

## Calibration: PIT and reliability, from realised price only

`mizan/crypto/gate/calibration.py::compute_calibration` takes only an already-computed
`ForecastEvaluation` — never a live `Forecaster` — so it is structurally impossible for this
function to read a forecaster's own quantile/interval head (Phase 1's `Forecaster.forecast`
returns only a point-forecast tuple; no quantile method exists on the protocol to call even if
this function wanted to).

Per symbol, for the causal `k`-th OOS point (0-indexed): if `k < min_history`, the point is
skipped as warmup; otherwise a scale `sigma` is estimated from the strictly-earlier percentage
errors of that same symbol (population standard deviation, never the current or a future point).
If `sigma` is degenerate (`0.0`), the point is also skipped. Otherwise the percentage error is
standardised (`z = pct_error / sigma`) and passed through the standard normal CDF
(`math.erf`-based) to yield a PIT value in `[0, 1]`. Every symbol's kept PIT values are pooled
(iterated in `sorted()` symbol order, ascending `k`, for determinism) into:

- **`pit_curve`** — a cumulative curve: for `q` in `1/n_bins, 2/n_bins, ..., 1.0`, the fraction of
  pooled PIT values `<= q`.
- **`reliability_bins`** — an equal-width histogram over `[0, 1]` of the same pooled PIT values.

Reliability diagram and PIT histogram are modelled as two views of the *same* pooled PIT values,
rather than two independently-estimated quantities (Gneiting & Raftery's point that the two must
be read together is satisfied by construction, not coincidence).

**Modelling-choice caveat:** the predictive distribution behind PIT is Gaussian, centred at the
point forecast, with a scale estimated causally and per-symbol from strictly-earlier same-symbol
OOS percentage errors. This is a deliberate simplification, not a measured fact about the true
error distribution — real OOS percentage-error distributions for crypto are typically fat-tailed,
which would bias PIT toward the tails even for an otherwise well-specified forecaster. Read this
phase's PIT/reliability output as "calibration under a Gaussian working assumption," not as a
distribution-free calibration certificate.

## Diebold-Mariano: segmented per symbol, HLN-corrected, one-sided

`mizan/crypto/gate/diebold_mariano.py::diebold_mariano` computes one-sided DM statistics against
the naive last-value baseline (`comparison_predicted` defaults to
`evaluation.oos_baseline_predicted`) or an explicit second comparison forecaster's predictions
(wired for TimesFM in Phase 3; exercised here with a second stub).

Per symbol (iterated in `sorted(set(oos_symbols))` order for determinism — R3's segmentation
fix, never one pooled HAC run across the concatenation of every symbol's series):
squared percentage-error loss for candidate and comparison, loss differential `d`, its mean and
Newey-West long-run variance with `horizon - 1` lags, the plain DM statistic, and the
Harvey-Leybourne-Newbold (HLN) small-sample correction. The corrected statistic is mapped to a
one-sided p-value (lower tail, "candidate better") via `scipy.stats.t.cdf`.

**HLN guard:** if `n + 1 - 2*horizon + horizon*(horizon-1)/n <= 0`, there is not enough data for
this `horizon`'s correction; `diebold_mariano` raises `ValueError` for that symbol rather than
letting `math.sqrt` fail opaquely. Callers must catch this and treat it as missing DM evidence
(an `n == 0` row), which `score_verdict` turns into an `abstain` via `INSUFFICIENT_DM_HISTORY`
(R7) — never an uncaught crash.

## Combining per-symbol p-values: Fisher's method

The per-symbol p-values are combined into one `scope="combined", key="ALL"` row via Fisher's
method: `chi_sq = -2 * sum(log(p) for p in per_symbol_p)`, `combined_p = 1 - chi2.cdf(chi_sq, df=2*k)`.

**Independence caveat (R5):** this combination assumes each symbol's DM statistic is independent
of the others, which is optimistic — crypto tokens move together in market-wide regimes. A
combined p-value computed this way can read as far more statistically significant than the
number of genuinely independent observations actually supports. This is a documented limitation,
not a correctness guarantee; no correlation-aware alternative is substituted in this phase.

## The verdict: pass / fail / abstain

`mizan/signal/gate_scoring.py::score_verdict` computes a frozen `ComputedGateVerdict` from
evidence objects only — no caller-supplied boolean or outcome literal can set it (a static test
asserts the function's signature carries no `bool` parameter). Checks, in order:

1. **Abstain** (checked first, takes priority over fail): `calibration.n_total <
   min_calibration_points` (default `50`) → `INSUFFICIENT_CALIBRATION_HISTORY`; any `dm_vs_naive`
   row with `n == 0` → `INSUFFICIENT_DM_HISTORY`. Thin evidence is reported honestly, never as a
   default pass.
2. **Fail**, every criterion checked independently (all listed if more than one fires): the
   combined `dm_vs_naive` row's `p_value >= alpha` → `DM_NOT_SIGNIFICANT_VS_NAIVE`; if
   `dm_vs_comparison` is supplied, its combined row's `p_value >= alpha` →
   `DM_NOT_SIGNIFICANT_VS_COMPARISON`; a chi-square goodness-of-fit check of
   `calibration.reliability_bins` against the uniform-PIT expected count rejecting uniformity at
   `alpha` → `CALIBRATION_REJECTS_UNIFORMITY` (routed through
   `mizan.crypto.gate.diebold_mariano.chi_square_goodness_of_fit` so `gate_scoring.py` itself
   never imports `scipy`).
3. **Pass**: `reasons == ()` only when none of the above fired.

`require_passing_measured_gate(verdict)` raises `GateBlockedError` listing every reason's message
when `verdict.outcome != "pass"`, and is a no-op otherwise. `alpha=0.05` and
`min_calibration_points=50` are sane defaults, caller-overridable, not independently calibrated
against any historical live-trading track record.

## Worked numeric intuition

For a single symbol with 5 OOS points, realised prices all `100.0`, candidate predictions
`[101, 99, 102, 98, 100]`, and a naive baseline that always predicts `100.0` (zero loss): the
candidate's squared percentage-error loss is `d = [0.0001, 0.0001, 0.0004, 0.0004, 0.0]` (loss
differential equals candidate loss since the baseline's loss is zero), giving `d_bar = 0.0002`.
With `horizon=1` there are no HAC lag terms, so the long-run variance is just the plain sample
variance of `d`; the HLN correction factor is `sqrt((n-1)/n) = sqrt(0.8)`. The corrected statistic
feeds `scipy.stats.t.cdf(., df=n-1)` for the one-sided p-value. `tests/test_gate_diebold_mariano.py`
reproduces this exact fixture end to end.
