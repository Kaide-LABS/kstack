# Baby PRD -- TimesFM 2.5 fixed-context compilation, DuckDB-backed gate CLI design, and Binance data.vision month-end bulk sourcing for a halal spot-crypto backtest sandbox

## TL;DR
- Mizan is a research-only, halal spot-crypto backtest sandbox (no live trading). This is a small four-part cleanup build.
- It fixes a bug where the TimesFM forecaster got stuck using the length of its very first call, so later forecasts were silently cut short.
- It adds a `mizan gate-run` command that runs the existing quality gate over stored candle data and saves a reproducible pass/fail report plus a readable summary, printing progress.
- It fixes a data-download quirk so month-ending windows use the verified bulk archive, and it tidies up git ignores and docs.
- You will know it works when mypy --strict, ruff and the full offline test suite all pass, and the new command produces the saved verdict files.

## Scope
narrow

## Baby PRD

### Problem
Mizan's TimesFM forecaster freezes its context length at the first call's size, silently truncating later forecasts; running the measured gate requires a throwaway script; Binance ingestion sometimes uses REST instead of the verified monthly bulk archive for month-ending windows; and the repo ignores/docs are out of date (data/ not ignored, docs claim the pipeline/gate never ran on real data).

### Users / who it's for
Mizan's own developers/researchers running halal spot-crypto forecasting experiments and the walk-forward gate locally; not end traders.

### In scope
- Fix TimesFM25Forecaster.forecast() in mizan/crypto/gate/timesfm_forecaster.py so a forecast never depends on the order or lengths of earlier calls: the model sees the full given context up to a supported maximum, and any truncation at that maximum is explicit and documented.
- Implement the person's decided fix: compile ONCE at a fixed context ceiling, recompiling only when the horizon changes, rather than once per call sized to that call's context.
- Derive the ceiling from the model/checkpoint's supported maximum where available; if a smaller fixed ceiling is chosen for runtime reasons it must be explicit, documented, and cut nothing silently.
- If research shows a fixed ceiling changes forecasts relative to exact-length compilation or costs materially more runtime than per-call recompilation, deviate and record the evidence.
- Keep construction free of torch/timesfm imports; test the fix offline with a fake model (no torch/timesfm installed).
- Keep the pinned Apache-2.0 checkpoint google/timesfm-2.5-200m-pytorch.
- Add a `mizan gate-run` CLI command that runs the existing run_gate (mizan/crypto/gate/run_gate.py) on candles already in a DuckDB database, for the locked 14-token universe or a chosen subset, with the TimesFM 2.5 forecaster against the naive last-value baseline.
- Save the computed verdict (pass/fail/abstain, reasons, per-token/per-regime errors, calibration, Diebold-Mariano rows) to a chosen output directory as a machine-readable record plus a short human-readable summary.
- The record must state the data window, symbols, horizon, forecaster name/provenance and code version so the run is reproducible.
- The command computes the verdict only from measured evidence, never lets a flag override it, places no orders, wires nothing into allocation, and fails loudly on a missing timesfm extra or missing candles.
- The command prints progress (a full 14-token 2024 daily run takes ~44 min on laptop CPU).
- Fix the Binance ingestion sourcing quirk in mizan/crypto/ingest_binance.py so a window ending on the last day of a completed month uses that month's checksum-verified monthly bulk archive; find and fix the actual cause.
- Cover the month-end boundary with offline tests; keep fail-closed checksum behaviour and the layered monthly -> daily -> REST sourcing unchanged.
- Add data/ to .gitignore so local DuckDB files and raw cache are never committed.
- Update README/docs that state the pipeline or gate has never run on real data, using only the true facts: on 2026-11-28 the pipeline ran on real Binance data for 2024, and a manual zero-shot TimesFM 2.5 gate run (one-day horizon, 14 tokens) returned FAIL (not significantly better than naive baseline; calibration rejected), using a workaround for defect 1.

### Out of scope
- Any change to the gate's scoring rules or thresholds
- New forecasters
- Fine-tuning
- New horizons or intervals
- Paper or live trading, order placement, authenticated endpoints, API keys, or accounts
- Position sizing
- The slow/event layer
- Fee or fiqh-register changes
- Equity modules
- Inventing any result figures beyond the stated true facts (the builder cannot reach the network)

### Acceptance criteria
1. With a fake TimesFM model (torch/timesfm not installed), calling forecast() with a short context then a 365-bar context returns the same forecast for the 365-bar context as calling it with the 365-bar context first.
2. Constructing TimesFM25Forecaster imports neither torch nor timesfm (verifiable by patching/asserting the import machinery in an offline test).
3. The forecaster compiles the model only once for a given horizon and recompiles only when the horizon changes (verifiable by counting compile calls on the fake model across varied context lengths).
4. The fixed context ceiling is read from the model/checkpoint's supported maximum when available, or, if a smaller ceiling is used, it is a named documented constant; a context longer than the ceiling is truncated via an explicit, documented code path (not silently).
5. The checkpoint identifier google/timesfm-2.5-200m-pytorch remains pinned and unchanged in the code.
6. Running `mizan gate-run` against a DuckDB database with candles for a chosen subset writes both a machine-readable record file and a human-readable summary file into the chosen output directory.
7. The machine-readable record contains the data window, symbols, horizon, forecaster name/provenance, and code version.
8. The record's verdict field is pass, fail, or abstain and includes reasons, per-token and per-regime errors, calibration, and Diebold-Mariano rows.
9. Running `mizan gate-run` when the timesfm extra is not installed exits with a loud non-zero error rather than a silent/degraded run.
10. Running `mizan gate-run` when required candles are absent from the database exits with a loud non-zero error.
11. `mizan gate-run` emits progress output to the console during the run.
12. An offline test shows an ingestion window ending on the last day of a completed month sources that month's bars from the monthly bulk archive path (not REST).
13. An offline test shows a window ending on the last day of a completed month triggers checksum verification of the monthly bulk zip.
14. data/ is listed in .gitignore and `git check-ignore data/somefile.duckdb` reports it ignored.
15. README/docs no longer state the pipeline or gate has never run on real data, and the updated text matches exactly the stated true facts (2024 real Binance pipeline run; manual zero-shot TimesFM 2.5 one-day 14-token gate run returned FAIL) with no additional invented figures.
16. mypy --strict on mizan/ reports no errors.
17. ruff reports no errors.
18. The full pytest suite passes with no network access and without torch/timesfm installed.

### Constraints
- Python; existing Mizan codebase and CLI conventions.
- Research-only sandbox: spot only, no leverage/interest/derivatives, no live or paper orders, no allocation wiring.
- Tests must stay offline (no network); construction must never import torch or timesfm.
- mypy --strict on mizan/, ruff, and the full pytest suite must all pass.
- Builder has no network access and must not invent result figures beyond the stated true facts.
- Keep pinned Apache-2.0 checkpoint google/timesfm-2.5-200m-pytorch.
- Preserve fail-closed checksum behaviour and the layered monthly -> daily -> REST sourcing.
- Locked 14-token USDT-quoted universe; 1d interval; one-day horizon context unchanged.

### Research plan
- Topic: TimesFM 2.5 fixed-context compilation, DuckDB-backed gate CLI design, and Binance data.vision month-end bulk sourcing for a halal spot-crypto backtest sandbox
- Time range: last 3 years
- Items:
  1. timesfm-25-context-config | TimesFM 2.5 ForecastConfig and supported max context | What max_context does the google/timesfm-2.5-200m-pytorch checkpoint support, how is ForecastConfig/compile used, and does compiling at a fixed ceiling change forecasts versus exact-length compilation? | modules: general-web, github-debug, stackoverflow
  2. timesfm-compile-cost | TimesFM recompilation runtime cost | What is the runtime cost of recompiling TimesFM per call versus compiling once at a fixed ceiling, to justify the chosen fix across thousands of walk-forward calls? | modules: general-web, github-debug
  3. timesfm-offline-fake-model | Testing TimesFM wrappers offline without torch/timesfm | What patterns let a forecaster be unit-tested with a fake model while guaranteeing construction never imports torch or timesfm? | modules: github-debug, stackoverflow
  4. duckdb-candle-reads | DuckDB candle querying patterns | How should the gate-run CLI efficiently read OHLCV candles for a symbol subset and window from an existing DuckDB database? | modules: general-web, stackoverflow
  5. diebold-mariano-gate-record | Diebold-Mariano and forecast-gate record design | What fields and serialisation make a forecast-evaluation verdict (DM rows, calibration, per-regime errors) reproducible and machine-readable? | modules: general-web, academic-papers
  6. binance-vision-monthly-boundary | Binance data.vision monthly vs daily bulk availability | When does data.binance.vision publish a month's monthly bulk zip and how to detect a window ending on the last day of a completed month so monthly archives (not REST) are used? | modules: general-web, github-debug
  7. python-cli-progress | CLI progress reporting for long runs | How does Mizan's existing CLI structure commands, and what is the idiomatic way to print progress for a ~44-minute run? | modules: general-web, stackoverflow
  8. code-version-provenance | Capturing code version for reproducibility | How to record a reliable code version (git describe/commit, package version) in an output record without requiring network access? | modules: general-web, stackoverflow
- Official docs to read:
  - TimesFM
  - google/timesfm-2.5-200m-pytorch
  - PyTorch
  - DuckDB
  - Binance Public Data (data.binance.vision)
  - pytest
  - mypy
  - ruff
  - Pydantic
- Academic searches:
  - Diebold-Mariano test forecast accuracy comparison
  - TimesFM zero-shot time series foundation model forecasting
  - forecast calibration reliability evaluation time series
- Prior-art searches:
  - TimesFM pytorch forecaster wrapper ForecastConfig max_context
  - walk-forward forecast gate Diebold-Mariano python
  - binance data vision monthly daily klines downloader checksum python

## Assumptions
- [risky] The fixed context ceiling will be taken from the TimesFM 2.5 checkpoint's documented supported maximum (expected ~1024/2048 bars); if that is unavailable in code, a named documented constant is used.
- [risky] The `mizan gate-run` command takes options for the DuckDB database path, output directory, token subset, and data window, defaulting to the full locked 14-token universe when no subset is given.
- [risky] Progress is printed as periodic per-token/per-step status lines to stdout (stderr for logging), not a graphical progress bar dependency.
- [risky] The Binance month-end quirk's root cause is an off-by-one or inclusive/exclusive boundary in the month-completed check that treats a window ending on the month's last day as not-yet-complete; the actual cause will be confirmed by reading the code.
- [safe] The machine-readable gate record is written as JSON and the human-readable summary as Markdown or plain text, matching Mizan's existing report conventions.
- [safe] 'Code version' recorded in the run record is the git commit hash (or package version when git is unavailable), captured without network access.
- [safe] The new CLI command is wired into Mizan's existing CLI entry point/subcommand framework rather than introducing a new CLI library.
- [safe] The horizon used by gate-run is the existing one-day horizon; no new horizon parameter is exposed beyond what run_gate already supports.
- [safe] Any links or external references in the prompt that the builder cannot open are not guessed at; only on-disk code and offline knowledge are used.
- [safe] 'Abstain' is an existing verdict state produced by run_gate and is surfaced as-is by the CLI without new logic to decide it.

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
