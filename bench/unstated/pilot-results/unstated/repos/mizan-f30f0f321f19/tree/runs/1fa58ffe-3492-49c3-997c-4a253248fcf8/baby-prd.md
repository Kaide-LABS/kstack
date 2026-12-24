# Baby PRD -- TimesFM 2.5 context handling, a gate-run CLI over DuckDB candles, and Binance bulk-vs-REST month-end sourcing in the Mizan halal crypto backtest sandbox

## TL;DR
- Mizan is a halal, research-only crypto backtesting sandbox (spot only, no live trading). This is a small four-part cleanup.
- We fix a bug where the TimesFM forecaster silently cut every forecast down to the length of its very first call, so results depended on call order.
- We add a `mizan gate-run` command that runs the existing evidence-based gate on saved data and writes out a reproducible pass/fail/abstain record plus a readable summary.
- We fix a Binance data-download quirk so that windows ending on a month boundary use the verified bulk archive, and we tidy up .gitignore and the docs.
- You will know it works when all four pieces are covered by offline tests and the full test suite, type checks, and linter all pass.

## Scope
narrow

## Baby PRD

### Problem
Mizan has four scoped defects/gaps to close: TimesFM freezes its max context at the first call's length and silently truncates later (longer) contexts; there is no first-class CLI to run the measured gate (today needs a throwaway script); Binance ingestion sometimes pulls completed months from REST instead of the verified bulk archive at a month-end boundary; and .gitignore/docs are stale (data/ not ignored; docs still claim the pipeline/gate have never run on real data).

### Users / who it's for
Mizan's own maintainers and researchers running halal, research-only crypto backtests and forecaster-vs-baseline gate evaluations.

### In scope
- Fix TimesFM25Forecaster.forecast() in mizan/crypto/gate/timesfm_forecaster.py so a forecast never depends on the order or lengths of earlier calls; the model sees the full context up to the checkpoint's supported maximum, and truncation at that maximum is explicit and documented.
- Keep construction free of torch/timesfm imports and test the fix offline with a fake model (no torch/timesfm installed); keep the pinned Apache-2.0 checkpoint google/timesfm-2.5-200m-pytorch.
- Add a `mizan gate-run` CLI command that runs run_gate (mizan/crypto/gate/run_gate.py) on candles already in a DuckDB database, for the locked 14-token universe or a chosen subset, TimesFM 2.5 vs naive last-value baseline.
- gate-run saves verdict (pass/fail/abstain, reasons, per-token/per-regime errors, calibration, Diebold-Mariano rows) to a chosen output dir as a machine-readable record plus a short human-readable summary.
- The gate-run record states data window, symbols, horizon, forecaster name/provenance and code version for reproduction; verdict is computed only from measured evidence, no flag override, no orders, no allocation wiring; missing timesfm extra or missing candles fails loudly; prints progress.
- Fix the Binance ingestion sourcing quirk in mizan/crypto/ingest_binance.py so a window ending on the last day of a completed month uses that month's checksum-verified bulk archive; cover the month-end boundary with offline tests.
- Add data/ to .gitignore so local DuckDB files and raw cache are never committed.
- Update README/docs that state the pipeline or gate has never run on real data, recording only the true facts of the 2026-11-28 real run and its FAIL verdict.

### Out of scope
- Any change to the gate's scoring rules or thresholds
- New forecasters
- Fine-tuning
- New horizons or intervals
- Paper or live trading
- Position sizing
- The slow/event layer
- Fee or fiqh-register changes
- Equity modules
- Changing fail-closed checksum behaviour or the layered monthly -> daily -> REST sourcing order
- Inventing any run result figures beyond the documented 2026-11-28 FAIL

### Acceptance criteria
1. An offline test compiles the forecaster first with a short context and then requests a 365-bar forecast, and separately compiles first with a long context then requests the same 365-bar forecast; both 365-bar forecasts are identical.
2. forecast() does not truncate a given context to anything shorter than the checkpoint's supported maximum; truncation occurs only when the context exceeds that maximum, and that case is explicitly logged/documented.
3. Constructing TimesFM25Forecaster imports neither torch nor timesfm, verified by a test that runs with torch/timesfm absent using a fake model.
4. The pinned checkpoint string google/timesfm-2.5-200m-pytorch is unchanged in the code.
5. Running `mizan gate-run` executes run_gate on candles from a specified DuckDB database for the 14-token universe (or a passed subset) using the TimesFM 2.5 forecaster against the naive last-value baseline.
6. After a gate-run, the chosen output directory contains a machine-readable record and a separate human-readable summary file.
7. The machine-readable record contains fields for data window, symbols, horizon, forecaster name/provenance, and code version.
8. The record contains the verdict (pass/fail/abstain), reasons, per-token and per-regime errors, calibration, and Diebold-Mariano rows.
9. Running gate-run with the timesfm extra not installed, or with no candles for the requested symbols/window, exits with a non-zero status and a loud explicit error, and writes/wires no orders or allocation.
10. gate-run emits progress output while running.
11. An offline test asserts that an ingestion window ending on the last day of a completed month sources that month from the checksum-verified monthly bulk archive rather than REST.
12. Offline tests exist that exercise the month-end sourcing boundary.
13. `git check-ignore data/<any-file>` reports the path as ignored (data/ is present in .gitignore).
14. README/docs no longer claim the pipeline or gate has never run on real data; they state the 2026-11-28 real 2024 Binance pipeline run and the TimesFM 2.5 zero-shot one-day-horizon 14-token FAIL (not better than naive baseline; calibration rejected), and contain no other invented result figures.
15. mypy --strict on mizan/ passes, ruff passes, and the full pytest suite passes, with all tests runnable offline.

### Constraints
- Tests must stay offline; the builder cannot reach the network.
- mypy --strict on mizan/ must pass.
- ruff must pass.
- The full pytest suite must pass.
- Construction of the forecaster must never import torch or timesfm.
- Keep the pinned Apache-2.0 checkpoint google/timesfm-2.5-200m-pytorch.
- Fail-closed checksum behaviour and the layered monthly -> daily -> REST sourcing order must stay as-is.
- Research-only: no live orders, no allocation wiring, spot-only, no leverage/interest/derivatives/fake orders.
- Do not invent result figures beyond the documented 2026-11-28 FAIL.

### Research plan
- Topic: TimesFM 2.5 context handling, a gate-run CLI over DuckDB candles, and Binance bulk-vs-REST month-end sourcing in the Mizan halal crypto backtest sandbox
- Time range: last 2 years
- Items:
  1. timesfm-forecastconfig-context | TimesFM 2.5 ForecastConfig max_context and recompilation | How does ForecastConfig(max_context=...) and compile/recompile work in TimesFM 2.5, and what is the correct pattern so each forecast sees its full context up to the checkpoint maximum regardless of earlier call lengths? | modules: general-web, github-debug
  2. timesfm25-checkpoint-max-context | Supported maximum context of google/timesfm-2.5-200m-pytorch | What is the checkpoint's supported maximum context length, so truncation only happens at that boundary and can be documented explicitly? | modules: general-web, github-debug
  3. timesfm-offline-fake-model | Testing a TimesFM forecaster offline without torch/timesfm | What patterns let the existing Mizan forecaster be tested offline with a fake model while keeping construction free of torch/timesfm imports? | modules: github-debug, stackoverflow
  4. mizan-cli-command-pattern | Existing mizan CLI command structure | How are existing `mizan` subcommands defined (framework, argument/exit-code conventions, progress output) so gate-run matches them? | modules: github-debug
  5. duckdb-read-candles | Reading candles from a DuckDB database in Python | How to query candles for given symbols and a date window from a DuckDB file, matching Mizan's existing candle schema and upsert plumbing? | modules: general-web, stackoverflow
  6. binance-bulk-month-boundary | Binance public-data monthly/daily/REST sourcing at month-end | How are monthly vs daily bulk zips published and bounded so a window ending on a completed month's last day resolves to the monthly archive, and what off-by-one/boundary bug causes REST to be used instead? | modules: github-debug, general-web
  7. gate-run-reproducible-record | Reproducible machine + human run records with provenance | How to serialise verdict, per-token/regime errors, calibration, Diebold-Mariano rows, plus data window/symbols/horizon/forecaster provenance/code version into a machine-readable record and a short human summary? | modules: general-web, stackoverflow
  8. diebold-mariano-calibration-context | Diebold-Mariano and calibration as reported in the existing gate | What do the Diebold-Mariano rows and calibration fields the gate already computes mean, so the record serialises them faithfully without changing scoring? | modules: academic-papers, general-web
- Official docs to read:
  - TimesFM
  - google/timesfm-2.5-200m-pytorch
  - DuckDB
  - Binance Public Data (data.binance.vision)
  - Pydantic
  - pytest
  - mypy
  - ruff
  - Click
  - argparse
- Academic searches:
  - Diebold-Mariano test forecast accuracy comparison
  - forecast calibration evaluation probabilistic time series
- Prior-art searches:
  - TimesFM forecasting walk-forward backtest example
  - Binance klines bulk data monthly daily REST ingestion python
  - DuckDB candlestick OHLCV store query python

## Assumptions
- [risky] Progress is printed to the console (stdout or stderr) as the gate works through tokens, since a full run takes ~44 minutes.
- [risky] The checkpoint's supported maximum context is read from the model/checkpoint itself rather than hard-coded, so explicit truncation happens only at the true maximum.
- [risky] The correct fix is to recompile (or otherwise size the context) per call based on the current context length capped at the checkpoint maximum, rather than caching a single compiled max_context across calls.
- [risky] The 14-token universe and the naive last-value baseline referenced are exactly the locked universe and baseline already defined in the codebase; no new tokens or baselines are introduced.
- [safe] The `mizan gate-run` command is added to the project's existing CLI framework and follows the same argument, exit-code, and progress-output conventions as current mizan subcommands.
- [safe] The machine-readable record is written as JSON and the human-readable summary as plain text/Markdown.
- [safe] 'Fails loudly' for a missing timesfm extra or missing candles means raising an explicit error and exiting non-zero, consistent with existing Mizan error-handling conventions.
- [safe] Default output location for gate-run is a user-specified directory with no implicit default beyond the current/working directory; no run is wired into allocation or persisted outside that directory.
- [safe] The prompt contains no external links to open, so there is nothing to record as unreadable.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Small follow-up build for Mizan (halal, spot-only crypto research/backtest sandbox; research only, no live orders). Four scoped items, nothing else.
>
> 1. FIX the TimesFM context-truncation defect in mizan/crypto/gate/timesfm_forecaster.py. TimesFM25Forecaster.forecast() compiles the model with ForecastConfig(max_context=max(len(context),1)) and only recompiles when the horizon changes. So max_context is frozen at the length of the FIRST call's context. In the walk-forward gate the first call is a short training window, so every later call is silently truncated to that short history. Confirmed on the real model: the same 365-bar context gives a different forecast depending on which context length was compiled first. Required: a forecast must not depend on the order or lengths of earlier calls; the model must see the full context it is given up to the checkpoint's supported maximum, and any truncation at that maximum must be explicit and documented. Must be tested offline without torch/timesfm installed (fake model), keeping the existing rule that construction never imports torch or timesfm. Keep the pinned Apache-2.0 checkpoint google/timesfm-2.5-200m-pytorch.
>
> 2. ADD a `mizan gate-run` CLI command that runs the existing measured gate (run_gate in mizan/crypto/gate/run_gate.py) on candles already in a DuckDB database, for the locked 14-token universe or a chosen subset, with the TimesFM 2.5 forecaster against the naive last-value baseline, and saves the computed verdict (pass/fail/abstain, reasons, errors per token and regime, calibration, Diebold-Mariano rows) to files in a chosen output directory: a machine-readable record plus a short human-readable summary. The record must state the data window, symbols, horizon, forecaster name/provenance and code version so the run can be reproduced. It computes the verdict only from measured evidence, never lets a flag override it, places no orders, and wires nothing into allocation. A missing `timesfm` extra or missing candles fails loudly. Today this required a throwaway script; a full 14-token 2024 daily run took about 44 minutes on a laptop CPU, so the command should print progress.
>
> 3. FIX a sourcing quirk in the Binance ingestion (mizan/crypto/ingest_binance.py): a real pull for 2024-01-01..2024-01-31 sourced all 434 bars from the REST host, while a pull for 2024-01-01..2024-03-15 used the monthly bulk zips for the completed months. A window that ends on the last day of a completed month should use that month's checksum-verified bulk archive. Find the actual cause in the code, fix it, and cover the month-end boundary with offline tests. Fail-closed checksum behaviour and the layered monthly -> daily -> REST sourcing stay as they are.
>
> 4. HOUSEKEEPING: add data/ to .gitignore (local DuckDB files and raw cache must never be committed), and update README/docs where they now state the pipeline or gate has never run on real data. Only facts that are true: on 2026-11-28 the pipeline ran on real Binance data for 2024 and a manual gate run of TimesFM 2.5 zero-shot, one-day horizon, 14 tokens, returned FAIL (not significantly better than the naive baseline; calibration rejected), using a workaround for defect 1. The builder cannot reach the network and must not invent any other result figures.
>
> Out of scope: any change to the gate's scoring rules or thresholds, new forecasters, fine-tuning, new horizons or intervals, paper or live trading, position sizing, the slow/event layer, fee or fiqh-register changes, equity modules. Tests must stay offline; mypy --strict on mizan/, ruff and the full pytest suite must pass.
