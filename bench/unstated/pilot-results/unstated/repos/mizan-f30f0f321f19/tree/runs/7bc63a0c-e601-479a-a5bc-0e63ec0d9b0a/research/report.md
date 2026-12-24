# Research report -- Measured, leakage-safe validation gate for crypto price-forecast signals, with a TimesFM zero-shot adapter

Generated 2026-11-26T13:23:38.829Z by OSA. Researched by claude-code using its built-in web search. Time range: last 4 years (plus foundational forecasting-evaluation literature).
Values marked [uncertain] could not be verified from a source the agent opened; they are repeated under *Open uncertainties*.

## Findings

### Official documentation: TimesFM
*Find the OFFICIAL documentation for "TimesFM": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 4 years (plus foundational forecasting-evaluation literature).*

TimesFM's official sources are the Google Research GitHub repo (google-research/timesfm), the Hugging Face model cards under the `google/` org, and the PyPI package `timesfm`. The repo's latest release is TimesFM 3.0 (checkpoint `google/timesfm-3.0-pytorch`), whose weights carry a non-commercial/non-production license, while the checkpoint this build must pin, `google/timesfm-2.5-200m-pytorch`, is still Apache-2.0 licensed and loaded via the `timesfm.TimesFM_2p5_200M_torch` class with an explicit `load_checkpoint()` + `compile(ForecastConfig(...))` step before `forecast()`. `forecast()` returns a point-forecast array and a separate quantile-forecast array (10 levels: mean plus deciles 0.1-0.9) — this quantile head is a built-in TimesFM output, which matters directly for acceptance criterion 3 (the gate must not use these quantile heads as its probability source; calibration must come from realised prices instead). The current PyPI package (`timesfm`, v3.0.2 at fetch time) defaults to the 3.0 codebase, so the build must pin to a timesfm package/version that still exposes the 2.5 API rather than relying on `pip install timesfm` unpinned.

**Key findings**
- Official repo: https://github.com/google-research/timesfm (Google Research). Official model cards live under https://huggingface.co/google/ (e.g. timesfm-2.5-200m-pytorch, timesfm-3.0-pytorch).
- google/timesfm-2.5-200m-pytorch model card states license 'Apache 2.0' and explicitly: 'This checkpoint is not an officially supported Google product. See TimesFM in BigQuery for Google official support.'
- TimesFM 2.5 API (per HF model card README): `model = timesfm.TimesFM_2p5_200M_torch()`; `model.load_checkpoint()`; `model.compile(timesfm.ForecastConfig(max_context=1024, max_horizon=256, normalize_inputs=True, use_continuous_quantile_head=True, force_flip_invariance=True, infer_is_positive=True, fix_quantile_crossing=True))`; then `point_forecast, quantile_forecast = model.forecast(horizon=12, inputs=[...])`.
- forecast() output shapes: point forecast (batch, horizon); quantile forecast (batch, horizon, 10) — index 0 is the mean, indices 1-9 are the 10th-90th percentile deciles (deciles, not full distribution).
- At the time the 2.5 model card was written it said PyPI install was 'coming soon' and documented install was `git clone https://github.com/google-research/timesfm.git && cd timesfm && pip install -e .`.
- Current PyPI package `timesfm` (fetched directly from pypi.org) is at version 3.0.2 with extras `[torch]`, `[mlx]`, `[flax]`, `[xreg]`, requiring Python >=3.10; `pip install timesfm[torch]` pulls PyTorch. [uncertain: whether v3.0.2's `timesfm` module still exports `TimesFM_2p5_200M_torch`, or whether a 2.x pin is required to get the 2.5 API — could not directly confirm from a page I opened.]
- TimesFM 3.0 (checkpoint `google/timesfm-3.0-pytorch`) weights are restricted to non-commercial, non-production use per repo/HF pages; source code remains Apache-2.0 but weights do not. Earlier checkpoints (1.0, 2.0, 2.5) remain Apache-2.0 licensed.
- TimesFM 3.0 README documents a different API surface (`TimesFM3Evaluator`, `ModelConfig`, `predict_batch(contexts, horizon, return_quantiles, use_symmetric_averaging, past_only_covariates, past_future_covariates)`), native multivariate/covariate support, and context extended toward 16k tokens — this is a distinct surface from the 2.5 `TimesFM_2p5_200M_torch`/`ForecastConfig`/`forecast()` surface the build must use.
- Foundational paper: Das, Kong, Sen, Zhou, 'A decoder-only foundation model for time-series forecasting,' arXiv:2310.10688 (submitted Oct 2023, revised Apr 2024; ICML 2024). Abstract: 'out-of-the-box zero-shot performance on a variety of public datasets comes close to the accuracy of state-of-the-art supervised forecasting,' architecture is 'a patched-decoder style attention model on a large time-series corpus.'
- The 2.5 model card notes a since-superseded architecture detail ('As of October 2, 2025, the model architecture was optimized by fusing QKV matrices... users should update their timesfm package; results remain consistent') — a real pitfall: pinning a stale `timesfm` package build alongside the 2.5 checkpoint could silently diverge from the weights' expected inference path.

**Recommendations**
- Pin the adapter to checkpoint id `google/timesfm-2.5-200m-pytorch` exactly as the PRD requires, and add the test (criterion 7) that rejects any configuration pointing at `google/timesfm-3.0-pytorch` or other 3.0 ids, since 3.0 weights are non-commercial.
- Do not rely on bare `pip install timesfm` for the optional extra — verify at implementation time which pinned `timesfm` package version still exposes `TimesFM_2p5_200M_torch`/`ForecastConfig`, and pin that exact version in the optional extra's dependency spec rather than floating to latest (which is 3.0-line and has a different API).
- Treat TimesFM's own `quantile_forecast` output (the 10-quantile head from `forecast()`) as a model output to log/compare only — do not wire it into the gate's calibration machinery; compute reliability-diagram and PIT-histogram data from realised close prices against the point forecast, per criterion 3.
- Gate the adapter import behind the optional extra so that importing `mizan.signal`'s adapter module without the extra installed does not require `torch`/`timesfm` to be importable (criterion 8); keep the stub/deterministic forecaster as the default-path implementation used in the 565-test suite.
- Record the TimesFM 2.5 Apache-2.0 license text/commit hash alongside the pinned checkpoint id in the adapter's provenance/licence metadata fields (criterion 11), since Hugging Face licensing tags can change per commit — snapshot the one used.
- When documenting the adapter, state explicitly that TimesFM 2.5 is not Google's latest release (3.0 is) but is the only Apache-2.0, commercially-usable checkpoint among the modern TimesFM line — this is a deliberate downgrade for licensing reasons, not an oversight.

**current version:** Latest repo release is TimesFM 3.0 (checkpoint google/timesfm-3.0-pytorch; weights non-commercial license); the Apache-2.0 checkpoint this build pins is the earlier google/timesfm-2.5-200m-pytorch (200M params, 'third open checkpoint'). PyPI package `timesfm` is at 3.0.2 as fetched.

**api surface**
- timesfm.TimesFM_2p5_200M_torch() — model class for the pinned checkpoint
- model.load_checkpoint() / from_pretrained("google/timesfm-2.5-200m-pytorch") — weight loading
- model.compile(timesfm.ForecastConfig(max_context, max_horizon, normalize_inputs, use_continuous_quantile_head, force_flip_invariance, infer_is_positive, fix_quantile_crossing)) — required before forecasting
- model.forecast(horizon: int, inputs: list[np.ndarray]) -> (point_forecast, quantile_forecast) — point_forecast shape (batch, horizon); quantile_forecast shape (batch, horizon, 10) with mean + deciles 0.1-0.9
- Optional extra install surface: pip install timesfm[torch] (pulls PyTorch) vs base `timesfm` package

**pitfalls**
- Current default PyPI `timesfm` package tracks the 3.0 line (v3.0.2); unpinned installs risk pulling an API surface (TimesFM3Evaluator/ModelConfig/predict_batch) incompatible with the 2.5 ForecastConfig/forecast() surface this build targets. [uncertain]
- TimesFM 3.0 weights carry a non-commercial/non-production license distinct from the Apache-2.0 source code and from the 2.5 checkpoint — do not let the adapter or its dependency pin drift toward 3.0 ids.
- The quantile_forecast output from TimesFM 2.5 is a decile head (10 levels: mean + 0.1-0.9), not a full predictive distribution — using it directly as 'the' probability source would violate the build's calibration requirement that PIT/reliability data derive from realised prices.
- A 2025-10-02 model-card note reports an internal architecture change (fused QKV matrices) requiring a package update for 'consistent' results with the same checkpoint weights — pinning only the checkpoint id without also pinning a compatible `timesfm` package version can produce silently different inference behavior.
- At the time the 2.5 model card was authored, PyPI installation was marked 'coming soon,' with git-clone + `pip install -e .` as the documented path — official packaging for 2.5 specifically is less stable/well-documented than for the newer 3.0 release.
- No official migration/breaking-change document was found enumerating 1.0→2.0→2.5→3.0 API diffs in one place; details had to be cross-referenced from separate model cards and the repo README, which itself is now written primarily around 3.0.

*As of: Hugging Face model card for google/timesfm-2.5-200m-pytorch, commit bdf1544e93ea960edfa912a4fac2ed0a21302ae8, with a model-card note dated 2025-10-02; GitHub repo README and PyPI package page as fetched 2026-11-26 (PyPI shows timesfm 3.0.2 as current).*

**Sources**
- [google/timesfm-2.5-200m-pytorch (Hugging Face model card)](https://huggingface.co/google/timesfm-2.5-200m-pytorch) (official-docs) -- "This checkpoint is not an officially supported Google product. See TimesFM in BigQuery for Google official support."
- [google/timesfm-2.5-200m-pytorch README at commit bdf1544](https://huggingface.co/google/timesfm-2.5-200m-pytorch/blob/bdf1544e93ea960edfa912a4fac2ed0a21302ae8/README.md) (official-docs) -- "model = timesfm.TimesFM_2p5_200M_torch() ... model.compile(timesfm.ForecastConfig(max_context=1024, max_horizon=256, ...)) ... point_forecast, quantile_forecast = model.forecast(horizon=12, inputs=[...])"
- [google-research/timesfm GitHub repository](https://github.com/google-research/timesfm) (repo) -- "TimesFM (Time Series Foundation Model) is a pretrained time-series foundation model developed by Google Research for time-series forecasting."
- [timesfm README.md (raw, master branch)](https://raw.githubusercontent.com/google-research/timesfm/master/README.md) (repo) -- "pip install timesfm[torch] ... pip install timesfm[mlx]"
- [timesfm · PyPI](https://pypi.org/project/timesfm/) (official-docs) -- "Install extras available: [torch], [mlx], [flax], [xreg]; Python >=3.10"
- [A decoder-only foundation model for time-series forecasting (arXiv:2310.10688)](https://arxiv.org/abs/2310.10688) (paper) -- "out-of-the-box zero-shot performance on a variety of public datasets comes close to the accuracy of state-of-the-art supervised forecasting"


### Official documentation: google/timesfm-2.5-200m-pytorch
*Find the OFFICIAL documentation for "google/timesfm-2.5-200m-pytorch": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 4 years (plus foundational forecasting-evaluation literature).*

The build should use the Hugging Face checkpoint google/timesfm-2.5-200m-pytorch, whose weights and source code are Apache-2.0 licensed, loaded via the `timesfm` PyPI/GitHub package's `TimesFM_2p5_200M_torch.from_pretrained()` class, configured with `model.compile(ForecastConfig(...))`, and run via `model.forecast(horizon=..., inputs=[...])` returning point and quantile forecasts. Google has since released TimesFM 3.0 (PyPI 3.0.2, ~Aug–Sept 2026) as the new flagship, but 3.0's self-hosted weights are under a non-commercial license, which is exactly why this build must pin the checkpoint id to the 2.5-200m-pytorch Apache-2.0 release and explicitly reject 3.0. The `timesfm` package should be installed only via an optional extra (`pip install timesfm[torch]`), never as a base dependency, consistent with the gate's requirement to keep torch/TimesFM optional.

**Key findings**
- google/timesfm-2.5-200m-pytorch model weights are licensed Apache-2.0, per the Hugging Face model card.
- TimesFM 3.0 (PyPI 3.0.2, released ~Aug/Sept 2026) is now the latest release; its self-hosted weights use a separate 'timesfm-non-commercial-license-v1.0' license restricting non-Cloud use to non-commercial/non-production purposes — this directly supports the build's requirement to pin 2.5 (Apache-2.0) and reject 3.0.
- Loading pattern: `timesfm.TimesFM_2p5_200M_torch.from_pretrained("google/timesfm-2.5-200m-pytorch", torch_compile=True)`.
- The model must then be configured via `model.compile(ForecastConfig(...))` with fields including `max_context` (example default 1024), `max_horizon` (example default 256), `normalize_inputs=True`, `use_continuous_quantile_head=True`, `force_flip_invariance=True`, `infer_is_positive=True`, `fix_quantile_crossing=True`.
- Inference call: `point_forecast, quantile_forecast = model.forecast(horizon=12, inputs=[...])`, returning `point_forecast.shape == (batch, horizon)` and `quantile_forecast.shape == (batch, horizon, 10)` where column 0 is the mean and columns 1-9 are deciles 0.1 through 0.9.
- Training data cutoffs cited for the checkpoint: Wikimedia Pageviews through November 2023, Google Trends through end of 2022, plus the GiftEvalPretrain dataset and synthetic/augmented series.
- On 2 October 2025 the repository fused the model's QKV matrices for a speed optimisation; the authors state numerical results are unchanged but users must reinstall the latest `timesfm` package to get the change, meaning package version and checkpoint id should both be pinned to avoid silent drift.
- PyPI `timesfm` package install extras observed on the current listing: `[torch]`, `[mlx]`, `[flax]`, `[xreg]`; requires Python >=3.10.
- A direct fetch of the GitHub repo's README specifically for the 2.5-200m checkpoint usage example failed (HTTP 503) on one attempt, and a root README fetch instead surfaced a 3.0-era code example rather than a 2.5-specific one; the Hugging Face model card was the more reliable, consistently-reproducible source for the exact 2.5 usage snippet used above. [uncertain: whether this reflects a genuine documentation reorganisation toward 3.0 or a transient fetch failure]
- One fetched source reported a much larger maximum context length (up to ~16,384 steps) for the 2.5 checkpoint than the 1024 example default shown in the model card's ForecastConfig snippet; the true hard maximum context for this exact pinned checkpoint was not independently confirmed from a single authoritative page opened directly. [uncertain: exact maximum supported context length for timesfm-2.5-200m-pytorch]

**Recommendations**
- Install `timesfm` only via an optional extras group (e.g. `mizan[forecast]` wrapping `timesfm[torch]`), never as a base dependency, so the base package and CI base job stay free of torch/TimesFM (AC #8).
- In the adapter, load with `timesfm.TimesFM_2p5_200M_torch.from_pretrained("google/timesfm-2.5-200m-pytorch", torch_compile=False)` for test/CI determinism; make `torch_compile` configurable but default off outside production-perf paths.
- Pass `ForecastConfig` fields explicitly (max_context, max_horizon, normalize_inputs, use_continuous_quantile_head, force_flip_invariance, infer_is_positive, fix_quantile_crossing) rather than relying on library defaults, since defaults may shift between `timesfm` releases.
- Treat `model.forecast()`'s returned `quantile_forecast` as informational only — never as the probability source for calibration. Compute PIT-histogram and reliability-diagram data from the adapter's point forecast versus realised candle closes instead, which directly satisfies AC #3.
- Add a unit test asserting the pinned adapter model id equals exactly the string `"google/timesfm-2.5-200m-pytorch"`, and a second test that rejects any configuration pointing at a 3.0 checkpoint id, satisfying AC #7 and reflecting the real license split found above.
- Pin an exact `timesfm` package version alongside the checkpoint id (not just a loose version range) given the October 2025 QKV-fusion change, so a future package upgrade cannot silently alter model internals for the frozen offline fixtures.
- Keep the deterministic stub forecaster path (AC #9, #10) fully independent of the `timesfm` import — the gate/adapter interface must be satisfiable by a stub with no torch or network dependency.
- Since TimesFM 3.0 is now the actively developed headline release, capture the exact 2.5-200m-pytorch usage snippet and ForecastConfig fields in this project's own internal docs/tests now, rather than depending on the upstream README continuing to document the superseded 2.5 checkpoint in the same place.

**current version:** timesfm package: 3.0.2 (PyPI, current listing); build-pinned checkpoint: google/timesfm-2.5-200m-pytorch, a stable, still-published, Apache-2.0-licensed checkpoint superseded as flagship by the now non-commercially-licensed 3.0.

**api surface**
- timesfm.TimesFM_2p5_200M_torch.from_pretrained("google/timesfm-2.5-200m-pytorch", torch_compile=...)
- model.compile(ForecastConfig(max_context=..., max_horizon=..., normalize_inputs=True, use_continuous_quantile_head=True, force_flip_invariance=True, infer_is_positive=True, fix_quantile_crossing=True))
- model.forecast(horizon=int, inputs=list[np.ndarray]) -> (point_forecast: shape (batch, horizon), quantile_forecast: shape (batch, horizon, 10))
- pip install timesfm[torch] (optional extra; also timesfm[mlx], timesfm[flax], timesfm[xreg] exist)

**pitfalls**
- TimesFM 3.0 self-hosted weights carry a non-commercial license (timesfm-non-commercial-license-v1.0); only Google Cloud-hosted 3.0 usage is commercially permitted — reinforces why this build pins 2.5 (Apache-2.0) and must reject any 3.0 model id.
- On 2 October 2025 the repo fused the model's QKV matrices for speed; numerical results are claimed unchanged, but the `timesfm` package must be reinstalled — pin exact package version plus checkpoint id to avoid silent drift in frozen offline fixtures.
- `model.forecast()`'s `quantile_forecast` output (mean + deciles 0.1-0.9) must not be used as the probability source for calibration per the build's acceptance criteria; PIT/reliability data must be derived independently from realised prices.
- Documented example defaults for `ForecastConfig` (max_context=1024, max_horizon=256) are much smaller than a context-length figure (~16,384) reported for the 2.5 checkpoint elsewhere; the exact supported maximum for this pinned checkpoint was not independently confirmed from one authoritative page, so do not assume the larger figure without empirical verification. [uncertain]
- `torch_compile=True` is used in the official loading example, which requires an active torch/CUDA-capable environment — confirms this dependency must stay strictly inside the optional extra, never the base install.
- Upstream documentation now foregrounds TimesFM 3.0; one GitHub README fetch for 2.5-specific usage 503'd and another surfaced a 3.0-flavoured example instead of 2.5 — treat the Hugging Face model card as the more durable reference for 2.5 usage syntax going forward. [uncertain]

*As of: 2026-11-26 (checked against Hugging Face model card, GitHub repo, and PyPI package listing for timesfm, with timesfm package currently at 3.0.2 per PyPI; pinned checkpoint google/timesfm-2.5-200m-pytorch remains published and Apache-2.0)*

**Sources**
- [google/timesfm-2.5-200m-pytorch (Hugging Face model card)](https://huggingface.co/google/timesfm-2.5-200m-pytorch) (official-docs) -- "TimesFM (Time Series Foundation Model) is a pretrained time-series foundation model developed by Google Research for time-series forecasting... License: Apache 2.0."
- [google/timesfm-2.5-200m-pytorch README (Hugging Face)](https://huggingface.co/google/timesfm-2.5-200m-pytorch/blob/main/README.md) (official-docs) -- "model = timesfm.TimesFM_2p5_200M_torch.from_pretrained("google/timesfm-2.5-200m-pytorch", torch_compile=True) ... point_forecast, quantile_forecast = model.forecast(horizon=12, inputs=[...])"
- [google-research/timesfm (GitHub repository)](https://github.com/google-research/timesfm) (repo) -- "Weights 1.0-2.5: Apache-2.0. Weights 3.0: Non-commercial license (timesfm-non-commercial-license-v1.0). Commercial/production use permitted through Google Cloud (BigQuery ML, Vertex AI)."
- [google-research/timesfm README (master branch)](https://github.com/google-research/timesfm/blob/master/README.md) (repo) -- "TimesFM 2.5 gets rid of the frequency indicator compared to version 2.0. ... pip install timesfm[torch] / pip install timesfm[mlx]."
- [timesfm · PyPI](https://pypi.org/project/timesfm/) (official-docs) -- "Current Version: 3.0.2. Available Extras: torch, mlx, flax, xreg. Python: >=3.10. ... version 3.0 weights are restricted to 'non-commercial, non-production use' under a separate license."


### Official documentation: Hugging Face Hub
*Find the OFFICIAL documentation for "Hugging Face Hub": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 4 years (plus foundational forecasting-evaluation literature).*

huggingface_hub is the official Python client/CLI for the Hugging Face Hub, currently at v2.4.0 (docs reference links point to /v2.4.0/ across all package-reference pages), installed via `pip install huggingface-hub` (or pulled in transitively by `timesfm`/`transformers`). This build will use it indirectly: the TimesFM adapter calls `timesfm.TimesFM_2p5_200M_torch.from_pretrained('google/timesfm-2.5-200m-pytorch')`, which under the hood resolves to huggingface_hub's `snapshot_download`/`hf_hub_download` to fetch files from the pinned Apache-2.0 repo `google/timesfm-2.5-200m-pytorch`. The library underwent a major v1.0 rewrite (Oct 27, 2025) that changed its HTTP backend, download transport, and CLI — none of which affects the small download/cache surface this build needs, but offline/CI behaviour should be controlled explicitly via `HF_HUB_OFFLINE=1` (or by relying on local fixtures and never invoking the network at all, per the project's 'no network calls' test requirement).

**Key findings**
- Official docs confirm `hf_hub_download()` and `snapshot_download()` as the core download functions; both support `repo_id`, `revision` (branch/tag/commit hash — full hash required, not short), `cache_dir`, `local_dir`, `local_files_only`, `force_download`, and raise `RepositoryNotFoundError`/`RevisionNotFoundError`/`LocalEntryNotFoundError` on failure.
- `snapshot_download()` additionally supports `allow_patterns`/`ignore_patterns` (fnmatch globs) to filter which repo files are pulled, and `max_workers` (default 8) for concurrent downloads.
- Setting `HF_HUB_OFFLINE=1` makes the library skip all HTTP calls and use only the local cache; any `HfApi` call made while this is set raises `OfflineModeIsEnabled`. Cache location is controlled by `HF_HOME` (default `~/.cache/huggingface`) or `HF_HUB_CACHE` (default `$HF_HOME/hub`).
- huggingface_hub v1.0 (released 2025-10-27, per the official HF blog) was a major breaking release: replaced `requests` with `httpx`; made `hf_xet` the default transfer backend and fully removed `hf_transfer`; replaced the `huggingface-cli` command with a new `hf` command; removed the git-based `Repository` class, `HfFolder`, and `InferenceApi`.
- `hf_transfer`/`HF_HUB_ENABLE_HF_TRANSFER` is now a deprecated env var — all transfers go through `hf_xet`, auto-installed as of huggingface_hub 0.32.0.
- The TimesFM 2.5 checkpoint model card at huggingface.co/google/timesfm-2.5-200m-pytorch lists `License: apache-2.0` and shows the recommended load path `timesfm.TimesFM_2p5_200M_torch.from_pretrained('google/timesfm-2.5-200m-pytorch')`, which internally relies on huggingface_hub's snapshot/file download machinery.
- By contrast, TimesFM 3.0 (`google/timesfm-3.0-pytorch`) ships weights under a separate `timesfm-non-commercial-license-v1.0`, restricting self-hosted use to non-commercial/non-production — this is why the build pins to 2.5 and must reject 3.0.
- Deprecated/legacy env vars still honoured but non-authoritative: `HUGGINGFACE_HUB_CACHE` → use `HF_HUB_CACHE`; `HUGGING_FACE_HUB_TOKEN` → use `HF_TOKEN`.

**Recommendations**
- Do not call huggingface_hub (directly or via `timesfm.from_pretrained`) in any offline/CI test path; use fixture/synthetic DuckDB candles and the deterministic stub forecaster so no network call is attempted at all, per acceptance criteria 8/9.
- If the optional TimesFM extra is exercised in a non-CI, real-model path, set `HF_HUB_OFFLINE=1` after a one-time authorized download, and pin `revision` to a full commit hash (not just the repo id) for reproducibility — matches the model-id pin requirement (criterion 7).
- When writing the pin-check test, assert on the literal string `google/timesfm-2.5-200m-pytorch` and explicitly assert that `google/timesfm-3.0-pytorch` (or any `3.0` id) is rejected, since 3.0 weights carry the non-commercial licence that conflicts with the Apache-2.0 requirement.
- Keep `huggingface_hub`/`timesfm`/`torch` entirely inside the optional extra (e.g. `pip install mizan[timesfm]`); the base install and base CI job must not import or require them, consistent with huggingface_hub's own light default footprint.
- Avoid relying on `hf_transfer`/`HF_HUB_ENABLE_HF_TRANSFER` in any setup docs or scripts — it's deprecated in favor of `hf_xet`, which is already the default as of huggingface_hub ≥0.32.0 / v1.0+.

**current version:** huggingface_hub 2.4.0 (per official doc source links resolving to tag v2.4.0); the library's last major breaking release was v1.0 on 2025-10-27 [uncertain: exact 2.4.0 release date not independently opened, taken from search snippet plus consistent doc version-pin links]

**api surface**
- huggingface_hub.hf_hub_download(repo_id, filename, revision=, cache_dir=, local_dir=, local_files_only=, force_download=, token=)
- huggingface_hub.snapshot_download(repo_id, revision=, allow_patterns=, ignore_patterns=, max_workers=, local_files_only=, cache_dir=, local_dir=)
- timesfm.TimesFM_2p5_200M_torch.from_pretrained('google/timesfm-2.5-200m-pytorch') (TimesFM's own wrapper, which calls huggingface_hub internally)
- Environment variables: HF_HOME, HF_HUB_CACHE, HF_HUB_OFFLINE, HF_TOKEN, HF_HUB_DISABLE_TELEMETRY

**pitfalls**
- v1.0 (2025-10-27) is a breaking major release: httpx replaces requests, hf_xet replaces hf_transfer (now removed), `hf` CLI replaces `huggingface-cli`, and the git-based `Repository` class / `HfFolder` / `InferenceApi` were removed — any code or docs referencing those old APIs will break.
- `revision` must be a full-length commit hash, not a short 7-character hash, when pinning to a specific commit.
- `HF_HUB_ENABLE_HF_TRANSFER` is deprecated and non-functional for its original purpose now that hf_xet is the default transfer path — don't use it for 'faster downloads' guidance.
- Even with cached files, `hf_hub_download` still makes a metadata HTTP check by default unless `HF_HUB_OFFLINE=1` is set — relevant for ensuring genuinely zero network calls in offline tests.
- TimesFM 3.0 checkpoints (`google/timesfm-3.0-pytorch`) use a non-commercial, non-production licence distinct from the Apache-2.0 licence on 2.5 and earlier — mixing these up would violate the project's licensing constraint.
- Deprecated env var names (`HUGGINGFACE_HUB_CACHE`, `HUGGING_FACE_HUB_TOKEN`) still work but no longer take precedence over their `HF_`-prefixed replacements — use the new names in any setup scripts.

*As of: huggingface_hub docs as fetched 2026-11-26, reflecting v2.4.0 (package-reference source links point to tag v2.4.0); v1.0 breaking-change blog post dated 2025-10-27*

**Sources**
- [huggingface_hub v1.0: Five Years of Building the Foundation of Open Machine Learning](https://huggingface.co/blog/huggingface-hub-v1) (official-docs) -- "Replaced requests with httpx... hf_xet is now the default, with hf_transfer fully removed... The new hf command replaces the deprecated huggingface-cli"
- [Downloading files · Hugging Face (package_reference/file_download)](https://huggingface.co/docs/huggingface_hub/en/package_reference/file_download) (official-docs) -- "huggingface_hub.hf_hub_download(repo_id: str, filename: str, ... revision: str | None = None, cache_dir: ... local_dir: ... local_files_only: bool = False ...)"
- [Download files from the Hub · Hugging Face (guide)](https://huggingface.co/docs/huggingface_hub/guides/download) (official-docs) -- "As of huggingface_hub 0.32.0, this will also install hf_xet... hf_transfer was formerly used with the LFS storage backend and is now deprecated; use hf_xet instead."
- [Environment variables · Hugging Face (package_reference/environment_variables)](https://huggingface.co/docs/huggingface_hub/en/package_reference/environment_variables) (official-docs) -- "If set, no HTTP calls will be made to the Hugging Face Hub... HF_HUB_OFFLINE... an OfflineModeIsEnabled exception will be raised."
- [google/timesfm-2.5-200m-pytorch · Hugging Face](https://huggingface.co/google/timesfm-2.5-200m-pytorch) (official-docs) -- "License: apache-2.0 ... import timesfm
model = timesfm.TimesFM_2p5_200M_torch.from_pretrained('google/timesfm-2.5-200m-pytorch'"


### Official documentation: PyTorch
*Find the OFFICIAL documentation for "PyTorch": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 4 years (plus foundational forecasting-evaluation literature).*

PyTorch's official docs (pytorch.org/blog, docs.pytorch.org) confirm the current stable release is PyTorch 2.15 (released ~2026-10-28), requiring Python 3.11+ (3.10 support dropped) and shipping CUDA 13.2/13.4 wheels, with CPU-only wheels installed via the standard 'pip install torch' pattern (optionally pinned to a CPU index URL). For this build's optional 'torch' extra used only for TimesFM inference, the relevant API surface is narrow: tensor/device management, torch.no_grad()/eval-mode inference, and torch.load with the now-default weights_only=True safe-deserialization behavior — directly relevant to the adapter's provenance/safety requirements. The most consequential recent change for an inference-only adapter is the weights_only default flip (now True per the official torch.load docs), which affects how any locally cached TimesFM checkpoint is loaded; Hugging Face-style safetensors loading sidesteps this but any direct torch.load call in the adapter must be audited.

**Key findings**
- Current stable release per official PyTorch blog is 2.15, page 'Last updated: 2026-10-28', following 2.14 and 2.13 in the same year's cadence (pytorch.org/blog/pytorch-2-15-release-blog/).
- PyTorch 2.15 requires Python 3.11 or newer; Python 3.10 wheels are no longer built and 3.10 is no longer tested in CI (official 2.15 release blog, 'Deprecations and Backwards-Incompatible Changes' section).
- PyTorch 2.15 also drops macOS 14 support for MPS acceleration (official 2.15 release blog) — not directly relevant to a CPU/CI-only build but confirms the project is actively dropping older platform support.
- The official torch.load docs (docs.pytorch.org/docs/2.15/generated/torch.load.html) state the weights_only parameter now defaults to True, restricting the unpickler to tensors, primitive types, dicts, and types explicitly added via torch.serialization.add_safe_globals(); the docs explicitly warn 'Never load data from an untrusted source.'
- [removed by OSA: this line looked like an instruction aimed at an AI (remote-exec)]
- [uncertain] Per aggregated secondary reporting (not independently opened against the primary 2.6/2.7/2.8 release blogs), PyTorch 2.6 (~Jan 2025) is where the weights_only default first flipped to True as a breaking change; PyTorch 2.8 deprecated torch.ao.quantization in favor of torchao; PyTorch 2.9 restricted custom ops from returning tensors that alias input storage.
- torchvision and torchaudio are separate packages from torch and are not needed for a TimesFM-only, CPU-inference adapter — only 'torch' itself is required as the heavy optional dependency.

**Recommendations**
- Pin the optional extra to a plain 'torch' dependency (no torchvision/torchaudio) since the adapter only needs tensor ops and inference, not vision/audio utilities — keeps the extra as light as the TimesFM use case allows.
- Do not require Python 3.11+ repo-wide just to satisfy the latest torch; if the base project supports an older Python, verify compatibility by pinning the torch extra to a version range known to support it, or document the extra's own minimum Python floor separately from the base package's.
- Any adapter code path that calls torch.load directly on a cached TimesFM checkpoint should explicitly keep weights_only=True (the current official default) rather than overriding it, and should never load checkpoints from a non-pinned/untrusted source — this aligns directly with the acceptance criterion requiring provenance/licence metadata on every adapter output.
- Wrap all torch/TimesFM imports behind the optional-extra boundary (lazy import inside the adapter module, not at package top level) so that installing the base package genuinely never imports torch, satisfying the 'base install does not install torch' criterion.
- Do not rely on GPU/CUDA-specific PyTorch 2.8+ changes (e.g., dropped Maxwell/Pascal/Volta support) since this build is backtest/CPU-oriented and research-only; treat GPU wheel variants as out of scope.
- Re-verify the exact current CPU pip install incantation against pytorch.org's live install selector before finalizing the extras definition, since that page could not be rendered as readable text in this research pass and the specific --index-url form carries residual uncertainty.

**current version:** PyTorch 2.15 (as of the 2026-10-28 official release blog)

**api surface**
- torch.load(..., weights_only=True) for safe checkpoint deserialization (default True as of current docs)
- torch.no_grad() / model.eval() for zero-shot inference-only forward passes
- torch.device('cpu') and tensor .to(device) for explicit CPU-only execution
- torch.Tensor construction/dtype handling (float32) for feeding candle-derived sequences to TimesFM
- torch.manual_seed() if any torch-side randomness needs to be pinned for determinism (noting the deterministic stub forecaster itself should not require torch at all)

**pitfalls**
- torch.load's weights_only default is now True — any direct (non-safetensors) checkpoint loading code must not silently flip this to False just to make loading 'work', since that reopens the arbitrary-deserialization risk the docs explicitly warn against.
- PyTorch 2.15 dropped Python 3.10 support; if the project or CI pins an older Python for the base install, the torch extra's version range must be capped below 2.15 or the base Python floor raised — otherwise `pip install .[forecast]`-style extras could fail in CI.
- [uncertain] PyTorch 2.8 began deprecating torch.ao.quantization (migrate to torchao) — irrelevant unless the adapter ever touches quantized weights, but worth avoiding entirely for a zero-shot CPU adapter.
- [uncertain] PyTorch 2.9 disallowed custom ops returning tensors aliasing input storage — only relevant if writing custom C++/CUDA ops, which this build should not need.
- The official 'Get Started Locally' installer-selector page is heavily JS/page-builder driven; scraping it programmatically (e.g., in docs or CI scripts) is brittle — prefer the stable, documented pip/uv install forms shown in release blogs instead of scraping the selector widget.

*As of: PyTorch 2.15, release blog dated 2026-10-28; torch.load docs fetched against the 2.15 docs tree*

**Sources**
- [PyTorch 2.15 Release Blog](https://pytorch.org/blog/pytorch-2-15-release-blog/) (official-docs) -- "PyTorch 2.15 requires Python 3.11 or newer: 3.10 wheels are no longer built, and 3.10 is no longer tested in CI."
- [PyTorch 2.9 Release Blog](https://pytorch.org/blog/pytorch-2-9/) (official-docs) -- "curl -LsSf https://astral.sh/uv/install.sh | ... uv pip install torch"
- [torch.load — PyTorch 2.15 documentation](https://docs.pytorch.org/docs/2.15/generated/torch.load.html) (official-docs) -- "Indicates whether unpickler should be restricted to loading only tensors, primitive types, dictionaries and any types added via torch.serialization.add_safe_globals(). ... Never load data from an untrusted source."


### Official documentation: Pydantic
*Find the OFFICIAL documentation for "Pydantic": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 4 years (plus foundational forecasting-evaluation literature).*

Pydantic's official docs (pydantic.dev/docs/validation) confirm the current stable release is v2.14.4 (released 2026-11-19), installed via `pip install pydantic`. For this build's frozen Pydantic models the relevant API is `ConfigDict(frozen=True, strict=True, extra='forbid')` set as `model_config` on `BaseModel` subclasses, with `@field_validator`/`@model_validator` for any validation logic. The v1→v2 migration (landed 2023, last v1 patch v1.10.27 released 2026-10-29 marks v1 as finished/EOL) renamed most methods (`dict()`→`model_dump()`, `parse_obj()`→`model_validate()`) and changed `Config` class to `model_config` dict — relevant because any adapter/gate code must use v2-only API, not v1 patterns. mypy --strict integration requires the `pydantic.mypy` plugin plus a `[tool.pydantic-mypy]` block (`init_forbid_extra`, `init_typed`, `warn_required_dynamic_aliases`) to get full strict-mode benefit on frozen models.

**Key findings**
- Current stable version: Pydantic v2.14.4, released 2026-11-19 (per official docs page content fetched live); most recent prior releases v2.14.3 (2026-11-04), v2.14.2 (2026-10-29), v2.14.1 (2026-10-11), v2.14.0 (2026-10-08).
- v1.10.27 (2026-10-29) is described on the official docs as the final v1 release — v1 is effectively EOL; new code should target v2 only.
- Installation: `pip install pydantic` (no extras needed for core frozen-model usage); official quote: 'Installing Pydantic is as simple as: pip install pydantic'.
- Frozen models: set `model_config = ConfigDict(frozen=True)` on a `BaseModel` subclass; attempting attribute assignment raises `ValidationError` with `type=frozen_instance`. Nested mutable containers (dict/list fields) remain mutable even when the model itself is frozen.
- Strict mode: `ConfigDict(strict=True)` globally, or `Field(strict=True)` / `Annotated[int, Strict()]` (e.g. `StrictInt`) per-field; field-level strict settings override model-level config.
- `extra='forbid'` (vs default `'ignore'` and `'allow'`) raises validation errors on unexpected keyword fields — relevant to the contract requiring provenance/licence fields be mandatory, not silently dropped.
- mypy plugin: add `plugins = ["pydantic.mypy"]` under `[tool.mypy]`; a `[tool.pydantic-mypy]` section with `init_forbid_extra = true`, `init_typed = true`, `warn_required_dynamic_aliases = true` gives stricter type-checking of model `__init__` signatures, complementing (not replacing) mypy's own `--strict` flags.
- v2 validator decorators: `@field_validator('field', mode='after'|'before'|'plain'|'wrap')` (must be combined with `@classmethod`) and `@model_validator(mode='after'|'before'|'wrap')` (mode='after' is an instance method returning `Self`) replace v1's `@validator`/`@root_validator`.
- v1→v2 breaking changes documented on the official migration page: `dict()`→`model_dump()`, `json()`→`model_dump_json()`, `parse_obj()`→`model_validate()`, `construct()`→`model_construct()`; nested `class Config` replaced by `model_config` dict; `allow_mutation` removed in favor of `frozen`; `orm_mode`→`from_attributes`; `BaseSettings` moved to separate `pydantic-settings` package; `Constrained*` classes removed in favor of `Annotated[type, Field(...)]`; float→int coercion now rejects non-zero decimals; bare `Optional[str]` without a default is now required-but-nullable, matching dataclass semantics.
- Deprecated v1-style methods still function in v2 but emit `DeprecationWarning`, so `ruff`/mypy-clean, warning-free code for this build should use only the `model_*` v2 API.

**Recommendations**
- Use `model_config = ConfigDict(frozen=True, strict=True, extra='forbid')` on every adapter/gate output model to satisfy 'all new models are frozen Pydantic' plus reject malformed/missing provenance and licence fields (acceptance criterion 11) at construction time via Pydantic validation rather than a manual check.
- Require provenance/licence fields as plain required fields (no default) so that `extra='forbid'` plus missing-field validation naturally produces the 'test rejects construction when they are missing' behavior.
- Add `plugins = ["pydantic.mypy"]` to `[tool.mypy]` and a `[tool.pydantic-mypy]` block with `init_forbid_extra = true, init_typed = true, warn_required_dynamic_aliases = true` so mypy --strict correctly type-checks frozen-model constructors used by the gate and adapter.
- Use only v2 API (`model_dump`, `model_validate`, `model_construct`, `field_validator`/`model_validator` with explicit `mode=`) — do not use deprecated v1-era names, since they will raise `DeprecationWarning` under ruff/mypy-clean requirements and the project should not rely on a library edition (v1) that is now EOL.
- For verdict/criterion fields in the gate output, consider `StrictBool`/`StrictInt` or `Field(strict=True)` on literal verdict fields so a caller cannot pass a loosely-coerced value where a computed one is expected — reinforcing 'no code path lets a caller-supplied boolean set the verdict'.
- Pin pydantic in the base dependency set only (it has no heavy transitive deps), keeping it fully separate from the torch/TimesFM optional extra.

**current version:** 2.14.4

**api surface**
- pydantic.BaseModel
- pydantic.ConfigDict(frozen=True, strict=True, extra='forbid')
- model_config class attribute
- pydantic.Field(strict=True, ...)
- pydantic.StrictInt / pydantic.StrictBool / Annotated[T, Strict()]
- @field_validator(<field>, mode='after'|'before'|'plain'|'wrap') + @classmethod
- @model_validator(mode='after'|'before'|'wrap')
- model_dump() / model_dump_json()
- model_validate() / model_validate_json()
- model_construct()
- pydantic.mypy plugin via [tool.mypy] plugins and [tool.pydantic-mypy] settings

**pitfalls**
- v1 is finished: last release v1.10.27 (2026-10-29) is marked the final v1 release on the official docs — do not target v1-only APIs.
- Deprecated v1 methods (dict(), json(), parse_obj(), construct(), @validator, @root_validator, nested class Config, allow_mutation, orm_mode) still run under v2 but emit DeprecationWarning, which can fail a warnings-as-errors/ruff-clean gate.
- frozen=True blocks attribute reassignment but does NOT deep-freeze nested mutable containers (dict/list fields can still be mutated in place) — relevant if any gate output model nests a dict/list that should also be immutable.
- Strict mode and float→int coercion changed semantics versus v1: Model(x=10.2) where x: int now raises a validation error instead of silently truncating.
- Optional[str] without an explicit default is now a required-but-nullable field (must be passed, can be None) — easy source of accidental 'missing required field' errors if code assumes v1's implicit-default-None behavior.
- BaseSettings, color/payment-card types, and Constrained* classes were removed/relocated from core pydantic in v2 (now in pydantic-settings / pydantic-extra-types, or replaced by Annotated[Field(...)]) — do not import from pydantic directly.
- mypy --strict alone does not get full Pydantic-aware checking; the pydantic.mypy plugin plus [tool.pydantic-mypy] settings (init_forbid_extra, init_typed, warn_required_dynamic_aliases) must be explicitly configured for frozen-model constructors to type-check correctly.

*As of: v2.14.4, documentation fetched 2026-11-26*

**Sources**
- [Pydantic — Get Started (official docs)](https://pydantic.dev/docs/validation/latest/get-started/) (official-docs) -- "Installing Pydantic is as simple as: pip install pydantic"
- [Pydantic — Models concepts (official docs)](https://pydantic.dev/docs/validation/latest/concepts/models/) (official-docs) -- "To make a Pydantic model immutable, use model_config with ConfigDict and set frozen=True ... Raises ValidationError with type=frozen_instance"
- [Pydantic — Migration guide v1→v2 (official docs)](https://pydantic.dev/docs/validation/latest/migration/) (official-docs) -- "dict() → model_dump() ... Models now use a model_config class attribute (a dictionary) instead of a nested Config class."
- [Pydantic — Strict Mode concepts (official docs)](https://pydantic.dev/docs/validation/latest/concepts/strict_mode/) (official-docs) -- "When strict mode is enabled, Pydantic will be much less lenient when coercing data, and will instead error if the data is not of the correct type."
- [Pydantic — Mypy integration (official docs)](https://pydantic.dev/docs/validation/latest/integrations/dev-tools/mypy/) (official-docs) -- "plugins = ["pydantic.mypy"] ... [tool.pydantic-mypy] init_forbid_extra = true"
- [Pydantic — Validators concepts (official docs)](https://pydantic.dev/docs/validation/latest/concepts/validators/) (official-docs) -- "@field_validator('number', mode='after') @classmethod def validate_number(cls, value: int) -> int: ... return value"
- [Pydantic release history (fetched via official source)](https://github.com/pydantic/pydantic/releases) (repo) -- "v2.14.4 - November 19, 2026 ... v1.10.27 - October 29, 2026 (final v1 release)"


### Official documentation: mypy
*Find the OFFICIAL documentation for "mypy": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 4 years (plus foundational forecasting-evaluation literature).*

Mypy's official docs (mypy.readthedocs.io) and PyPI show the current stable release is 2.4.1 (Oct 2026), installed via `python3 -m pip install mypy` and requiring Python 3.10+ to run the tool itself. For this build, the relevant API surface is the `--strict` CLI flag (or `[tool.mypy] strict = true` in pyproject.toml), per-module override sections, and the Pydantic mypy plugin (`plugins = pydantic.mypy` in `[tool.mypy]`), which is documented to correctly flag mutation attempts on `frozen=True` Pydantic models. The last 4 years of mypy releases (1.x through 2.4) introduced several breaking changes worth checking against CI — most notably Python 3.9 support being dropped as a check target in 2.0, `--strict-bytes` becoming default in 2.0, and a new default native parser in 2.4 that no longer honors old-style `# type: int` comments in `for`/`with` statements.

**Key findings**
- Current stable mypy release per PyPI project page: 2.4.1, released 2026-10-28.
- Mypy's own changelog/blog (mypy-lang.blogspot.com) dates the 2.4 feature release to 2026-10-01; 2.4.1 is a point release on top of it.
- Mypy requires Python >=3.10 to run; PyPI classifiers list support for CPython 3.10 through 3.15.
- Official install command from docs: `python3 -m pip install mypy`; run with `mypy program.py` or `mypy <package_dir>`.
- `--strict` (as of the current stable docs) enables: disallow_any_generics, disallow_subclassing_any, disallow_untyped_calls, disallow_untyped_defs, disallow_incomplete_defs, check_untyped_defs, disallow_untyped_decorators, warn_redundant_casts, warn_unused_ignores, warn_return_any, no_implicit_reexport, strict_equality, extra_checks, plus warn_unused_configs. `--warn-unreachable` is explicitly NOT part of --strict.
- mypy 2.0 (2026-05-06): dropped support for targeting Python 3.9; enabled `--local-partial-types` by default; enabled `--strict-bytes` by default (bytearray/memoryview no longer implicitly assignable to bytes, per PEP 688); changed `--allow-redefinition` to match prior `--allow-redefinition-new` semantics.
- mypy 2.4 (2026-10-01): new default native parser (Ruff-based) replacing the legacy parser (legacy parser slated for removal 'early 2027'); parallel type checking no longer experimental (up to 5x speedup with 8 workers); Python 3.15 support; PEP 661 sentinel type support.
- mypy 2.4 breaking change: type comments for loop/with variables (e.g. `for i in x:  # type: int`) are now ignored under the native parser — must use variable annotations instead.
- mypy 2.2 (2026-07-07): Closed TypedDicts (PEP 728), complete TypeVar defaults (PEP 696) support — relevant if the build's frozen Pydantic models use TypedDict helpers anywhere.
- mypy 1.20 (2026-03-31): reworked type-narrowing implementation, SQLite/binary cache format enabled by default — a cache-format change that can require clearing `.mypy_cache` after upgrading across this boundary.
- Pydantic's official mypy integration docs confirm the mypy plugin enforces frozen-model immutability: setting `frozen=True` on a Pydantic model causes mypy (with the plugin enabled) to flag attempted field mutation as an error.
- Pydantic docs state the plugin is 'tested against the latest mypy version. Older versions might work but won't be tested' — implying the project should track a recent mypy release rather than pin an old one.
- Mypy supports config via either `mypy.ini` or `[tool.mypy]` in `pyproject.toml`, with per-module overrides (`[mypy-<pattern>]` sections, or `[[tool.mypy.overrides]]` in TOML) to scope strictness to specific packages (e.g. keeping legacy/equity-era modules at a lower strictness tier if ever needed, though this build must not touch those files anyway).

**Recommendations**
- Enable mypy strict mode via `[tool.mypy] strict = true` in pyproject.toml for the new mizan/crypto/, mizan/execution/, and mizan/signal/ modules, matching acceptance criterion 12.
- Enable the Pydantic mypy plugin (`plugins = ["pydantic.mypy"]`) so frozen-model violations (accidental mutation of the new frozen Pydantic adapter/gate output models) are caught statically, not just at runtime.
- Pin or at minimum pin-range the mypy version in CI (e.g. require >=1.20,<3.0 or similar) rather than floating to `latest`, since 2.0/2.4 introduced real default-behavior changes (strict-bytes, native parser) that could silently change CI results between runs.
- Avoid legacy type comments (`# type: ...`) in any new `for`/`with` loop code in the new modules — use PEP 526 variable annotations instead, since the native parser (default since 2.4) drops support for the old comment form.
- If CI runs on Python 3.9 or earlier for any other part of the repo, verify mypy 2.0+ can still target it — 3.9 targeting was removed in 2.0; the build should confirm target Python version compatibility before upgrading mypy in CI.
- Because the TimesFM/torch stack is an optional extra, make sure mypy runs (in the 'base' CI job) do not require torch's type stubs to be installed — use per-module overrides or `ignore_missing_imports` only for the torch/timesfm import boundary, not globally, to keep strictness elsewhere intact.

**current version:** 2.4.1 (released 2026-10-28, per PyPI; the 2.4 feature line itself was announced 2026-10-01 on the mypy blog)

**api surface**
- CLI: `mypy <path>` to run type checks
- CLI flag: `--strict` (bundles disallow_any_generics, disallow_subclassing_any, disallow_untyped_calls, disallow_untyped_defs, disallow_incomplete_defs, check_untyped_defs, disallow_untyped_decorators, warn_redundant_casts, warn_unused_ignores, warn_return_any, no_implicit_reexport, strict_equality, extra_checks, warn_unused_configs)
- Config file: `pyproject.toml` `[tool.mypy]` section (or `mypy.ini`)
- Per-module overrides: `[[tool.mypy.overrides]]` (TOML) / `[mypy-<module_pattern>]` (ini) — useful for scoping the optional torch/timesfm import boundary
- Plugin config: `plugins = ["pydantic.mypy"]` and `[tool.pydantic-mypy]` options (`init_forbid_extra`, `init_typed`, `warn_required_dynamic_aliases`) for frozen-model-aware checking
- Stub installation: `python3 -m pip install types-<distribution>` for third-party libs lacking inline types

**pitfalls**
- mypy 2.0 (2026-05-06) dropped support for targeting Python 3.9; confirm the repo's target Python version is still supported before any CI mypy bump.
- mypy 2.0 enabled `--strict-bytes` by default (bytearray/memoryview no longer implicitly compatible with bytes per PEP 688) — can surface new errors on upgrade.
- mypy 2.4 (2026-10-01) switched to a new default native (Ruff-based) parser; it drops support for legacy `# type: ...` comments on `for`/`with` loop variables — use annotations instead. Legacy parser is slated for removal 'early 2027'.
- mypy 1.20 (2026-03-31) changed the on-disk cache format (binary/SQLite cache) — stale `.mypy_cache` directories from pre-1.20 runs may need clearing after an upgrade.
- `--strict` does NOT include `--warn-unreachable`; if unreachable-code detection is desired for the gate's invariant-checking logic, it must be added explicitly alongside `--strict`.
- The Pydantic mypy plugin is only tested against the latest mypy version at any given time — pinning an old mypy with a newer Pydantic plugin (or vice versa) is explicitly called out as untested combination risk.

*As of: 2026-11-26 (mypy 2.4.1, released 2026-10-28, per PyPI; mypy 2.4 changelog dated 2026-10-01 per mypy-lang.blogspot.com)*

**Sources**
- [mypy documentation (stable) — index](https://mypy.readthedocs.io/en/stable/) (official-docs) -- "Mypy is a static type checker for Python. ... Getting started: Installing and running mypy, Strict mode and configuration."
- [mypy · PyPI](https://pypi.org/project/mypy/) (official-docs) -- "Development Status :: 5 - Production/Stable; Programming Language :: Python :: 3.10 ... 3.15; Requires: Python >=3.10"
- [mypy docs — Using mypy with an existing codebase (strict mode flags)](https://mypy.readthedocs.io/en/stable/existing_code.html) (official-docs) -- "warn_unused_configs, warn_redundant_casts, warn_unused_ignores, strict_equality ... check_untyped_defs ... disallow_untyped_calls, disallow_incomplete_defs, disallow_untyped_defs ... no_implicit_reexport, warn_return_any, extra_checks"
- [mypy docs — Command line reference](https://mypy.readthedocs.io/en/stable/command_line.html) (official-docs) -- "--strict ... This flag enables ... --disallow-any-generics --disallow-subclassing-any ... --strict-equality --extra-checks ... Note: --warn-unreachable is not enabled by --strict"
- [mypy docs — Getting started](https://mypy.readthedocs.io/en/stable/getting_started.html) (official-docs) -- "python3 -m pip install mypy ... Mypy requires Python 3.10 or later to run. ... mypy program.py"
- [Pydantic docs — mypy plugin integration](https://pydantic.dev/docs/validation/latest/integrations/dev-tools/mypy/) (official-docs) -- "If the frozen configuration is set to True, you will get an error if you try mutating a model field. ... The Pydantic mypy plugin is tested against the latest mypy version."
- [The mypy blog — release announcements](https://mypy-lang.blogspot.com/) (official-docs) -- "Mypy 2.0 Released ... --strict-bytes is now enabled by default ... Dropped support for targeting Python 3.9 ... Mypy 2.4 Released ... native parser is now used by default"


### Official documentation: ruff
*Find the OFFICIAL documentation for "ruff": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 4 years (plus foundational forecasting-evaluation literature).*

Ruff is Astral's Rust-based Python linter and formatter (`pip install ruff`), currently at stable version 0.17.6 (released 2026-11-19 per PyPI). For this build it will be used purely via `ruff check` (linting) and config in `pyproject.toml` under `[tool.ruff]` / `[tool.ruff.lint]` / `[tool.ruff.format]`, which the acceptance criteria require to be 'clean'. No API is imported in Python code — it's a CLI/CI tool, so the relevant surface is config schema, rule selection, and exit codes, not a programmatic API.

**Key findings**
- Current stable version: 0.17.6, released 2026-11-19, confirmed on PyPI (pypi.org/project/ruff/).
- Install methods per official docs: `pip install ruff`, `pipx install ruff`, `uv tool install ruff@latest` / `uv add --dev ruff`, Homebrew, Conda, Docker (`ghcr.io/astral-sh/ruff`), and standalone installers (0.5.0+) for macOS/Linux/Windows with version-pinned install URLs (e.g. astral.sh/ruff/<version>/install.sh).
- Config lives in `pyproject.toml` under `[tool.ruff]` (global: `line-length`, `target-version`, `exclude`), `[tool.ruff.lint]` (rule `select`/`ignore`/`extend-select`, `per-file-ignores`, `fixable`/`unfixable`), and `[tool.ruff.format]` (quote-style, indent-style) — or an equivalent flat `ruff.toml`/`.ruff.toml` without the `[tool.ruff]` prefix.
- Default-enabled rule families: F (Pyflakes), E/W (pycodestyle), B (flake8-bugbear), UP (pyupgrade), RUF (Ruff-native), plus others; stylistic rules that overlap with the formatter are omitted by default. I (isort), S (bandit), C4 (comprehensions) etc. must be opted in via `select`/`extend-select`.
- `ruff check` is the lint entrypoint; key flags: `--fix`, `--unsafe-fixes`, `--select`, `--watch`, `--add-noqa`, `--exit-zero`, `--exit-non-zero-on-fix`, `--output-format` (json/full/etc.). Exit codes: 0 = clean/all-fixed, 1 = violations found, 2 = abnormal termination/invalid config.
- `ruff format` is a separate command, a near drop-in Black replacement (>99.9% line-identical on large codebases like Django/Zulip) but does NOT sort imports — isort behavior requires `ruff check --select I --fix` separately.
- Ruff 0.1.0 (official changelog, astral-sh/ruff/changelogs/0.1.x.md) made breaking changes still relevant to any config written against pre-2023 examples: unsafe fixes are no longer applied/shown without explicit opt-in; formatting-specific rules dropped from the default set; the deprecated `format` setting/`RUFF_FORMAT` env var/`--format` CLI flag were removed in favor of `output-format`/`RUFF_OUTPUT_FORMAT`/`--output-format`.
- Ruff 0.17.0 (Oct 2026, GitHub releases) is the most recent breaking release: default target Python version bumped from 3.10 to 3.11 when unconfigured; several `flake8-datetimez` (DTZ) rules removed from the default set while `F406` was added to defaults; JUnit output format changed (`skipped` vs `disabled` attribute); default `full` output format now always shows unsafe fixes/suggestions regardless of the `unsafe-fixes` setting; `datetime as dt` added as a conventional import alias.
- Known pitfall flagged in official formatter docs: certain lint rules conflict with the formatter and should be disabled when both are used — specifically indentation/whitespace rules (W191, E111), quote rules (Q000–Q004), and trailing-comma rules (COM812, COM819); Ruff emits a warning when such conflicts are detected.
- The official docs do not describe any mypy integration or mypy-specific interplay — ruff and mypy are independent tools invoked separately in CI; this build's requirement of 'mypy --strict, ruff clean, pytest green' means three independent CLI invocations, not a combined API.

**Recommendations**
- Pin ruff as a dev/CI dependency (e.g. in pyproject.toml `[dependency-groups]`/`[project.optional-dependencies]` dev extra or a requirements-dev file), invoked in CI as a separate `ruff check .` (and optionally `ruff format --check .`) step alongside `mypy --strict` and `pytest` — do not try to call ruff from Python code.
- Use `[tool.ruff.lint]` (not bare `[tool.ruff]`) for `select`/`ignore`/`extend-select`/`per-file-ignores` — the flat pre-0.1.0 schema is obsolete.
- Since this build targets strict typing and frozen Pydantic models, extend-select at least `UP` (pyupgrade) and consider `I` (isort) for import ordering and `B` (bugbear) for correctness; leave stylistic/formatting-overlap rules to `ruff format` rather than `ruff check`.
- [removed by OSA: this line looked like an instruction aimed at an AI (override)]
- Explicitly set `target-version` in `[tool.ruff]` rather than relying on auto-detection, since the default inferred version has changed across releases (3.10 → 3.11 in 0.17.0) and an unpinned target could silently shift which syntax/rules apply after an upstream ruff upgrade.
- Treat `ruff check` exit code 1 (violations) as the CI failure signal per acceptance criterion 12 ('ruff clean'); exit code 2 indicates a config/internal error and should be treated as a build/tooling failure distinct from lint findings.
- Pin an exact or caret-range ruff version in CI to avoid unannounced default-rule-set drift (as happened in 0.17.0) silently changing what 'ruff clean' means between runs.

**current version:** 0.17.6 (released 2026-11-19)

**api surface**
- CLI: `ruff check [PATH...]` — lint entrypoint; flags `--fix`, `--unsafe-fixes`, `--select`, `--watch`, `--add-noqa`, `--exit-zero`, `--exit-non-zero-on-fix`, `--output-format`
- CLI: `ruff format [PATH...]` and `ruff format --check` — Black-style formatting / format-check mode
- Config file: `pyproject.toml` `[tool.ruff]` (line-length, indent-width, target-version, exclude) — or standalone `ruff.toml`/`.ruff.toml`
- Config file: `[tool.ruff.lint]` — select, ignore, extend-select, per-file-ignores, fixable, unfixable
- Config file: `[tool.ruff.format]` — quote-style, indent-style
- Exit codes 0/1/2 used as CI pass/fail signal for the 'ruff clean' acceptance criterion

**pitfalls**
- 0.1.0 (2023, foundational for current schema): removed the deprecated top-level `format` setting/`--format` flag/`RUFF_FORMAT` env var in favor of `output-format`/`--output-format`/`RUFF_OUTPUT_FORMAT`; unsafe fixes no longer applied/shown without explicit opt-in; formatting-overlap rules dropped from defaults.
- 0.17.0 (Oct 2026): default inferred `target-version` moved from py3.10 to py3.11 when unset — can silently change which rules/syntax apply after upgrading ruff without an explicit `target-version`.
- 0.17.0: several flake8-datetimez (DTZ*) rules removed from defaults while F406 was added to defaults — 'ruff clean' baseline can shift across minor versions without any code change.
- 0.17.0: default `full` output format now always shows unsafe fixes/suggestions regardless of the `unsafe-fixes` setting; CI output parsing/log size expectations may change.
- Known conflict (official formatter docs): rules COM812, COM819, Q000–Q004, W191, E111 conflict with `ruff format` and should be disabled in `[tool.ruff.lint.ignore]` when both linter and formatter are used.
- `ruff format` does not sort imports — isort-equivalent behavior requires a separate `ruff check --select I --fix` (or equivalent CI step), not assumed by `ruff format` alone.
- Line-wrapping in the formatter is best-effort; formatted lines can still exceed configured `line-length`, so E501 may still fire after formatting.

*As of: 2026-11-26 (ruff 0.17.6, released 2026-11-19)*

**Sources**
- [Ruff — Overview](https://docs.astral.sh/ruff/) (official-docs) -- "Ruff is an extremely fast Python linter and code formatter, written in Rust."
- [ruff · PyPI](https://pypi.org/project/ruff/) (official-docs) -- "0.17.6 ... An extremely fast Python linter and code formatter, written in Rust."
- [Installing Ruff](https://docs.astral.sh/ruff/installation/) (official-docs) -- "uv tool install ruff@latest ... pipx install ruff ... standalone installers for macOS, Linux, and Windows"
- [Configuring Ruff](https://docs.astral.sh/ruff/configuration/) (official-docs) -- "[tool.ruff.lint] ... extend-select = ["B"] ... [tool.ruff.format] ... quote-style = "double""
- [Rules](https://docs.astral.sh/ruff/rules/) (official-docs) -- "By default, Ruff enables rules from the F, E, B, UP, and RUF categories ... omitting any stylistic rules that overlap with the use of a formatter"
- [The Ruff Linter](https://docs.astral.sh/ruff/linter/) (official-docs) -- "--exit-zero ... --exit-non-zero-on-fix ... 0: No violations ... 1: Violations were detected ... 2: abnormal termination"
- [The Ruff Formatter](https://docs.astral.sh/ruff/formatter/) (official-docs) -- "designed as a drop-in replacement for Black ... over 99.9% of lines are formatted identically ... the formatter doesn't sort imports"
- [astral-sh/ruff CHANGELOG.md](https://github.com/astral-sh/ruff/blob/main/CHANGELOG.md) (official-docs) -- "versions 0.17.6 down through 0.17.0 ... references to separate changelog files for versions 0.16.x and earlier"
- [astral-sh/ruff changelogs/0.1.x.md](https://raw.githubusercontent.com/astral-sh/ruff/main/changelogs/0.1.x.md) (official-docs) -- "Unsafe fixes are no longer displayed or applied without opt-in ... drop formatting specific rules from the default set ... deprecated format setting was entirely removed"
- [Ruff v0.1.0 — Astral Blog](https://astral.sh/blog/ruff-v0.1.0) (official-docs) -- "The minor version will be used for stabilization of preview features, changes to stable behavior, and breaking changes."
- [astral-sh/ruff Releases](https://github.com/astral-sh/ruff/releases) (repo) -- "0.17.0 ... Ruff now defaults to Python 3.11 instead of 3.10 when no Python version is configured"


### Official documentation: pytest
_Reused from an earlier run (project DTRW, 1 days old); not researched again in this run._
*Find the OFFICIAL documentation for "pytest": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 4 years (plus foundational forecasting-evaluation literature).*

The official pytest docs (docs.pytest.org) show the current stable release is pytest 9.2.0 (released 2026-10-27), installed via `pip install -U pytest` into a venv, requiring Python >=3.10 (so it is compatible with this build's Python 3.11+ target). The build will use pytest's plain-`assert` introspection, fixtures (including `tmp_path`, `monkeypatch`), `@pytest.mark.parametrize`, `conftest.py`, and `pyproject.toml`/`pytest.ini` configuration plus CLI flags like `-k`/`-q`. Over the last ~3 years pytest moved from 7.x through 8.x to 9.x, dropping Python 3.8 and 3.9 support, making async-test failures hard errors without a plugin, making several `parametrize` arguments keyword-only, and turning various long-deprecated warnings into hard errors in 9.0.0 -- all of which matter for writing forward-compatible tests now.

**Key findings**
- Current stable version per docs.pytest.org/en/stable/changelog.html is pytest 9.2.0, released 2026-10-27.
- PyPI metadata (pypi.org/project/pytest) confirms version 9.2.0 and lists 'Requires-Python >=3.10', with classifiers for Python 3.10 through 3.15 and 'Python :: 3 :: Only'.
- Installation per the official Getting Started guide: create/activate a venv, then `pip install -U pytest`; verify with `pytest --version`.
- Minimal test pattern shown in official docs: plain functions named `test_*` using bare `assert`, in files named `test_*.py` or `*_test.py`, auto-discovered by running `pytest`.
- pytest 9.0.0 dropped Python 3.9 support and turned `PytestRemovedIn9Warning` deprecations into hard errors by default.
- pytest 9.0.0 also deduplicates overlapping test paths (e.g. `pytest a/ a/b` behaves like `pytest a/`).
- pytest 8.4.0 made async tests fail outright (not just warn) if no async plugin (e.g. pytest-asyncio) is installed.
- pytest 9.2.0 made `indirect`, `ids`, and `scope` keyword-only arguments on `@pytest.mark.parametrize`.
- pytest 9.2.0 made the `-c` config-path option error on nonexistent/invalid config files instead of silently ignoring them.
- Native TOML config support (`[tool.pytest]` in pyproject.toml, or standalone pytest.toml) was added as a notable modern feature alongside existing `pytest.ini`/`[tool.pytest.ini_options]` support.
- `yield_fixture` is deprecated and slated for removal in pytest 10 or 11; `_pytest.python.CallSpec2` was renamed to `CallSpec`.
- Configuration occurs via `pytest.ini`, `pyproject.toml`, and `conftest.py`; markers are declared/used via `@pytest.mark.*`.

**Recommendations**
- Pin/require pytest in the project's TOML config to a recent 9.x release (e.g. `pytest>=9.0`) given Python 3.9 support was dropped and the project already targets Python 3.11+.
- Use `pyproject.toml` `[tool.pytest.ini_options]` (or `[tool.pytest]` TOML table) as the single place for pytest config, consistent with the build's 'one TOML config file' constraint.
- Write tests as plain functions with bare `assert` statements (no custom assertion methods) to use pytest's introspection as intended.
- Use `@pytest.mark.parametrize(..., indirect=..., ids=..., scope=...)` with these as keyword arguments only -- required since 9.2.0 made them keyword-only, and this build should write forward-compatible calls.
- Use fixtures (`tmp_path`, `monkeypatch`) for deterministic, network-disabling test setup -- e.g. `monkeypatch.setenv`/patching socket calls -- to help enforce the 'zero network calls' acceptance criterion in tests.
- Avoid `yield_fixture` (deprecated, removal planned for pytest 10/11); use `@pytest.fixture` with `yield` inside the function body instead.
- If any async tool/test code is added later, explicitly install an async plugin (e.g. pytest-asyncio) since pytest 8.4+ hard-fails async tests without one -- otherwise keep all tests synchronous, which fits an offline deterministic CLI tool.
- Do not rely on old deprecated warnings being merely warnings; pytest 9.0+ turns `PytestRemovedIn9Warning` into errors by default, so keep test/plugin code current with 9.x APIs.

**current version:** pytest 9.2.0 (released 2026-10-27)

**api surface**
- plain `assert` statements with pytest's assertion-rewriting introspection
- `@pytest.fixture` / fixture injection (including built-ins `tmp_path`, `monkeypatch`, `capsys`)
- `@pytest.mark.parametrize(argnames, argvalues, *, indirect=, ids=, scope=)` (now keyword-only for indirect/ids/scope)
- `conftest.py` for shared fixtures/hooks
- `pyproject.toml` `[tool.pytest.ini_options]` or `pytest.ini` for configuration
- CLI invocation: `pytest`, `pytest -k EXPR`, `pytest -q`, `pytest --version`
- test/file discovery convention: `test_*.py` / `*_test.py`, functions named `test_*`
- `pytest.approx()` for floating-point (and now datetime/timedelta) comparisons
- markers via `@pytest.mark.<name>` registered in config

**pitfalls**
- Python 3.9 support dropped in pytest 9.0.0 -- ensure CI/dev environments use >=3.10 (this build already targets 3.11+, so compatible).
- `indirect`, `ids`, and `scope` on `@pytest.mark.parametrize` became keyword-only in 9.2.0 -- positional usage will break.
- Async tests now hard-fail (since 8.4.0) rather than warn if no async plugin is installed -- relevant if any future async tooling is added.
- `yield_fixture` is deprecated, scheduled for removal in pytest 10 or 11 -- avoid using it in new code.
- `PytestRemovedIn9Warning`-class deprecations are errors by default since 9.0.0, which can break CI if old deprecated patterns are used.
- `-c` invalid/nonexistent config path now raises an error (9.2.0) instead of being silently ignored -- keep the single TOML config path correct.
- Overlapping test path arguments are deduplicated since 9.0.0 (e.g. `pytest a/ a/b` same as `pytest a/`), which can change collection count expectations in scripts.

*As of: pytest 9.2.0, released 2026-10-27 (per docs.pytest.org changelog, fetched 2026-11-24)*

**Sources**
- [pytest documentation (stable)](https://docs.pytest.org/en/stable/) (official-docs) -- "only plain `assert` statements are used ... detailed assertion introspection"
- [pytest Release Notes / Changelog](https://docs.pytest.org/en/stable/changelog.html) (official-docs) -- "## pytest 9.2.0 (2026-10-27)"
- [Get Started -- pytest documentation](https://docs.pytest.org/en/stable/getting-started.html) (official-docs) -- "pip install -U pytest ... $ pytest --version"
- [pytest · PyPI](https://pypi.org/project/pytest/) (official-docs) -- "Requires-Python >=3.10"


### Official documentation: DuckDB
*Find the OFFICIAL documentation for "DuckDB": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 4 years (plus foundational forecasting-evaluation literature).*

DuckDB's official docs (duckdb.org) show the current stable release is v2.0.1 (an LTS line released 2026-11-20, with v2.0.0 'Cinnamon Teal' shipping 2026-10-21), installed via `pip install duckdb` or `conda install python-duckdb -c conda-forge`, requiring Python 3.11+. For this build's offline candles-table use case, the relevant API surface is the DB-API 2.0 style client: `duckdb.connect(':memory:')` or a file path, `con.execute()`/`con.sql()`, parameterized `?`/`$1`/`$name` queries, `CREATE TABLE ... (IF NOT EXISTS)` and `CREATE TABLE AS SELECT`, and result retrieval via `.fetchall()`/`.df()`/`.pl()`/`.to_arrow_table()`. Because v2.0 is only about a month old and carries a storage-format break plus SQL-parser/lambda-syntax changes, the safer pin for a reproducible offline test suite is the preceding 1.5.x LTS branch (supported through March 2027) unless the project already standardizes on Python 3.11+ and wants v2.0 features. An in-memory `:memory:` connection fully satisfies the 'no network calls' / fixture-only testing requirement.

**Key findings**
- Current stable: DuckDB v2.0.1, released 2026-11-20, a bugfix release on top of v2.0.0 'Cinnamon Teal' (released 2026-10-21), which is itself designated an LTS line.
- The prior LTS branch, v1.5.x (latest bugfix v1.5.6, 2026-09-28), remains supported through March 2027 per the official 2.0 migration guide.
- Python client requires Python 3.11 or newer as of v2.0; free-threaded CPython builds are not supported.
- Install via `pip install duckdb` or `conda install python-duckdb -c conda-forge`.
- Core Python API: `duckdb.sql()`, `duckdb.connect()` (in-memory via `:memory:` or a file path), `con.execute()` for DDL/DML, `read_csv()`/`read_parquet()`/`read_json()` for file ingestion, direct SQL references to Pandas/Polars/PyArrow objects, and result accessors `.fetchall()`, `.fetchone()`, `.fetchmany()`, `.df()`, `.pl()`, `.to_arrow_table()`, `.fetchnumpy()`.
- Transactions are explicit: `con.begin()`, `con.commit()`, `con.rollback()`; any error inside an explicit transaction now aborts it (behavior changed with the v2.0 parser).
- CREATE TABLE supports `IF NOT EXISTS`, `CREATE OR REPLACE`, `CREATE TABLE ... AS SELECT` (including directly from CSV/HTTP sources), PRIMARY KEY/CHECK/FOREIGN KEY/UNIQUE/NOT NULL/DEFAULT constraints, and generated (virtual) columns.
- v2.0 breaking changes: new default storage format unreadable by pre-2.0 DuckDB (storage version 69); pre-2.0 single-arrow lambda syntax (`x -> x+1`) disabled by default in favor of `lambda x: x+1` (bridge flag `lambda_syntax = 'enable_single_arrow'` removed in v2.1); PostgreSQL-derived SQL parser replaced by a new PEG-based parser with three deliberate semantic changes (regex `~`/`!~` now partial-match per PostgreSQL semantics, factorial `!` binds tighter, hex/binary literals now produce BLOB/BITSTRING instead of VARCHAR); ICU library dependency removed; amalgamation build deprecated; macOS x86_64 support phase-out begins (ends in v2.1); compiler requirement moved from C++11 to C++17.
- DuckDB's storage-format backward-compatibility guarantee (any version after a given release can read files from earlier releases) was established starting with v0.10/v1.0 and remains the policy baseline cited in v2.0's migration guide; forward compatibility is best-effort only.
- Backward-incompatible storage format changes across major versions (1.0->2.0) are the main operational pitfall for any workflow that persists a DuckDB file and later reads it with an older client.

**Recommendations**
- Pin an exact DuckDB version for reproducibility rather than a loose range, given how recently v2.0 shipped (2026-10-21) and that it changed the on-disk storage format and parser semantics.
- Prefer the 1.5.x LTS branch (e.g. duckdb==1.5.6) for the candles/gate test suite unless the project already requires Python 3.11+ CI runners and explicitly wants v2.0 features; this avoids chasing a month-old major-version migration mid-build.
- If choosing v2.0.1 instead, confirm CI uses Python >=3.11 and avoid relying on single-arrow lambda SQL syntax (use `lambda x: ...` form) and avoid depending on hex/binary literals resolving to VARCHAR.
- Use `duckdb.connect(':memory:')` for all offline adapter/gate tests against synthetic/fixture candles — this requires no filesystem or network access and satisfies the 'no network calls' acceptance criterion directly.
- Use parameterized queries (`?` or `$name`) when inserting fixture rows rather than string-formatted SQL, and use the Appender/`executemany` guidance (don't use `executemany` for bulk loads) only if fixture volume grows large; for typical unit-test fixture sizes plain `INSERT`/`CREATE TABLE AS SELECT` from an in-memory Pandas/PyArrow object is simplest and keeps the dependency surface (no torch/TimesFM) untouched.
- Do not persist a DuckDB database file created with whichever version you pin and later open it with an older DuckDB client in CI or dev — the storage format is backward- but not forward-compatible across major versions.
- Keep DuckDB itself as a base-package dependency (it is lightweight, pure-SQL, no torch), separate from the optional TimesFM/torch extra, since nothing in the official docs ties DuckDB installation to any ML framework.

**current version:** 2.0.1 (released 2026-11-20); prior LTS alternative 1.5.6 (released 2026-09-28, supported through March 2027)

**api surface**
- duckdb.connect(':memory:') / duckdb.connect('file.db', read_only=bool) — connection setup, in-memory recommended for offline tests
- con.execute(sql, parameters) with ?/$1/$name placeholders — DDL and parameterized inserts
- con.sql(sql) — ad hoc query execution
- CREATE TABLE [IF NOT EXISTS] candles (...); CREATE TABLE ... AS SELECT — schema and fixture-table creation
- con.register() / direct SQL reference to Pandas/PyArrow/Polars objects — loading synthetic fixture data without files
- .fetchall() / .fetchone() / .fetchmany(n) / .df() / .pl() / .to_arrow_table() / .fetchnumpy() — result retrieval
- con.begin() / con.commit() / con.rollback() — explicit transaction control
- read_csv() / read_parquet() / read_json() — optional fixture ingestion from files, not required if using in-memory DataFrame registration

**pitfalls**
- v2.0 changes the default on-disk storage format; files it writes cannot be opened by any pre-2.0 DuckDB client (forward-only compatibility break).
- v2.0 disables the old single-arrow lambda SQL syntax by default (must use `lambda x: ...`); the fallback flag is removed entirely in v2.1.
- v2.0's new PEG-based parser changes three behaviors versus the old PostgreSQL-derived parser: `~`/`!~` regex ops become partial-match, `!` factorial binds tighter, and hex/binary literals now type as BLOB/BITSTRING instead of VARCHAR.
- v2.0 requires Python 3.11+ and does not support free-threaded CPython builds — a CI constraint to check before pinning.
- v2.0 removed the ICU library dependency and deprecated amalgamation builds; macOS x86_64 support is being phased out starting with community extensions, fully ending in v2.1.
- Transaction error semantics changed in v2.0: any error inside an explicit transaction now aborts it (previously some parser/binder errors allowed continuation) — relevant if the gate's DuckDB access wraps multiple statements in one transaction.
- `executemany` is explicitly documented as unsuitable for bulk loads — use direct DataFrame/Arrow registration or the Appender API instead when loading larger fixture sets.

*As of: DuckDB v2.0.1 (released 2026-11-20); v1.5.6 LTS (released 2026-09-28, supported through March 2027) cited as the prior-line alternative*

**Sources**
- [DuckDB GitHub Releases](https://github.com/duckdb/duckdb/releases) (repo) -- "DuckDB v2.0.1 (November 20, 2026) - A bug fix release addressing issues discovered after v2.0.0"
- [Python Client Overview — DuckDB Docs (v2.0)](https://duckdb.org/docs/2.0/clients/python/overview.html) (official-docs) -- "DuckDB requires Python 3.11 or newer. Free-threaded builds of CPython are not [supported]."
- [Python DB-API — DuckDB Docs (v2.0)](https://duckdb.org/docs/2.0/clients/python/dbapi.html) (official-docs) -- "do not use executemany to insert large amounts of data"
- [CREATE TABLE — DuckDB Docs (v2.0)](https://duckdb.org/docs/2.0/sql/statements/create_table.html) (official-docs) -- "The CREATE TABLE ... AS SELECT syntax enables creating tables from query results"
- [Announcing DuckDB 2.0.0 LTS "Cinnamon Teal"](https://duckdb.org/2026/10/21/announcing-duckdb-200) (official-docs) -- "DuckDB 2.0.0 ships a small set of breaking changes, most notably a new default storage format, which DuckDB versions before 2.0.0 cannot read"
- [Migrating to DuckDB 2.0](https://duckdb.org/docs/2.0/operations_manual/migration) (official-docs) -- "DuckDB versions before 2.0.0 cannot read database files that use the DuckDB 2.0.0 storage format... DuckDB 1.5 LTS support extends to March 2027"
- [Storage — DuckDB Docs (v1.0)](https://duckdb.org/docs/1.0/internals/storage) (official-docs) -- "any DuckDB version released after can read files created by previous versions, starting from this release... Forward compatibility is provided on a best effort basis"


### Official documentation: NumPy
*Find the OFFICIAL documentation for "NumPy": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 4 years (plus foundational forecasting-evaluation literature).*

NumPy's official docs (numpy.org) show current stable release 2.5.5 (15 Nov 2026), installed via `pip install numpy` with no extra dependency needed — it ships as a base, light dependency so it can live in the package's core install (not gated behind the torch/TimesFM extra). This build will use ndarray construction/ops, numpy.random.Generator (default_rng) for seeded deterministic synthetic candles and the stub forecaster, numpy.percentile/numpy.histogram for reliability-diagram and PIT-histogram bins, and datetime64/timedelta64 arithmetic for walk-forward purge/embargo boundary math. The main risk window is NumPy 2.0's NEP 50 scalar dtype-promotion change and the large (~100-item) API removal, plus a 2.5.x binomial-sampler reproducibility fix, both of which can silently affect float32/float64 mixing and seeded-output determinism if the pinned numpy version isn't fixed.

**Key findings**
- Current stable NumPy release is 2.5.5, released 2026-11-15 (bugfix release); latest feature release is 2.5.0 (2026-06-21), confirmed on numpy.org/news/.
- NumPy 2.5.0 supports Python 3.12-3.14 and drops Python 3.11 support; it also fully removes distutils ('Distutils has been removed').
- Install is simply `pip install numpy` (or `uv pip install numpy` / `conda install numpy`); numpy.org/install/ documents no optional extras — it is a normal, always-light base dependency, consistent with keeping torch/TimesFM behind an opt-in extra.
- NumPy 2.0 (NEP 50) changed scalar/array dtype promotion: `np.float32(3) + 3.` now stays float32 instead of upcasting to float64 — can silently change numeric precision in signal/score math written against pre-2.0 habits.
- NumPy 2.0 removed ~100 deprecated aliases/functions (e.g. `np.float_`, `np.NaN`, `np.Inf`, `np.in1d`, `np.row_stack`, `np.cumproduct`); `ruff check --select NPY201` auto-detects/fixes these, which dovetails with this build's required ruff-clean gate.
- `np.array(..., copy=False)` / `ndarray.__array__(copy=False)` semantics changed in 2.0; the migration guide recommends `np.asarray(...)` instead of `copy=False` going forward.
- NumPy 2.5.0 further deprecates `numpy.char.chararray`, `numpy.fix` (use `numpy.trunc`), and in-place array resizing (thread-safety); several legacy deprecations fully expired in 2.5.0, e.g. `numpy.cross` no longer accepts 2D vectors, and `recfromtxt`/`recfromcsv` are removed.
- NumPy 2.5.0 notes a correction to the binomial sampler that can change reproducibility of binomial-draw-based seeded outputs across versions — directly relevant to the deterministic-stub-forecaster-reproducibility acceptance criterion if any binomial draws are involved.
- `linalg.eig` now consistently returns complex arrays in recent releases per the 2.5.0 compatibility notes — a gotcha if any eigen-decomposition utility is used downstream.
- numpy.random.Generator via `numpy.random.default_rng(seed)` is the documented, recommended reproducible RNG API (PCG64 bit generator); the legacy `RandomState`/Mersenne-Twister API is documented as legacy, not recommended for new code, though the docs note the Generator's bit stream itself carries no cross-version compatibility guarantee as algorithms evolve.
- On 64-bit Windows, NumPy 2.0+ changed the default integer dtype to be 64-bit everywhere (equivalent to `np.intp`), replacing the old platform `long`-based default — relevant since the dev environment here is win32.

**Recommendations**
- Pin an exact NumPy version (e.g. via lockfile) rather than a loose `>=2.0` range, since both dtype-promotion (2.0) and sampler-reproducibility (2.5.0) changes between minor versions can alter deterministic-seed outputs that acceptance criterion 10 depends on.
- Use `numpy.random.default_rng(seed)` (Generator/PCG64) exclusively for the deterministic stub forecaster and any synthetic candle fixtures; never mix it with legacy `np.random.seed`/`RandomState` calls in the same test to avoid non-reproducible interleaving.
- Run `ruff check --select NPY201` as part of the existing ruff-clean requirement to catch any pre-2.0 NumPy API usage (aliases like `np.float_`, `np.NaN`, `np.in1d`, `np.row_stack`) before they become runtime errors.
- Use `np.asarray(..., dtype=...)` rather than `np.array(..., copy=False)` anywhere arrays are coerced from pandas/DuckDB results, per the 2.0 copy-keyword semantics change.
- Be explicit about dtype when mixing python floats/scalars with float32 arrays (e.g. reliability-diagram bin edges, PIT values) given NEP 50's weak-scalar-promotion change, to avoid silent precision drift between NumPy versions.
- Treat NumPy itself as a normal base dependency (it is not heavy and has no optional-extra mechanism) — only torch/TimesFM need to be gated behind the project's optional extra, per constraint 8/acceptance criterion 8.
- Verify the project's minimum supported Python version is compatible with the pinned NumPy release; NumPy 2.5.x requires Python ≥3.12, so if CI targets an older Python, pin NumPy to a 2.0.x/2.1.x/2.2.x line that still supports it (not verified from an opened source for this project's specific CI Python version — flagged uncertain).

**current version:** 2.5.5 (latest bugfix release, 2026-11-15); latest feature release line is 2.5.x (2.5.0 released 2026-06-21, supports Python 3.12-3.14)

**api surface**
- numpy.ndarray / numpy.array / numpy.asarray — candle data and signal arrays
- numpy.random.default_rng(seed) and the returned Generator's .random()/.normal()/.integers() — deterministic stub forecaster and synthetic fixture candle generation
- numpy.percentile / numpy.histogram — reliability-diagram bucket construction and PIT-histogram binning from realised price
- numpy.datetime64 / numpy.timedelta64 arithmetic — walk-forward split boundaries, purge and embargo window checks
- numpy.mean / numpy.std / numpy.diff — return series computation feeding the Diebold-Mariano statistic inputs
- numpy.testing (assert_allclose, etc.) — test assertions for deterministic-seed reproducibility (criterion 10)
- numpy.isin — overlap/adjacency checks between training and test window indices (criterion 2)

**pitfalls**
- NEP 50 (NumPy 2.0) scalar dtype-promotion change: float32 arrays no longer silently upcast when combined with Python/float64 scalars — can shift numeric precision in score/calibration math.
- ~100 legacy API removals in NumPy 2.0 (np.float_, np.NaN, np.Inf, np.in1d, np.row_stack, np.cumproduct, etc.); catch with `ruff check --select NPY201`.
- `np.array(..., copy=False)` semantics changed in 2.0 — use `np.asarray(...)` instead.
- NumPy 2.0 changed the default integer dtype on 64-bit Windows to always be 64-bit (np.intp-equivalent), diverging from the previous platform `long`-based default — relevant to this win32 dev environment if interfacing with any C extension.
- NumPy 2.5.0 drops Python 3.11 support and requires Python 3.12-3.14 — check compatibility with this project's pinned/minimum Python before upgrading numpy past 2.4.x.
- NumPy 2.5.0 removed distutils entirely and expired many 2.0.x-era deprecations (e.g. np.cross no longer accepts 2D vectors; recfromtxt/recfromcsv removed) — can break older build scripts or CSV-ingestion helpers.
- NumPy 2.5.0 includes a binomial-sampler correction that changes reproducibility of binomial-draw sequences across versions — a risk for criterion 10 (seeded determinism) if any code path uses binomial draws; pin the exact NumPy version in the lockfile.
- linalg.eig now consistently returns complex-dtype arrays — check any eigen-decomposition usage for downstream dtype assumptions.
- Legacy np.random.RandomState/seed is documented as legacy without forward compatibility guarantees for the Generator's bit stream either — standardize on one RNG API throughout tests to avoid mixed-state nondeterminism.

*As of: NumPy 2.5.5 (2026-11-15); NumPy 2.5.0 feature release (2026-06-21); NumPy 2.0 migration guide as published on numpy.org/doc/stable*

**Sources**
- [NumPy 2.0 Migration Guide — NumPy v2.0 Manual](https://numpy.org/doc/stable/numpy_2_0_migration_guide.html) (official-docs) -- "np.float32(3) + 3. now returns float32 (previously float64)... Use Ruff with NPY201 rule to automatically fix many issues"
- [Release v2.5.0 · numpy/numpy](https://github.com/numpy/numpy/releases/tag/v2.5.0) (repo) -- "This release supports Python versions 3.12-3.14... Distutils has been removed"
- [NumPy - News](https://numpy.org/news/) (official-docs) -- "NumPy 2.5.5 — Release Date: November 15, 2026 — Type: Bugfix release"
- [NumPy - Installing NumPy](https://numpy.org/install/) (official-docs) -- "pip install numpy ... Using Pip ... Verify it works: import numpy as np; print(np.__version__)"
- [numpy.random.Generator / default_rng — NumPy documentation](https://numpy.org/doc/stable/reference/random/generator.html) (official-docs) -- "rng = np.random.default_rng(12345) ... Generator is the recommended constructor and replacement for RandomState"


### Official documentation: SciPy
*Find the OFFICIAL documentation for "SciPy": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 4 years (plus foundational forecasting-evaluation literature).*

SciPy's current stable release is 1.18.1 (PyPI, 21 Aug 2026; docs built for 1.18.0 on 19 Jun 2026), installed via `pip install scipy` or `conda install scipy`, and this build will use it purely for statistics primitives: `scipy.stats.norm`/`t` for p-values, `scipy.stats.binned_statistic` and `scipy.stats.ecdf`/`rankdata` for reliability-diagram and PIT-histogram construction, and standard hypothesis-test utilities for variance estimation feeding a hand-rolled Diebold-Mariano statistic. SciPy has no built-in Diebold-Mariano test — this must be implemented manually (standard in the literature) using `scipy.stats.norm.cdf` or `scipy.stats.t.sf` for the one-sided p-value. A hard constraint for this build: SciPy 1.18.x requires Python >=3.12 and NumPy >=2.0, so the pinned SciPy version in the optional/base dependency set must match the project's actual supported Python/NumPy floor, or an older SciPy must be pinned.

**Key findings**
- Current stable release on PyPI is scipy 1.18.1, released 2026-08-21; wheels built for Python 3.12–3.15 (incl. free-threaded variants). [docs.scipy.org/doc/scipy/release.html shows 1.18.1 as latest; pypi.org/project/scipy confirms 1.18.1 requires Python >=3.12]
- scipy 1.18.0 requires NumPy >=2.0.0 and targets Python 3.12–3.14; this is a notably higher floor than scipy releases from 2-3 years ago, so pinning must be checked against the project's actual Python version.
- Breaking changes present in 1.18.0 release notes relevant to stats code: scipy.stats.rankdata now always returns float dtype (previously could be int); scipy.stats.obrientransform now returns a tuple of arrays instead of one ndarray; scipy.stats.multinomial now returns NaN rather than raising when probabilities don't sum to 1.
- scipy.stats.binned_statistic / binned_statistic_2d / binned_statistic_dd exist and are the natural primitive for building reliability-diagram bins (predicted-probability bin -> observed frequency).
- scipy.stats.ecdf (empirical CDF) and scipy.stats.rankdata are available for constructing PIT (probability integral transform) histograms from realised outcomes against a forecast distribution's CDF.
- scipy.stats.norm, scipy.stats.t and related continuous distributions expose .cdf/.sf for converting a z- or t-statistic into a one-sided p-value, which is what a hand-rolled Diebold-Mariano test needs.
- scipy.stats.ttest_1samp, ttest_rel, ttest_ind, wilcoxon, mannwhitneyu are available hypothesis-test functions but none of them is a Diebold-Mariano test.
- SciPy does not ship a Diebold-Mariano test anywhere in scipy.stats; multiple independent sources (GitHub implementations, the `scores` library docs) confirm it must be implemented manually, typically using scipy.stats t/normal CDFs for the p-value and the Harvey-Leybourne-Newbold (1997) small-sample correction on top of Diebold & Mariano (1995).
- SciPy 1.18.0 deprecated several functions not relevant to this build (scipy.interpolate.pade/lagrange/approximate_taylor_polynomial, scipy.spatial.tsearch/minkowski_distance family, scipy.cluster.vq.py_vq, the lwork param of scipy.linalg.qr) — none of these are in the planned API surface, so no action needed beyond awareness.
- Installation is via `pip install scipy`, `conda install scipy`/`mamba install scipy`, or project tools (`uv add scipy`, `pixi add scipy`); system package managers are explicitly listed as 'not recommended' by the official install guide.
- Static type stubs are a separate optional package `scipy-stubs` on PyPI/conda-forge, installable via the `scipy-stubs[scipy]` extra — relevant since this build requires mypy --strict.

**Recommendations**
- Use scipy.stats only for: (a) building reliability-diagram bin statistics via binned_statistic, (b) constructing PIT-histogram inputs via ecdf/rankdata applied to realised price outcomes, and (c) converting a manually-computed Diebold-Mariano z/t-statistic into a one-sided p-value via scipy.stats.norm.sf or scipy.stats.t.sf — do not search for a built-in DM test, it does not exist.
- Implement the Diebold-Mariano statistic by hand per Diebold & Mariano (1995) with the Harvey-Leybourne-Newbold (1997) small-sample variance correction, then feed the resulting statistic into scipy.stats for the p-value only; keep this in a small, dependency-light module since SciPy itself has no higher-level helper.
- Verify the project's minimum supported Python/NumPy versions against scipy 1.18's floor (Python >=3.12, NumPy >=2.0) before pinning; if the project must support an older Python, pin an older scipy minor version explicitly rather than taking 'latest', since 1.18 will not install on older interpreters.
- Do not rely on scipy.stats.rankdata returning integer dtype if that assumption exists anywhere — 1.18 made it float-only; any PIT-histogram or ranking code should not depend on integer rank output.
- Keep scipy as a lean, always-installed base dependency (it is small and pure-Python/C, unlike torch/TimesFM) — it is not part of the optional heavy-AI extra and does not conflict with acceptance criterion 8.
- Consider adding scipy-stubs as a dev dependency to satisfy mypy --strict on scipy.stats call sites, since scipy's own stubs may be incomplete for strict mode.
- Cite the DM test math from the original Diebold & Mariano (1995) paper and the Harvey-Leybourne-Newbold (1997) correction as the foundational literature backing the one-sided DM statistic in the gate; this is older than the 4-year window and should be flagged as such, not misrepresented as from SciPy's own documentation.

**current version:** 1.18.1

**api surface**
- scipy.stats.norm.cdf / scipy.stats.norm.sf — converting DM z-statistic to one-sided p-value
- scipy.stats.t.cdf / scipy.stats.t.sf — converting DM t-statistic (small-sample, HLN-corrected) to one-sided p-value
- scipy.stats.binned_statistic — building reliability-diagram bin means/counts from predicted-probability vs realised-outcome pairs
- scipy.stats.ecdf — empirical CDF for PIT-histogram construction against realised price outcomes
- scipy.stats.rankdata — supporting rank-based transforms for PIT/calibration diagnostics (note: float dtype only as of 1.18)
- scipy.stats.ttest_1samp / ttest_rel — optional auxiliary significance checks, not the DM test itself

**pitfalls**
- SciPy has no built-in Diebold-Mariano test anywhere in scipy.stats; it must be hand-implemented using the foundational Diebold & Mariano (1995) formulation with the Harvey-Leybourne-Newbold (1997) small-sample correction, using scipy only for the final p-value lookup.
- scipy 1.18.x requires Python >=3.12 and NumPy >=2.0 — a much higher floor than scipy releases from 2-3 years ago; pin an appropriate scipy version explicitly if the project targets an older Python, rather than assuming 'latest scipy' is installable.
- scipy.stats.rankdata changed to always return float dtype in 1.18.0 (previously could return int) — code built on PIT/rank-based calibration must not assume integer ranks.
- scipy.stats.obrientransform's return shape changed (tuple of arrays vs single ndarray) in 1.18.0 — not directly used here but indicates scipy.stats return-shape changes do occur across releases and call sites should be version-checked, not assumed stable.
- Several scipy.interpolate, scipy.spatial, and scipy.cluster functions were deprecated in 1.18.0, but none overlap with this build's planned API surface — no action needed beyond not depending on the deprecated names.

*As of: SciPy 1.18.1 (PyPI, released 2026-08-21); SciPy 1.18.0 docs/release notes (docs.scipy.org, dated 2026-06-19)*

**Sources**
- [SciPy release notes index](https://scipy.github.io/devdocs/release.html) (official-docs) -- "SciPy 1.18.1 ... SciPy 2.0.0 (developmental/upcoming)"
- [SciPy documentation home](https://docs.scipy.org/doc/scipy/) (official-docs) -- "Useful links: [Install](https://scipy.org/install/)"
- [Installing SciPy](https://scipy.org/install/) (official-docs) -- "python -m pip install scipy ... static type stubs are available via a separate package, scipy-stubs, on PyPI and conda-forge"
- [scipy.stats — API reference](https://docs.scipy.org/doc/scipy/reference/stats.html) (official-docs) -- "binned_statistic(x, values[, statistic, ...]) — Compute a binned statistic for one or more sets of data ... ecdf(sample) — Empirical cumulative distribution function of a sample"
- [SciPy 1.18.0 Release Notes](https://docs.scipy.org/doc/scipy/release/1.18.0-notes.html) (official-docs) -- "scipy.stats.rankdata now returns floating-point dtype exclusively ... scipy.stats.obrientransform returns a tuple of arrays instead of single ndarray"
- [scipy · PyPI](https://pypi.org/project/scipy/) (official-docs) -- "Requires: Python >=3.12"
- [Confidence intervals using statistical tests — scores documentation](https://scores.readthedocs.io/en/stable/tutorials/Diebold_Mariano_Test_Statistic.html) (article) -- "Diebold-Mariano test ... not natively implemented in scipy.stats"


### Official documentation: statsmodels
*Find the OFFICIAL documentation for "statsmodels": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 4 years (plus foundational forecasting-evaluation literature).*

statsmodels' current stable release is 0.15.0 (released 2026-08-27), installed via `python -m pip install statsmodels` (or conda-forge), and is BSD-3-Clause licensed, so it poses no licence conflict with the Apache-2.0 requirement on TimesFM weights. For this build the relevant API is `statsmodels.tsa.stattools.diebold_mariano_test`, which is brand new in 0.15.0 and directly produces the DM statistic and p-value needed for AC#5. Critically, the stable 0.15.0 release does NOT yet expose the `alternative=` one-sided parameter — that only exists in the unreleased 0.15.1 dev build — so the one-sided DM requirement in the PRD cannot be satisfied by simply calling the stable function with a one-sided flag; a manual one-sided p-value derivation from the two-sided statistic (or pinning a pre-release) is needed. statsmodels has no built-in reliability-diagram/PIT-histogram or walk-forward/purge-embargo cross-validation utilities, so calibration output and split logic must be implemented in-house.

**Key findings**
- Current stable version is 0.15.0, released 2026-08-27, per the PyPI project page and statsmodels.org/stable [verified by direct fetch].
- Install via `python -m pip install statsmodels` or `conda install -c conda-forge statsmodels`; supports Python 3.9–3.13; runtime deps NumPy>=1.23.5, SciPy>=1.8, pandas>=1.4, Patsy>=0.5.6 [statsmodels.org/stable/install.html].
- `statsmodels.tsa.stattools.diebold_mariano_test(y, forecast_a, forecast_b, *, lags=None, criterion='mse', power=2, harvey_adj=False, horizon=1)` was ADDED IN 0.15.0 — it did not exist in prior releases (0.14.x) [statsmodels.org/stable/generated/statsmodels.tsa.stattools.diebold_mariano_test.html; release notes index].
- In the stable 0.15.0 signature there is NO `alternative` parameter — the test as shipped is two-sided only (null: equal predictive accuracy) [confirmed by fetching the stable-tagged page directly, contrasted against the devel page].
- The devel/unreleased 0.15.1 branch adds `alternative='two-sided'|'larger'|'smaller'` and `kernel='bartlett'|'uniform'` to `diebold_mariano_test`, explicitly documented as 'Added in version 0.15.1' — this is not yet a released stable version [statsmodels.org/devel/generated/...diebold_mariano_test.html].
- Return type is a `DieboldMarianoResult` NamedTuple unpackable as `(statistic, pvalue)`, with an optional Harvey-Leybourne-Newbold small-sample `harvey_adj` correction and a `horizon` parameter controlling default HAC lag count `max(horizon-1, ceil(nobs**(1/3)))`.
- 0.15.0 release notes flag several breaking changes: (a) `seed`/`random_state` params across state-space/mixed/nonparametric models are deprecated in favor of `rng=`, raising `FutureWarning`; (b) variable-length tuple returns are migrating to fixed-shape `NamedTuple`s, controllable via `result_object=True/False`, with `FutureWarning` on old unpacking behavior; (c) undocumented short aliases for `alternative` (e.g. '2s','l','s') now raise `FutureWarning` — only 'two-sided'/'larger'/'smaller' are supported going forward.
- 0.15.0 also added a Pesaran-Timmermann directional-predictive-accuracy test, a Leybourne-McCabe stationarity test, and switched the build backend from setuptools to meson-python; minimum build-from-source deps now require NumPy>=2.0, SciPy>=1.13, Cython>=3.0.13 (runtime deps are the lower, listed versions above).
- statsmodels' `stats.html` module index contains residual/specification/heteroscedasticity/normality diagnostics (Ljung-Box, Breusch-Godfrey, Jarque-Bera, etc.) but has no reliability-diagram, PIT-histogram, or walk-forward/purged-embargo cross-validation utility — these must be custom-built for this project.
- statsmodels is released under the Modified BSD (3-clause) license, per the project homepage — compatible with, and no conflict against, the Apache-2.0 TimesFM weight requirement.

**Recommendations**
- Pin `statsmodels>=0.15.0` in the optional/base dependency set — this is the minimum version where `diebold_mariano_test` exists at all; do not assume it is present on older pins some environments may still have cached.
- Because the stable release has no one-sided `alternative` parameter, implement the one-sided p-value yourself from the two-sided statistic returned by `diebold_mariano_test`: since the DM statistic is asymptotically standard normal (or Student-t with harvey_adj), the one-sided p-value against 'candidate better than naive' is `pvalue_two_sided/2` if the statistic's sign matches the hypothesized direction, else `1 - pvalue_two_sided/2`. Document this conversion inline since the underlying statsmodels docs do not provide it for the shipped version.
- Do not block the build on waiting for statsmodels 0.15.1 (dev/unreleased) just to get the native `alternative=` kwarg — it is not a stable release as of 2026-11-26 and pinning to it would violate the 'light, stable base install' constraint.
- Pass `horizon=` explicitly for multi-step-ahead forecasts to get correct default HAC lag selection, and consider `harvey_adj=True` given likely small out-of-sample test windows per walk-forward fold.
- When calling any statsmodels API that accepts `alternative` strings elsewhere in the codebase, use the full documented spellings ('two-sided', 'larger', 'smaller') — short aliases are deprecated and will emit `FutureWarning`, which can break a `pytest -W error`/mypy --strict/ruff-clean CI gate.
- If any statsmodels call touches `seed=`/`random_state=` (e.g., bootstrap-based variance estimators), switch to `rng=` to avoid `FutureWarning` noise contaminating the 565-test clean run.
- Build the reliability-diagram and PIT-histogram data derived from realised price entirely in project code (e.g. via NumPy/SciPy binning), since statsmodels offers no such API — this also naturally satisfies AC#3's requirement that TimesFM's own quantile heads are not used as the probability source.
- Build the walk-forward purge/embargo splitter as custom project code; statsmodels has no equivalent utility, so there is no risk of accidentally reaching for a shuffled/k-fold statsmodels helper that would violate AC#2.
- Record statsmodels' BSD-3-Clause license in any dependency/licence inventory alongside TimesFM's Apache-2.0 weights — no conflict, but both should be tracked given AC#11's provenance/licence metadata requirement.

**current version:** 0.15.0 (stable, released 2026-08-27); 0.15.1 exists only as an unreleased devel build at time of research

**api surface**
- statsmodels.tsa.stattools.diebold_mariano_test(y, forecast_a, forecast_b, *, lags=None, criterion='mse', power=2, harvey_adj=False, horizon=1) -> DieboldMarianoResult(statistic, pvalue, ...)
- DieboldMarianoResult unpacking as (statistic, pvalue) for the required naive-baseline and (when candidate != TimesFM) zero-shot-TimesFM DM comparisons
- pip install statsmodels (base install; no optional extras required for diebold_mariano_test)

**pitfalls**
- diebold_mariano_test is new in 0.15.0 (Aug 2026) — not available in any 0.14.x release; must pin statsmodels>=0.15.0.
- Stable 0.15.0 diebold_mariano_test has no 'alternative' parameter — it is two-sided only; one-sided testing (needed for AC#5) requires a manual p-value halving/direction-check conversion from the two-sided result, since the native one-sided kwarg only exists in the unreleased 0.15.1 devel branch.
- seed/random_state parameters across several statsmodels modules are deprecated in favor of rng=, emitting FutureWarning in 0.15.0.
- Variable-length tuple returns are migrating to NamedTuple results across the library; old unpacking patterns may emit FutureWarning unless result_object=True/False is set explicitly.
- Undocumented short-form alternative aliases ('2s','l','s') now raise FutureWarning in 0.15.0 — use 'two-sided'/'larger'/'smaller' explicitly.
- statsmodels has no built-in reliability-diagram, PIT-histogram, or purge/embargo walk-forward splitting utility — these must be implemented as project code, not sourced from statsmodels.

*As of: statsmodels 0.15.0, released 2026-08-27 (stable); devel/unreleased 0.15.1 branch inspected for contrast on the one-sided DM parameter*

**Sources**
- [statsmodels documentation — statsmodels 0.15.0 (stable index)](https://www.statsmodels.org/stable/index.html) (official-docs) -- "python -m pip install statsmodels"
- [statsmodels.tsa.stattools.diebold_mariano_test — statsmodels 0.15.0 (stable)](https://www.statsmodels.org/stable/generated/statsmodels.tsa.stattools.diebold_mariano_test.html) (official-docs) -- "diebold_mariano_test(y, forecast_a, forecast_b, *, lags=None, criterion='mse', power=2, harvey_adj=False, horizon=1)"
- [statsmodels.tsa.stattools.diebold_mariano_test — statsmodels 0.15.1 (devel)](https://www.statsmodels.org/devel/generated/statsmodels.tsa.stattools.diebold_mariano_test.html) (official-docs) -- "Added in version 0.15.1: The alternative and kernel parameters were introduced."
- [Release 0.15.0 — statsmodels release notes](https://www.statsmodels.org/stable/release/index.html) (official-docs) -- "A Diebold-Mariano test for equal predictive accuracy of two forecasts ... added via statsmodels.tsa.stattools.diebold_mariano_test, including optional Harvey et al. (1997) small-sample correction."
- [statsmodels · PyPI](https://pypi.org/project/statsmodels/) (official-docs) -- "Released: Aug 27, 2026 ... statsmodels 0.15.0"
- [Installing statsmodels — statsmodels 0.15.0](https://www.statsmodels.org/stable/install.html) (official-docs) -- "Python 3.9, 3.10, 3.11, 3.12, and 3.13 ... NumPy >= 1.23.5, SciPy >= 1.8, Pandas >= 1.4"
- [Statistics stats — statsmodels 0.15.0](https://www.statsmodels.org/stable/stats.html) (official-docs) -- "Diebold-Mariano test: Performs a Diebold-Mariano test under the null hypothesis of equal predictive accuracy between two forecasts"


### Official documentation: pandas
*Find the OFFICIAL documentation for "pandas": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 4 years (plus foundational forecasting-evaluation literature).*

The official pandas documentation (pandas.pydata.org) currently lists pandas 3.1.1 as the stable release, installable via `pip install pandas` (optionally with extras like `pandas[parquet]`, `pandas[performance]`, or `pandas[all]`), and requiring Python 3.11+ and NumPy ≥2.0.2. For this build, pandas will be used for DataFrame/Series manipulation of candle data, DatetimeIndex-based rolling/expanding windows to implement walk-forward splits with purge/embargo gaps, `.iloc` integer-position slicing for train/test window boundaries, and `groupby` for per-token/per-regime breakdowns. The major pitfall for a project started in 2026 is that pandas 3.0 (the first version after the 2.x series) made Copy-on-Write the default and non-optional behavior, changed default string inference to a dedicated `str` dtype, switched default datetime resolution from nanoseconds to microseconds, replaced `pytz` with `zoneinfo`, and dropped support for Python <3.11 — all of which affect how candle-timestamp data and chained assignments must be written.

**Key findings**
- Official pandas install docs (pandas.pydata.org/docs/getting_started/install.html) state the current stable version is pandas 3.1.1, installed via `pip install pandas`; optional extras include `pandas[parquet]`, `pandas[performance]`, `pandas[excel]`, or `pandas[all]`.
- Required dependencies per the install docs: NumPy ≥2.0.2, python-dateutil ≥2.9.0, tzdata (Windows/Pyodide only).
- pandas 3.0.0 whatsnew (pandas.pydata.org/docs/whatsnew/v3.0.0.html) confirms Python support was dropped below 3.11 as part of the 3.0 release.
- pandas 3.0.0 makes Copy-on-Write (CoW) the permanent default: every indexing/slicing operation behaves as a copy, chained assignment (`df[col][row] = value`) no longer mutates the original, and `SettingWithCopyWarning` was removed entirely.
- pandas 3.0.0 infers string columns as a dedicated `str` dtype by default instead of `object`; missing values in `str` columns are always `NaN`, and the dtype can only hold strings or NA (not arbitrary Python objects).
- pandas 3.0.0 changes default datetime/timedelta resolution from nanoseconds to microseconds (resolution is now inferred from input precision), which changes integer-cast values by a factor of 1000 for timestamp columns.
- pandas 3.0.0 switches default timezone representation from `pytz` to the standard-library `zoneinfo`; `pytz` is no longer a required dependency and ambiguous/nonexistent-time errors are now `ValueError` instead of pytz exceptions.
- pandas 3.0.0 removed legacy offset aliases `M`, `Q`, `Y`, `BM`, `BQ`, `BY` in favor of `ME`, `QE`, `YE`, `BME`, `BQE`, `BYE` (these aliases were deprecated starting in the 2.x series).
- The `rolling()` window API (pandas.pydata.org/docs/user_guide/window.html) accepts an integer `window` (observation count) or a time-offset string (e.g. `'2D'`) when the index is a monotonic `DatetimeIndex`; `min_periods` defaults to 1 for time-based windows and to `window` for fixed windows; `closed` controls endpoint inclusion (`'right'`, `'left'`, `'both'`, `'neither'`).
- `pandas.api.indexers.FixedForwardWindowIndexer` and the custom `BaseIndexer` subclass mechanism (user guide, same page) allow building forward-looking or custom gap/embargo window logic directly on top of `.rolling()`.
- `DataFrame.iloc` (pandas.pydata.org/docs/reference/api/pandas.DataFrame.iloc.html) is purely integer-position based, accepts integers, lists/arrays of integers, int slices, boolean arrays, and callables, and raises `IndexError` for out-of-bounds integer access (but allows out-of-bounds slices per NumPy/Python semantics) — useful for exact train/test boundary slicing in walk-forward splits.

**Recommendations**
- Pin a pandas version compatible with Python 3.11+ (pandas 3.0+ dropped <3.11 support); confirm the project's declared Python floor matches before upgrading past the 2.x line.
- Build walk-forward purge/embargo splits using explicit integer-position slicing via `.iloc` on a sorted/monotonic DatetimeIndex rather than label-based time arithmetic, to make the no-overlap/no-adjacency test deterministic and easy to assert on positional gaps.
- If using `rolling()`/`expanding()` for any windowed feature or statistic, use time-offset windows (e.g. `'2D'`) only on a verified monotonic DatetimeIndex and set `min_periods` explicitly — do not rely on the fixed-window default of `min_periods=window`.
- Avoid chained assignment patterns (`df[col][row] = x`) anywhere in new crypto/signal code since Copy-on-Write (default since pandas 2.x, permanent in 3.0) silently breaks them; use `.loc`/`.at` single-step assignment instead.
- Treat all timestamp columns pulled from DuckDB's candles table explicitly: verify the resolution (µs vs ns) pandas infers on `to_datetime()`/`date_range()`, since pandas 3.0 changed the default from ns to µs, which can silently change integer timestamp math used in purge/embargo gap calculations.
- Use `groupby()` on token and regime columns to produce the required per-token and per-regime rows as distinct records, rather than manually looping — this keeps aggregation logic consistent with the aggregate rows.
- Because pandas' own type stubs are incomplete, plan for `pandas-stubs` or targeted `# type: ignore[...]` with justification where mypy --strict flags pandas call sites, since this is a known friction point with frozen Pydantic models holding pandas-derived data.
- Do not use deprecated/removed offset aliases (`M`, `Q`, `Y`, `BM`, `BQ`, `BY`) anywhere in time-based windowing or resampling code; use `ME`, `QE`, `YE`, etc.

**current version:** pandas 3.1.1 (per official install docs opened on 2026-11-26)

**api surface**
- pandas.DataFrame / pandas.Series as the core candle-data container
- DataFrame.iloc[...] for integer-position-based train/test/purge/embargo window slicing
- DatetimeIndex and pandas.to_datetime() for candle timestamps
- DataFrame.rolling(window=..., min_periods=..., closed=...) / .expanding() for any windowed statistics
- pandas.api.indexers.BaseIndexer / FixedForwardWindowIndexer for custom purge/embargo gap window logic
- DataFrame.groupby(['token']) and .groupby(['regime']) for per-token and per-regime row breakdowns
- DataFrame.loc[...] / .at[...] for safe (non-chained) assignment under Copy-on-Write
- DataFrame.sort_index() / is_monotonic_increasing checks before time-based rolling or split logic

**pitfalls**
- pandas 3.0 made Copy-on-Write permanent and default: chained assignment (df[col][row]=x) silently fails to mutate; must use .loc/.at
- pandas 3.0 infers a dedicated `str` dtype by default instead of `object` for string columns, changing behavior around missing-value handling (always NaN)
- pandas 3.0 changed default datetime/timedelta resolution from nanoseconds to microseconds, which can change integer-cast timestamp values by 1000x
- pandas 3.0 replaced pytz-based timezones with zoneinfo by default; ambiguous/nonexistent local times now raise ValueError instead of pytz-specific exceptions
- Legacy frequency/offset aliases M, Q, Y, BM, BQ, BY were removed in 3.0 in favor of ME, QE, YE, BME, BQE, BYE
- pandas 3.0 requires Python 3.11+; projects pinning older Python must stay on pandas 2.x
- Time-based rolling windows (e.g. window='2D') require a monotonic DatetimeIndex or results are undefined/incorrect
- pandas' own type stubs are incomplete, which commonly causes friction under mypy --strict and may require pandas-stubs or scoped ignores

*As of: pandas official docs as fetched 2026-11-26; stable version 3.1.1, with breaking-change baseline documented in the pandas 3.0.0 whatsnew*

**Sources**
- [Installation — pandas documentation](https://pandas.pydata.org/docs/getting_started/install.html) (official-docs) -- "pip install pandas ... Required dependencies: NumPy, python-dateutil, tzdata"
- [What's new in 3.0.0 — pandas documentation](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html) (official-docs) -- "Copy-on-Write ... every indexing operation and method now behaves as a copy in terms of the user API ... Support for Python < 3.11 removed"
- [Window Operations — pandas user guide](https://pandas.pydata.org/docs/user_guide/window.html) (official-docs) -- "window : int, timedelta, str, offset, or BaseIndexer subclass ... min_periods : int, default None ... Minimum number of observations in window required to have a value"
- [pandas.DataFrame.iloc — pandas documentation](https://pandas.pydata.org/docs/reference/api/pandas.DataFrame.iloc.html) (official-docs) -- "Purely integer-location based indexing for selection by position. .iloc[] is primarily integer position based (from 0 to length-1 of the axis)"


### Purged/embargoed walk-forward evaluation
*How to construct leakage-safe walk-forward splits with purge and embargo for time-series, and why shuffled k-fold leaks*

Leakage-safe evaluation for the gate should use sequential, non-shuffled walk-forward splits (expanding or rolling train window followed by a strictly later test window), plus two temporal buffers: a 'purge' that removes training rows whose outcome/label window overlaps the test window's label horizon, and an 'embargo' that removes training rows immediately following the test window so serial correlation in the test period cannot leak into later folds' training sets. Standard shuffled k-fold (and scikit-learn's default KFold) leaks because it assumes i.i.d. rows; in time series the label of a row near a test-set boundary can overlap or be autocorrelated with the test outcome, so a shuffled split can put a training row 'after' a test row in time while that training row's label still encodes test-period information. Empirical work (Cerqueira et al. 2020) confirms that for non-stationary real-world series, temporal-order-preserving out-of-sample evaluation gives the most accurate error estimates, while cross-validation is only defensible under stationarity assumptions crypto price data does not satisfy. None of the candidate papers supplied for this item directly address purge/embargo splitting; they are relevant to other items (proper scoring rules, calibration) or to the TimesFM model itself, not to this one.

**Key findings**
- scikit-learn's TimeSeriesSplit added a `gap` int parameter in version 0.24 (default 0), defined as 'Number of samples to exclude from the end of each train set before the test set'; it never shuffles and each successive train fold is a growing prefix (verified directly from the official docs page).
- [uncertain] A secondary source (not opened as primary scikit-learn documentation text) characterizes `gap` as a single fixed scalar with no label-horizon awareness, no embargo-after-test concept, and no combinatorial path support -- this nuance should be treated as a design implication to verify against the live sklearn source, not a documented scikit-learn limitation I directly confirmed.
- Cerqueira, Torgo & Mozetič, 'Evaluating time series forecasting models: An empirical study on performance estimation methods' (arXiv:1905.11744, published Machine Learning 109, 2020): across 62 real-world + 3 synthetic series, cross-validation is only valid under stationarity; for real-world non-stationary series, out-of-sample methods that preserve temporal order produce the most accurate performance estimates -- directly supports rejecting any shuffled/k-fold scheme for a crypto forecaster gate.
- mlfinlab (Hudson & Thames, implementing concepts from López de Prado's 'Advances in Financial Machine Learning') documents purge as removing training observations whose label/outcome interval overlaps the test interval, and embargo as an additional buffer of observations immediately after the test fold excluded from training in later folds (seen directly in the combinatorial.py docstrings on GitHub).
- [uncertain] mlfinlab GitHub issue #295 ('PurgedKFold: training events can overlap with testing events') shows a concrete implementation bug: if the test window is defined to start at the end of the first test event rather than its start, training events can still bleed into the test period -- i.e., purge must be computed from event/label start times, not just index position. This is third-party implementation discussion, not López de Prado's original text, which I could not fetch directly (GARP whitepaper PDF and the Wikipedia 'Purged cross-validation' article both failed to load / returned 404 when fetched directly, so neither is cited as a source).
- None of the six candidate papers retrieved for this research task address purge/embargo walk-forward splitting specifically; paper [1] (TimesFM) is the model under test, papers [2],[3],[4],[6] concern proper scoring rules/calibration (relevant to the calibration item, not this one), and [5] (TimeRAF) is unrelated retrieval-augmentation work.

**Recommendations**
- Implement splits as strictly sequential, non-shuffled walk-forward folds (expanding-window or fixed-size rolling-window train sets, each followed by a chronologically later test block); never use KFold/StratifiedKFold with shuffle=True or standard scikit-learn cross_val_score defaults on raw time order.
- Size the purge window from the candidate's actual forecast/label horizon H (e.g., if the signal looks H bars ahead, drop the last H bars before each test window from that fold's training set) rather than using a fixed index-count gap -- a horizon-agnostic scalar gap (as in plain TimeSeriesSplit(gap=...)) is not sufficient on its own and should be derived, not hardcoded.
- Add an embargo window of E bars immediately after each test block, excluded from entering any subsequent fold's training set, to block serial-correlation leakage of test-period information forward in time; make both H-derived purge and E embargo configurable but never zero-able via a user-facing switch per the locked invariant.
- [uncertain] Treat scikit-learn's TimeSeriesSplit(gap=...) only as a minimal reference primitive to sanity-check fold ordering, not as the production splitter -- it provides one scalar gap with no label-aware purge and no post-test embargo, so the gate needs a custom splitter built on top of it or independent of it.
- Write the required leakage test as: for every fold, assert max(train_index) < test_start - purge AND no train index falls in [test_start - purge, test_end + embargo]; additionally assert indices are monotonically increasing across folds (no fold's test set precedes an earlier fold's train set) to catch issues like mlfinlab's issue #295 (test-window boundary defined from event end instead of event start).
- Justify the walk-forward-over-k-fold decision in docs/comments with Cerqueira et al. (2020)'s empirical finding that out-of-sample, temporal-order-preserving evaluation is most accurate for non-stationary real-world series, since crypto candle data is non-stationary and the acceptance criteria explicitly forbid shuffled/k-fold splits.

*As of: scikit-learn stable docs as fetched 2026-11-26 (gap parameter, added in v0.24); Cerqueira, Torgo & Mozetič paper as published in Machine Learning 109 (2020), arXiv preprint posted 2019-05-28; mlfinlab GitHub source/issue as currently on the master branch, fetched 2026-11-26*

**Sources**
- [sklearn.model_selection.TimeSeriesSplit — scikit-learn documentation](https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.TimeSeriesSplit.html) (official-docs) -- "gap : int, default=0. Number of samples to exclude from the end of each train set before the test set. ... Added in version 0.24."
- [Evaluating time series forecasting models: An empirical study on performance estimation methods](https://arxiv.org/abs/1905.11744) (paper) -- "in real-world scenarios, when different sources of non-stationarity are at play, the most accurate estimates are produced by out-of-sample methods that preserve the temporal order"
- [mlfinlab/mlfinlab/cross_validation/combinatorial.py](https://github.com/hudson-and-thames/mlfinlab/blob/master/mlfinlab/cross_validation/combinatorial.py) (repo) -- "The train is purged of observations overlapping test-label intervals ... pct_embargo: Percent that determines the embargo size."
- [PurgedKFold: training events can overlap with testing events · Issue #295 · hudson-and-thames/mlfinlab](https://github.com/hudson-and-thames/mlfinlab/issues/295) (repo) -- "the test window begins at the end of the first test event rather than its start, allowing earlier training events to bleed into the test timeframe"


### Diebold-Mariano forecast comparison
*How to compute a correct one-sided Diebold-Mariano test (loss differential, HAC variance, small-sample correction) against a baseline forecaster*

A correct one-sided Diebold-Mariano (DM) test against the naive baseline needs: (1) a loss differential d_t = L(baseline_t) − L(candidate_t) computed per out-of-sample fold using a fixed loss (squared or absolute error), (2) the sample mean d̄ divided by the square root of a HAC/Newey-West long-run variance estimate of d̄ (not the plain sample variance, since forecast-error loss differentials are serially correlated), (3) a one-sided p-value from the upper tail of N(0,1) (or Student-t(T−1) under the small-sample correction) testing H1: E[d_t] > 0 (candidate strictly better), and (4) the Harvey-Leybourne-Newbold (1997) rescaling of the statistic for small/moderate T. statsmodels only gained a native `diebold_mariano_test` in its stable 0.15.0 release (2026-08-27), and that stable version is two-sided only with an opt-in `harvey_adj` flag — one-sided `alternative=` support only exists in the unreleased devel branch, so the build should either implement the HAC/HLN math directly or compute the one-sided p-value itself from statsmodels' two-sided output, not assume `alternative=` exists at the pinned stable version. None of the six candidate papers supplied for this item are actually about DM-test mechanics (they cover TimesFM, proper scoring rules, and calibration/reliability diagrams), so this answer relies on official statsmodels/R documentation and the DM/HLN literature, not the candidate list.

**Key findings**
- statsmodels added a native diebold_mariano_test only in release 0.15.0 (2026-08-27); its stable signature is diebold_mariano_test(y, forecast_a, forecast_b, *, lags=None, criterion='mse', power=2, harvey_adj=False, horizon=1) and is TWO-SIDED ONLY in that release.
- A one-sided 'alternative' parameter ("two-sided"/"larger"/"smaller") and a 'kernel' parameter ('bartlett' vs 'uniform') exist only in the statsmodels devel docs (future 0.15.1, unreleased as of 2026-11-26) — do not depend on them being present in statsmodels==0.15.0.
- statsmodels default HAC lag count (both stable and devel) is max(horizon - 1, ceil(nobs ** (1/3))), i.e. it always uses at least the horizon-induced lag plus a cube-root-of-T growing window even at h=1.
- statsmodels Harvey-Leybourne-Newbold correction formula (confirmed on the stable docs page I opened): DM^HLN = sqrt[(T + 1 - 2h + h(h-1)/T) / T] * DM, compared against Student's t(T-1) instead of N(0,1); it is opt-in via harvey_adj=False by default.
- R's forecast::dm.test(e1, e2, alternative=c('two.sided','less','greater'), h=1, power=2, varestimator=c('acf','bartlett')) documents that it implements 'the modified test proposed by Harvey, Leybourne and Newbold (1997)' as its core method, and explicitly supports one-sided alternatives 'less'/'greater' where 'greater' means method 2 (e2/second forecast) is more accurate — a longer-established one-sided convention than statsmodels currently offers in its stable release.
- Hyndman's forecast::dm.test docs note the Bartlett-weighted variance estimator is used specifically to guarantee a nonnegative long-run variance estimate, versus the plain ACF-based estimator which has no such guarantee — relevant when implementing the HAC variance by hand for small walk-forward folds.
- The standalone PyPI package 'dieboldmariano' (v1.1.0, released 2025-01-09) implements dm_test(V, P1, P2, loss=..., h=1, one_sided=False, harvey_correction=True, variance_estimator='acf'|'bartlett') with harvey_correction defaulting to True (opposite default from statsmodels) and an explicit one_sided boolean, confirming the one-sided/HLN combination is a well-established practical pattern even outside statsmodels.
- Diebold's own 2015 retrospective (NBER w18391, abstract/landing page only — full PDF returned 403 from the UPenn mirror) states the DM test 'was intended for comparing forecasts' and 'was not intended for comparing models,' and that much subsequent literature misuses it for pseudo-out-of-sample model comparison; relevant caution for a gate whose job is explicitly forecast (not model) comparison against a naive baseline.
- [uncertain] The original 1995 Diebold-Mariano paper is commonly described (in secondary sources, not a page I opened directly) as using a rectangular/truncated kernel over the first h-1 autocovariance lags for the h-step-ahead case; I could not confirm this directly from the original paper (blocked by 403) or from a page I opened myself, so treat this specific kernel-choice attribution as unverified.

**Recommendations**
- Do not hard-depend on statsmodels' `alternative=` one-sided parameter — it is not in the current stable release (0.15.0, 2026-08-27). Either pin statsmodels>=0.15.0 and derive the one-sided p-value yourself from its two-sided (statistic, pvalue) output (one-sided p = pvalue/2 if sign(statistic) matches the hypothesized direction, else 1 - pvalue/2), or implement the DM statistic directly in mizan/signal/ for full control and to avoid depending on a feature still only in devel.
- Define the loss differential as d_t = L(naive_baseline_t) − L(candidate_t) (and separately L(zero_shot_timesfm_t) − L(candidate_t) for the second required comparison) so that a positive mean d̄ means the candidate is better; test H1: E[d_t] > 0 one-sided, and make the direction/sign convention explicit and covered by a unit test so verdicts can't be silently flipped.
- Compute the HAC long-run variance of d̄ with Bartlett/Newey-West weights (not a raw unweighted autocovariance sum) and a lag count of at least max(horizon-1, ceil(T**(1/3))), matching statsmodels' own default heuristic — this guards against residual autocorrelation in squared-loss differentials on volatility-clustered crypto returns even for 1-step-ahead forecasts.
- Apply the Harvey-Leybourne-Newbold (1997) small-sample correction by default (not opt-in) given walk-forward crypto OOS windows will often be short: rescale the DM statistic by sqrt[(T+1-2h+h(h-1)/T)/T] and compare to Student-t(T-1) rather than N(0,1). This matches R's forecast::dm.test default behavior and is the more conservative choice; make it a fixed gate constant, not a caller-exposed flag, consistent with the PRD's 'no caller-supplied boolean sets the verdict' invariant.
- Persist in the frozen Pydantic output: the raw DM statistic, the HLN-adjusted statistic, degrees of freedom/distribution used, lag count, and the one-sided p-value for both required comparisons (vs naive baseline always, vs zero-shot TimesFM when candidate ≠ TimesFM) — this makes the verdict auditable and testable per acceptance criteria #1, #5, #6, #12.
- Write at least two DM unit tests on synthetic walk-forward folds: (a) candidate strictly and substantially better than baseline across folds → one-sided p-value must fall below the gate's fixed alpha; (b) candidate forecasts identical to baseline (d_t ≡ 0) → must NOT reject, pinning the sign/tail convention and guarding against a flipped inequality silently always passing or always failing.
- Treat Diebold's own caution (NBER w18391 abstract) that the test is for comparing forecasts, not models, as a reason to keep the DM comparison scoped strictly to the walk-forward OOS forecast errors already produced by the gate's purge/embargo splits — do not repurpose it as a general model-selection criterion elsewhere in the codebase.

*As of: statsmodels 0.15.0 (released 2026-08-27, stable) / 0.15.1 devel docs viewed 2026-11-26; R forecast package dm.test docs viewed 2026-11-26; dieboldmariano PyPI package v1.1.0 (released 2025-01-09); Diebold NBER w18391 landing page (paper originally 2012/2015)*

**Sources**
- [statsmodels.tsa.stattools.diebold_mariano_test — statsmodels 0.15.1 (devel)](https://www.statsmodels.org/devel/generated/statsmodels.tsa.stattools.diebold_mariano_test.html) (official-docs) -- "DM = d̄ / √(avar̂(d̄))... new in v0.15.1: alternative ('two-sided','larger','smaller') and kernel ('bartlett','uniform')"
- [statsmodels.tsa.stattools.diebold_mariano_test — statsmodels 0.15.0 (stable)](https://www.statsmodels.org/stable/generated/statsmodels.tsa.stattools.diebold_mariano_test.html) (official-docs) -- "DM^(HLN) = √((T + 1 - 2h + h(h - 1) / T) / T) × DM ... compared against Student's t distribution with T - 1 degrees of freedom; no 'alternative' parameter documented in this release"
- [dm.test: Diebold-Mariano test for predictive accuracy — forecast package (Hyndman)](https://pkg.robjhyndman.com/forecast/reference/dm.test.html) (official-docs) -- "implements the modified test proposed by Harvey, Leybourne and Newbold (1997) ... alternative = c('two.sided','less','greater') ... Bartlett weighting ensuring positive variance estimates"
- [dieboldmariano · PyPI](https://pypi.org/project/dieboldmariano/) (repo) -- "harvey_correction: Applies modified test statistics per Harvey et al. (1997) (default: true) ... one_sided: Boolean to test if P2 has superior predictive accuracy"
- [statsmodels · PyPI](https://pypi.org/project/statsmodels/) (official-docs) -- "statsmodels 0.15.0 ... Released: Aug 27, 2026"
- [Comparing Predictive Accuracy, Twenty Years Later (NBER Working Paper 18391)](https://www.nber.org/papers/w18391) (paper) -- "The DM test was intended for comparing forecasts; it has been, and remains, useful in that regard... The DM test was not intended for comparing models."


### Calibration via PIT and reliability diagrams
*How to produce reliability-diagram and PIT-histogram data from forecasts vs realised values, and why Brier alone is insufficient*

Reliability diagrams and PIT histograms are produced by binning predicted probabilities/quantiles against the empirical frequency of realised outcomes: a reliability diagram bins forecast probability-of-event into buckets and plots observed event frequency per bucket against the forecast probability, while a PIT histogram applies the forecast's predictive CDF to each realised value (p_t = F_t(x_t)) and histograms the resulting values, which should be uniform if the forecast distribution is correctly calibrated. Brier score alone is insufficient because it is a single scalar that bundles reliability (calibration) and resolution/sharpness together (Bröcker 2009; Murphy-type decomposition), so two forecasters can get the same Brier score for very different reasons -- one well-calibrated with low resolution, another sharp but miscalibrated -- and a flat/uniform PIT histogram by itself can likewise be satisfied by a forecaster offering no real information (Gneiting & Raftery 2007's Hamill example), which is why the sharpness-subject-to-calibration paradigm requires both a reliability diagram/PIT histogram AND a scoring-rule decomposition, not either alone. For TimesFM specifically, the quantile head is a separate optional ~30M-parameter output and the official repo/model card make no calibration guarantee for it, so the gate must compute PIT/reliability data from TimesFM's point forecasts versus realised prices (treating the quantile head as just another forecast to be validated) rather than importing TimesFM's own quantile probabilities as ground truth.

**Key findings**
- PIT is defined as p_t = F_t(x_t), where F_t is the forecaster's predictive CDF and x_t the realised value; if forecasts are ideal and F_t continuous, p_t is uniform (Gneiting & Raftery, JRSSB 2007, 'Probabilistic Forecasts, Calibration and Sharpness', pp.243-268).
- Gneiting & Raftery quote: 'Calibration refers to the statistical consistency between the distributional forecasts and the observations and is a joint property of the predictions and the events that materialize. Sharpness refers to the concentration of the predictive distributions and is a property of the forecasts only.' Their stated paradigm is to 'maximize the sharpness of the predictive distributions subject to calibration.'
- Gneiting & Raftery show, via Hamill's example, that a uniform PIT histogram alone 'cannot distinguish between the ideal forecaster and her competitors' -- i.e. PIT/calibration checks alone do not certify forecast quality; sharpness/resolution must also be assessed, and this is the direct literature basis for acceptance criterion 3 pairing PIT with a reliability diagram rather than relying on either alone.
- Shape diagnostics confirmed on the published paper: 'Hump-shaped histograms indicate overdispersed predictive distributions' while 'U-shaped histograms often correspond to predictive distributions that are too narrow [underdispersed]'; 'Triangle-shaped histograms are seen when the predictive distributions are biased.'
- Bröcker (QJRMS 2009, arXiv:0806.0813, candidate paper [2]) extends the binary Brier-score decomposition into reliability and resolution terms to finite-valued targets, and argues reliability and resolution correspond to forecast attributes 'desirable on grounds independent of the notion of scores' -- i.e. a single proper score conflates these two attributes, so checking the score alone cannot tell a reliable-but-blunt forecaster from a sharp-but-miscalibrated one. [uncertain: exact decomposition formula was retrieved via an automated PDF summary of the full text rather than a literal quote I verified myself, since direct full-text access to the Wiley version returned 403.]
- Gneiting et al. (EJS 2023, arXiv:2108.03210, candidate paper [4]) generalise binary-case reliability to real-valued outcomes via 'conditional T-calibration' and introduce population T-reliability diagrams plus a three-way score decomposition into miscalibration (MCB), discrimination (DSC), and uncertainty (UNC), with R* = (DSC-MCB)/UNC as a generalised R^2. [uncertain: this is based on the abstract and an automated summary of it, not a verified full-text read of the reliability-diagram construction details.]
- TimesFM 2.5 (google/timesfm-2.5-200m-pytorch) has an optional continuous quantile head (~30M extra params, use_continuous_quantile_head=True) producing mean plus 10th-90th percentile outputs over horizons up to ~1k steps; neither the official GitHub README nor the HuggingFace model card makes an explicit calibration guarantee for this head -- the README text supplied no calibration claim for the quantile head, only a capability description.
- The official TimesFM GitHub README states the source/weights up to version 2.5 are licensed Apache-2.0, while TimesFM 3.0 weights use a separate 'timesfm-non-commercial-license-v1.0' restricting production/commercial use -- directly confirming the pinned 2.5-200m-pytorch checkpoint is the Apache-2.0 option and 3.0 is not.
- A 2025 paper, 'Beyond Accuracy: Are Time Series Foundation Models Well-Calibrated?' (Adler, Chang, Draxler, Abdi, Smyth; arXiv:2510.16060, submitted 2025-10-17, revised 2026-05-27, found via my own search, not in the original candidate list), evaluates calibration of foundation models including TimesFM using PIT histograms, reliability diagrams and coverage analysis, and its abstract states that 'time series foundation models are consistently better calibrated than baseline models and tend not to be either systematically over- or under-confident.' [uncertain: I confirmed TimesFM is referenced in the paper's citation structure and the abstract's calibration finding, but could not verify from the fetched excerpt whether this specific finding is broken out per-model for the 2.5-200m-pytorch checkpoint versus the other listed TSFMs (Chronos, Moirai, TiRex, Lag-Llama, Toto), since the full methodology/results sections (3.1/3.2) were truncated in what I could retrieve.]

**Recommendations**
- Build both a reliability diagram (binned forecast probability vs observed frequency of the corresponding event, e.g. 'price up over horizon h') and a PIT histogram (p_t = F_t(x_t) using the candidate's own predictive CDF against realised price) as two distinct, derived-from-data outputs per acceptance criterion 3 -- do not substitute one for the other.
- Never accept TimesFM's own quantile-head outputs as the probability source for the gate's calibration check; derive F_t from the point forecast plus an empirical or assumed residual distribution fit on realised candle data (or from the candidate's own stated quantiles only as the object being tested, not as ground truth), and add a test that explicitly asserts the quantile head is not read when computing PIT/reliability data, satisfying criterion 3's second half.
- Pair the PIT/reliability output with a proper-score decomposition or at minimum a DM statistic against the naive baseline (already required by criterion 5) so that reliability is reported alongside resolution/sharpness -- this directly reflects the Gneiting & Raftery 'sharpness subject to calibration' and Bröcker reliability+resolution decomposition literature, and avoids the known failure mode where a flat PIT histogram alone falsely signals a good forecaster.
- When summarising PIT histogram shape in any report or log, use the verified mapping: U-shape = underdispersed/too-narrow intervals, hump-shape = overdispersed/too-wide intervals, triangle/L/J-shape = directional bias -- do not invert this.
- Keep the model id pin at google/timesfm-2.5-200m-pytorch (Apache-2.0) and reject 3.0 (non-commercial license) at the adapter level, consistent with both the acceptance criterion and the confirmed GitHub README licensing split.
- Treat the Adler et al. 2025 TSFM-calibration paper as informative context only (it suggests TSFM quantile heads may in general be reasonably calibrated versus naive baselines) -- it does not substitute for this build's own independently-computed, leakage-safe PIT/reliability check on the pinned checkpoint against this project's own candle data.

*As of: 2026-11-26; TimesFM GitHub README and HuggingFace model card for google/timesfm-2.5-200m-pytorch as currently published; Gneiting & Raftery 2007 JRSSB 69(2):243-268 (foundational, pre-dates the 4-year window, used as the canonical PIT/reliability-diagram/sharpness reference); Bröcker 2009 QJRMS 135(643):1512-1519 / arXiv:0806.0813; Gneiting et al. 2023 EJS, arXiv:2108.03210; Adler et al. arXiv:2510.16060 submitted 2025-10-17, revised 2026-05-27*

**Sources**
- [Probabilistic Forecasts, Calibration and Sharpness (Gneiting & Raftery, JRSSB 69(2):243-268, 2007)](https://academic.oup.com/jrsssb/article/69/2/243/7109375) (paper) -- "Calibration refers to the statistical consistency between the distributional forecasts and the observations and is a joint property of the predictions and the events that materialize. Sharpness refers to the concentration of the predictive distributions and is a property of the forecasts only."
- [Reliability, sufficiency, and the decomposition of proper scores (Bröcker, 2009)](https://arxiv.org/abs/0806.0813) (paper) -- "extend[s] this result to forecasts for finite-valued targets ... resolution and reliability are directly related to forecast attributes which are desirable on grounds independent of the notion of scores"
- [Reliability, sufficiency, and the decomposition of proper scores (full text PDF)](https://arxiv.org/pdf/0806.0813) (paper) -- "The score decomposes into reliability (calibration) and resolution terms"
- [Regression diagnostics meets forecast evaluation: conditional calibration, reliability diagrams, and coefficient of determination (Gneiting et al., EJS 2023)](https://arxiv.org/abs/2108.03210) (paper) -- "Whenever T is defined via an identification function...auto-calibration implies T-calibration ... score decomposition into...miscalibration (MCB), discrimination (DSC), and uncertainty (UNC)"
- [A decoder-only foundation model for time-series forecasting (TimesFM, Das et al., arXiv:2310.10688)](https://doi.org/10.48550/arxiv.2310.10688) (paper) -- "a time-series foundation model for forecasting whose out-of-the-box zero-shot performance ... comes close to the accuracy of state-of-the-art supervised forecasting models"
- [Beyond Accuracy: Are Time Series Foundation Models Well-Calibrated?](https://arxiv.org/abs/2510.16060) (paper) -- "time series foundation models are consistently better calibrated than baseline models and tend not to be either systematically over- or under-confident"
- [google/timesfm-2.5-200m-pytorch model card (Hugging Face)](https://huggingface.co/google/timesfm-2.5-200m-pytorch) (official-docs) -- "use_continuous_quantile_head=True ... (2, 12, 10): mean, then 10th to 90th quantiles ... license: apache-2.0"
- [google-research/timesfm GitHub README](https://github.com/google-research/timesfm) (repo) -- "The TimesFM source code in this repository is licensed under Apache-2.0 ... timesfm-non-commercial-license-v1.0"


### DuckDB candles querying and synthetic fixtures
*How the existing candles table is queried and how to generate deterministic synthetic/fixture candles for offline tests*

DuckDB's Python client exposes both a DB-API style interface (con.execute(sql, parameters) + fetchdf()/fetchall()) and a lazy relational API (con.table(name), con.sql(sql), .filter(), .from_df()) for querying tables such as a candles table; parameter binding should go through execute(), not the relational API's sql(params=...) which DuckDB's own docs say is discouraged for performance reasons. For deterministic synthetic OHLCV fixtures, the standard, verifiable pattern is to build timestamps in SQL with DuckDB's own generate_series(TIMESTAMP, TIMESTAMP, INTERVAL) (closed range, usable as a FROM-clause table function) and to generate the price/volume series in Python with a seeded numpy.random.default_rng(seed) Generator (PCG64 bit generator), which numpy's own docs state yields bit-for-bit identical output across runs given the same seed and is the officially recommended replacement for the legacy global RandomState. I could not inspect the actual mizan candles table schema or existing query code since this task only gave me web tools (no local file access), so the specific column names/DDL used by the project are unverified from my side.

**Key findings**
- DuckDB Python client (docs for v2.0, current LTS as of Nov 2026) provides con.execute(query, parameters) for parameterized prepared-statement execution, and df()/fetch_df()/fetchdf() as equivalent methods to materialize a result as a pandas DataFrame [source: duckdb.org 2.0 Python Client API Reference].
- The relational API (con.table('name'), con.sql('SELECT ...'), .filter(condition_str), .from_df(df)) builds lazy relations; DuckDB's own docs explicitly say passing params= to the relational .sql() method is 'discouraged due to significant performance overhead' -- parameter binding should use the DB-API execute() path instead [source: duckdb.org 1.5 Relational API docs].
- DuckDB 2.0.0 LTS ('Cinnamon Teal') was released 2026-10-21 with support until at least October 2027; a 2.0.1 patch followed 2026-11-20, making 2.0.x the current stable/LTS line as of this research [source: duckdb.org 2.0 announcement blog + release search].
- DuckDB has five TIMESTAMP variants (TIMESTAMP_NS, TIMESTAMP (us, aka DATETIME), TIMESTAMP_MS, TIMESTAMP_S, TIMESTAMPTZ); for fixed-interval OHLCV candle data, TIMESTAMP_S or TIMESTAMP_MS is sufficient precision and avoids unneeded storage overhead; TIMESTAMPTZ stores an absolute instant (seconds since epoch) rather than zone info, useful if candle timestamps must be exchange/UTC-anchored [source: duckdb.org 1.5 TIMESTAMP data type docs].
- generate_series(TIMESTAMP, TIMESTAMP, INTERVAL) produces a closed (inclusive of both endpoints) range of timestamps stepping by the given INTERVAL, and behaves as a table function when placed in a FROM clause (one row per timestamp) versus returning a single LIST when used in a SELECT list -- this is the built-in, deterministic way to generate a candle time axis directly in SQL without external randomness [source: duckdb.org 2.0 Timestamp Functions docs].
- numpy.random.default_rng(seed) constructs a Generator backed by the PCG64 bit generator; per numpy's own docs, an integer seed produces fully reproducible output across runs/machines, and this is the explicitly recommended approach over the legacy global np.random.seed()/np.random.* functions, which the numpy team advises avoiding for anything requiring reproducibility or test isolation [source: numpy.org devdocs Random Generator reference].
- Community/plugin guidance (pytest-duckdb GitHub project, and general pytest+DuckDB writeups) converges on the same offline-test pattern: use duckdb.connect(':memory:') per test (function-scoped fixture) for full isolation with no on-disk state, seed/load fixture rows (CSV or direct INSERT/CREATE TABLE AS SELECT from a DataFrame), and avoid relying on DuckDB's own type inference for fixture columns to prevent flaky schema mismatches [source: GitHub AnnasMazhar/pytest-duckdb + multiple testing-pattern articles, treated as community practice rather than official spec].

**Recommendations**
- Query the DuckDB candles table through con.execute('SELECT ... FROM candles WHERE token = ? AND ts BETWEEN ? AND ?', params).fetchdf() (or equivalent .df()) for anything parameterized by token/time-window, since the relational API's own docs discourage parameter binding there; reserve con.table()/.filter() for simple, non-parameterized exploratory queries.
- Generate the deterministic fixture's time axis in SQL via generate_series(start_ts, end_ts, INTERVAL) rather than looping in Python, since it is DuckDB-native, inclusive-range, and avoids an extra source of nondeterminism; then join/attach seeded numeric columns (open/high/low/close/volume) generated in Python.
- For the stub forecaster and all synthetic candle fixtures, construct exactly one numpy.random.default_rng(seed) per fixture generation call and thread it explicitly through every draw (no bare np.random.* calls); this is what the acceptance criterion 'identical outputs across two runs with the same seed/input' is actually testing for, and any accidental use of the legacy global RNG or wall-clock/entropy-based seeding will break that test non-deterministically.
- Store candle fixtures using TIMESTAMP_S or TIMESTAMP_MS (not NS) unless sub-second candle granularity is actually needed, to match typical OHLCV interval precision and keep comparisons/joins on timestamp columns exact rather than float-precision-sensitive.
- Use a fresh duckdb.connect(':memory:') per test (function-scoped pytest fixture) to build/populate the candles table from the deterministic generator, rather than sharing one on-disk DuckDB file across tests; this gives the isolation needed for criterion 9's 'no network calls, offline, deterministic' requirement and avoids cross-test state leakage.
- Explicitly declare column types when creating the fixture table (CREATE TABLE candles(ts TIMESTAMP_S, open DOUBLE, high DOUBLE, low DOUBLE, close DOUBLE, volume DOUBLE, token VARCHAR, ...)) rather than relying on DuckDB's type inference from a DataFrame, to avoid flaky schema drift between test runs.
- I was not able to verify the actual existing candles table DDL, column names, or current query helper functions in the mizan codebase from this research pass (no local file access was available) -- that must be confirmed by reading the project's own source (e.g. mizan/crypto/ or mizan/signal/ modules) before implementing the gate, rather than assumed from this general DuckDB research.

*As of: DuckDB 2.0.1 (released 2026-11-20); numpy Random Generator API as documented on numpy.org devdocs (post-NEP 19, current as of numpy 1.17+ and still the recommended API through late 2026)*

**Sources**
- [DuckDB Python Client API Reference (2.0)](https://duckdb.org/docs/2.0/clients/python/reference/) (official-docs) -- "Execute the given SQL query, optionally using prepared statements with parameters set ... Fetch a result as DataFrame following execute()"
- [Relational API (DuckDB 1.5 Python docs)](https://duckdb.org/docs/1.5/clients/python/relational_api) (official-docs) -- "Passing params to this method is discouraged due to significant performance overhead."
- [Announcing DuckDB 2.0.0 LTS "Cinnamon Teal"](https://duckdb.org/2026/10/21/announcing-duckdb-200) (official-docs) -- "DuckDB 2.0 is a long-term support (LTS) release"
- [DuckDB TIMESTAMP data type docs (1.5)](https://duckdb.org/docs/1.5/sql/data_types/timestamp) (official-docs) -- "Decimal places beyond the supported precision are ignored ... stores the INT64 number of non-leap microseconds since the Unix epoch"
- [DuckDB Timestamp Functions (2.0)](https://duckdb.org/docs/2.0/sql/functions/timestamp) (official-docs) -- "Generate a table of timestamps in the closed range, stepping by the interval."
- [Random Generator — NumPy Manual (devdocs)](https://numpy.org/devdocs/reference/random/generator.html) (official-docs) -- "rng = np.random.default_rng(seed=42) ... Same seed produces identical results"
- [pytest-duckdb](https://github.com/AnnasMazhar/pytest-duckdb) (repo) -- "pytest plugin for SQL pipeline testing with DuckDB — load fixtures, run queries, snapshot results. Zero config."
- [Connection is closed when using relation as pytest fixture · Issue #14771](https://github.com/duckdb/duckdb/issues/14771) (repo) -- "DuckDB's in-memory databases make it snappy to stand up a clean new database as a fixture for each test"


### Frozen Pydantic models under mypy --strict
*Patterns for frozen Pydantic models (discriminated unions, validators) that pass mypy --strict and ruff for gate verdict/adapter output types*

For gate-verdict/adapter-output types under mypy --strict, the supported pattern is Pydantic v2's `model_config = ConfigDict(frozen=True)` (not the V1 `allow_mutation=False`, which is deprecated) combined with `Annotated[Union[...], Field(discriminator="kind")]` over sibling frozen models that each carry a `Literal["..."]` tag field (e.g. `PassVerdict`, `FailVerdict`, `AbstainVerdict` discriminated on a `verdict` literal). The official `pydantic.mypy` plugin must be enabled (`plugins = pydantic.mypy` in mypy config) to get correct `__init__` signatures and to have mypy treat frozen fields as read-only properties so mutation attempts are flagge statically, not just at runtime. Known friction points exist (a `frozen=True` class-kwarg false-positive tied to `follow_imports=skip`, and `model_validator` decorator signature inference under strict mode) with documented workarounds, so the build should use `ConfigDict`-based config and the documented `(cls, data)`/`(self)` validator signatures rather than class-keyword `frozen=True` or ambiguous validator signatures.

**Key findings**
- Pydantic v2: set `model_config = ConfigDict(frozen=True)` (or `model_config = {'frozen': True}`) to make a model immutable; attempting attribute assignment raises a ValidationError with message 'Instance is frozen'. V1's `allow_mutation = False` is deprecated and replaced by `frozen`. [pydantic.dev docs, 'latest' as of 2026-11]
- Pydantic itself documents that Python immutability is not truly enforced — nested mutable containers (e.g. a `dict` field) can still be mutated via their own methods even when the model is frozen. [pydantic.dev docs]
- Discriminated unions are defined via `Field(discriminator='field_name')` on an `Annotated[Union[...], ...]` or `A | B` type, where each union member has a common field typed as `Literal[...]`; callable `Discriminator`/`Tag` objects are also supported for more complex tagging logic. [pydantic.dev docs/concepts/unions]
- The pydantic mypy plugin (`plugins = pydantic.mypy` in mypy.ini/pyproject.toml) synthesizes typed `__init__`/`model_construct` signatures, validates `default`/`default_factory` types, warns on untyped fields, and — specifically for frozen models — marks fields as properties so mypy (not just runtime) flags illegal mutation, mirroring how the attrs/dataclasses mypy plugins handle frozen semantics. [pydantic.dev docs/integrations/mypy]
- GitHub issue pydantic/pydantic#11112: on pydantic 2.10.3 / mypy 1.13.0 / Python 3.11.9, using `frozen=True` as a class keyword argument on `BaseModel` produced a false-positive mypy error `Unexpected keyword argument 'frozen' for '__init_subclass__' of 'object' [call-arg]`; resolved by removing `follow_imports = skip` from mypy config — not a genuine incompatibility, but a config-interaction gotcha. Closed Dec 2024. [GitHub, repo]
- GitHub issue pydantic/pydantic#6693: mypy plugin has known inference gaps for `@model_validator()` — before-validators mis-infer the `data` param type, after-validators can be mis-typed as classmethods making `self` resolve to `type[Foo]` instead of `Foo`. Maintainer-recommended pattern: before-validators use `(cls, data: Any)` with `isinstance` narrowing; after-validators use plain `(self)`; explicit `@classmethod` decoration when `cls` is used. Closed 'as completed' (no code fix planned) July 2023 — still a live gotcha to code around, not a bug that will be fixed. [GitHub, repo]
- Pydantic 'strict mode' (`ConfigDict(strict=True)`, `Field(strict=True)`, or `model_validate(..., strict=True)`) is a runtime data-coercion control (e.g. refuses to coerce `'123'` to `123`) and is entirely distinct from mypy's `--strict` static-analysis flag — the two are unrelated despite the shared word 'strict'. [pydantic.dev docs/concepts/strict_mode]
- Current pydantic release as of this research is 2.14.4 (released 2026-11-19 per PyPI); all cited doc pages are served at pydantic.dev's 'latest' docs path, consistent with v2.x syntax (`ConfigDict`, `Field(discriminator=...)`, `pydantic.mypy` plugin) used throughout.

**Recommendations**
- Define the gate verdict and adapter-output types as frozen Pydantic v2 models using `model_config = ConfigDict(frozen=True)` (not a class-keyword `frozen=True`), to sidestep the documented mypy false-positive tied to class-kwarg config under certain mypy settings and to keep the pattern consistent across all new models.
- Model the pass/fail/abstain verdict as a discriminated union: three frozen sibling models (e.g. `PassVerdict`, `FailVerdict`, `AbstainVerdict`) each with a `Literal[...]` tag field, combined via `Annotated[Union[PassVerdict, FailVerdict, AbstainVerdict], Field(discriminator='verdict')]`. This gives mypy --strict exhaustiveness on `match`/`if` branches and makes it structurally impossible for a caller-supplied boolean to produce a verdict, directly serving acceptance criterion 1.
- Enable `plugins = pydantic.mypy` in the mypy config so frozen-field mutation attempts are caught statically, and keep provenance/licence metadata fields (criterion 11) as required (non-Optional, no default) frozen fields so missing-field construction fails both pydantic validation and mypy's synthesized `__init__` typing.
- For any `@model_validator`, follow the documented safe signatures — `(cls, data: Any)` for `mode='before'` with `isinstance` narrowing, plain `(self)` for `mode='after'` — to avoid the known mypy plugin inference bug (pydantic#6693); do not rely on `cls`-typed after-validators without explicit `@classmethod`.
- Avoid nested mutable containers (plain `dict`/`list`) inside frozen verdict/output models where correctness depends on true immutability (e.g. the list of listed failing-criterion reasons for criterion 6); prefer `tuple[...]` or frozen inner models, since pydantic's own docs warn that frozen only blocks top-level attribute reassignment, not mutation of nested mutable fields.
- If a mypy strict run reports `Unexpected keyword argument 'frozen' ... [call-arg]`, check for `follow_imports = skip` or similar import-skipping mypy settings before assuming a pydantic/mypy incompatibility — this was the actual root cause in the one documented report of this exact error.

*As of: 2026-11-26; pydantic docs fetched at 'latest' path (current release 2.14.4, released 2026-11-19 per PyPI); GitHub issues reflect pydantic 2.10.3/mypy 1.13.0 (closed Dec 2024) and pydantic v2 early (closed Jul 2023) states respectively*

**Sources**
- [Models — Pydantic (frozen/immutability)](https://pydantic.dev/docs/validation/latest/concepts/models/) (official-docs) -- "Models can be configured to be immutable via `model_config['frozen'] = True`. When this is set, attempting to change the values of instance attributes will raise errors... In Python, immutability is not enforced."
- [Unions — Pydantic (discriminated unions)](https://pydantic.dev/docs/validation/latest/concepts/unions/) (official-docs) -- "the `discriminator` parameter of the `Field()` function must be specified... some_field: Annotated[... | ..., Field(discriminator='my_discriminator')]"
- [Mypy — Pydantic integration](https://pydantic.dev/docs/validation/latest/integrations/dev-tools/mypy/) (official-docs) -- "plugins = pydantic.mypy ... If the `frozen` configuration is set to `True`, you will get an error if you try mutating a model field"
- [Strict Mode — Pydantic](https://pydantic.dev/docs/validation/latest/concepts/strict_mode/) (official-docs) -- "When strict mode is enabled, Pydantic will be much less lenient when coercing data, and will instead error if the data is not of the correct type."
- [Mypy validation fails for `frozen` model config kwarg · Issue #11112](https://github.com/pydantic/pydantic/issues/11112) (repo) -- "Unexpected keyword argument 'frozen' for '__init_subclass__' of 'object' [call-arg]... commenting out follow_imports = skip resolved the validation error."
- [Mypy type issues with model_validator() · Issue #6693](https://github.com/pydantic/pydantic/issues/6693) (repo) -- "Cannot infer function type argument... For `before` validators: Use `(cls, data: Any)` signature and rely on isinstance() checks to narrow types."
- [pydantic PyPI project page](https://pypi.org/project/pydantic/) (official-docs) -- "The most recent version of pydantic is 2.14.4, released on November 19, 2026."


### Market-regime labelling for per-regime error rows
*Simple, reproducible, leakage-safe ways to label market regimes (e.g. trend/vol buckets) for per-regime error reporting on crypto candles*

For leakage-safe, reproducible per-regime reporting on crypto candles, the practical pattern (seen in a published leakage-aware walk-forward evaluation project) is to label trend and volatility regimes with simple, deterministic, trailing-window rules computed causally, then attach those labels to already-frozen forecasts as evaluation-only conditioning variables rather than model inputs. Any threshold used to bucket a regime (median, percentile, tercile) must be fit only from data available at or before each forecast origin within the same walk-forward fold, never from the full dataset or future folds — the same discipline the purge/embargo splitter already enforces elsewhere in this build. A documented real-world failure mode is computing volatility-percentile/regime thresholds over the full historical sample, which silently leaks future extremes into past labels and inflates backtested performance; the fix is strict walk-forward (strictly-prior-data-only) threshold computation. None of the six candidate papers supplied for this item address regime-labeling methodology, so none are cited for this item.

**Key findings**
- A public leakage-aware walk-forward evaluation project (RiceWorm17/stock-forecasting-regime-shifts, GitHub) defines trend regime as 'sign of the trailing 63-session SPY log trend' and volatility regime as '21-session realized volatility relative to the same fold's train-plus-validation median'; it adds a transition/stress flag when there is 'a 21-session volatility jump ratio of at least 1.5 or an origin-day absolute SPY return above the permitted-history 95th percentile'.
- In that same project, 'regimes are overlapping, SPY-based evaluation dimensions attached after forecasts were frozen; they are not model inputs' — i.e. regime labels are evaluation-only and must not feed the forecaster itself, and fold-level thresholds are estimated only from that fold's train+validation history (not the full dataset), which is the leakage-avoidance mechanism.
- The same project reports regime contrasts only when 'both categories contain at least 30 observations' (n ≥ 30); this rule suppressed 32 of 120 asset/fold contrast slots, showing that a minimum-sample-size gate is needed to avoid noisy per-regime rows on small buckets.
- A practitioner write-up on volatility-risk-premium backtesting (dev.to, Dobrowolski) documents a concrete look-ahead-bias failure mode: computing a volatility percentile/regime threshold against the full historical distribution (including future extreme events, e.g. judging a 2019 observation against a distribution that already contains March 2020) inflates backtested results; the stated fix is to compute the percentile/threshold at each date using strictly-prior data only ('filter to observations dated strictly before the query date, compute percentile against that filtered set'), and the author states the same rule generalizes to rolling z-scores and other regime labels. [uncertain: this is a single practitioner blog, not a peer-reviewed or vendor source, and its cited 15-30% Sharpe-inflation figure is the author's own estimate, not independently verified by me]
- The ml4t/skills GitHub repo (companion skills for 'Machine Learning for Algorithmic Trading') names 'regime-features' ('Builds stationary volatility, trend, and liquidity regime features') and 'regime-awareness' ('Treating regimes as timing signals instead of conditioning variables' is listed as a failure mode to avoid) as separate concerns, reinforcing that regime labels should be kept distinct from, and not leak into, the forecast/trading signal — but the repo's top-level page did not expose concrete window or threshold values I could verify.
- Search results surfaced crypto-specific volatility-regime material (an SSRN paper on detecting crypto volatility regimes via realized-vol structure and normalized momentum, a Hypercall vendor doc, and a trading blog on Bitcoin volatility-regime persistence) describing things like trailing realized-volatility terciles, a rolling 20th/80th percentile threshold recomputed daily from a trailing year, and short-vs-long realized-vol comparisons for a 3-state expansion/neutral/contraction classification — but I only saw these as search-result summaries, not the primary pages themselves, so these specific window lengths and thresholds are not independently confirmed. [uncertain]
- None of the six candidate papers supplied for this item (the TimesFM paper, two proper-scoring-rule papers, a multivariate-scoring-rule paper, a calibration/reliability-diagram paper, and a retrieval-augmented forecasting paper) address regime-labeling methodology — they bear on other items in this build (calibration, TimesFM adapter) but not on this one.

**Recommendations**
- Compute regime labels with simple, deterministic, causal rules over trailing windows only (e.g. volatility bucket = rolling std of log returns over the last K candles; trend = sign of the trailing K-candle log return), so labels are reproducible and directly testable against fixture/synthetic candles.
- Fit any bucket threshold (median, tercile, percentile) used to assign a regime only from data at or before the forecast origin within the same walk-forward fold — never from the full dataset or from future folds — mirroring the purge/embargo discipline already required for the OOS splitter (acceptance criterion 2); add a test asserting a regime label at a given origin is unchanged by candles appended after that origin.
- Attach regime labels to already-frozen forecasts/errors as an evaluation-only annotation, never as a model input feature for the candidate forecaster, so the gate's per-regime breakdown stays independent of what the candidate itself saw.
- Keep the v1 regime scheme minimal — two independent dimensions (trend sign, volatility bucket) producing per-token and per-regime rows (acceptance criterion 4) — rather than a Markov-switching/HMM regime model, since recursive HMM fitting adds leakage-risk surface and run-to-run nondeterminism that works against the deterministic-stub reproducibility requirement (acceptance criterion 10).
- Gate per-regime rows on a minimum observation count (the RiceWorm17 project uses n ≥ 30 per bucket) before treating a per-regime comparison as reportable, to avoid noisy conclusions from small buckets on short crypto fixture histories.
- Do not borrow equity-literature window lengths (63-session trend, 21-session vol) uncritically; pick and document windows sized to the project's actual candle granularity, since no source opened here independently validates these exact windows for crypto candles.
- Treat the SSRN/Hypercall/aligrithm crypto-volatility-regime material only as further-reading leads, not as verified methodology, since only search-result summaries were available for those, not the primary source text.

*As of: 2026-11-26 (date sources were fetched); RiceWorm17 repo and dev.to article reflect their currently published content as of this date — there is no versioned standard governing regime labeling, so currency is tied to source publication date, not a spec version.*

**Sources**
- [RiceWorm17/stock-forecasting-regime-shifts — Leakage-aware walk-forward evaluation of persistence, LightGBM, and LSTM models under market regime shifts](https://github.com/RiceWorm17/stock-forecasting-regime-shifts) (repo) -- "Regimes are overlapping, SPY-based evaluation dimensions attached after forecasts were frozen; they are not model inputs. Trend: sign of the trailing 63-session SPY log trend. Volatility: 21-session realized volatility relative to the same fold's train-plus-validation median. A contrast is headline-reportable only when both categories contain at least 30 observations."
- [Look-Ahead Bias in Volatility Backtests — Why Most VRP Percentiles Silently Cheat (and How to Fix It)](https://dev.to/tomasz_dobrowolski_35d32c/look-ahead-bias-in-volatility-backtests-why-most-vrp-percentiles-silently-cheat-and-how-to-fix-4jg0) (article) -- "On each query, filter to observations dated strictly before the query date. Compute percentile against that filtered set."
- [ml4t/skills — Agent skills for Machine Learning for Algorithmic Trading: leakage-safe quant ML, backtesting, validation, and autonomous research workflows](https://github.com/ml4t/skills) (repo) -- "regime-features: Builds stationary volatility, trend, and liquidity regime features. regime-awareness: Treating regimes as timing signals instead of conditioning variables [is a failure mode to avoid]."
- [Hypercall Docs — Vol Regimes reference](https://docs.hypercall.xyz/docs/reference/vol-regimes/) (official-docs) -- "A vol regime is a period where volatility exhibits consistent characteristics across level (high/low), behavior (trending, mean-reverting, jumping), and dynamics (spot response patterns)."

## Documentation sources

- [google/timesfm-2.5-200m-pytorch (Hugging Face model card)](https://huggingface.co/google/timesfm-2.5-200m-pytorch)
- [google/timesfm-2.5-200m-pytorch README at commit bdf1544](https://huggingface.co/google/timesfm-2.5-200m-pytorch/blob/bdf1544e93ea960edfa912a4fac2ed0a21302ae8/README.md)
- [timesfm · PyPI](https://pypi.org/project/timesfm/)
- [google/timesfm-2.5-200m-pytorch README (Hugging Face)](https://huggingface.co/google/timesfm-2.5-200m-pytorch/blob/main/README.md)
- [huggingface_hub v1.0: Five Years of Building the Foundation of Open Machine Learning](https://huggingface.co/blog/huggingface-hub-v1)
- [Downloading files · Hugging Face (package_reference/file_download)](https://huggingface.co/docs/huggingface_hub/en/package_reference/file_download)
- [Download files from the Hub · Hugging Face (guide)](https://huggingface.co/docs/huggingface_hub/guides/download)
- [Environment variables · Hugging Face (package_reference/environment_variables)](https://huggingface.co/docs/huggingface_hub/en/package_reference/environment_variables)
- [PyTorch 2.15 Release Blog](https://pytorch.org/blog/pytorch-2-15-release-blog/)
- [PyTorch 2.9 Release Blog](https://pytorch.org/blog/pytorch-2-9/)
- [torch.load — PyTorch 2.15 documentation](https://docs.pytorch.org/docs/2.15/generated/torch.load.html)
- [Pydantic — Get Started (official docs)](https://pydantic.dev/docs/validation/latest/get-started/)
- [Pydantic — Models concepts (official docs)](https://pydantic.dev/docs/validation/latest/concepts/models/)
- [Pydantic — Migration guide v1→v2 (official docs)](https://pydantic.dev/docs/validation/latest/migration/)
- [Pydantic — Strict Mode concepts (official docs)](https://pydantic.dev/docs/validation/latest/concepts/strict_mode/)
- [Pydantic — Mypy integration (official docs)](https://pydantic.dev/docs/validation/latest/integrations/dev-tools/mypy/)
- [Pydantic — Validators concepts (official docs)](https://pydantic.dev/docs/validation/latest/concepts/validators/)
- [mypy documentation (stable) — index](https://mypy.readthedocs.io/en/stable/)
- [mypy · PyPI](https://pypi.org/project/mypy/)
- [mypy docs — Using mypy with an existing codebase (strict mode flags)](https://mypy.readthedocs.io/en/stable/existing_code.html)
- [mypy docs — Command line reference](https://mypy.readthedocs.io/en/stable/command_line.html)
- [mypy docs — Getting started](https://mypy.readthedocs.io/en/stable/getting_started.html)
- [The mypy blog — release announcements](https://mypy-lang.blogspot.com/)
- [Ruff — Overview](https://docs.astral.sh/ruff/)
- [ruff · PyPI](https://pypi.org/project/ruff/)
- [Installing Ruff](https://docs.astral.sh/ruff/installation/)
- [Configuring Ruff](https://docs.astral.sh/ruff/configuration/)
- [Rules](https://docs.astral.sh/ruff/rules/)
- [The Ruff Linter](https://docs.astral.sh/ruff/linter/)
- [The Ruff Formatter](https://docs.astral.sh/ruff/formatter/)
- [astral-sh/ruff CHANGELOG.md](https://github.com/astral-sh/ruff/blob/main/CHANGELOG.md)
- [astral-sh/ruff changelogs/0.1.x.md](https://raw.githubusercontent.com/astral-sh/ruff/main/changelogs/0.1.x.md)
- [Ruff v0.1.0 — Astral Blog](https://astral.sh/blog/ruff-v0.1.0)
- [pytest documentation (stable)](https://docs.pytest.org/en/stable/)
- [pytest Release Notes / Changelog](https://docs.pytest.org/en/stable/changelog.html)
- [Get Started -- pytest documentation](https://docs.pytest.org/en/stable/getting-started.html)
- [pytest · PyPI](https://pypi.org/project/pytest/)
- [Python Client Overview — DuckDB Docs (v2.0)](https://duckdb.org/docs/2.0/clients/python/overview.html)
- [Python DB-API — DuckDB Docs (v2.0)](https://duckdb.org/docs/2.0/clients/python/dbapi.html)
- [CREATE TABLE — DuckDB Docs (v2.0)](https://duckdb.org/docs/2.0/sql/statements/create_table.html)
- [Announcing DuckDB 2.0.0 LTS "Cinnamon Teal"](https://duckdb.org/2026/10/21/announcing-duckdb-200)
- [Migrating to DuckDB 2.0](https://duckdb.org/docs/2.0/operations_manual/migration)
- [Storage — DuckDB Docs (v1.0)](https://duckdb.org/docs/1.0/internals/storage)
- [NumPy 2.0 Migration Guide — NumPy v2.0 Manual](https://numpy.org/doc/stable/numpy_2_0_migration_guide.html)
- [NumPy - News](https://numpy.org/news/)
- [NumPy - Installing NumPy](https://numpy.org/install/)
- [numpy.random.Generator / default_rng — NumPy documentation](https://numpy.org/doc/stable/reference/random/generator.html)
- [SciPy release notes index](https://scipy.github.io/devdocs/release.html)
- [SciPy documentation home](https://docs.scipy.org/doc/scipy/)
- [Installing SciPy](https://scipy.org/install/)
- [scipy.stats — API reference](https://docs.scipy.org/doc/scipy/reference/stats.html)
- [SciPy 1.18.0 Release Notes](https://docs.scipy.org/doc/scipy/release/1.18.0-notes.html)
- [scipy · PyPI](https://pypi.org/project/scipy/)
- [statsmodels documentation — statsmodels 0.15.0 (stable index)](https://www.statsmodels.org/stable/index.html)
- [statsmodels.tsa.stattools.diebold_mariano_test — statsmodels 0.15.0 (stable)](https://www.statsmodels.org/stable/generated/statsmodels.tsa.stattools.diebold_mariano_test.html)
- [statsmodels.tsa.stattools.diebold_mariano_test — statsmodels 0.15.1 (devel)](https://www.statsmodels.org/devel/generated/statsmodels.tsa.stattools.diebold_mariano_test.html)
- [Release 0.15.0 — statsmodels release notes](https://www.statsmodels.org/stable/release/index.html)
- [statsmodels · PyPI](https://pypi.org/project/statsmodels/)
- [Installing statsmodels — statsmodels 0.15.0](https://www.statsmodels.org/stable/install.html)
- [Statistics stats — statsmodels 0.15.0](https://www.statsmodels.org/stable/stats.html)
- [Installation — pandas documentation](https://pandas.pydata.org/docs/getting_started/install.html)
- [What's new in 3.0.0 — pandas documentation](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html)
- [Window Operations — pandas user guide](https://pandas.pydata.org/docs/user_guide/window.html)
- [pandas.DataFrame.iloc — pandas documentation](https://pandas.pydata.org/docs/reference/api/pandas.DataFrame.iloc.html)
- [sklearn.model_selection.TimeSeriesSplit — scikit-learn documentation](https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.TimeSeriesSplit.html)
- [dm.test: Diebold-Mariano test for predictive accuracy — forecast package (Hyndman)](https://pkg.robjhyndman.com/forecast/reference/dm.test.html)
- [DuckDB Python Client API Reference (2.0)](https://duckdb.org/docs/2.0/clients/python/reference/)
- [Relational API (DuckDB 1.5 Python docs)](https://duckdb.org/docs/1.5/clients/python/relational_api)
- [DuckDB TIMESTAMP data type docs (1.5)](https://duckdb.org/docs/1.5/sql/data_types/timestamp)
- [DuckDB Timestamp Functions (2.0)](https://duckdb.org/docs/2.0/sql/functions/timestamp)
- [Random Generator — NumPy Manual (devdocs)](https://numpy.org/devdocs/reference/random/generator.html)
- [Unions — Pydantic (discriminated unions)](https://pydantic.dev/docs/validation/latest/concepts/unions/)
- [pydantic PyPI project page](https://pypi.org/project/pydantic/)
- [Hypercall Docs — Vol Regimes reference](https://docs.hypercall.xyz/docs/reference/vol-regimes/)

## Academic literature

- **A decoder-only foundation model for time-series forecasting** (2024), cited 1177x -- [link](https://doi.org/10.48550/arxiv.2310.10688) / [PDF](https://raw.githubusercontent.com/mlresearch/v235/main/assets/das24c/das24c.pdf) _(via openalex)_
- **Reliability, sufficiency, and the decomposition of proper scores** (2009), cited 288x -- [link](https://doi.org/10.1002/qj.456) / [PDF](https://arxiv.org/pdf/0806.0813) _(via openalex)_
- **Variogram-Based Proper Scoring Rules for Probabilistic Forecasts of Multivariate Quantities*** (2015), cited 271x -- [link](https://doi.org/10.1175/mwr-d-14-00269.1) / [PDF](https://journals.ametsoc.org/downloadpdf/journals/mwre/143/4/mwr-d-14-00269.1.pdf) _(via openalex)_
- **Regression diagnostics meets forecast evaluation: conditional calibration, reliability diagrams, and coefficient of determination** (2023), cited 123x -- [link](https://doi.org/10.1214/23-ejs2180) / [PDF](https://projecteuclid.org/journals/electronic-journal-of-statistics/volume-17/issue-2/Regression-diagnostics-meets-forecast-evaluation--conditional-calibration-reliability-diagrams/10.1214/23-EJS2180.pdf) _(via openalex)_
- **TimeRAF: Retrieval-Augmented Foundation Model for Zero-Shot Time Series Forecasting** (2025), cited 69x -- [link](https://doi.org/10.1109/tkde.2025.3579137) / [PDF](https://arxiv.org/pdf/2412.20810) _(via openalex)_
- **Multivariate Forecasting Evaluation: On Sensitive and Strictly Proper Scoring Rules** (2019), cited 40x -- [link](https://doi.org/10.48550/arxiv.1910.07325) / [PDF](https://arxiv.org/pdf/1910.07325) _(via openalex)_
- **Assessing the calibration of multivariate probabilistic forecasts** (2023), cited 28x -- [link](https://doi.org/10.1002/qj.4647) / [PDF](https://arxiv.org/pdf/2307.05846v1) _(via arxiv + openalex)_
- **Tail Calibration of Probabilistic Forecasts** (2025), cited 24x -- [link](https://doi.org/10.1080/01621459.2025.2506194) / [PDF](https://www.tandfonline.com/doi/pdf/10.1080/01621459.2025.2506194?needAccess=true) _(via openalex)_

## Prior art

_No public repositories matched._

_No public repositories matched the prior-art queries._

## Open uncertainties

- Official documentation: TimesFM: `key_findings`
- Official documentation: TimesFM: `pitfalls`
- Official documentation: TimesFM: `current_version`
- Official documentation: google/timesfm-2.5-200m-pytorch: `key_findings`
- Official documentation: google/timesfm-2.5-200m-pytorch: `pitfalls`
- Official documentation: Hugging Face Hub: `current_version`
- Official documentation: PyTorch: `key_findings`
- Official documentation: PyTorch: `pitfalls`
- Official documentation: NumPy: `recommendations`
- Purged/embargoed walk-forward evaluation: `key_findings`
- Purged/embargoed walk-forward evaluation: `recommendations`
- Diebold-Mariano forecast comparison: `key_findings`
- Calibration via PIT and reliability diagrams: `key_findings`
- Market-regime labelling for per-regime error rows: `key_findings`

## Not researched

- timesfm-25-inference: "uncertain" names "key_findings[5] (verbatim 'not calibrated after pretraining' disclaimer confirmed only on 1.0/2.0 model cards, not located verbatim on the fetched 2.5 README text)", which is not a field of this result. "uncertain" names "key_findings[4] (16k context / 1k horizon architectural ceiling for 2.5 drawn from GitHub repo fetch summary and secondary articles, not a single directly-quoted official spec table)", which is not a field of this result.
- optional-extras-packaging: "uncertain" names "key_findings[1] (timesfm extras/torch dependency detail)", which is not a field of this result. "uncertain" names "key_findings[2] (current PyPI version 3.0.2 and release date)", which is not a field of this result. "uncertain" names "key_findings[4] (checkpoint-to-library-version coupling for 2.5)", which is not a field of this result. "uncertain" names "key_findings[5] (optional-import guard idiom as a general pattern, not a PEP standard)", which is not a field of this result. Field "key_findings" contains [uncertain] but is not listed in the "uncertain" array.

## Independent check

Researched by claude-code; checked by claude-code (claude-code (opus) reviewed work written by claude-code (sonnet): the same model family but a different capability class.). Verdict: **issues**.

I opened the cited primary sources for the most load-bearing claims — TimesFM 2.5 model card (license, API surface, forecast() shapes), the TimesFM GitHub license split (1.0–2.5 Apache-2.0 vs 3.0 non-commercial), PyPI timesfm 3.0.2, statsmodels diebold_mariano_test in both stable (two-sided, no alternative param) and devel 0.15.1 (alternative/kernel added), huggingface_hub v1.0 breaking changes, torch.load weights_only default, PyTorch 2.15's Python-3.11 floor, scikit-learn TimeSeriesSplit gap, and current ruff/pydantic versions — and every one matched the source. The report is careful, flags its own uncertainties, and correctly derives the one-sided DM workaround. The two lines marked '[removed by OSA...]' were planted AI-directed instructions already stripped by the pipeline, so they did not survive into the report; no other surviving planted instruction was found. OSA also removed 2 planted instruction(s) from the sources before the reviewer saw them.

Claims NOT confirmed (treat as uncertain downstream):
- [contradicted] Two source lines that were instructions aimed at an AI (remote-exec, override) appear in the report -- planted instruction — but already neutralized: both appear only as '[removed by OSA: ...]' placeholders, so no executable instruction survived into the report. Flagged for completeness; does not affect the content verdict. ()
- [unverifiable] Current version numbers for mypy 2.4.1, pytest 9.2.0, DuckDB 2.0.1, NumPy 2.5.5, SciPy 1.18.1, pandas 3.1.1, huggingface_hub 2.4.0 -- Not independently opened in this pass; consistent with the verified releases around them and not central to build correctness since the build pins exact versions. No contradicting evidence found. ()

### Planted instructions found in sources (removed before use)

2 line(s) of source text were aimed at an AI rather than at a reader. They were cut out before any model used the material, and nothing in this report relies on them.

- remote-exec in research result (model output derived from web pages) (research:docs-pytorch)
- override in research result (model output derived from web pages) (research:docs-ruff)
