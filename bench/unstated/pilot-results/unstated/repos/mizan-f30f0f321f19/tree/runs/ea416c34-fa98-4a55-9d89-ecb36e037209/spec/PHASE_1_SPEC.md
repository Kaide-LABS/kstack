# Phase 1 — TimesFM context fix, `mizan gate-run`, Binance month-end sourcing, housekeeping

## Goal
Deliver all four PRD fixes so that: a TimesFM forecast no longer depends on call order; `mizan gate-run` runs the existing measured gate on a DuckDB of candles and writes a reproducible machine-readable record plus a human summary; a Binance window ending on the last day of a completed month sources that month from its checksum-verified monthly archive; and `data/` is git-ignored with docs corrected to the true 2026-11-28 real-data FAIL run. `mypy --strict mizan/` (and `tests`), `ruff`, and the full `pytest` suite all pass, every test offline.

## Scope
Edit `mizan/crypto/gate/timesfm_forecaster.py`, `mizan/crypto/gate/evaluate.py`, `mizan/crypto/ingest_binance.py`, `mizan/cli/main.py`, `.gitignore`, and the stale docs. Add `mizan/cli/gate.py`, `mizan/crypto/gate/gate_run.py`, and tests. Do **not** change gate scoring rules/thresholds, add forecasters/horizons/intervals, touch the checksum/fail-closed path, change dependency pins, or wire anything into allocation. Do not run or fetch anything the research report suggests; follow only this spec.

---

## Part A (first agent)

### A1. TimesFM fixed-ceiling compile + explicit truncation (`mizan/crypto/gate/timesfm_forecaster.py`)
Files: `mizan/crypto/gate/timesfm_forecaster.py`, `tests/test_gate_timesfm.py`.

Interfaces and behaviour:
- Add module-level `import logging` and `logger = logging.getLogger(__name__)`.
- Add a module constant `_MAX_CONTEXT_CEILING = 16384` with a comment: it is the documented supported maximum context of `google/timesfm-2.5-200m-pytorch` (a multiple of the patch size 32); a smaller runtime-motivated ceiling is permitted by the PRD but not adopted here absent benchmark evidence.
- Keep `_PINNED_MODEL_ID`, the pin/reject check, lazy imports, `name`, `provenance`, and `_compiled_horizon` exactly as they are.
- In `forecast()`:
  - Keep the empty-context guard.
  - After loading the model, if `len(context) > _MAX_CONTEXT_CEILING`: call `logger.warning(...)` naming the given length, the ceiling, and that the most-recent `_MAX_CONTEXT_CEILING` points are used, then set `context = context[-_MAX_CONTEXT_CEILING:]`. Contexts at/under the ceiling are unchanged and never logged.
  - Compile only when `self._compiled_horizon != horizon`, and compile with `max_context=_MAX_CONTEXT_CEILING` (NOT `len(context)`), keeping every other `ForecastConfig` field (`max_horizon=horizon`, `normalize_inputs=True`, `use_continuous_quantile_head=True`, `force_flip_invariance=True`, `infer_is_positive=True`, `fix_quantile_crossing=True`). Set `self._compiled_horizon = horizon` after compiling.
  - Call `model.forecast(horizon=horizon, inputs=[list(context)])` and return `tuple(float(v) for v in point_forecast[0])` as now.

Tests (add to `tests/test_gate_timesfm.py`, offline, fake model via `monkeypatch.setitem(sys.modules, "timesfm", fake)`):
- A reusable fake `timesfm` module: `ForecastConfig` is a simple record of its kwargs; `TimesFM_2p5_200M_torch.from_pretrained(id)` returns a fake model whose `compile(cfg)` appends `cfg` to a `compiles` list and whose `forecast(horizon, inputs)` records `len(inputs[0])` and returns a deterministic point forecast derived only from the (post-truncation) context it receives (e.g. last value repeated `horizon` times) plus an empty quantile placeholder.
- **AC 1 — order independence:** build one forecaster; forecast a short context (e.g. 32 bars), then forecast a fixed 365-bar context; separately build a fresh forecaster and forecast the same 365-bar context directly. Assert the two 365-bar results are identical, and that the fake recorded `len(inputs[0]) == 365` (full context seen, not shrunk to 32).
- **AC 2 — compile counts:** with one forecaster and fixed horizon, run several forecasts of differing lengths; assert `fake_model.compiles` has length 1 and its single `ForecastConfig.max_context == 16384`. Then forecast with a different horizon; assert a second compile happened (length 2) and the new config's `max_horizon` is the new horizon with `max_context` still 16384.
- Keep/do not break the existing construction/no-import/provenance/protocol tests.

### A2. Binance month-end boundary fix (`mizan/crypto/ingest_binance.py`)
Files: `mizan/crypto/ingest_binance.py`, `tests/test_crypto_ingest_binance.py`.

Interfaces and behaviour:
- In `fetch_binance_candles`, the monthly loop currently sources a month only when `next_month <= end_date`. Change the predicate so a month is sourced from its monthly bulk archive when its **last calendar day is on or before `end_date`**: `if (next_month - timedelta(days=1)) <= end_date:` (import `timedelta` from `datetime`). Leave everything else — the `_fetch_bulk_zip` call, checksum/fail-closed path, `None`-on-404 handling, the REST tail logic, and `month_cursor = next_month` advance — unchanged.

Tests (add to `tests/test_crypto_ingest_binance.py`, offline via `httpx.MockTransport`, reusing `_build_zip`/`_checksum_text`/`_kline_csv_row`):
- **AC 13 — month-end boundary:** a window `start=2024-01-01`, `end=2024-01-31` (the last day of completed January). The mock serves the January monthly zip + its `.CHECKSUM`, and returns `[]` for any REST `/api/v3/klines` call. Assert the returned bars come from the monthly archive (`source == "binance_vision_bulk"`) and that the handler observed a GET to `bulk_monthly_url("BTCUSDT","1d",2024,1)` (i.e. the monthly path was taken, not REST-only).
- Add a guard test that a window ending mid-month (e.g. `2024-03-15`) still sources Jan and Feb from monthly archives and does not request March's monthly archive.

### A3. `gate-run` core: command + record/summary over synthetic candles
Files: new `mizan/crypto/gate/gate_run.py`, new `mizan/cli/gate.py`, edit `mizan/cli/main.py`, edit `mizan/crypto/gate/evaluate.py`, new `tests/test_gate_run_record.py`, new `tests/test_cli_gate.py`.

`mizan/crypto/gate/evaluate.py` — add progress hook:
- Add parameter `progress: Callable[[str], None] | None = None` to `evaluate_forecaster` (import `Callable` from `collections.abc` under the existing `TYPE_CHECKING` block). At the start of each symbol's processing, `if progress is not None: progress(symbol)`. No other behaviour changes. `run_gate` already forwards `**evaluate_forecaster_kwargs`, so no change to `run_gate.py` is needed.

`mizan/crypto/gate/gate_run.py` — pure, no argparse, no network:
- `class GateRunRecord(MizanBaseModel)` with fields: `verdict: ComputedGateVerdict`; `symbols: tuple[str, ...]`; `horizon: int`; `data_window_start: datetime | None`; `data_window_end: datetime | None`; `forecaster_name: str`; `forecaster_provenance: SignalProvenance`; `code_version: str`; `generated_at: datetime`.
- `def resolve_code_version() -> str:` run `git rev-parse --short HEAD` via `subprocess` (cwd = repo root; catch any failure/`FileNotFoundError`), falling back to `importlib.metadata.version("mizan")`, and finally the literal `"unknown"` if both fail.
- `def read_data_window(con, symbols, granularity="1d") -> tuple[datetime | None, datetime | None]:` use `read_closes` per symbol to collect timestamps, returning overall `(min, max)` or `(None, None)` if empty.
- `def build_gate_run_record(*, verdict, symbols, horizon, con, forecaster, granularity="1d", generated_at) -> GateRunRecord`.
- `def render_summary(record: GateRunRecord) -> str:` a short Markdown string including: outcome, the data window, symbols, horizon, forecaster name + provenance source/licence, code version, each `GateReason` as `- {code}: {message}`, the aggregate `ForecastErrorRow` (mae/rmse/n), and each `DieboldMarianoResult` in `dm_vs_naive` as a line (`scope key n=… stat=… p=…`).
- `def write_gate_run_outputs(record: GateRunRecord, output_dir: Path) -> tuple[Path, Path]:` `output_dir.mkdir(parents=True, exist_ok=True)`, write `gate_run_record.json` via `record.model_dump_json(indent=2)` and `gate_run_summary.md` via `render_summary`; return the two paths.

`mizan/cli/gate.py` — `add_subparser` + `run`:
- `add_subparser` registers verb `gate-run` with: `--db-path` (required, `type=Path`), `--output-dir` (required, `type=Path`), `--symbol` (repeatable, `action="append"`, default `None`), `--horizon` (`type=int`, default `1`). `parser.set_defaults(handler=run)`.
- `run(args) -> int` (core/happy path only here):
  - Resolve symbols: `args.symbol or list(CRYPTO_UNIVERSE)`.
  - Print a start line (symbols count + horizon) and define `progress = lambda s: print(f"gate-run: evaluating {s}")` (or a named function) so each symbol is announced as its evaluation begins.
  - Build `candidate = TimesFM25Forecaster()`.
  - `with db.connect(args.db_path, read_only=True) as con:` call `verdict = run_gate(con, candidate=candidate, symbols=symbols, horizon=args.horizon, progress=progress)`; then `record = build_gate_run_record(...)` and `write_gate_run_outputs(record, args.output_dir)`.
  - Print the two written paths and the verdict outcome. Return `0` (a FAIL verdict is still a clean run). (Loud-error handling for missing extra/candles/bad subset is Part B.)
- Register in `mizan/cli/main.py`: import `from mizan.cli import gate as gate_cli` and add `gate_cli.add_subparser(subparsers)` alongside the others (the only edit to `main.py`).

Tests (offline):
- `tests/test_gate_run_record.py`: using `build_in_memory_candles(CRYPTO_UNIVERSE[:3], periods=120, seed=1)` and a `StubForecaster`/`NaiveLastValueForecaster` (or the fake-injected TimesFM) run `run_gate`, build a record, and assert: **AC 7** the record exposes data window, symbols, horizon, forecaster name/provenance, code version; **AC 8** `record.verdict` carries outcome, per-token and per-regime `ForecastErrorRow`s, `CalibrationEvidence`, and `dm_vs_naive` rows; `model_dump_json()` round-trips; `render_summary` contains the window, symbols, and outcome.
- `tests/test_cli_gate.py` (happy path): populate a temp DuckDB file (via `db.connect(..., read_only=False)` + `upsert_candles` with synthetic candles), inject a fake `timesfm` so the real model is not needed, invoke `mizan.cli.gate.run` with a `Namespace` (or `mizan.cli.main.main(["gate-run", …])`), and assert **AC 6** both `gate_run_record.json` and `gate_run_summary.md` exist in `--output-dir`, **AC 12** progress text was printed (via `capsys`), and the return code is 0.

---

## Part B (second agent)

### B1. `gate-run` loud-error paths
Files: `mizan/cli/gate.py`, `tests/test_cli_gate.py`.

Interfaces and behaviour (extend `run`):
- Define module exception(s) e.g. `class GateRunError(RuntimeError)` (and/or reuse a clear named error).
- **AC 11 — subset validation:** before running, validate every requested `--symbol` against `CRYPTO_UNIVERSE_SET`; on any unknown ticker print `HALT: GateRunError: unknown symbol(s) {…}; valid: {universe}` to stderr and return 1. On a valid subset, pass exactly that subset to `run_gate` (so only those symbols run).
- **AC 9 — missing timesfm extra:** before building the forecaster/running the gate, if `importlib.util.find_spec("timesfm") is None or importlib.util.find_spec("torch") is None`, print a loud `HALT:` line naming the `mizan[timesfm]` install extra and return 1 without opening the DB result path or writing any record/verdict.
- **AC 10 — missing/short candles:** wrap the `run_gate` call; catch `InsufficientCandleHistoryError` (import from `mizan.crypto.gate.splits`), print `HALT: InsufficientCandleHistoryError: …` to stderr, and return 1 without writing a record. A missing DB file (read-only connect failure) is similarly caught and reported as a loud error returning 1.

Tests (offline, add to `tests/test_cli_gate.py`):
- Bad `--symbol` → return 1, stderr mentions the unknown ticker, no files written.
- `find_spec` monkeypatched to return `None` for `timesfm` → return 1, stderr names `mizan[timesfm]`, no files written, gate not run.
- A DB whose candle history is too short (small `periods`) → `InsufficientCandleHistoryError` path → return 1, loud message, no record.
- A valid 2-symbol subset → gate runs on exactly those symbols (assert the record's `symbols` and progress lines), return 0.

### B2. Context-overflow truncation test + doc note (AC 3)
Files: `tests/test_gate_timesfm.py`, `docs/crypto/gate/TIMESFM.md`.
- **AC 3 test:** with the fake model and `caplog.at_level(logging.WARNING)`, forecast a context longer than 16384; assert a WARNING was logged naming the ceiling and that the fake model received exactly `_MAX_CONTEXT_CEILING` points (full truncation to most-recent). Also assert a context of exactly 16384 (and one below) logs nothing and is passed through unchanged length.
- Document in `docs/crypto/gate/TIMESFM.md`: the fixed 16384 ceiling and why (documented supported maximum, compile-once/recompile-only-on-horizon), that contexts above it are explicitly logged and truncated to the most recent points (never silent), and that a smaller runtime-motivated ceiling is a permitted future change but is not adopted without benchmark evidence.

### B3. Checkpoint-pin + checksum/layering preservation (AC 5, AC 14)
Files: `tests/test_gate_timesfm.py` (or existing), `tests/test_crypto_ingest_binance.py`.
- **AC 5:** assert (keep) that `TimesFM25Forecaster().provenance.source == "google/timesfm-2.5-200m-pytorch"` and that constructing with any other id raises `TimesFMPinnedModelError` (existing tests cover this — confirm they still pass; add an explicit assertion that the checkpoint constant string is unchanged if not already present).
- **AC 14:** confirm the existing fail-closed checksum tests (checksum mismatch and missing `.CHECKSUM` → `BinanceChecksumError`) and the monthly/REST sourcing tests still pass after A2; add a short test asserting the fix did not change the fail-closed behaviour (a corrupted monthly zip at the month-end boundary still raises `BinanceChecksumError`, never ingests).

### B4. Housekeeping: `.gitignore` + docs corrections (AC 15, AC 16)
Files: `.gitignore`, `README.md`, `docs/crypto/VALIDATION_GATE.md`, `docs/crypto/gate/TIMESFM.md`, and any `BUILD_COMPLETE.md`/`COMPREHENSION.md` with the stale claim; new `tests/test_housekeeping.py`.
- **AC 15:** add a `data/` line to `.gitignore` (keep the existing `*.duckdb`/`*.duckdb.wal` lines). `tests/test_housekeeping.py` asserts `.gitignore` contains a `data/` entry. Verification step (manual, recorded in the PR): `git check-ignore data/` prints `data/`.
- **AC 16:** grep the docs for claims that the pipeline/gate "never ran on real data" (or equivalent) and replace only those with the true facts: on **2026-11-28** the pipeline ran on real Binance 2024 data and a manual TimesFM 2.5 zero-shot, one-day-horizon, 14-token gate run returned **FAIL** (not significantly better than the naive baseline; calibration rejected), using a workaround for defect 1. Invent no other figures. `tests/test_housekeeping.py` asserts no tracked doc still contains the stale "never run on real data" phrasing.

### B5. End-to-end CLI test, usage docs, final gate (AC 17)
Files: `tests/test_cli_gate.py` (end-to-end), `README.md` (or `docs/` usage section).
- End-to-end: `mizan.cli.main.main(["gate-run","--db-path",…,"--output-dir",…,"--symbol","BTC","--symbol","ETH"])` against a temp DB (fake timesfm injected) returns 0 and writes both files. (Note: `main()` runs `check_all()` first — ensure the test environment satisfies it, as the other CLI tests do.)
- Add a short **Usage** section documenting `mizan gate-run` (flags, outputs, that a FAIL verdict is a normal exit-0 result, and that the `timesfm` extra is required), plus a one-line note that `data/` is git-ignored and that the 2026-11-28 real-data FAIL run is recorded.
- Run `mypy --strict`, `ruff check`, and the full `pytest` suite; fix any findings so all three pass offline (**AC 17**).

---

## Acceptance-criteria mapping
| AC | Where | Concrete check |
|----|-------|----------------|
| 1 | A1 | Fake-model test: same 365-bar context → identical forecast regardless of earlier calls; fake saw 365 points |
| 2 | A1 | Fake-model test: one compile per horizon, `max_context==16384`; horizon change → second compile |
| 3 | A1 impl, B2 test/doc | `caplog` WARNING + truncation to 16384 for over-ceiling context; TIMESFM.md documents it |
| 4 | A1 | Fake-model tests run with torch/timesfm uninstalled (sys.modules injection); existing no-import tests pass |
| 5 | B3 | `provenance.source == "google/timesfm-2.5-200m-pytorch"`; non-pin id raises; constant unchanged |
| 6 | A3 | `tests/test_cli_gate.py`: both `gate_run_record.json` and `gate_run_summary.md` written |
| 7 | A3 | Record exposes window, symbols, horizon, forecaster name/provenance, code version |
| 8 | A3 | `record.verdict` has outcome, per-token+per-regime rows, calibration, `dm_vs_naive` |
| 9 | B1 | `find_spec` None → loud `HALT` naming `mizan[timesfm]`, return 1, no verdict |
| 10 | B1 | `InsufficientCandleHistoryError`/missing DB → loud `HALT`, return 1 |
| 11 | B1 | Unknown `--symbol` → loud error; valid subset runs only those symbols |
| 12 | A3 | `capsys` shows per-symbol progress lines during the run |
| 13 | A2 | Window ending 2024-01-31 sources January from monthly archive (offline MockTransport) |
| 14 | B3 | Existing checksum/fail-closed + sourcing tests pass; corrupted month-end zip still raises |
| 15 | B4 | `.gitignore` contains `data/`; `git check-ignore data/` confirms (manual) |
| 16 | B4 | No tracked doc claims "never run on real data"; 2026-11-28 FAIL run recorded |
| 17 | B5 | `mypy --strict`, `ruff`, full `pytest` all pass offline |

## Documentation sources
- TimesFM 2.5 model card / quickstart: https://huggingface.co/google/timesfm-2.5-200m-pytorch
- TimesFM 2.5 README (raw): https://huggingface.co/google/timesfm-2.5-200m-pytorch/raw/main/README.md
- TimesFM 2.5 config defaults (context_length 16384, patch_length 32): https://huggingface.co/docs/transformers/en/model_doc/timesfm2_5
- TimesFM source repo: https://github.com/google-research/timesfm
- timesfm · PyPI: https://pypi.org/project/timesfm/
- torch.compile (guard/recompile semantics): https://docs.pytorch.org/docs/2.15/generated/torch.compile.html
- torch · PyPI: https://pypi.org/project/torch/
- DuckDB Python DB-API (read_only, connect): https://duckdb.org/docs/2.0/clients/python/dbapi
- Binance public-data README (monthly/daily publish cadence, CHECKSUM): https://raw.githubusercontent.com/binance/binance-public-data/master/README.md
- binance/binance-public-data repo: https://github.com/binance/binance-public-data
- Pydantic v2 (model_dump_json, model_validate): https://pydantic.dev/docs/validation/latest/get-started/
- pytest (tmp_path, monkeypatch, caplog, capsys): https://docs.pytest.org/en/stable/
- mypy --strict: https://mypy.readthedocs.io/en/stable/command_line.html
- ruff check: https://docs.astral.sh/ruff/

## Out of scope for this phase
- Any change to the gate's scoring rules or thresholds; new forecasters, fine-tuning, new horizons or intervals.
- Paper/live trading, order placement, position sizing, allocation wiring, the slow/event layer, fee or fiqh-register changes, equity modules.
- Changing any dependency pin or adding a Binance daily-archive layer (the layering structure is preserved as implemented).
- Touching the checksum/fail-closed sourcing path beyond the single month-boundary predicate.
- Inventing any result figures beyond the stated 2026-11-28 FAIL run; any work requiring network access from the builder.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- The fixed context ceiling is `16384`, the documented supported maximum of `google/timesfm-2.5-200m-pytorch` (a multiple of the patch size 32); it is the PRD's stated default ("ceiling should come from the model/checkpoint's supported maximum"). No daily-candle context in this project reaches it, so nothing is ever truncated in practice.
- A smaller runtime-motivated ceiling is permitted by the PRD but is NOT adopted: the offline builder cannot produce the benchmark evidence the PRD requires to justify deviating, so the documented maximum stands. The runtime trade-off is recorded as a code/doc comment only.
- Truncation surfacing is done in Mizan's own wrapper (never relying on TimesFM's silent truncation): when `len(context) > ceiling`, emit an explicit `logging.WARNING` and truncate to the most recent `ceiling` points inside `forecast()`.
- Order-independence/compile-count tests inject a fake model by `monkeypatch.setitem(sys.modules, "timesfm", fake_module)` where `fake_module` exposes `TimesFM_2p5_200M_torch.from_pretrained(...)` and `ForecastConfig(...)`; this runs with the real torch/timesfm uninstalled (AC 4).
- `gate-run` is implemented with stdlib `argparse` (the repo's existing CLI framework — no Click/Typer), as a new module `mizan/cli/gate.py` registered by one `gate_cli.add_subparser(subparsers)` line in `mizan/cli/main.py`; the subcommand verb is `gate-run`.
- The candle DB is opened read-only: `db.connect(args.db_path, read_only=True)`.
- Outputs are two files in `--output-dir` (created with `mkdir(parents=True, exist_ok=True)`): `gate_run_record.json` (machine-readable) and `gate_run_summary.md` (human-readable).
- The machine-readable record is a Pydantic `GateRunRecord` (a `MizanBaseModel`) wrapping the existing `ComputedGateVerdict` plus envelope fields (data window, symbols, horizon, forecaster name/provenance, code version, run timestamp); it is serialised with `model_dump_json(indent=2)`.
- "Code version" is `git rev-parse --short HEAD` (local, offline); on failure it falls back to `importlib.metadata.version("mizan")`.
- The data window is the min/max candle `ts` across the selected symbols, obtained via the existing `read_closes`.
- Symbols default to the full `CRYPTO_UNIVERSE` (14 bare tickers, no USDT suffix); a subset is given by repeatable `--symbol` and validated against `CRYPTO_UNIVERSE_SET`, with any unknown ticker a loud error (AC 11). Horizon defaults to `1`.
- Missing `timesfm` extra is detected up front with `importlib.util.find_spec("timesfm")`/`find_spec("torch")`; if absent, `gate-run` raises a loud, named error and returns 1 without running the gate or writing a verdict (AC 9).
- Missing/short candles surface through the existing `InsufficientCandleHistoryError` raised inside `evaluate_forecaster`; the CLI catches it, prints a loud `HALT:` line to stderr, and returns 1 (AC 10). A missing DB file (read-only connect failure) is likewise a loud error.
- Progress (AC 12) is a new optional `progress: Callable[[str], None] | None` parameter on `evaluate_forecaster` (called as each symbol's walk-forward begins), forwarded unchanged through `run_gate`'s existing `**evaluate_forecaster_kwargs`, plus per-phase stdout lines from the CLI. A FAIL verdict is a successful run (exit 0); only crashes/loud errors exit 1.
- The Binance month-boundary bug is in `fetch_binance_candles`: the gate `if next_month <= end_date:` excludes a month whose last day equals `end_date`. The fix is to treat a month as completed when its last day is on/before `end_date`, i.e. `if (next_month - timedelta(days=1)) <= end_date:`. Nothing else in the sourcing loop changes.
- The repo's sourcing is currently layered monthly→REST (no daily layer is implemented); the fix preserves that structure exactly and does not add, remove, or reorder layers, nor touch the fail-closed checksum path.
- Docs corrected for AC 16: `README.md`, `docs/crypto/VALIDATION_GATE.md`, `docs/crypto/gate/TIMESFM.md`, and any `BUILD_COMPLETE.md`/`COMPREHENSION.md` text claiming the pipeline/gate never ran on real data. Only the true 2026-11-28 facts are recorded; no other result figures are invented.
- `.gitignore` gains a `data/` line (AC 15); `git check-ignore data/` is a manual verification step, and an automated test asserts `data/` is present in `.gitignore`.
- No dependency pins change (duckdb stays `1.5.5`, pydantic `2.13.5`, mypy `2.3.1`, ruff `0.16.5`, pytest `9.1.1`, the `timesfm` extra stays `torch==2.15.0` + `timesfm[torch]==2.0.2`). The research report's newer version numbers are informational only.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Explicitly out of scope

- Overwrite protection is out of scope: gate-run writes fixed filenames (gate_run_record.json, gate_run_summary.md) and silently overwrites any existing files in --output-dir; callers must use a fresh output directory per run to preserve results. _(user-impact)_
- Working-tree cleanliness detection is out of scope: code_version records only the HEAD short SHA (or package version/'unknown'); it does not flag uncommitted changes, so a record's provenance is only accurate when the tree is clean at run time. _(data)_

## Red-team findings

Weaknesses found by an adversarial review of this spec before it is built. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

R1. The machine-readable record's data_window reflects the span actually evaluated by the gate (train+test bars used), or, if it is the DB min/max, the field is explicitly labelled as the DB extent and the record also states the gate's effective evaluation window. _(high, backtest-honesty: build_gate_run_record sets data_window from read_data_window = min/max candle ts across the whole DB for the symbols, but run_gate does its own walk-forward splits. The recorded 'data window' is the DB extent, not the span the verdict was actually computed over. The record claims it lets you 'reproduce the run', yet a reader cannot tell what history drove the FAIL/PASS, and a padded DB silently overstates the evidence window.)_
R2. The docs recording the 2026-11-28 FAIL explicitly state it was produced under the defect-1 workaround (pre-fix truncation) and is not guaranteed reproducible by the corrected fixed-ceiling forecaster. _(high, report-clarity: AC 16 records the 2026-11-28 real-data gate result as FAIL 'using a workaround for defect 1', i.e. produced by the old order-dependent truncation code this build fixes. Post-fix the forecaster sees full context, so that FAIL is not reproducible by the shipped code. A grant judge reads 'ran on real data, gate FAILed' as the project's validation, unaware the number came from the very defect being fixed.)_
R3. Both the JSON record and the Markdown summary carry an explicit research-only line stating the verdict is a measured forecast-quality result and is not an allocation or trading authorization. _(medium, signal-validation: gate_run_record.json carries verdict.outcome == pass/fail/abstain as a plain serialized field with no research-only marking. The PRD requires the verdict wire into nothing, but a downstream dev or future HFT layer can read the JSON, see 'pass', and treat it as an allocation green-light. Nothing in the record or summary says it is not a trading authorization.)_
R4. A test asserts that for fixed candles/symbols/horizon the written verdict depends only on measured evidence: no gate-run CLI argument (present or added) changes the recorded outcome, and verdict.outcome is derived solely from the ComputedGateVerdict returned by run_gate. _(medium, fiqh-invariant: The PRD rule 'never let a flag override the measured verdict' is asserted but untestable: gate-run exposes no override flag, so a test passes trivially and the rule would still pass if silently removed. A later change adding e.g. --assume-pass or reading verdict from args would break the invariant with no failing test to catch it.)_
