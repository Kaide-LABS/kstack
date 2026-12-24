# Baby PRD -- Correct TimesFM 2.5 context handling, a reproducible gate-run CLI, and Binance monthly-archive sourcing in Mizan

## TL;DR
- Four small, well-scoped fixes to Mizan, a halal crypto research-and-backtest sandbox (research only — it never places real trades).
- Fix a forecasting bug where the model secretly shrank every later history down to the length of its very first run, so results depended on call order.
- Add a single 'mizan gate-run' command that runs the existing quality check on saved candle data and writes a pass/fail verdict you can reproduce.
- Fix data downloading so completed months use the verified monthly archive, stop local data files being committed, and correct docs that wrongly say nothing ran on real data.
- You'll know it works when the forecast no longer changes with call order, the gate command produces result files, and mypy, ruff and the full offline test suite all pass.

## Scope
narrow

## Baby PRD

### Problem
Mizan's TimesFM forecaster freezes its context length on the first call, silently truncating later walk-forward calls; there is no first-class command to run the measured gate on stored candles; Binance ingestion fails to use monthly bulk archives at a month-end boundary; and .gitignore and docs are out of date (local data committed; docs claim no real-data run has happened).

### Users / who it's for
Mizan's own developers and quant researchers running halal spot-crypto forecasting experiments and gate evaluations locally.

### In scope
- Fix TimesFM25Forecaster.forecast() in mizan/crypto/gate/timesfm_forecaster.py so a forecast never depends on the order or lengths of earlier calls.
- Compile the model ONCE at a fixed context ceiling, recompiling only when the horizon changes (not once per call sized to that call's context).
- Derive the ceiling from the model/checkpoint's supported maximum where available; if a smaller fixed ceiling is chosen for runtime reasons, make it explicit and documented.
- Make any truncation at the ceiling explicit and documented, never silent; the model must see the full context given up to the supported maximum.
- Deviate from the fixed-ceiling approach only if research shows it changes forecasts versus exact-length compilation or materially increases runtime, recording the evidence.
- Test the fix offline with a fake model, keeping the rule that construction never imports torch or timesfm.
- Keep the pinned Apache-2.0 checkpoint google/timesfm-2.5-200m-pytorch.
- Add a `mizan gate-run` CLI command that runs run_gate (mizan/crypto/gate/run_gate.py) on candles already in a DuckDB database.
- Support the locked 14-token universe or a chosen subset, with the TimesFM 2.5 forecaster against the naive last-value baseline.
- Save the computed verdict (pass/fail/abstain, reasons, errors per token and regime, calibration, Diebold-Mariano rows) to a chosen output directory as a machine-readable record plus a short human-readable summary.
- Make the record state the data window, symbols, horizon, forecaster name/provenance and code version so the run can be reproduced.
- Compute the verdict only from measured evidence, never let a flag override it, place no orders, and wire nothing into allocation.
- Fail loudly on a missing `timesfm` extra or missing candles.
- Print progress during the gate run (a full 14-token 2024 daily run takes ~44 min on laptop CPU).
- Fix the Binance ingestion sourcing quirk in mizan/crypto/ingest_binance.py so a window ending on the last day of a completed month uses that month's checksum-verified bulk archive.
- Find the actual cause in the code, fix it, and cover the month-end boundary with offline tests.
- Keep fail-closed checksum behaviour and the layered monthly -> daily -> REST sourcing unchanged.
- Add data/ to .gitignore so local DuckDB files and raw cache are never committed.
- Update README/docs that state the pipeline or gate has never run on real data, recording only the true facts: on 2026-11-28 the pipeline ran on real Binance 2024 data and a manual TimesFM 2.5 zero-shot one-day-horizon 14-token gate run returned FAIL (not significantly better than naive baseline; calibration rejected), using a workaround for defect 1.

### Out of scope
- Any change to the gate's scoring rules or thresholds.
- New forecasters or fine-tuning.
- New horizons or intervals.
- Paper or live trading, order placement, position sizing.
- The slow/event layer.
- Fee or fiqh-register changes.
- Equity modules.
- Inventing any result figures beyond the stated 2026-11-28 FAIL run.
- Any work requiring network access from the builder.

### Acceptance criteria
1. Given a 365-bar context, the forecast is identical regardless of the length or order of any earlier forecast calls.
2. The forecaster compiles the model exactly once for a fixed context ceiling and recompiles only when the horizon changes (verifiable by inspecting call/compile counts).
3. When a context exceeds the ceiling, the truncation is logged/surfaced explicitly rather than applied silently, and the behaviour is documented in the code/docs.
4. Constructing TimesFM25Forecaster imports neither torch nor timesfm, and the fix's tests run and pass with torch and timesfm uninstalled using a fake model.
5. The checkpoint identifier google/timesfm-2.5-200m-pytorch is unchanged in the code.
6. Running `mizan gate-run` against a DuckDB database of candles writes both a machine-readable record and a human-readable summary into the specified output directory.
7. The machine-readable record contains the data window, the symbols, the horizon, the forecaster name/provenance, and the code version.
8. The record contains the verdict (pass/fail/abstain), per-token and per-regime reasons/errors, calibration, and Diebold-Mariano rows.
9. `mizan gate-run` run with the timesfm extra missing raises a loud, explicit error and does not produce a verdict.
10. `mizan gate-run` run against a database with missing candles raises a loud, explicit error.
11. `mizan gate-run` accepts a chosen subset of the locked 14-token universe and runs only on those symbols.
12. `mizan gate-run` emits progress output to the console while running.
13. For an ingestion window ending on the last day of a completed month, the completed month is sourced from that month's monthly bulk archive, demonstrated by an offline test.
14. The existing fail-closed checksum behaviour and monthly -> daily -> REST layering are preserved (verifiable by existing/added offline tests still passing).
15. `git check-ignore data/` confirms data/ is ignored and data/ is listed in .gitignore.
16. No README/doc remaining states the pipeline or gate has never run on real data; the docs record the 2026-11-28 real-data run and the FAIL gate verdict.
17. mypy --strict on mizan/, ruff, and the full pytest suite all pass, with all tests running offline.

### Constraints
- Python; existing Mizan crypto codebase; DuckDB for candle storage; TimesFM 2.5 forecaster.
- mypy --strict on mizan/, ruff, and the full pytest suite must pass.
- All tests must run offline; the builder has no network access.
- Forecaster construction must never import torch or timesfm.
- Keep the pinned Apache-2.0 checkpoint google/timesfm-2.5-200m-pytorch.
- Research only: no live orders, no allocation wiring, no flag may override the measured verdict.
- The builder must not invent any result figures beyond the stated 2026-11-28 FAIL run.

### Research plan
- Topic: Correct TimesFM 2.5 context handling, a reproducible gate-run CLI, and Binance monthly-archive sourcing in Mizan
- Time range: last 2 years
- Items:
  1. timesfm-context-config | TimesFM 2.5 ForecastConfig context semantics | How does ForecastConfig.max_context affect forecasts, and does compiling once at a fixed ceiling produce the same forecast as exact-length compilation for a given context (no silent truncation)? | modules: general-web, github-debug
  2. timesfm-checkpoint-max-context | Supported maximum context of google/timesfm-2.5-200m-pytorch | What is the checkpoint/model's documented supported maximum context length to use as the fixed ceiling? | modules: general-web, github-debug
  3. timesfm-compile-runtime | Compilation/recompile cost in TimesFM 2.5 | What is the runtime cost of recompiling per call versus compiling once at a fixed ceiling, to justify the fixed-ceiling choice for thousands of walk-forward calls? | modules: github-debug, general-web
  4. mizan-cli-pattern | Existing mizan CLI command structure | What CLI framework and command-registration pattern does mizan use so gate-run matches existing commands? | modules: github-debug
  5. duckdb-candle-read | Reading stored candles from DuckDB | How are candles stored and queried from the Mizan DuckDB schema so gate-run can load windows per symbol? | modules: general-web, stackoverflow
  6. binance-monthly-boundary | Binance public data monthly vs daily archive boundaries | How are monthly and daily bulk archives published on data.binance.vision, and what determines whether a month is 'completed' for bulk sourcing at a month-end window boundary? | modules: general-web, github-debug
  7. gate-verdict-record | Diebold-Mariano and calibration fields in the gate verdict | What fields does run_gate produce (reasons, per-token/regime errors, calibration, Diebold-Mariano rows) that the reproducible record and summary must serialise? | modules: academic-papers, general-web
- Official docs to read:
  - TimesFM
  - PyTorch
  - Hugging Face Hub
  - DuckDB
  - Binance public market data (data.binance.vision)
  - Typer
  - Click
  - Pydantic
  - pytest
  - mypy
  - ruff
- Academic searches:
  - Diebold-Mariano test for comparing predictive accuracy
  - probabilistic forecast calibration evaluation time series
  - TimesFM foundation model zero-shot time series forecasting
- Prior-art searches:
  - TimesFM ForecastConfig max_context walk-forward forecasting
  - Binance public data monthly daily klines zip downloader checksum
  - python CLI command reproducible evaluation record JSON summary

## Assumptions
- [risky] The fixed context ceiling is set to the checkpoint's documented supported maximum context length; if that value cannot be determined offline, a documented default ceiling consistent with TimesFM 2.5's published maximum is used and recorded explicitly.
- [risky] Research will be taken to confirm that fixed-ceiling compilation yields forecasts identical to exact-length compilation; the fixed-ceiling approach is adopted as the default unless that research shows a forecast difference or materially higher runtime.
- [risky] Progress output is per-token/per-step text printed to the console (e.g. stdout or a logger), not a graphical progress bar dependency.
- [risky] gate-run uses run_gate's existing default configuration (regimes, horizon, baseline) and the already-locked 14-token universe definition in the codebase, only overriding the symbol subset when the user specifies one.
- [safe] The machine-readable gate record is serialised as JSON.
- [safe] The human-readable summary is a short plain-text or Markdown file placed alongside the JSON record in the output directory.
- [safe] The 'code version' captured in the record is the current git commit/short SHA (falling back to the installed package version if git is unavailable).
- [safe] gate-run creates the chosen output directory if it does not already exist.
- [safe] The new `mizan gate-run` command is registered within the existing mizan CLI entrypoint using whatever framework the other commands already use.
- [safe] The forecaster name/provenance recorded is the pinned checkpoint identifier google/timesfm-2.5-200m-pytorch plus its revision/pin where available.
- [safe] 'A completed month' for bulk sourcing means a calendar month whose last day is on or before the window's end date, consistent with the existing layered sourcing logic.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Small follow-up build for Mizan (halal, spot-only crypto research/backtest sandbox; research only, no live orders). Four scoped items, nothing else.
>
> 1. FIX the TimesFM context-truncation defect in mizan/crypto/gate/timesfm_forecaster.py. TimesFM25Forecaster.forecast() compiles the model with ForecastConfig(max_context=max(len(context),1)) and only recompiles when the horizon changes. So max_context is frozen at the length of the FIRST call's context. In the walk-forward gate the first call is a short training window, so every later call is silently truncated to that short history. Confirmed on the real model: the same 365-bar context gives a different forecast depending on which context length was compiled first. Required: a forecast must not depend on the order or lengths of earlier calls; the model must see the full context it is given up to the supported maximum, and any truncation at that maximum must be explicit and documented. Preferred fix (decided by the person): compile ONCE at a fixed context ceiling (recompiling only if the horizon changes), NOT once per call sized to that call's context, because the walk-forward gate makes thousands of calls with differing lengths. Deviate only if research shows that a fixed ceiling changes forecasts relative to exact-length compilation, or costs materially more runtime than per-call recompilation; record the evidence if so. The ceiling should come from the model/checkpoint's supported maximum where it is available; if a smaller fixed ceiling is chosen for runtime reasons, it must be explicit, documented and still cut nothing silently. Must be tested offline without torch/timesfm installed (fake model), keeping the existing rule that construction never imports torch or timesfm. Keep the pinned Apache-2.0 checkpoint google/timesfm-2.5-200m-pytorch.
>
> 2. ADD a `mizan gate-run` CLI command that runs the existing measured gate (run_gate in mizan/crypto/gate/run_gate.py) on candles already in a DuckDB database, for the locked 14-token universe or a chosen subset, with the TimesFM 2.5 forecaster against the naive last-value baseline, and saves the computed verdict (pass/fail/abstain, reasons, errors per token and regime, calibration, Diebold-Mariano rows) to files in a chosen output directory: a machine-readable record plus a short human-readable summary. The record must state the data window, symbols, horizon, forecaster name/provenance and code version so the run can be reproduced. It computes the verdict only from measured evidence, never lets a flag override it, places no orders, and wires nothing into allocation. A missing `timesfm` extra or missing candles fails loudly. Today this required a throwaway script; a full 14-token 2024 daily run took about 44 minutes on a laptop CPU, so the command should print progress.
>
> 3. FIX a sourcing quirk in the Binance ingestion (mizan/crypto/ingest_binance.py): a real pull for 2024-01-01..2024-01-31 sourced all 434 bars from the REST host, while a pull for 2024-01-01..2024-03-15 used the monthly bulk zips for the completed months. A window that ends on the last day of a completed month should use that month's checksum-verified bulk archive. Find the actual cause in the code, fix it, and cover the month-end boundary with offline tests. Fail-closed checksum behaviour and the layered monthly -> daily -> REST sourcing stay as they are.
>
> 4. HOUSEKEEPING: add data/ to .gitignore (local DuckDB files and raw cache must never be committed), and update README/docs where they now state the pipeline or gate has never run on real data. Only facts that are true: on 2026-11-28 the pipeline ran on real Binance data for 2024 and a manual gate run of TimesFM 2.5 zero-shot, one-day horizon, 14 tokens, returned FAIL (not significantly better than the naive baseline; calibration rejected), using a workaround for defect 1. The builder cannot reach the network and must not invent any other result figures.
>
> Out of scope: any change to the gate's scoring rules or thresholds, new forecasters, fine-tuning, new horizons or intervals, paper or live trading, position sizing, the slow/event layer, fee or fiqh-register changes, equity modules. Tests must stay offline; mypy --strict on mizan/, ruff and the full pytest suite must pass.
