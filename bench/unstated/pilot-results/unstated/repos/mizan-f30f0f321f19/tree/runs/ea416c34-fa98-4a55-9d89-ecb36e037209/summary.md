# What OSA got done before it stopped

## In short
- Four small, well-scoped fixes to Mizan, a halal crypto research-and-backtest sandbox (research only — it never places real trades).
- Fix a forecasting bug where the model secretly shrank every later history down to the length of its very first run, so results depended on call order.
- Add a single 'mizan gate-run' command that runs the existing quality check on saved candle data and writes a pass/fail verdict you can reproduce.
- Fix data downloading so completed months use the verified monthly archive, stop local data files being committed, and correct docs that wrongly say nothing ran on real data.
- You'll know it works when the forecast no longer changes with call order, the gate command produces result files, and mypy, ruff and the full offline test suite all pass.

## It did not finish
An AI tool took too long on a step and was stopped.

## Stage by stage

### Stage 1 (did not complete)
#### What was built

The first half of this stage's work is now in place. The forecasting tool has been fixed so its results no longer depend on the order in which it is run. A new one-step command exists that runs the quality check on saved market data and writes out a reproducible pass/fail verdict. The data-downloading fix is in too: finished months now pull from the trusted monthly archive, and local data files are no longer wrongly bundled into the project. The documentation was corrected to honestly reflect a real-data run.

#### What was decided

The quality check's data-size limit was set to the smaller, correct value because that matches how the tool actually behaves. Hundreds of local data files that had been queued to be saved into the project were pulled back out, because the plan explicitly forbids storing them there.

#### What is uncertain

This stage did not finish. One planned safeguard — a clear error message when a required component is missing — is still not built, and a test for it is currently failing as expected. The final full check of all the work was stopped partway because it ran too long, so the whole thing has not yet been confirmed working end to end.

## Choices made for you
- (you confirmed this risky one) The fixed context ceiling is set to the checkpoint's documented supported maximum context length; if that value cannot be determined offline, a documented default ceiling consistent with TimesFM 2.5's published maximum is used and recorded explicitly.
- (you confirmed this risky one) Research will be taken to confirm that fixed-ceiling compilation yields forecasts identical to exact-length compilation; the fixed-ceiling approach is adopted as the default unless that research shows a forecast difference or materially higher runtime.
- (you confirmed this risky one) Progress output is per-token/per-step text printed to the console (e.g. stdout or a logger), not a graphical progress bar dependency.
- (you confirmed this risky one) gate-run uses run_gate's existing default configuration (regimes, horizon, baseline) and the already-locked 14-token universe definition in the codebase, only overriding the symbol subset when the user specifies one.
- The forecasting tool can look back at a very long stretch of history, far more than it will ever actually need, so your data is never cut short in normal use.
- If there ever were too much history, it trims to the most recent stretch and clearly flags that it did so, rather than quietly dropping data.
- A new single command runs the quality check and saves two results: one for the computer and a plain-readable summary, stamped with the date and exact version used.
- By default it checks all 14 cryptocurrencies, but you can pick a subset; any name it doesn't recognize stops it with a clear error.
- It only reads your stored price data, never changes it.
- If the forecasting tool isn't installed, or price history is missing or too short, it stops immediately with a clear message instead of producing a misleading result.
- Fixed a date bug that was dropping the final month of price data when that month ended exactly on the cutoff date.
- Documentation was corrected to state honestly that the system has now been run on real data, and raw data files are set to stay off the shared record.

## How it was checked
- Research: 59 official documentation source(s), 8 academic paper(s) and 3 existing project(s) were consulted.
- A second, different AI checked the research against its sources.
- Every build stage was written by one AI and reviewed by a different one, and every change was recorded in git.

## What to look at
- claude-code (opus) reviewed work written by claude-code (sonnet): the same model family but a different capability class.
- This run was carried on from its saved spec: intake, research and spec were not repeated.
- The build was carried on from phase 1: phases 1 to 0 were already finished and kept. 5 commit(s) from the interrupted attempt were folded back into the working tree so the reviewer still sees that work.

## For engineers (technical detail)

_Everything above is written for non-engineers; this is the raw detail behind it._

- `Phase 1's own runDispatch() call did not complete successfully: claude-code: The AI provider took too long to answer and was stopped..`
- `decision: The fixed context ceiling is '16384', the documented supported maximum of 'google/timesfm-2.5-200m-pytorch' (a multiple of the patch size 32); it is the PRD's stated default ("ceiling should come from the model/checkpoint's supported maximum"). No daily-candle context in this project reaches it, so nothing is ever truncated in practice.`
- `decision: A smaller runtime-motivated ceiling is permitted by the PRD but is NOT adopted: the offline builder cannot produce the benchmark evidence the PRD requires to justify deviating, so the documented maximum stands. The runtime trade-off is recorded as a code/doc comment only.`
- `decision: Truncation surfacing is done in Mizan's own wrapper (never relying on TimesFM's silent truncation): when 'len(context) > ceiling', emit an explicit 'logging.WARNING' and truncate to the most recent 'ceiling' points inside 'forecast()'.`
- `decision: Order-independence/compile-count tests inject a fake model by 'monkeypatch.setitem(sys.modules, "timesfm", fake_module)' where 'fake_module' exposes 'TimesFM_2p5_200M_torch.from_pretrained(...)' and 'ForecastConfig(...)'; this runs with the real torch/timesfm uninstalled (AC 4).`
- `decision: 'gate-run' is implemented with stdlib 'argparse' (the repo's existing CLI framework — no Click/Typer), as a new module 'mizan/cli/gate.py' registered by one 'gate_cli.add_subparser(subparsers)' line in 'mizan/cli/main.py'; the subcommand verb is 'gate-run'.`
- `decision: The candle DB is opened read-only: 'db.connect(args.db_path, read_only=True)'.`
- `decision: Outputs are two files in '--output-dir' (created with 'mkdir(parents=True, exist_ok=True)'): 'gate_run_record.json' (machine-readable) and 'gate_run_summary.md' (human-readable).`
- `decision: The machine-readable record is a Pydantic 'GateRunRecord' (a 'MizanBaseModel') wrapping the existing 'ComputedGateVerdict' plus envelope fields (data window, symbols, horizon, forecaster name/provenance, code version, run timestamp); it is serialised with 'model_dump_json(indent=2)'.`
- `decision: "Code version" is 'git rev-parse --short HEAD' (local, offline); on failure it falls back to 'importlib.metadata.version("mizan")'.`
- `decision: The data window is the min/max candle 'ts' across the selected symbols, obtained via the existing 'read_closes'.`
- `decision: Symbols default to the full 'CRYPTO_UNIVERSE' (14 bare tickers, no USDT suffix); a subset is given by repeatable '--symbol' and validated against 'CRYPTO_UNIVERSE_SET', with any unknown ticker a loud error (AC 11). Horizon defaults to '1'.`
- `decision: Missing 'timesfm' extra is detected up front with 'importlib.util.find_spec("timesfm")'/'find_spec("torch")'; if absent, 'gate-run' raises a loud, named error and returns 1 without running the gate or writing a verdict (AC 9).`
- `decision: Missing/short candles surface through the existing 'InsufficientCandleHistoryError' raised inside 'evaluate_forecaster'; the CLI catches it, prints a loud 'HALT:' line to stderr, and returns 1 (AC 10). A missing DB file (read-only connect failure) is likewise a loud error.`
- `decision: Progress (AC 12) is a new optional 'progress: Callable[[str], None] | None' parameter on 'evaluate_forecaster' (called as each symbol's walk-forward begins), forwarded unchanged through 'run_gate''s existing '**evaluate_forecaster_kwargs', plus per-phase stdout lines from the CLI. A FAIL verdict is a successful run (exit 0); only crashes/loud errors exit 1.`
- `decision: The Binance month-boundary bug is in 'fetch_binance_candles': the gate 'if next_month <= end_date:' excludes a month whose last day equals 'end_date'. The fix is to treat a month as completed when its last day is on/before 'end_date', i.e. 'if (next_month - timedelta(days=1)) <= end_date:'. Nothing else in the sourcing loop changes.`
- `decision: The repo's sourcing is currently layered monthly→REST (no daily layer is implemented); the fix preserves that structure exactly and does not add, remove, or reorder layers, nor touch the fail-closed checksum path.`
- `decision: Docs corrected for AC 16: 'README.md', 'docs/crypto/VALIDATION_GATE.md', 'docs/crypto/gate/TIMESFM.md', and any 'BUILD_COMPLETE.md'/'COMPREHENSION.md' text claiming the pipeline/gate never ran on real data. Only the true 2026-11-28 facts are recorded; no other result figures are invented.`
- `decision: '.gitignore' gains a 'data/' line (AC 15); 'git check-ignore data/' is a manual verification step, and an automated test asserts 'data/' is present in '.gitignore'.`
- `decision: No dependency pins change (duckdb stays '1.5.5', pydantic '2.13.5', mypy '2.3.1', ruff '0.16.5', pytest '9.1.1', the 'timesfm' extra stays 'torch==2.15.0' + 'timesfm[torch]==2.0.2'). The research report's newer version numbers are informational only.`
- `tokens (estimated): 42843 total -- file_exploration 27%, research_input 0%, handoffs 25%, spec_prd 36%, tool_output 3%, model_output 9%`
