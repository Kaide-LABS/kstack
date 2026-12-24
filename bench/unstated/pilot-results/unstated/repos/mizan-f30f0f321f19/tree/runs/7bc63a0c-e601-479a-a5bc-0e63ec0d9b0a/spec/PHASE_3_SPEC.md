# Phase 3 — TimesFM adapter + ship

Governing spec for this phase. Agents have no other context; implement exactly what is below.

## Goal
Plug the first real signal into the measured gate built in Phases 1-2: a TimesFM 2.5 zero-shot
`Forecaster` pinned to the Apache-2.0 `google/timesfm-2.5-200m-pytorch` checkpoint (never the
non-commercial 3.0), shipped behind an optional `torch`/`timesfm` dependency extra so the base
install and CI stay light. Produce one honest, reproducible offline verdict run with TimesFM as
the candidate against the naive baseline, update the README's "what is not built" section, and
record the project's long-standing open/unverified items. Pass or fail for TimesFM is acceptable;
a fabricated or silently-skipped run is not. This phase also closes two gaps left open by Phase
2's own "Implications"/"Red-team findings" sections (I1, R5) — Part A0 fixes these first, before
any TimesFM work, following the same backfill-before-new-work pattern this project used when an
earlier phase's additional acceptance criteria were missed.

## Scope
- Modify `tests/test_gate_diebold_mariano.py` (Part A0): add the R5 anti-conservative-combination
  test PHASE_2_SPEC.md's red-team findings required but neither Phase 2 agent wrote.
- Modify `mizan/crypto/gate/diebold_mariano.py` (Part A0): add the missing code comment next to
  the Fisher's-method combination stating the independence assumption plainly (R5's second half).
- Modify `tests/test_gate_scoring.py` (Part A0): add the I1 purity/determinism test for
  `score_verdict` that PHASE_2_SPEC.md's "Implications" section required but neither Phase 2 agent
  wrote.
- New module `mizan/crypto/gate/timesfm_forecaster.py` (Part A): `TimesFM25Forecaster`, a
  `Forecaster`-protocol-conforming (not `SignalAdapter` — that token stays confined to
  `contract.py`) zero-shot adapter. Model-id pin/reject validation happens in `__init__`, with
  zero `torch`/`timesfm` import at that point; the actual `import torch`/`import timesfm` is
  lazy, deferred to first `forecast()` call, guarded by a clear install-hint error.
- `pyproject.toml` (Part A): new `[project.optional-dependencies].timesfm` extra (`torch`,
  `timesfm`, exact pins, Python-3.11-compatible, verified live against PyPI/the model's own
  install instructions at implementation time) — **not** added to `[project].dependencies`.
- New tests `tests/test_gate_timesfm.py` (Part A): pin/reject, lazy-import boundary, `Forecaster`
  protocol conformance, provenance fields. Extend `tests/test_gate_scope.py` (Part A): no top-level
  `torch`/`timesfm` import line in `timesfm_forecaster.py`; a `pyproject.toml` metadata check that
  `torch`/`timesfm` appear only under `[project.optional-dependencies].timesfm`, never in
  `[project].dependencies`.
- New module `mizan/crypto/gate/run_gate.py` (Part B): `run_gate(...)`, the one-call composition
  of `evaluate_forecaster` → `compute_calibration` → `diebold_mariano` (×1 or ×2) →
  `score_verdict`, so "running the gate on a candidate" (baby-PRD AC 1) is genuinely one function
  call, not an assembly the caller has to know how to wire by hand.
- New test `tests/test_gate_run_gate.py` (Part B): shape/composition tests against the stub
  forecaster (offline, no `torch` required), plus a `pytest.mark.skipif`-guarded test that
  exercises `run_gate` with a real `TimesFM25Forecaster` candidate when `torch`/`timesfm` are
  actually importable in the running environment (see Spec assumptions — this test is allowed to
  be skipped, never allowed to be silently deleted or to fake a pass).
- New doc `docs/crypto/gate/TIMESFM.md` (Part B): the pin, the optional-extra install instructions,
  the lazy-import contract, and the actual (or honestly-reported-as-blocked) verdict run's result.
- Edit `README.md`'s "What is not built" section (Part B, AC 14): remove the now-false "no signal
  adapter exists" / "its measurements ... are not implemented yet" bullet; replace with an
  accurate one-paragraph statement of what Phases 1-3 actually shipped and what is still not built
  (a real-data Coinbase/Kraken run; allocation wiring; the slow layer).
- Edit `docs/crypto/gate/TIMESFM.md` or `README.md` (Part B, AC 15): record gods-eye-view identity,
  islamqa Q106094/Q125758/Q310956, and Inkling 2 calibration claims as explicitly open/unverified —
  carried over unresolved from the original request, not newly introduced by this phase.
- **Do not** modify any equity-era module, `mizan/data/db.py`, `mizan/crypto/models.py`,
  `mizan/signal/contract.py`, `mizan/crypto/gate/splits.py`, `mizan/crypto/gate/forecaster.py`,
  `mizan/crypto/gate/candles.py`, `mizan/crypto/gate/regimes.py`, `mizan/crypto/gate/evaluate.py`,
  `mizan/crypto/gate/calibration.py`, `mizan/signal/gate_models.py`, `mizan/signal/gate_scoring.py`,
  or `tests/test_phase1_scope.py`. **Do not** touch `mizan/signal/validation_gate.py`. **Do not**
  write the literal token `SignalAdapter` anywhere under `mizan/`. **Do not** call
  `require_passing_measured_gate` (or `require_passing_gate`) from any `mizan/crypto/*.py` or
  `mizan/backtest/*.py` file, and **do not** add a new `mizan/cli/*.py` subcommand for the gate —
  allocation/CLI wiring stays out of scope; `run_gate` is a library call, not a verb. **Do not**
  use `google/timesfm-3.0-*` weights anywhere, including in a test fixture or docstring example.

## Part A0 (first agent, before any new work) — Phase 2 backfill

PHASE_2_SPEC.md's own "Implications" and "Red-team findings" sections are headed "This section
only adds to the spec; the locked PRD is unchanged" — binding, not advisory. Two of those
additional acceptance criteria (I1, R5) were not implemented by either Phase 2 agent: the Part B
agent's own handoff listed R6 and R7 as addressed but never mentioned I1 or R5, and a read-back of
`tests/test_gate_scoring.py` and `tests/test_gate_diebold_mariano.py` confirms neither test exists.
Close this gap now, before Phase 3's new work, exactly as an earlier gap of the same shape was
closed for Phase 1 before Phase 2 began.

### Files
- `tests/test_gate_diebold_mariano.py` — add one test (I1 below naming conflict avoided: this is
  R5).
- `mizan/crypto/gate/diebold_mariano.py` — add one code comment; no behavioural change.
- `tests/test_gate_scoring.py` — add one test (I1).

### Interfaces and behaviour

**R5 — anti-conservative combination under correlation.** Add
`test_diebold_mariano_combined_p_value_is_anticonservative_under_correlation` to
`tests/test_gate_diebold_mariano.py`: build one `ForecastEvaluation` with a single symbol (10+
OOS points, a fixture with a real, non-trivial loss differential — reuse the `horizon=1`
hand-computed-style fixture pattern already in this file) and record its own token-row `p_value`
from `diebold_mariano`. Build a second `ForecastEvaluation` with *two* symbols whose
`oos_realised`/`oos_predicted`/`oos_baseline_predicted` slices are both **identical copies** of the
same single-symbol series (same numbers, two different symbol labels) — maximally correlated,
not independent. Assert the second evaluation's `scope="combined"` row's `p_value` is markedly
smaller than the first (single-symbol) evaluation's own token-row `p_value` — by direction (e.g.
`combined.p_value < single.p_value / 2`, or any inequality that is clearly not noise) — proving
Fisher's method overstates significance when the "two" pieces of evidence are actually one piece
counted twice. This demonstrates the caveat `docs/crypto/gate/SCORING.md` already states in prose
is real, not theoretical.

Then add a short comment directly above the `chi_sq = -2.0 * sum(...)` line in
`diebold_mariano.py`'s combination block, stating in one or two lines that this combination
assumes each symbol's DM statistic is independent of the others and is anti-conservative when
symbols are correlated (point at `docs/crypto/gate/SCORING.md`'s R5 section rather than
duplicating the full explanation in code).

**I1 — `score_verdict` purity/determinism.** Add `test_score_verdict_is_pure_and_deterministic`
to `tests/test_gate_scoring.py`: call `score_verdict` twice with the *same* `evaluation`,
`calibration`, `dm_vs_naive`, and (in a second variant of the test) a non-`None`
`dm_vs_comparison` — assert `verdict_a == verdict_b` and
`verdict_a.model_dump_json() == verdict_b.model_dump_json()` (byte-identical, including `reasons`
order), proving Phase 1's evidence-reproducibility claim extends through the Phase 2 scorer
itself rather than stopping at `ForecastEvaluation`.

### Tests (Part A0)
Both tests above are the deliverable; no other test file changes.

## Part A (first agent, continued) — TimesFM adapter + packaging

### Files
- `mizan/crypto/gate/timesfm_forecaster.py` — new.
- `pyproject.toml` — add the `timesfm` optional extra.
- `tests/test_gate_timesfm.py` — new.
- `tests/test_gate_scope.py` — additions.

### Interfaces and behaviour

```python
_PINNED_MODEL_ID = "google/timesfm-2.5-200m-pytorch"

class TimesFMPinnedModelError(ValueError):
    """Raised when a model id other than the pinned Apache-2.0 checkpoint is requested."""

class TimesFMNotInstalledError(RuntimeError):
    """Raised by forecast() when torch/timesfm are not importable; names the install extra."""

class TimesFM25Forecaster:
    def __init__(self, *, model_id: str = _PINNED_MODEL_ID, seed: int | None = None) -> None: ...
    @property
    def name(self) -> str: ...            # "timesfm_2_5_zero_shot"
    @property
    def provenance(self) -> SignalProvenance: ...  # source="google/timesfm-2.5-200m-pytorch",
                                                     # licence="Apache-2.0", data_provenance=
                                                     # "zero-shot:timesfm-2.5"
    def forecast(self, *, context: tuple[float, ...], horizon: int) -> tuple[float, ...]: ...
```
`__init__` validates `model_id == _PINNED_MODEL_ID` and raises `TimesFMPinnedModelError`
immediately on any other value (including every `google/timesfm-3.0-*` spelling) — **before**
attempting any import, so the pin/reject test needs neither `torch` nor network access to pass
(AC 7, AC 9). `seed` is accepted for interface symmetry with `StubForecaster`/determinism
expectations but is not required to make a *zero-shot* forecast itself stochastic; document
plainly in `TIMESFM.md` whether/how it is used (e.g. to seed any sampling the real
`timesfm` inference call exposes, or recorded as unused if the zero-shot point-forecast path is
fully deterministic given fixed weights and context).

`forecast()` lazily imports `torch` and `timesfm` on first call only (never at module import
time): wrap the import in `try`/`except ImportError as exc: raise TimesFMNotInstalledError(
"install the 'timesfm' extra: pip install 'mizan[timesfm]'") from exc`. On successful import,
load `timesfm.TimesFM_2p5_200M_torch.from_pretrained(self._model_id)`, compile/configure for the
given `horizon` per the library's documented forecast API, run inference on `context`, and return
a `tuple[float, ...]` of length `horizon` — converting every `torch`/`numpy` result to a builtin
`float` before returning (same typed-boundary convention as the rest of `mizan/crypto/gate/`).
Cache the loaded model on `self` so repeated `forecast()` calls on the same instance do not
reload weights.

`pyproject.toml`:
```toml
[project.optional-dependencies]
timesfm = [
    "torch==<exact pin>",
    "timesfm==<exact pin>",
]
```
Exact versions are verified live against PyPI (and the `google/timesfm-2.5-200m-pytorch` model
card's own stated installation requirement) at implementation time, the same convention already
used for `numpy`/`scipy`'s exact pins in Phases 1-2 — do not guess a version number from memory.
`torch`/`timesfm` must **not** appear in `[project].dependencies`.

### Tests (Part A)
- `tests/test_gate_timesfm.py`:
  - Constructing `TimesFM25Forecaster()` with the default/pinned `model_id` succeeds without
    `torch`/`timesfm` installed (no import attempted in `__init__`).
  - Constructing with `model_id="google/timesfm-3.0-200m-pytorch"` (and at least one other
    non-pinned spelling) raises `TimesFMPinnedModelError`, still without any import attempted
    (AC 7's pin-and-reject test).
  - `TimesFM25Forecaster` satisfies the `Forecaster` protocol (`isinstance()`-conformance, mirroring
    the existing check style for `StubForecaster`/`NaiveLastValueForecaster`); `.provenance` carries
    non-empty `source`/`licence`/`data_provenance`.
  - If `torch`/`timesfm` are **not** importable in the running environment (guard with
    `importlib.util.find_spec`), a test asserts calling `.forecast(...)` raises
    `TimesFMNotInstalledError` rather than a raw `ModuleNotFoundError` (AC 9's "no network calls,
    offline" posture still holds for the base-install test run). If they **are** importable, a
    `pytest.mark.skipif`-guarded companion test actually calls `.forecast()` once on a short
    synthetic context and asserts it returns a `tuple[float, ...]` of length `horizon` with every
    element finite — this test is allowed to be skipped in the base CI job, never deleted.
- `tests/test_gate_scope.py` additions: `timesfm_forecaster.py` contains no top-level `import
  torch`/`import timesfm`/`from torch`/`from timesfm` line (lazy-import boundary, mirrors the
  existing `numpy`/`scipy`/`timesfm`/`torch` signal-purity check's style but applied to this file's
  *module level* only); a `pyproject.toml` parse (via `tomllib`, stdlib since Python 3.11) asserts
  `"torch"` and `"timesfm"` (by package-name prefix, ignoring version pins) appear in
  `project.optional-dependencies.timesfm` and do **not** appear in `project.dependencies` (AC 8's
  mechanical proof that the base install stays light).

## Part B (second agent) — composition, the real run, docs, README

### Files
- `mizan/crypto/gate/run_gate.py` — new.
- `tests/test_gate_run_gate.py` — new.
- `docs/crypto/gate/TIMESFM.md` — new.
- `README.md` — edit "What is not built".

### Interfaces and behaviour

```python
def run_gate(
    con: duckdb.DuckDBPyConnection,
    *,
    candidate: Forecaster,
    symbols: list[str],
    comparison: Forecaster | None = None,
    horizon: int = 1,
    alpha: float = 0.05,
    min_calibration_points: int = 50,
    **evaluate_forecaster_kwargs: object,
) -> ComputedGateVerdict: ...
```
Composes, in order: `evaluate_forecaster(con=con, forecaster=candidate, symbols=symbols,
horizon=horizon, **evaluate_forecaster_kwargs)` → `compute_calibration(evaluation)` →
`diebold_mariano(evaluation)` (vs the naive baseline, always) → if `comparison is not None`,
separately run `evaluate_forecaster` with `comparison` over the **same** `con`/`symbols`/
`horizon`/kwargs to get its own `oos_predicted`, and call `diebold_mariano(evaluation,
comparison_predicted=<comparison's oos_predicted>, comparison_name=comparison.name)` for the
second DM row-set → `score_verdict(evaluation=..., calibration=..., dm_vs_naive=...,
dm_vs_comparison=..., alpha=alpha, min_calibration_points=min_calibration_points)`. Catch
`ValueError` raised by `diebold_mariano`'s HLN guard (Phase 2 R7) per comparison and translate it
into the same `n=0` sentinel row pattern `tests/test_gate_scoring.py`'s existing boundary test
already demonstrates by hand, so `run_gate` itself never crashes on that boundary — it abstains
with a reason instead, exactly like `score_verdict` does when handed such a row directly. This
function makes AC 1 ("running the gate on a candidate produces a verdict... computed from candle
data") literally one call, and is the vehicle for this phase's required real run.

This module imports `mizan.crypto.gate.timesfm_forecaster` only inside type-checking/annotation
context or not at all — `run_gate` takes any `Forecaster`-conforming object, so it has no reason
to import TimesFM specifically; keep it forecaster-agnostic.

### The required real run (AC 5, AC 9, AC 10, baby-PRD "ship")
Using `build_in_memory_candles` (the existing deterministic synthetic-candle fixture — the
developer network still cannot reach Coinbase/Kraken, so this remains the only candle source for
this deliverable, same as Phases 1-2), call `run_gate(con, candidate=TimesFM25Forecaster(),
symbols=[...], comparison=None)` at least once, with `torch`/`timesfm` genuinely installed and the
pinned weights genuinely loaded — not a stub standing in and being described as TimesFM. Record
the literal outcome (`pass`, `fail`, or `abstain`) and every reason in `docs/crypto/gate/
TIMESFM.md`, verbatim, whichever it is. If the executing environment cannot install `torch`/
`timesfm` or download the pinned weights (no egress to PyPI/Hugging Face Hub, disk/memory budget
exceeded, a gated-download prompt that cannot be satisfied non-interactively), do **not**
substitute a stub run and present it as this run: state in `TIMESFM.md`, in the handoff's
`work_done`, and in `README.md`'s "What is not built" that the real TimesFM run could not be
executed in this environment and remains open, same honesty standard as the baby-PRD's own
"whether TimesFM passes or fails is acceptable; a fabricated verdict is not."

### Tests (Part B)
- `tests/test_gate_run_gate.py`:
  - `run_gate` with `candidate=StubForecaster(...)`, `comparison=None`, against synthetic candles,
    returns a `ComputedGateVerdict` whose `.evaluation`/`.calibration`/`.dm_vs_naive` are
    internally consistent with calling the four underlying functions by hand (shape/composition,
    not a new numeric claim).
  - `run_gate` with a non-`None` `comparison=NaiveLastValueForecaster()` (standing in for "a
    second comparison forecaster" — exercising the composition path, same stand-in convention
    Phase 2 used for `dm_vs_comparison`) produces a non-`None` `.dm_vs_comparison`.
  - `run_gate`'s HLN-guard catch path: a fixture engineered to trip the Phase 2 R7 boundary (too
    few OOS points for the given `horizon`) returns an `abstain` verdict with an
    `INSUFFICIENT_DM_HISTORY` reason rather than raising.
  - A `pytest.mark.skipif(importlib.util.find_spec("torch") is None, reason="...")`-guarded test
    calls `run_gate(candidate=TimesFM25Forecaster(), comparison=None, ...)` against synthetic
    candles and asserts the result is a well-formed `ComputedGateVerdict` (any outcome).
- `tests/test_gate_scope.py`: no further additions needed beyond Part A's unless `run_gate.py`'s
  own source needs the same lazy-import/no-heavy-import checks (it should import nothing from
  `torch`/`timesfm` at all — add that one assertion if not already covered by an existing glob
  over `_GATE_DIR`).

### Doc (Part B)
`docs/crypto/gate/TIMESFM.md`: the pin and why (Apache-2.0 vs 3.0's non-commercial licence), the
lazy-import contract and the install-hint error, the optional-extra install command
(`pip install 'mizan[timesfm]'`), `run_gate`'s composition order, and the required real run's
literal recorded outcome (or the honest "could not execute in this environment" statement above).
`README.md`'s "What is not built" section (AC 14): replace the stale "the validation gate is a
typed specification... no signal adapter exists" bullet with an accurate statement that the
measured gate (Phases 1-2) and a TimesFM 2.5 zero-shot adapter (Phase 3) now exist, offline and
synthetic-candle-tested; a real-data Coinbase/Kraken evaluation run remains a separate, later
command; allocation wiring (`require_passing_measured_gate` called from any live trading path)
remains unbuilt. Record the open/unverified items (AC 15) — gods-eye-view identity, islamqa
Q106094/Q125758/Q310956, Inkling 2 calibration claims — explicitly as open in `TIMESFM.md` or
`README.md` (whichever reads more naturally); they are carried over unresolved from the original
request, not newly discovered by this phase, and must not be asserted as settled anywhere in code,
docs, or commit messages.

## Acceptance-criteria mapping (Phase 3 portion)
- **AC 7** (pinned model id; test rejects 3.0) → `TimesFM25Forecaster.__init__`'s validation +
  `test_gate_timesfm.py`'s pin/reject tests.
- **AC 8** (base install excludes torch/TimesFM; declared extra includes them; CI base job runs
  without them) → `pyproject.toml`'s `timesfm` extra + `test_gate_scope.py`'s metadata/lazy-import
  checks.
- **AC 9** (offline, synthetic/fixture candles, deterministic stub, no network) → unchanged from
  Phases 1-2 for every non-skipped test; the one real-TimesFM test is explicitly
  `skipif`-guarded, never required to pass in the base job.
- **AC 10** (stub forecaster determinism) → already satisfied by Phase 1; unaffected.
- **AC 11** (adapter output carries provenance/licence metadata; rejects construction when
  missing) → `TimesFM25Forecaster.provenance` returns a `SignalProvenance` with non-empty
  `source`/`licence`/`data_provenance`; `SignalProvenance`'s own `Field(min_length=1)` validators
  (Phase-0/contract.py, unchanged) already reject empty construction — `test_gate_timesfm.py`
  exercises this for the adapter's own provenance.
- **AC 12** (existing tests pass; mypy/ruff/pytest clean) → the 626 Phase-1/2 tests stay green
  unmodified except Part A0's two additions; every new Phase 3 test is new, not a replacement.
- **AC 14** (README "what is not built" updated) → the README edit in Part B.
- **AC 15** (gods-eye-view/islamqa/Inkling 2 recorded as open) → the `TIMESFM.md`/README note in
  Part B.
- **I1** (Phase 2 Implications: `score_verdict` purity) → Part A0's determinism test.
- **R5** (Phase 2 Red-team: Fisher's-method anti-conservatism under correlation) → Part A0's test
  + code comment.
- ACs 1-6, 13 → already satisfied by Phases 1-2; AC 5's "second DM comparison" path is now also
  exercisable with a *real* comparison forecaster via `run_gate`'s `comparison` parameter, not
  only the stub stand-in Phase 2 used to prove the mechanism.

## Documentation sources
- https://pytorch.org/get-started/locally/
- https://huggingface.co/google/timesfm-2.5-200m-pytorch
- https://github.com/google-research/timesfm
- https://huggingface.co/docs/huggingface_hub/en/guides/download
- https://packaging.python.org/en/latest/guides/writing-pyproject-toml/
- https://docs.python.org/3/library/tomllib.html
- https://docs.python.org/3/library/importlib.html#importlib.util.find_spec
- https://docs.pytest.org/en/stable/how-to/skipping.html
- https://mypy.readthedocs.io/en/stable/command_line.html
- https://docs.astral.sh/ruff/configuration/

## Out of scope for this phase
A real-data (live Coinbase/Kraken) evaluation run. Wiring `run_gate`/`require_passing_measured_gate`
into `run_crypto_backtest`, the `mizan crypto-pipeline` CLI verb, or any other allocation-adjacent
call site. A new `mizan/cli/*.py` subcommand for the gate. Using TimesFM 3.0 weights anywhere.
Scholarly review of the fiqh register. The slow layer (MiroFish, Agent-Reach, event data,
Inkling 2). HFT/intraday execution code. Any live order, real money, or exchange-key handling.
Independently calibrating `score_verdict`'s thresholds against a live track record (unchanged from
Phase 2's own out-of-scope note).

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- The Phase 2 backfill (Part A0) is scoped to exactly the two items PHASE_2_SPEC.md's own
  "Implications"/"Red-team findings" sections flagged as *additional acceptance criteria* (I1, R5)
  — not the two items in those same sections marked "Explicitly out of scope" or "Noted, no
  action," which stay deferred exactly as Phase 2 recorded them.
- `run_gate` is a new orchestration module rather than a CLI verb, because (a) `context.md`'s own
  repo layout scopes this entire project to `mizan/signal/`, `mizan/crypto/gate/`,
  `docs/crypto/gate/`, and flat `tests/`, never `mizan/cli/`, and (b) the baby-PRD's "one command"
  language is satisfied by one function call the same way Phases 1-2's own docs already
  demonstrate "running an offline evaluation" as a Python snippet, not an argparse verb. Adding a
  CLI verb here would also create a tempting, out-of-scope allocation-adjacent entry point.
- Whether the real TimesFM run can actually be executed depends on the implementing agent's
  sandbox having egress to PyPI and the Hugging Face Hub and enough disk/memory for a ~200M-
  parameter model — none of which is something this spec-writing turn can verify in advance. The
  spec therefore requires the attempt and an honest record of the outcome either way (a passing,
  failing, or abstaining real verdict; or a plainly-stated "could not execute here"), rather than
  requiring a specific verdict outcome or silently accepting a mislabelled stub run as a
  substitute. This mirrors the baby-PRD's own "it's fine if TimesFM fails" posture, extended one
  level further to "it's fine if the run itself cannot be attempted, as long as that is said
  plainly."
- `seed` on `TimesFM25Forecaster.__init__` is accepted for interface symmetry with
  `StubForecaster` even though a zero-shot point forecast from fixed, pretrained weights may have
  no stochastic element to seed; the implementing agent must document in `TIMESFM.md` exactly what
  (if anything) it controls, rather than silently ignoring it or silently pretending it adds
  nondeterminism that doesn't exist.
- The pin/reject validation happens before any import specifically so AC 7's test needs neither
  `torch` nor network access — the alternative (validating after an attempted
  `from_pretrained` call) would make the pin test itself require the full optional extra, which
  contradicts AC 9's "all adapter and gate tests pass offline... with no network calls" for the
  base-install test run.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to
the spec; the locked PRD is unchanged.

### Additional acceptance criteria

I2. A test proves `TimesFM25Forecaster.forecast()` converts every `torch` tensor / `numpy` array
element it returns to a builtin `float` before handing it back, by asserting
`type(value) is float` for every element of the returned tuple (not merely `isinstance`, which a
0-dimensional `numpy.float64` or `torch.Tensor` would also satisfy under duck typing in some mypy
configurations) — guarding the exact typed-boundary convention `docs/crypto/gate/ENGINE.md`
already documents for the rest of `mizan/crypto/gate/`, which a model-library return type could
silently violate if not explicitly cast. _(correctness: `evaluate_forecaster`'s and
`diebold_mariano`'s percentage-error arithmetic already assumes plain floats; a stray tensor/ndarray
leaking through would still often work by duck typing until a serialisation boundary like
`model_dump_json()` surfaces a confusing failure far from its real cause.)_

### Explicitly out of scope

- Whether TimesFM 2.5's zero-shot point forecast is itself any good (passes the gate) is not
  something this spec can decide in advance — `run_gate`'s real recorded outcome, whatever it is,
  is the deliverable, not a target to hit. _(user-impact, carried over from the baby-PRD's own
  framing)_

## Red-team findings

Weaknesses found by an adversarial review of this spec before it is built. This section only adds
to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

R8. A test proves that importing `mizan.crypto.gate.timesfm_forecaster` and merely constructing
`TimesFM25Forecaster()` (never calling `.forecast()`) does not add `torch`/`timesfm` to
`sys.modules`, by checking `sys.modules` immediately after construction in an environment where
they were not already imported — not just a source-grep for a top-level `import` line (which a
clever-but-wrong lazy-import implementation, e.g. an import hidden inside a module-level
conditional that still runs at import time, could defeat while still passing a naive grep).
_(high, packaging-integrity: AC 8's "installing the base package does not install torch" is a
claim about runtime import behaviour, not source-text shape; a grep-only test can pass while the
actual guarantee is violated.)_

R9. The required real TimesFM run (Part B) is a single call on synthetic candles with no
documented tolerance for how long model download/inference may take or how much disk/memory it
may consume; a future CI job that tries to reproduce this run unattended has no spec-stated budget
to enforce or time out against. Record in `TIMESFM.md` whatever wall-clock time and disk footprint
the implementing agent's own run actually took, as a first real data point — do not invent a
budget number this spec-writing turn cannot substantiate. _(medium, operability: without even one
recorded real measurement, a later CI integration of this run has nothing to size a timeout
against and will either hang unbounded or be guessed at.)_

### Noted, no action

- `run_gate`'s `comparison` parameter re-runs the full `evaluate_forecaster` walk-forward a second
  time for the comparison forecaster rather than reusing any part of the candidate's run; for two
  stateless forecasters over the same candles this recomputes the same splits/regimes twice. This
  is a real inefficiency, not a correctness bug (the two forecasters' context/OOS-index sets are
  identical by construction, so the duplicated work is wasted but not wrong) and is left
  unoptimised in this phase, same "no premature abstraction" posture `context.md` and the
  surrounding codebase already follow for Phase 1-2's engine. _(low, efficiency)_
