# Baby PRD -- Measured, leakage-safe validation gate for crypto price-forecast signals, with a TimesFM zero-shot adapter

## TL;DR
- Mizan gets its first real, measured judgement of a forecasting method instead of a hand-written claim.
- We build the scoring machine that checks a forecaster the honest way: testing only on data it never saw, checking whether its confidence matches reality, and breaking results down per coin and market mood.
- We plug in a first forecaster (Google's TimesFM) and run it through this machine against simple baselines.
- It's fine if TimesFM fails — the point is a trustworthy, repeatable verdict with reasons.
- You'll know it works when one command produces a pass/fail/abstain verdict computed from data, every existing test still passes, and the heavy AI libraries stay optional.

## Scope
narrow

## Baby PRD

### Problem
Mizan's validation gate is currently only a typed specification: pass/fail is six booleans attested by the caller, with no measurement code and no signal adapter. There is no way to produce an evidence-based verdict on whether a forecasting signal is actually good.

### Users / who it's for
The Mizan maintainer/researcher evaluating whether candidate crypto price-forecasting signals are trustworthy enough to inform (not execute) allocation, under strict halal spot-only research constraints.

### In scope
- Implement the validation gate's real measurement code so pass/fail/abstain is computed from data, not caller-attested, replacing the six-boolean GateCriteria attestation path
- Leakage-safe walk-forward out-of-sample evaluation with purge and embargo (never shuffled k-fold)
- Calibration measured against realised price and reported as reliability-diagram data / PIT-histogram data, never a Brier score alone; TimesFM's own quantile heads must NOT be the calibrated-probability source
- Per-token and per-regime forecast error emitted as separate rows, not only an aggregate
- One-sided Diebold-Mariano test against a naive last-value baseline, and against zero-shot TimesFM when the candidate is something other than TimesFM
- Gate can return abstain or fail with explicit reasons; require_passing_gate blocks allocation unless every computed criterion passes
- Implement the first signal adapter: a TimesFM zero-shot price forecaster pinned to google/timesfm-2.5-200m-pytorch (Apache-2.0 weights)
- Run the TimesFM adapter through the gate against baselines and produce an honest, reproducible verdict (pass, fail, or abstain all acceptable)
- Make TimesFM and torch an optional dependency extra so base install and CI stay light
- Provide a deterministic stub forecaster so the adapter and gate are testable offline on synthetic and fixture candles in the DuckDB candles table
- Adapter output carries data provenance and licence metadata per the existing contract (mizan/signal/contract.py)
- Update the README's 'what is not built' section honestly when this lands
- Record unverified items as open: gods-eye-view identity, islamqa refs Q106094/Q125758/Q310956, Inkling 2 calibration claims

### Out of scope
- Live orders, real-money trading, authenticated exchange endpoints, or exchange API keys
- Any change to locked invariants (spot only, no leverage, no interest, no derivatives, no fake orders)
- The slow layer: MiroFish, Agent-Reach, event data, Inkling 2
- HFT or intraday execution code
- Using TimesFM 3.0 weights (non-commercial licence)
- Touching equity-era modules
- A real-data (live Coinbase/Kraken) evaluation run as part of this deliverable — it is a separate, later command
- Modelling any yield, staking, lending, or USDC rewards

### Acceptance criteria
1. Running the gate on a candidate produces a verdict of pass, fail, or abstain that is computed from candle data; no code path lets a caller-supplied boolean set the verdict
2. The out-of-sample evaluator uses walk-forward splits with a configured purge and embargo; a test proves no training window overlaps or is adjacent to its test window, and no shuffled/standard k-fold is used
3. Calibration output includes reliability-diagram data and PIT-histogram data derived from realised price; a test proves TimesFM's quantile heads are not used as the probability source
4. The gate output contains per-token rows and per-regime rows as distinct records, in addition to any aggregate
5. A one-sided Diebold-Mariano statistic and p-value against the naive last-value baseline appear in the output; when the candidate is not TimesFM, a second DM comparison against zero-shot TimesFM is also present
6. require_passing_gate blocks allocation unless every computed criterion passes; a test shows a single failing criterion yields a blocked (fail/abstain) verdict with a listed reason
7. The TimesFM adapter reference model id is pinned to google/timesfm-2.5-200m-pytorch and a test asserts the pin and rejects 3.0
8. Installing the base package does not install torch or TimesFM; installing the declared optional extra does; CI base job runs without them
9. All adapter and gate tests pass offline against synthetic/fixture candles in the DuckDB candles table using the deterministic stub forecaster, with no network calls
10. The deterministic stub forecaster yields identical outputs across two runs with the same seed/input
11. Every adapter output instance carries data provenance and licence metadata fields per the contract; a test rejects construction when they are missing
12. The existing 565 tests still pass; mypy --strict, ruff, and pytest are all clean; all new models are frozen Pydantic
13. No equity-era module file is modified by this change (verified by diff scope)
14. The README's 'what is not built' section is updated to reflect that the measured gate and TimesFM adapter now exist and that real-data runs remain separate
15. gods-eye-view identity, islamqa Q106094/Q125758/Q310956, and Inkling 2 calibration claims are recorded as open/unverified rather than asserted

### Constraints
- Python with frozen Pydantic models, mypy --strict, ruff clean, pytest green
- Existing 565 tests must keep passing; equity-era modules untouched
- TimesFM + torch as an optional dependency extra; base install and CI stay light
- Must be fully testable offline on synthetic and fixture candles in the DuckDB candles table (Coinbase and Kraken are unreachable from the dev network)
- Reference weights must be Apache-2.0 (google/timesfm-2.5-200m-pytorch); NOT the non-commercial 3.0
- Research and backtest only: no live orders, no real money
- All locked hard invariants remain undisablable (no config switch)
- New crypto code under mizan/crypto/ and mizan/execution/ (and mizan/signal/ for the adapter/gate seam); new tests added flat in tests/

### Research plan
- Topic: Measured, leakage-safe validation gate for crypto price-forecast signals, with a TimesFM zero-shot adapter
- Time range: last 4 years (plus foundational forecasting-evaluation literature)
- Items:
  1. timesfm-25-inference | TimesFM 2.5 200m PyTorch inference | How to load, pin, and run google/timesfm-2.5-200m-pytorch for zero-shot point forecasts, its context/horizon limits, licence, and why quantile heads are uncalibrated | modules: general-web, github-debug
  2. purge-embargo-walkforward | Purged/embargoed walk-forward evaluation | How to construct leakage-safe walk-forward splits with purge and embargo for time-series, and why shuffled k-fold leaks | modules: general-web, academic-papers
  3. diebold-mariano | Diebold-Mariano forecast comparison | How to compute a correct one-sided Diebold-Mariano test (loss differential, HAC variance, small-sample correction) against a baseline forecaster | modules: general-web, academic-papers, stackoverflow
  4. calibration-pit-reliability | Calibration via PIT and reliability diagrams | How to produce reliability-diagram and PIT-histogram data from forecasts vs realised values, and why Brier alone is insufficient | modules: general-web, academic-papers
  5. optional-extras-packaging | Optional torch/TimesFM dependency extras | How to declare an optional dependency extra so base install/CI omit torch, with runtime import guards and a stub fallback | modules: general-web, stackoverflow
  6. duckdb-candles-fixtures | DuckDB candles querying and synthetic fixtures | How the existing candles table is queried and how to generate deterministic synthetic/fixture candles for offline tests | modules: general-web, github-debug
  7. frozen-pydantic-mypy-strict | Frozen Pydantic models under mypy --strict | Patterns for frozen Pydantic models (discriminated unions, validators) that pass mypy --strict and ruff for gate verdict/adapter output types | modules: general-web, stackoverflow
  8. crypto-regime-labelling | Market-regime labelling for per-regime error rows | Simple, reproducible, leakage-safe ways to label market regimes (e.g. trend/vol buckets) for per-regime error reporting on crypto candles | modules: general-web, academic-papers
- Official docs to read:
  - TimesFM
  - google/timesfm-2.5-200m-pytorch
  - Hugging Face Hub
  - PyTorch
  - Pydantic
  - mypy
  - ruff
  - pytest
  - DuckDB
  - NumPy
  - SciPy
  - statsmodels
  - pandas
- Academic searches:
  - Diebold-Mariano predictive accuracy test one-sided HAC correction
  - purged k-fold cross-validation embargo financial time series de Prado
  - probabilistic calibration PIT histogram reliability diagram forecast evaluation
  - TimesFM decoder-only foundation model time series forecasting zero-shot
  - forecast calibration sharpness proper scoring rules Gneiting
- Prior-art searches:
  - google-research timesfm pytorch inference example
  - diebold-mariano test python implementation statsmodels
  - purged embargo walk-forward cross validation python mlfinlab
  - PIT histogram reliability diagram python forecasting calibration
  - pydantic frozen discriminated union verdict abstain fail reasons

## Assumptions
- [risky] Evaluation is 1-step-ahead on daily candles with a configurable horizon; purge and embargo default to the horizon length and the walk-forward uses an expanding window with at least 5 test folds.
- [risky] Calibrated probabilities are derived by building a predictive distribution from walk-forward out-of-sample residuals around the point forecast and measuring PIT/coverage against realised price, rather than from any model quantile head.
- [risky] The Diebold-Mariano test uses squared-error loss with a HAC/Harvey small-sample correction at a 0.05 significance level unless configured otherwise.
- [risky] Market regimes for per-regime rows are labelled with a simple reproducible rule (e.g. trailing realised-volatility and trend-sign buckets) computed causally to avoid leakage.
- [risky] The verdict is emitted as a structured, serialisable artifact (frozen Pydantic model, with a JSON representation) including per-token and per-regime rows, calibration data, DM statistics, and listed reasons.
- [safe] The gate measurement code and TimesFM adapter live under mizan/signal/ (gate/measurements) and a new adapter module alongside mizan/signal/contract.py, following the repo's existing seam; new tests are added flat in tests/.
- [safe] Reliability diagrams and PIT histograms use 10 bins by default.
- [safe] The deterministic stub forecaster is seeded and produces reproducible point forecasts (e.g. last-value or a fixed simple model) so tests need neither torch nor network.
- [safe] The optional extra is declared in the existing packaging config (e.g. pyproject optional-dependencies named something like 'timesfm'), with runtime import guards that fall back to the stub when torch/TimesFM are absent.
- [safe] The naive last-value (random-walk) baseline is the primary benchmark, and 'baselines' includes it plus zero-shot TimesFM for non-TimesFM candidates; no additional statistical baselines are added unless already present.
- [safe] Linked/model-card claims and the exact non-commercial status of TimesFM 3.0 cannot be opened/verified from here and are taken from the prompt; this is recorded rather than independently confirmed.
- [safe] gods-eye-view identity, islamqa Q106094/Q125758/Q310956, and Inkling 2 calibration claims are left as explicitly open unverified items and are not relied upon in any code or verdict.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Mizan (this repo) is a halal, spot-only crypto research and backtest sandbox. V1 shipped the rails: locked invariants, 14-token screening, a fee-aware baseline backtest, a one-command HTML report, and a signal-adapter contract plus a validation-gate SPECIFICATION (mizan/signal/contract.py, mizan/signal/validation_gate.py, docs/crypto/VALIDATION_GATE.md). The gate today is only a typed spec: GateCriteria is six caller-attested booleans and no measurement code exists, and there is no adapter implementation. Read those files, docs/crypto/ROADMAP.md, docs/crypto/ARCHITECTURE.md and COMPREHENSION.md first.
>
> GOAL: build the first measured verdict. (1) Implement the validation gate's real measurements so the gate's pass/fail is COMPUTED from data, not attested. (2) Implement the first signal adapter, a TimesFM zero-shot price forecaster, and run it through the gate against baselines. Whether TimesFM passes or fails is acceptable; the deliverable is an honest, reproducible verdict.
>
> Gate measurements required (from docs/crypto/VALIDATION_GATE.md): leakage-safe walk-forward out-of-sample evaluation with purge and embargo (never shuffled k-fold); calibration reported as a reliability diagram data / PIT histogram data, never a Brier score alone; per-token and per-regime error as separate rows, not only aggregate; a one-sided Diebold-Mariano test against a naive last-value baseline (and against zero-shot TimesFM where the candidate is something else); a pinned reference model google/timesfm-2.5-200m-pytorch (Apache-2.0 weights; NOT 3.0, whose weights are non-commercial). TimesFM's own quantile heads must NOT be used as the calibrated-probability source (its model card claims no calibration); calibration must be measured against realised price. The gate must be able to return abstain/fail with reasons, and require_passing_gate must still block allocation unless every computed criterion passes.
>
> Hard constraints: keep every locked invariant (spot only, no leverage, no interest, no derivatives, no fake orders); research and backtest only, no live orders, no real money; Pydantic frozen models, mypy --strict, ruff clean, pytest; the existing 565 tests must keep passing; equity-era modules stay untouched. TimesFM and torch must be an OPTIONAL dependency extra so the base install and CI stay light, and the adapter must be testable offline with a deterministic stub forecaster. The Coinbase and Kraken APIs are unreachable from the developer's network right now, so everything must be testable on synthetic and fixture candles in the DuckDB candles table, and a real-data run must be a separate, later command. Adapter output must carry data provenance and licence metadata per the existing contract. The README states what is not built; update it honestly when this lands. Do not build the slow layer (MiroFish, Agent-Reach, event data, Inkling 2) or any HFT/intraday code.
>
> Unverified items to record as open, not assume: gods-eye-view identity, three supporting islamqa references (Q106094, Q125758, Q310956), Inkling 2 calibration claims.
