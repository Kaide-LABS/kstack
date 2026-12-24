# Project context — Measured, leakage-safe validation gate + TimesFM zero-shot adapter

## What we are building
Mizan is a halal, spot-only crypto research/backtest sandbox. Its validation gate today is a typed
specification only: `GateCriteria` is six caller-attested booleans with no measurement code, and no
signal adapter exists. This project builds the first *measured* verdict: a scoring machine that
evaluates a forecaster honestly (test only on unseen data, check calibration against reality, break
error down per token and per regime, compare against baselines with a significance test), plus the
first forecaster to run through it — a Google TimesFM 2.5 zero-shot adapter. A `pass`, `fail`, or
`abstain` verdict is all acceptable; the deliverable is a trustworthy, reproducible verdict.

## Stack and why
- **Python 3.11+ / Pydantic v2 (frozen models), mypy --strict, ruff, pytest** — fixed by the repo
  (`pyproject.toml`, `mizan/core/base.py::MizanBaseModel` sets `extra="forbid", frozen=True,
  validate_default=True`). Every new model subclasses `MizanBaseModel`, so "all new models are
  frozen Pydantic" is automatic.
- **DuckDB** (`duckdb==1.5.5`, base dep) — the `candles` table already exists
  (`mizan/data/db.py`, PK `(exchange, symbol, granularity, ts)`); read via `con.execute(...).fetchall()`
  and build offline fixtures with `duckdb.connect(":memory:")`.
- **NumPy** (promoted to an explicit base dep, exact `2.2.x`, already transitively present) —
  arrays, seeded `default_rng` determinism, error/regime statistics. Phase 1 needs nothing heavier.
- **SciPy + statsmodels** (Phase 2, base deps) — one-sided Diebold-Mariano p-value and PIT/reliability
  binning. `statsmodels.tsa.stattools.diebold_mariano_test` exists but is two-sided only in the stable
  release; the one-sided p-value is derived from the two-sided statistic.
- **torch + timesfm** (Phase 3, OPTIONAL extra only) — pinned checkpoint
  `google/timesfm-2.5-200m-pytorch` (Apache-2.0), never 3.0 (non-commercial). Lazy-imported behind a
  guard; base install and base CI never require them.

## Repo layout (relevant)
```
mizan/signal/contract.py        SignalProvenance, Prediction, Abstention, Signal, SignalAdapter (Protocol) — UNCHANGED
mizan/signal/validation_gate.py GateCriteria/gate_passed/require_passing_gate/*Spec — kept; measured path added alongside
mizan/signal/gate_models.py     NEW (Phase 1): pure-Pydantic evidence/row types (no numpy)
mizan/crypto/gate/              NEW subpackage: numeric engine + forecasters (numpy; Phase 2 scipy/statsmodels; Phase 3 timesfm)
mizan/data/db.py                candles table: connect/ensure_schema/upsert_candles — REUSED, UNMODIFIED
mizan/crypto/models.py          CandleBar — REUSED, UNMODIFIED
docs/crypto/gate/               NEW home for these phase specs (does not collide with existing PHASE_N_SPEC.md)
tests/                          flat test files, test_gate_*.py
```

## Conventions
- New tests are flat in `tests/`, named `test_gate_*.py`; plain `assert`, `@pytest.mark.parametrize`
  keyword-only args, `tmp_path`/`:memory:` for isolation, zero network calls.
- Import third-party engine deps by module path in `mizan/crypto/gate/`, never inside `mizan/signal/`.
- `numpy` is typed as `Any` under mypy (the existing `follow_imports="skip"` override); convert every
  numpy result to a builtin `float`/`int`/`tuple` at a typed boundary so `warn_return_any` stays clean.
- Equity-era modules (`mizan/screening/`, `mizan/purification/`, `mizan/backtest/`, EDGAR/Tiingo
  ingest, equity CLI) are never modified (AC 13).

## Constraints (hard)
Research/backtest only; no live orders, no real money, no exchange keys. Locked invariants (spot
only, no leverage/interest/derivatives/fake orders) remain undisablable. Fully offline-testable on
synthetic/fixture candles. Reference weights must be Apache-2.0 (2.5), never 3.0. Existing 565 tests
must keep passing; mypy --strict / ruff / pytest clean.

## Glossary
- **Purge / embargo** — training observations within `horizon` of the test window are dropped
  (purge); an extra `embargo` buffer widens the gap. Prevents label/serial-correlation leakage.
- **Walk-forward** — strictly time-ordered expanding-train → later-test folds; never shuffled k-fold.
- **PIT** — probability integral transform `p_t = F_t(x_t)`; uniform if calibrated.
- **Reliability diagram** — binned forecast probability vs observed frequency.
- **DM test** — Diebold-Mariano one-sided test on the loss differential of two forecasters.
- **Regime** — causal (trend-sign, volatility-bucket) label attached to each OOS observation.

## Research digest (one paragraph)
TimesFM 2.5 loads via `timesfm.TimesFM_2p5_200M_torch.from_pretrained("google/timesfm-2.5-200m-pytorch")`
+ `model.compile(ForecastConfig(...))` + `model.forecast(horizon, inputs)`; its weights are Apache-2.0
while 3.0's are non-commercial, so the pin/reject test is a licence requirement, and its quantile head
is explicitly uncalibrated — calibration must be computed from realised price, never from that head.
Leakage-safe evaluation means sequential walk-forward with purge (drop the `horizon` bars before each
test) and embargo (an extra buffer); shuffled k-fold leaks on non-stationary series (Cerqueira et al.
2020). There is no built-in one-sided DM in stable statsmodels — derive the one-sided p-value from the
two-sided statistic with the Harvey-Leybourne-Newbold small-sample correction. PIT/reliability must be
paired (a flat PIT alone certifies nothing — Gneiting & Raftery). Determinism uses
`numpy.random.default_rng(seed)` exclusively. DuckDB `:memory:` + fixture candles satisfy the offline
requirement. Frozen Pydantic v2 + discriminated unions (`Literal` tag + `Field(discriminator=...)`)
make a caller-set verdict structurally impossible.

## Phase plan
- **Phase 1 — Deterministic evaluation backbone.** Walk-forward purged/embargoed splitter; `Forecaster`
  protocol + deterministic seeded stub + naive last-value baseline; DuckDB candle reader + synthetic
  fixture generator; causal regime labelling; per-token & per-regime & aggregate OOS error rows;
  frozen evidence/row types. Fully offline, no torch. (ACs 2, 4, 9, 10, 11-partial, 13; 12 for new code.)
- **Phase 2 — Scoring + verdict.** Calibration (reliability + PIT from realised price, quantile head
  never read); one-sided Diebold-Mariano (vs naive always; vs a zero-shot-TimesFM forecaster when the
  candidate is not TimesFM); the frozen pass/fail/abstain verdict discriminated union computed only
  from the Phase 1 evidence; `require_passing_gate` blocking on the computed criteria with listed
  reasons. (ACs 1, 3, 5, 6.)
- **Phase 3 — TimesFM adapter + ship.** TimesFM 2.5 zero-shot adapter behind the optional extra, pin +
  reject-3.0 test, optional-dependencies packaging + import guards + base-CI-light proof, the
  reproducible offline verdict run, README "what is not built" update, and recording the open/unverified
  items. (ACs 7, 8, 14, 15; completes 12.)

## Planned architecture
The system splits into a **pure typed seam** (`mizan/signal/`) and a **numeric engine**
(`mizan/crypto/gate/`). The seam holds only frozen-Pydantic evidence/verdict types and the blocking
function `require_passing_gate`; it imports nothing heavier than Pydantic and stdlib. The engine holds
the leakage-safe splitter, the forecasters (stub/naive now, TimesFM later behind an optional import),
the DuckDB candle reader/fixtures, regime labelling, and (Phase 2) calibration + DM. Data flows one
way: the engine reads candles → runs a forecaster walk-forward → emits a frozen `ForecastEvaluation`
(evidence) → (Phase 2) a scorer turns evidence into a `GateVerdict`. This split is deliberate: the
existing frozen scope guard forbids `numpy`/`timesfm` inside `mizan/signal/`, and the PRD mandates the
565 tests keep passing, so the heavy numerics cannot live in the seam. It also makes the integrity
property structural — the verdict type is constructed only from measured evidence, so no caller boolean
can set it (AC 1), and the stub path lets the whole machine run and be tested with zero torch and zero
network (ACs 9, 10).

The main architectural risk a reviewer should challenge: placing the TimesFM *adapter implementation*
under `mizan/crypto/gate/` rather than `mizan/signal/` (where the PRD's `[safe]` assumption put it).
The justification is the hard conflict with the frozen `mizan/signal/` purity guard plus the locked
"new crypto code under `mizan/crypto/`" constraint; the adapter still conforms to the
`mizan/signal/contract.py` `SignalAdapter` protocol and emits `Signal` with provenance, so the seam
contract is honoured — only the implementation file moves.
