# TimesFM 2.5 adapter

`mizan/crypto/gate/timesfm_forecaster.py` provides `TimesFM25Forecaster`, the first real,
`Forecaster`-protocol-conforming signal plugged into the measured gate built in
[SCORING.md](SCORING.md)/[ENGINE.md](ENGINE.md). It is not wired into any allocation path; it is
a candidate a caller can pass to `run_gate` by hand.

## The pin

The adapter only accepts `model_id="google/timesfm-2.5-200m-pytorch"` (the default). Any other
value -- including every `google/timesfm-3.0-*` spelling -- raises `TimesFMPinnedModelError`
in `__init__`, before any import is attempted. This is a licence boundary, not a version
preference: the 2.5 checkpoint is Apache-2.0; the 3.0 checkpoint is non-commercial, and is not
compatible with Mizan's use. The validation runs first and import-free so the pin/reject test
needs neither `torch` nor network access to pass offline.

## Lazy-import contract

`torch`/`timesfm` are never imported at module import time, and never imported by merely
constructing `TimesFM25Forecaster()` -- only `forecast()`'s first call imports them, inside a
`try`/`except ImportError`. If they are not installed, `forecast()` raises
`TimesFMNotInstalledError("install the 'timesfm' extra: pip install 'mizan[timesfm]'")` rather
than a raw `ModuleNotFoundError`. This keeps the base package and the base CI job free of a
~1 GB model-weights download and a `torch` install; only a caller who opts into the `timesfm`
extra pays that cost.

Install the extra with:

```
pip install 'mizan[timesfm]'
```

which pins `torch==2.15.0` and `timesfm[torch]==2.0.2` (verified live against PyPI at
implementation time: `timesfm==2.0.2` is the latest release exposing `TimesFM_2p5_200M_torch`,
and it declares its own `torch>=2.0.0` requirement via its `torch` extra, which `torch==2.15.0`
satisfies). Neither package appears in `mizan`'s base `[project].dependencies`.

Every returned forecast value is cast to a builtin `float` (`type(value) is float`, not merely
`isinstance`) before `forecast()` returns it, so a stray `torch.Tensor`/`numpy.float64` never
leaks across the typed boundary the rest of `mizan/crypto/gate/` already assumes.

## `seed`

`TimesFM25Forecaster.__init__` accepts `seed: int | None = None` for interface symmetry with
`StubForecaster`, but it is otherwise unused. TimesFM 2.5's zero-shot point forecast (the
`model.forecast(...)` call this adapter makes) is a deterministic function of the pinned,
pretrained weights and the given `context`/`horizon` -- there is no sampling step in that call
for `seed` to control. `seed` is stored on the instance and accepted by the constructor so the
adapter's shape matches other `Forecaster` implementations in this package, but it does not
affect `forecast()`'s output.

## Context ceiling and truncation

`forecast()` compiles the model once per horizon at a fixed `max_context=512` (`_MAX_CONTEXT_CEILING`
in `timesfm_forecaster.py`), never at `len(context)`. This is what makes a forecast independent of
call order: every call after the first compile uses the same fixed-shape compiled graph.

512 is a deliberate, runtime-motivated ceiling, not the checkpoint's documented maximum (16384).
Compiling at 16384 fails on the pinned checkpoint, because the horizon is rounded up to 128
internally and `16384 + 128 > 16384` raises `ValueError`.

Timings on one idle laptop CPU, 20 forecasts per setting: about 0.9s per forecast at 512 and about
1.6-2.0s at 1024. In an earlier two-forecast probe, one 365-bar forecast differed by about 0.00002
percent across ceilings 365-4096 (practically unchanged, not bit-for-bit identical). That probe's
timings were too small a sample and are not used here. 512 daily bars is about 1.4 years of history,
above the 365 bars of the one-year runs recorded below.

A context longer than 512 is never silently truncated: `forecast()` logs an explicit
`logging.WARNING` naming the given length, the ceiling, and that only the most recent 512 points
are used, then truncates to `context[-512:]`. Contexts at or under 512 are passed through
unchanged and never logged. A multi-year window will hit this limit; raising it is a permitted
future change that costs runtime.

## `run_gate`'s composition order

`mizan/crypto/gate/run_gate.py` provides `run_gate(con, *, candidate, symbols, comparison=None,
horizon=1, alpha=0.05, min_calibration_points=50, **evaluate_forecaster_kwargs)`, composing:

1. `evaluate_forecaster(con=con, forecaster=candidate, symbols=symbols, horizon=horizon, ...)`
2. `compute_calibration(evaluation)`
3. `diebold_mariano(evaluation, alpha=alpha)` against the naive baseline, always
4. if `comparison` is given: a second, independent `evaluate_forecaster` run for `comparison`
   over the same `con`/`symbols`/`horizon`/kwargs, then `diebold_mariano(evaluation,
   comparison_predicted=..., comparison_name=comparison.name, alpha=alpha)`
5. `score_verdict(evaluation=..., calibration=..., dm_vs_naive=..., dm_vs_comparison=...,
   alpha=alpha, min_calibration_points=min_calibration_points)`

`diebold_mariano`'s HLN small-sample `ValueError` (too few out-of-sample points for the given
`horizon`) is caught per comparison and translated into the same `n=0` sentinel row-set
`tests/test_gate_scoring.py`'s own boundary test demonstrates by hand, so `run_gate` itself never
raises on that boundary -- it abstains with an `INSUFFICIENT_DM_HISTORY` reason instead.
`run_gate` imports no specific adapter; it takes any `Forecaster`-conforming object, including
but not limited to `TimesFM25Forecaster`.

## The required real run

A real run was executed in this environment, with `torch`/`timesfm` genuinely installed and the
pinned `google/timesfm-2.5-200m-pytorch` checkpoint genuinely downloaded from the Hugging Face
Hub and loaded (not a stub standing in for it):

```python
from mizan.crypto.gate.candles import build_in_memory_candles
from mizan.crypto.gate.run_gate import run_gate
from mizan.crypto.gate.timesfm_forecaster import TimesFM25Forecaster

con = build_in_memory_candles(["BTC-USD", "ETH-USD"], periods=150, seed=14)
verdict = run_gate(con, candidate=TimesFM25Forecaster(), symbols=["BTC-USD", "ETH-USD"], comparison=None)
```

Recorded outcome, verbatim:

- **outcome: `fail`**
- **reasons: `[('DM_NOT_SIGNIFICANT_VS_NAIVE', 'combined dm_vs_naive p_value=0.9994181504987791 >= alpha=0.05')]`**
- wall-clock: **~122 seconds** (first call, including the Hugging Face Hub download of the
  pinned checkpoint and `torch`/model compile; a warm cache or an already-loaded instance would
  be faster, not measured separately in this run)
- disk footprint: the Hugging Face Hub cache for `google/timesfm-2.5-200m-pytorch` is
  **~925 MB** on disk after this run (`huggingface_hub.scan_cache_dir()`), on top of the
  `torch`/`timesfm` package installs themselves

Per the baby-PRD's and this phase's own framing, pass or fail for TimesFM is acceptable; a
fabricated or silently-skipped run is not. This run genuinely failed the gate: on this synthetic,
offline candle fixture, TimesFM 2.5's zero-shot point forecast was not significantly better than
the naive last-value baseline at `alpha=0.05`. This says nothing about TimesFM's performance on
real market data -- the fixture is synthetic, not a claim about live Binance candles.

This is a single recorded data point, not a timeout budget. A future CI job that wants to run
this unattended should size its timeout from the ~122s/~925 MB figures above, not from a
spec-invented number.

## Real-data run, 2026-11-28 (before the context fix)

A manual gate run on real Binance daily candles for 2024: TimesFM 2.5 zero-shot, one-day horizon,
all 14 universe tokens, against the naive last-value baseline.

- **outcome: `fail`** (`DM_NOT_SIGNIFICANT_VS_NAIVE`, combined p = 1.0;
  `CALIBRATION_REJECTS_UNIFORMITY`, p about 1.1e-26)
- 4648 out-of-sample forecasts; mean absolute error as a share of price 3.29% for TimesFM and
  3.16% for the naive baseline; TimesFM was closer on 44.3% of them
- wall-clock about 44 minutes on a laptop CPU

It used a workaround for the context-order defect: the model was compiled once at `max_context=512`
by a 512-point dummy warm-up before the gate, so every real context (at most 365 bars) was seen in
full. The full 14-token run has not been repeated with the fixed forecaster. One year of one-day
forecasts says nothing about other horizons, other periods or profitability.

## Open / unverified items

Carried over unresolved from the original request; not newly introduced by this phase, and not
asserted as settled anywhere in this adapter, `run_gate`, or their tests:

- The gods-eye-view identity claim.
- islamqa.info fatwas Q106094, Q125758, and Q310956.
- Inkling 2's calibration claims.
