# Build complete — Measured validation gate + TimesFM zero-shot adapter

This build implemented the baby PRD at
`runs/7bc63a0c-e601-479a-a5bc-0e63ec0d9b0a/baby-prd.md`: replacing Mizan's validation gate —
previously a typed specification with six caller-attested booleans and no measurement code — with
a real, measured pass/fail/abstain verdict computed from candle data, and plugging in the first
concrete signal adapter (a TimesFM 2.5 zero-shot `Forecaster`) to run through it. All three planned
phases are shipped, reviewed, and tested at this commit.

## Phases shipped

- **Phase 1 — Deterministic evaluation backbone.** `mizan/crypto/gate/splits.py`'s leakage-safe,
  never-shuffled walk-forward splitter with purge and embargo; `mizan/crypto/gate/forecaster.py`'s
  `Forecaster` protocol plus a deterministic seeded `StubForecaster` and `NaiveLastValueForecaster`;
  `mizan/crypto/gate/candles.py`'s DuckDB candle reader and `build_in_memory_candles` synthetic
  fixture generator; `mizan/crypto/gate/regimes.py`'s causal trend/volatility regime labelling;
  `mizan/crypto/gate/evaluate.py`'s `evaluate_forecaster`, emitting per-token, per-regime, and
  aggregate out-of-sample error rows as a frozen `ForecastEvaluation` (`mizan/signal/gate_models.py`).
  Fully offline, no `torch`.
- **Phase 2 — Scoring + verdict.** `mizan/crypto/gate/calibration.py`'s `compute_calibration`
  (reliability-diagram and PIT-histogram data derived from realised price, never a model's quantile
  head); `mizan/crypto/gate/diebold_mariano.py`'s one-sided Diebold-Mariano test (HAC/Harvey
  small-sample correction) against the naive baseline and, optionally, a second comparison
  forecaster, with per-symbol results combined across symbols via Fisher's method; the frozen
  `score_verdict`/`ComputedGateVerdict` discriminated union (`mizan/signal/gate_scoring.py`) computed
  only from Phase 1/2 evidence, with `require_passing_measured_gate` blocking on every computed
  criterion and listing reasons.
- **Phase 3 — TimesFM adapter + ship.** Backfilled two Phase 2 "Implications"/"Red-team findings"
  gaps left open by the prior phase: a test (`test_diebold_mariano_combined_p_value_is_anticonservative_under_correlation`)
  proving Fisher's-method symbol combination is anti-conservative under correlation, with a
  matching code comment, and a `score_verdict` purity/determinism test. Then added
  `mizan/crypto/gate/timesfm_forecaster.py`'s `TimesFM25Forecaster`, pinned to the Apache-2.0
  `google/timesfm-2.5-200m-pytorch` checkpoint (rejecting every `3.0` spelling in `__init__`,
  before any import), with `torch`/`timesfm` lazy-imported only on first `forecast()` call and
  shipped behind a new `pyproject.toml` `[project.optional-dependencies].timesfm` extra
  (`torch==2.15.0`, `timesfm[torch]==2.0.2`) kept out of the base install. `mizan/crypto/gate/run_gate.py`
  composes the whole pipeline (`evaluate_forecaster` → `compute_calibration` → `diebold_mariano` →
  `score_verdict`) into one call, catching the Diebold-Mariano HLN small-sample guard and
  translating it to an abstain reason rather than raising. A real, non-stub TimesFM verdict run was
  executed against synthetic candles with `torch`/`timesfm` genuinely installed and the pinned
  weights genuinely downloaded and loaded, and its literal outcome recorded in
  `docs/crypto/gate/TIMESFM.md`. `README.md`'s "What is not built" section was updated, and the
  project's long-standing open/unverified items were recorded explicitly.

## Acceptance criteria — final status

All 15 acceptance criteria from the baby PRD are met:

| AC | Requirement | Where |
|----|-------------|-------|
| 1 | Verdict computed from candle data; no caller boolean sets it | `run_gate` (P3) composing P1/P2; `ComputedGateVerdict` is constructed only from measured evidence |
| 2 | Walk-forward splits with configured purge/embargo; no shuffled k-fold | `mizan/crypto/gate/splits.py` (P1), `tests/test_gate_splits.py` |
| 3 | Reliability-diagram/PIT calibration from realised price; quantile heads not used | `mizan/crypto/gate/calibration.py` (P2), `tests/test_gate_scope.py::test_calibration_module_never_references_quantile_or_interval` |
| 4 | Per-token and per-regime rows distinct from aggregate | `evaluate_forecaster` (P1), `tests/test_gate_evaluate.py` |
| 5 | One-sided DM vs naive always; vs TimesFM when candidate is not TimesFM | `diebold_mariano.py` (P2); `run_gate`'s `comparison` parameter (P3) exercises a real second comparison, not only the Phase 2 stub stand-in |
| 6 | `require_passing_measured_gate` blocks on any failing criterion, with reasons | `mizan/signal/gate_scoring.py` (P2), `tests/test_gate_scoring.py` |
| 7 | TimesFM pinned to 2.5; test rejects 3.0 | `TimesFM25Forecaster.__init__` (P3), `tests/test_gate_timesfm.py` |
| 8 | Base install excludes torch/TimesFM; declared extra includes them | `pyproject.toml`'s `timesfm` extra (P3), `tests/test_gate_scope.py::test_pyproject_declares_torch_and_timesfm_only_under_timesfm_extra` |
| 9 | All adapter/gate tests pass offline, no network | `tests/test_gate_*.py`, synthetic `build_in_memory_candles` fixtures throughout |
| 10 | Deterministic stub forecaster, identical output for same seed/input | `StubForecaster` (P1), `tests/test_gate_forecaster.py` |
| 11 | Adapter output carries provenance/licence metadata; rejects missing | `SignalProvenance` (Phase-0 contract, unchanged), `TimesFM25Forecaster.provenance` (P3) |
| 12 | Existing tests pass; mypy --strict/ruff/pytest clean; new models frozen Pydantic | confirmed this turn: 643 passed, 1 skipped, 1 deselected; ruff clean; mypy --strict shows the same 10 pre-existing equity-era errors as the Phase 1/2 baseline, no new errors |
| 13 | No equity-era module modified | unchanged this phase; diff scope confirmed |
| 14 | README "what is not built" updated | `README.md` (P3) |
| 15 | gods-eye-view/islamqa Q106094/Q125758/Q310956/Inkling 2 recorded as open | `docs/crypto/gate/TIMESFM.md`'s "Open / unverified items" section (P3) |

## Verification performed this turn

- Read `runs/7bc63a0c-e601-479a-a5bc-0e63ec0d9b0a/spec/PHASE_3_SPEC.md`, the baby PRD, and the
  context file, and re-read the Phase 3 diff (commits `df3c9a9` and the prior `a99c9e4` audit-pass
  commit) against the spec's Part A0, Part A, and Part B deliverables.
- Confirmed every Part A0 backfill item is present and passing: the R5 anti-conservative-combination
  test in `tests/test_gate_diebold_mariano.py`, its matching independence-assumption comment in
  `diebold_mariano.py`, and the I1 purity/determinism test in `tests/test_gate_scoring.py`.
- Confirmed Part A's `TimesFM25Forecaster` matches the spec's interface exactly (pin/reject
  validation before any import, lazy import deferred to `forecast()`, float-casting every returned
  element), the `pyproject.toml` `timesfm` extra is correctly scoped out of base dependencies, and
  `tests/test_gate_timesfm.py`/`tests/test_gate_scope.py` cover the I2 float-cast and R8
  `sys.modules` no-import-on-construction checks.
- Confirmed Part B's `run_gate` composition order, its HLN-guard-to-abstain translation,
  `tests/test_gate_run_gate.py`'s coverage (stub composition, non-`None` comparison, HLN boundary,
  skip-guarded real-TimesFM composition), `docs/crypto/gate/TIMESFM.md`'s pin/licence rationale,
  install instructions, composition order, and the real run's recorded outcome, and `README.md`'s
  updated "What is not built" section.
- Ran the full test suite excluding only the one `pytest.mark.skipif`-guarded real-TimesFM
  composition test that is allowed to be deselected: **643 passed, 1 skipped, 1 deselected**, no
  failures.
- Ran `ruff check .`: all checks passed.
- Ran `mypy --strict mizan tests`: the same 10 pre-existing equity-era errors as the confirmed
  Phase 1/2 baseline, no new errors; the "unused section torch.*" mypy note is expected in this
  environment because `torch`/`timesfm` are genuinely installed here, consistent with the lazy-import
  contract.
- Independently confirmed via `importlib.util.find_spec` that `torch` and `timesfm` are genuinely
  installed in this environment, consistent with the real TimesFM verdict run already recorded in
  `docs/crypto/gate/TIMESFM.md` (outcome: `fail`, reason `DM_NOT_SIGNIFICANT_VS_NAIVE`,
  `p=0.9994181504987791`, on synthetic candles only).
- No gap, regression, or missing acceptance criterion was found against `PHASE_3_SPEC.md` or the
  baby PRD.

## What remains deliberately unbuilt (by PRD design, not a gap)

- A real-data (live Coinbase/Kraken) evaluation run — the developer network cannot reach either
  exchange; every run and test in this build uses synthetic or fixture candles, exactly as the
  baby PRD's own "Out of scope" section requires.
- Allocation/CLI wiring: `run_gate`/`require_passing_measured_gate` is not called from
  `run_crypto_backtest`, the `mizan crypto-pipeline` CLI verb, or any other allocation-adjacent call
  site, and no new `mizan/cli/*.py` subcommand exists for the gate.
- `google/timesfm-3.0-*` weights anywhere (non-commercial licence; structurally rejected by
  `TimesFM25Forecaster.__init__`).
- Scholarly review of the fiqh register.
- The slow layer (MiroFish, Agent-Reach, event data, Inkling 2) and any HFT/intraday execution code.
- Any live order, real-money trading, or exchange-key handling.
- Independent calibration of `score_verdict`'s default thresholds (`alpha=0.05`,
  `min_calibration_points=50`) against a historical live-trading track record.
- A correlation-aware alternative to Fisher's-method cross-symbol combination — this build's R5
  test proves the anti-conservatism under correlation is real; fixing it is explicitly left to a
  follow-on decision.
- Resolution of the gods-eye-view identity claim, islamqa.info fatwas Q106094/Q125758/Q310956, and
  Inkling 2's calibration claims — carried over unresolved from the original request, recorded as
  open in `docs/crypto/gate/TIMESFM.md`.

## Entry point

```python
from mizan.crypto.gate.candles import build_in_memory_candles
from mizan.crypto.gate.run_gate import run_gate
from mizan.crypto.gate.timesfm_forecaster import TimesFM25Forecaster

con = build_in_memory_candles(["BTC-USD", "ETH-USD"], periods=150, seed=14)
verdict = run_gate(con, candidate=TimesFM25Forecaster(), symbols=["BTC-USD", "ETH-USD"], comparison=None)
```

Runs the candidate forecaster through the full measured gate (walk-forward evaluation, calibration,
Diebold-Mariano significance vs the naive baseline, and an optional second comparison forecaster)
against the given symbols' candles in one call, returning a frozen `pass`/`fail`/`abstain`
`ComputedGateVerdict` with every computed reason. `run_gate` takes any `Forecaster`-conforming
object — `TimesFM25Forecaster` is the first, not the only, candidate it can score.
