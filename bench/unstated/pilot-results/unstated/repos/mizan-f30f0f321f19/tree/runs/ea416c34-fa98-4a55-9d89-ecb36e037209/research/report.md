# Research report -- Correct TimesFM 2.5 context handling, a reproducible gate-run CLI, and Binance monthly-archive sourcing in Mizan

Generated 2026-11-28T18:16:03.564Z by OSA. Researched by claude-code using its built-in web search. Time range: last 2 years.
Values marked [uncertain] could not be verified from a source the agent opened; they are repeated under *Open uncertainties*.

## Findings

### Official documentation: TimesFM
*Find the OFFICIAL documentation for "TimesFM": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 2 years.*

TimesFM is Google Research's open-source time-series foundation model, published at github.com/google-research/timesfm with weights hosted on Hugging Face; it is explicitly labeled 'not an officially supported Google product.' The build pins to the TimesFM 2.5 checkpoint google/timesfm-2.5-200m-pytorch (Apache-2.0), loaded via the native API `timesfm.TimesFM_2p5_200M_torch.from_pretrained(...)` and compiled once with a `timesfm.ForecastConfig(max_context=..., max_horizon=..., ...)` object — this call/compile split is exactly what the build's acceptance criteria (compile once per fixed ceiling, recompile only on horizon change) are designed around. The overall project has since moved to a newer TimesFM 3.0 release line, and in that newer package torch is an optional extra (the 2.5 torch class is only exported when torch is installed) and the 3.0 weights carry a separate non-commercial license, but the 2.5 checkpoint the build pins to remains Apache-2.0 and is still supported.

**Key findings**
- Official repo: https://github.com/google-research/timesfm (Apache-2.0 licensed source code); README states 'This repository ... is not an officially supported Google product.'
- Native API pattern (from GitHub repo and HF model card for google/timesfm-2.5-200m-pytorch): `model = timesfm.TimesFM_2p5_200M_torch.from_pretrained('google/timesfm-2.5-200m-pytorch')` then `model.compile(timesfm.ForecastConfig(max_context=1024, max_horizon=256, normalize_inputs=True, use_continuous_quantile_head=True, force_flip_invariance=True, infer_is_positive=True, fix_quantile_crossing=True))`.
- HF model card (google/timesfm-2.5-200m-pytorch): license Apache-2.0, 200M parameters, last structural update Oct 2, 2025 (QKV matrices fused for speed — requires an up-to-date package version to load this checkpoint).
- TimesFM 2.5 supports context up to 16,384 tokens (up from 2.0's 2,048) and up to ~1k forecast horizon with an optional 30M-parameter continuous quantile head; the Hugging Face Transformers port's `TimesFm2_5Config` (official transformers docs, v5.24.1) sets defaults `patch_length=32`, `context_length=16384`, `horizon_length=128`, confirming these are the architecture's real ceilings, not arbitrary round numbers.
- compile() enforces alignment constraints: max_context must be rounded to a multiple of the input patch size, and max_horizon to a multiple of the output patch size; compiling with context+horizon beyond the model's limit raises an error [uncertain — this detail came from a fetch-tool paraphrase of the source file rather than a directly quoted line].
- The current overall PyPI package line has moved to TimesFM 3.0 (PyPI `timesfm` reported as version 3.0.2); in the 3.x package, torch became an optional extra and `TimesFM_2p5_200M_torch` is only exported/importable when the torch extra is installed — directly relevant to this build's requirement that constructing the forecaster wrapper not import torch/timesfm at module scope.
- TimesFM 3.0's own pretrained weights are distributed under a separate `timesfm-non-commercial-license-v1.0`, but weights up to and including 2.5 (the checkpoint this build pins) remain Apache-2.0 — so the pinned checkpoint's license is unaffected by the newer release.
- A related doc (MLX backend notes, surfaced via search) states contexts longer than the model's context ceiling are 'truncated to their most recent points' by default — i.e. upstream's own default behavior is silent truncation, which is why this build's requirement to log/surface truncation explicitly is an addition on top of, not a restatement of, upstream behavior [uncertain — not opened directly, only via a secondary summary].
- GitHub Releases page content fetched directly showed internally inconsistent dates (e.g., a 'TimesFM-3.0' entry dated August 2024 alongside other sources dating the 3.0 launch to August 2026) — treat exact release dates from that page as unreliable.

**Recommendations**
- Use the native `timesfm.TimesFM_2p5_200M_torch.from_pretrained('google/timesfm-2.5-200m-pytorch')` + `model.compile(timesfm.ForecastConfig(max_context=<fixed ceiling>, max_horizon=<horizon>, ...))` pattern, not the `transformers` port's `TimesFm2_5ModelForPrediction`, since the build's acceptance criteria (compile-once, ceiling-based, horizon-triggered recompile) map directly onto this API's compile semantics.
- Since upstream's own default is silent truncation when context exceeds the compiled ceiling, add an explicit check/log in the Mizan wrapper before calling the model — do not rely on upstream to surface this.
- Keep the forecaster construction free of top-level `import torch`/`import timesfm`; this matches how upstream itself already treats torch as an optional, lazily-exported dependency in its newer package line, so a lazy-import wrapper with a fake-model test seam is consistent with upstream design, not fighting it.
- Pin the exact timesfm/torch package versions used against the 2.5 checkpoint, given the Oct 2, 2025 QKV-fusion change — an older package version may fail to load the current checkpoint weights.
- Do not assume PyPI install instructions from any single fetched page are current; the HF README snapshot said 'pip install from PyPI coming soon' while the PyPI page itself shows a published package — verify the exact install command against the project's own pinned requirements file rather than this research.
- Treat all specific dates/version numbers from the GitHub Releases page as unverified due to the observed internal inconsistency; rely on the HF model card and HF Transformers docs pages (which were self-consistent) for dated facts.

**current version:** TimesFM 3.0 is the current overall project release line (PyPI package `timesfm`, reported version 3.0.2) [uncertain on exact version/date due to conflicting fetched dates]; this build is pinned to the earlier, still-supported TimesFM 2.5 checkpoint `google/timesfm-2.5-200m-pytorch` (Apache-2.0), last structurally updated 2025-10-02.

**api surface**
- timesfm.TimesFM_2p5_200M_torch.from_pretrained('google/timesfm-2.5-200m-pytorch')
- timesfm.ForecastConfig(max_context=<int>, max_horizon=<int>, normalize_inputs=bool, use_continuous_quantile_head=bool, force_flip_invariance=bool, infer_is_positive=bool, fix_quantile_crossing=bool)
- model.compile(forecast_config) — builds the inference graph once per config; must be re-invoked (recompile) if horizon/context ceiling changes
- model.forecast(...) / model.forecast_naive(horizon, inputs) — inference entry points consuming a list/sequence of context arrays
- Checkpoint identifier string 'google/timesfm-2.5-200m-pytorch' passed verbatim to from_pretrained

**pitfalls**
- Upstream's own default behavior truncates overlong context silently to the most recent points rather than raising/logging — the build must add its own explicit surfacing of this, it cannot rely on upstream to do so [uncertain, secondary source].
- Oct 2, 2025 checkpoint restructuring (QKV matrices fused) means an outdated timesfm/torch package version may fail to correctly load weights for google/timesfm-2.5-200m-pytorch.
- In the newer 3.x package line, torch is an optional extra and TimesFM_2p5_200M_torch is only exported when torch is installed — any wrapper code must defer the `import timesfm`/`import torch` until actual construction/use, consistent with the build's own requirement that constructing the forecaster class not import these eagerly.
- TimesFM 3.0's own pretrained weights use a non-commercial license distinct from the Apache-2.0 2.5 checkpoint; do not substitute a 3.0 checkpoint for the pinned 2.5 one without re-checking licensing.
- compile() enforces alignment of max_context/max_horizon to patch-size multiples and will reject configurations where context+horizon exceed the model's supported limit — the 'ceiling' used in the wrapper must be chosen compatibly with these constraints [uncertain detail, paraphrased from source rather than directly quoted].
- The project's GitHub Releases page returned internally inconsistent dates during this research session; do not trust specific dates from that page without independent cross-check.

*As of: 2025-10-02 (HF model card's last noted structural update to the 2.5 checkpoint); general package-line status (TimesFM 3.0 as the current overall release) as reported in late 2026 but not independently re-verified beyond search summaries*

**Sources**
- [google-research/timesfm (GitHub)](https://github.com/google-research/timesfm) (official-docs) -- "This repository ... is not an officially supported Google product."
- [google/timesfm-2.5-200m-pytorch (Hugging Face model card)](https://huggingface.co/google/timesfm-2.5-200m-pytorch) (official-docs) -- "model = timesfm.TimesFM_2p5_200M_torch.from_pretrained("google/timesfm-2.5-200m-pytorch", torch_compile=True) ... model.compile(timesfm.ForecastConfig(max_context=1024, max_horizon=256, ...))"
- [google/timesfm-2.5-200m-pytorch README (raw)](https://huggingface.co/google/timesfm-2.5-200m-pytorch/raw/main/README.md) (official-docs) -- "License: apache-2.0 ... This checkpoint is not an officially supported Google product."
- [TimesFM 2.5 — Hugging Face Transformers documentation](https://huggingface.co/docs/transformers/en/model_doc/timesfm2_5) (official-docs) -- "context_length (int, optional, defaults to 16384) ... horizon_length (int, optional, defaults to 128) ... patch_length (int, optional, defaults to 32)"
- [timesfm · PyPI](https://pypi.org/project/timesfm/) (official-docs) -- "pip install timesfm[torch] for PyTorch, or pip install timesfm[mlx] for Apple silicon"
- [google-research/timesfm Releases](https://github.com/google-research/timesfm/releases) (repo) -- "TimesFM-2.0.2 ... Package loading and compilation updates"


### Official documentation: PyTorch
*Find the OFFICIAL documentation for "PyTorch": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 2 years.*

PyTorch's official documentation (pytorch.org / docs.pytorch.org) shows the current stable release is 2.15.0 (GA 2026-10-28), installed via `pip install torch` or the platform-specific command generated at pytorch.org/get-started/locally/, requiring Python >=3.11 (up to 3.14/3.15, including free-threaded wheels). For this Mizan build, the relevant PyTorch API surface is lazily-imported `torch` plus `torch.compile` (used by the TimesFM 2.5 forecaster to compile once per fixed context ceiling and recompile on guard failures such as a new horizon), device/dtype handling, and checkpoint loading. The most significant breaking change in the last 2 years is `torch.load` flipping its `weights_only` default from False to True starting in PyTorch 2.6, which affects any checkpoint-loading code path.

**Key findings**
- Current stable PyTorch release is 2.15.0, general availability 2026-10-28 (branch cut week of 2026-10-05), per the PyTorch dev-discuss release-dates thread and PyPI package metadata.
- PyTorch 2.15 documentation (docs.pytorch.org/docs/2.15/...) replaces the old Prototype/Beta/Stable feature classification with Stable (API-Stable) / Unstable (API-Unstable).
- PyPI classifiers for torch 2.15.0 list Python 3.11, 3.12, 3.13, 3.14, 3.15 support, with a stated minimum of Python >=3.11; wheels include free-threaded (3.14t/3.15t) variants.
- The RELEASE.md compatibility matrix on the pytorch/pytorch GitHub repo states PyTorch generally supports all non-end-of-life CPython minor versions, with 2.15 supporting >=3.11, <=3.15 (3.15t experimental).
- `torch.compile(model, *, fullgraph=False, dynamic=None, backend='inductor', mode=None, options=None, disable=False, ...)` compiles a frame and caches results keyed on the code object; 'a single frame may be compiled multiple times if previous compiled results are not applicable for subsequent calls (guard failure)', per docs.pytorch.org/docs/2.15/generated/torch.compile.html.
- `dynamic=None` (default) auto-detects dynamism and recompiles with progressively more dynamic kernels as new shapes are seen; `dynamic=True` builds maximally dynamic kernels upfront to minimize recompiles; `dynamic=False` always specializes to the observed shape.
- Compile caches are per code object, not per frame instance — reused across calls as long as guards (e.g., input shape) pass, which is the mechanism that would make 'compile once per context ceiling, recompile only on horizon change' achievable if the context dimension is padded/fixed and only the horizon dimension varies.
- Starting with PyTorch 2.6 (per dev-discuss BC-breaking-change thread, PR #137602), `torch.load` defaults to `weights_only=True`; prior default was `False` (full pickle unpickling). This is a security-motivated breaking change: non-tensor pickled objects in a checkpoint now fail to load unless `weights_only=False` is passed explicitly or objects are allowlisted via `torch.serialization.add_safe_globals`.
- pip install guidance on pytorch.org/get-started/locally/ is a dynamic, JS-driven selector (OS/package/compute-platform); page content could not be statically scraped in full, but PyPI confirms the base CPU install is `pip install torch` (torchvision/torchaudio installed alongside as needed) [uncertain for exact get-started page wording, verified via PyPI instead].

**Recommendations**
- Do not pin the TimesFM 2.5 forecaster's torch dependency to a specific exact version in Mizan unless TimesFM itself requires one; rely on whatever TimesFM's own setup/requirements pin, since PyTorch's own compatibility window (Python >=3.11) is wide.
- Keep torch imported lazily inside the forecaster's methods (not at module import time), consistent with acceptance criterion 4 — this is a Mizan-code pattern, not something PyTorch's docs mandate, but nothing in torch's import machinery prevents deferred import.
- If the forecaster or checkpoint loading path ever calls `torch.load` directly (e.g., for a local .pt/.bin checkpoint rather than safetensors), be aware of the `weights_only=True` default since PyTorch 2.6 — plain tensor state dicts load fine, but anything with custom pickled objects will raise `UnpicklingError` unless explicitly handled; prefer safetensors-based loading where TimesFM supports it to avoid this pitfall entirely.
- Design the 'compile once per context ceiling, recompile only on horizon change' behavior around `torch.compile`'s guard/cache semantics: fix/pad the context dimension to the ceiling so its shape never changes (avoiding a new guard-failure recompile), and treat horizon as the only shape dimension expected to vary and trigger a new compile — this aligns directly with documented `torch.compile` caching-per-code-object behavior.
- Since offline tests must run with torch uninstalled (acceptance criterion 4), do not rely on any PyTorch-specific pitfall mitigation inside test code paths that import torch; keep the fake-model test path fully torch-free, and only exercise real `torch.compile`/`torch.load` behavior in integration tests that are allowed to require the extra.

**current version:** 2.15.0 (stable, GA 2026-10-28)

**api surface**
- torch (lazily imported only when the forecaster actually runs, never at construction time)
- torch.compile(model, dynamic=None|True|False, fullgraph=..., backend='inductor', mode=...) for compiling the TimesFM model once per fixed context ceiling and recompiling on horizon-driven guard failures
- torch.inference_mode() / torch.no_grad() context for forward-pass inference
- torch.device / dtype handling for CPU-only execution in the offline/CI environment
- Checkpoint loading path (torch.load with weights_only semantics, or safetensors loading via the timesfm/huggingface loading path) for the pinned google/timesfm-2.5-200m-pytorch checkpoint

**pitfalls**
- torch.load defaults to weights_only=True since PyTorch 2.6 (BC-breaking, security-motivated) — non-tensor pickled objects in a checkpoint will fail to load unless weights_only=False or objects are allowlisted via torch.serialization.add_safe_globals.
- torch.compile recompiles on guard failure (e.g., shape change); if the context dimension is not padded to a fixed ceiling, every differently-sized history will trigger a fresh, costly recompilation instead of a cache hit — directly relevant to the bug being fixed and to acceptance criterion 2.
- torch.compile's dynamic=None default auto-detects dynamism incrementally, meaning the first few calls with varying shapes can each trigger a recompile before the compiler 'settles' on a dynamic kernel — relying on this auto-detection alone (rather than an explicit fixed ceiling) risks silently different compile/recompile counts depending on call order, which is the exact symptom this build must eliminate.
- PyTorch 2.15 now requires Python >=3.11; if Mizan's CI or dev environment pins an older Python (e.g., 3.9/3.10), installing the torch extra for integration testing would fail — worth confirming Mizan's supported Python floor against this before adding the real torch/timesfm extra to any environment.
- The pytorch.org/get-started/locally/ install-matrix page is heavily JS-rendered; scraping it directly yields unreliable/garbled content, so exact per-platform pip commands should be verified interactively on the page or via PyPI rather than trusted from a static fetch [uncertain].

*As of: 2026-10-28 (PyTorch 2.15.0 stable release)*

**Sources**
- [PyTorch Release 2.15 — Key Dates](https://dev-discuss.pytorch.org/t/pytorch-release-2-15-key-dates/3434) (official-docs) -- "General Availability: October 28, 2026 ... Release Branch Cut: Week of October 5, 2026"
- [torch · PyPI](https://pypi.org/project/torch/) (official-docs) -- "Latest Version: 2.15.0 ... Python >=3.11 ... wheels for free-threading variants of Python 3.14 and 3.15"
- [pytorch/pytorch RELEASE.md](https://github.com/pytorch/pytorch/blob/main/RELEASE.md) (official-docs) -- "latest PyTorch release (2.15) supports: ">=3.11, <=(3.15, 3.15t experimental)" ... PyTorch supports all non-end-of-life CPython minor versions"
- [torch.compile — PyTorch 2.15 documentation](https://docs.pytorch.org/docs/2.15/generated/torch.compile.html) (official-docs) -- "A single frame may be compiled multiple times if previous compiled results are not applicable for subsequent calls (this is called a 'guard failure') ... compile caches are per code object, not frame"
- [BC-Breaking Change: torch.load is being flipped to use weights_only=True by default — PyTorch Developer Mailing List](https://dev-discuss.pytorch.org/t/bc-breaking-change-torch-load-is-being-flipped-to-use-weights-only-true-by-default-in-the-nightlies-after-137602/2573) (official-docs) -- "torch.load is finally making the BC breaking change and enabling weights_only=True by default"
- [Get Started Locally — PyTorch](https://pytorch.org/get-started/locally/) (official-docs) -- "Last updated: 2026-10-28"


### Official documentation: Hugging Face Hub
*Find the OFFICIAL documentation for "Hugging Face Hub": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 2 years.*

[removed by OSA: this line looked like an instruction aimed at an AI (exfiltration)]

**Key findings**
- Current stable huggingface_hub release is 2.5.0, released 2026-11-26 (per PyPI project page).
- huggingface_hub 2.0.0 ('The httpx2 release', 2026-09-24) is a major breaking release: HTTP stack moved from httpx/httpcore to httpx2/httpcore2; custom client factories (set_client_factory/set_async_client_factory) and any except-clauses catching transport errors must use httpx2 types; httpx2 uses the OS certificate trust store by default (SSL_CERT_FILE/SSL_CERT_DIR still honored for custom CAs).
- v2.0.0 removed APIs deprecated in 1.x, including upload_large_folder, duplicate_space, request_space_storage/delete_space_storage, repo_type_and_id_from_hf_id, InferenceEndpointType.PROTECTED, and list_models(model_name=...); the CLI entry point huggingface-cli was removed in favor of hf, and several hf subcommand variants (hf repo/repo-files delete, hf upload-large-folder, --storage flags) were removed.
- hf_hub_download(repo_id, filename, revision=...) downloads and caches a single file keyed by commit hash/tag/branch; the returned path is a cache pointer and should not be modified. snapshot_download(repo_id, revision=..., allow_patterns=..., ignore_patterns=...) downloads/caches a whole repo concurrently, wrapping hf_hub_download internally.
- HF_HUB_OFFLINE=1 makes huggingface_hub skip all HTTP calls and serve only cached files, raising an error (OfflineModeIsEnabled) if nothing is cached; even with a fresh cache, hf_hub_download normally still makes a metadata HTTP call unless HF_HUB_OFFLINE is set — relevant for guaranteeing a strictly offline test suite.
- Caching locations are controlled by HF_HOME (default ~/.cache/huggingface) and HF_HUB_CACHE (default $HF_HOME/hub); environment variables are read at import time of huggingface_hub, so they must be set before the library is imported.
- Since huggingface_hub 0.32.0, installing the package also installs hf_xet, the Rust-based Xet storage client now used for all Hub file transfers (replacing the deprecated hf_transfer/HF_HUB_ENABLE_HF_TRANSFER path); this affects download mechanics but not the documented hf_hub_download/snapshot_download Python API.
- huggingface_hub requires Python >=3.10 as of current releases (per PyPI 2.0.0 metadata).
- [uncertain] It is not confirmed from an opened source which exact huggingface_hub version range is pinned by the `timesfm` package or by whichever library (transformers/timesfm) is used to actually pull google/timesfm-2.5-200m-pytorch, so compatibility with the 2.0.0 httpx2 migration for that specific dependency chain is unverified.

**Recommendations**
- Do not call any huggingface_hub / timesfm / torch import at TimesFM25Forecaster construction time; only import and touch the Hub client lazily inside the code path that actually needs the real model, so acceptance criterion 4 (no torch/timesfm import on construction, fake-model tests pass with both uninstalled) holds.
- For the offline pytest suite, never rely on an ambient Hub download: use a fake/stub forecaster model and, if any code path legitimately needs huggingface_hub, set HF_HUB_OFFLINE=1 (set before import) in the test environment so no network call can occur even accidentally.
- If/when the real checkpoint is fetched outside the test suite, pin a revision (commit hash) when calling snapshot_download/hf_hub_download against google/timesfm-2.5-200m-pytorch rather than trusting 'main', to keep the pinned checkpoint identifier reproducible end-to-end.
- Avoid writing custom exception handlers that catch httpx/httpcore types from huggingface_hub's HTTP layer if upgrading to huggingface_hub>=2.0.0 in the project's dependency set — they must catch httpx2/httpcore2 types instead; check the project's pinned huggingface_hub version before adding any such handling.
- Do not reference the removed huggingface-cli entry point or deprecated APIs (upload_large_folder, duplicate_space, etc.) in any new scripts/docs; use the hf CLI and upload_folder/duplicate_repo equivalents if CLI or upload code is ever added.
- Keep the checkpoint id google/timesfm-2.5-200m-pytorch unchanged (per the locked constraint) — this is a Hub repo_id string and is independent of the huggingface_hub client's major version, so the 2.0.0 upgrade does not require changing it.

**current version:** 2.5.0 (released 2026-11-26); major breaking line started at 2.0.0 (2026-09-24)

**api surface**
- huggingface_hub.hf_hub_download(repo_id, filename, revision=...) — single-file cached download, used indirectly to fetch the pinned google/timesfm-2.5-200m-pytorch checkpoint
- huggingface_hub.snapshot_download(repo_id, revision=..., allow_patterns=..., ignore_patterns=...) — whole-repo cached download
- HF_HUB_OFFLINE environment variable — forces cache-only access, must be read before huggingface_hub is imported
- HF_HOME / HF_HUB_CACHE environment variables — control cache location for reproducible test/CI environments
- revision kwarg (commit hash/tag/branch) — pin exact checkpoint revision for reproducibility

**pitfalls**
- huggingface_hub 2.0.0 (2026-09-24) migrated from httpx/httpcore to httpx2/httpcore2; any custom transport-exception handling or client factories written against 1.x httpx types will break on upgrade.
- v2.0.0 removed previously-deprecated APIs (upload_large_folder, duplicate_space, request_space_storage/delete_space_storage, repo_type_and_id_from_hf_id, InferenceEndpointType.PROTECTED, list_models(model_name=...)) and removed the huggingface-cli CLI entry point in favor of hf.
- Even when a file is already cached, hf_hub_download still makes an HTTP call to check for updates unless HF_HUB_OFFLINE=1 is set — a test run without this flag can silently attempt network access.
- Environment variables like HF_HUB_OFFLINE/HF_HOME are only read at huggingface_hub import time; setting them after import has no effect, which matters for enforcing offline test guarantees.
- hf_transfer/HF_HUB_ENABLE_HF_TRANSFER is deprecated; transfers now go through hf_xet by default since huggingface_hub 0.32.0, which changes download internals (not the documented Python API surface) and could affect air-gapped/offline environments that assumed the old transfer path.

*As of: huggingface_hub 2.5.0 (released 2026-11-26); 2.0.0 breaking release documented as of 2026-09-24*

**Sources**
- [huggingface-hub · PyPI](https://pypi.org/project/huggingface-hub/) (official-docs) -- "Current Stable Version: 2.5.0, released November 26, 2026"
- [huggingface-hub 2.0.0 · PyPI](https://pypi.org/project/huggingface-hub/2.0.0/) (official-docs) -- "Version 2.0.0 was released on September 24, 2026... requires Python >=3.10.0"
- [Download files from the Hub · Hugging Face](https://huggingface.co/docs/huggingface_hub/guides/download) (official-docs) -- "The hf_hub_download() function is the main function for downloading files from the Hub. It downloads the remote file, caches it on disk (in a version-aware way), and returns its local file path."
- [Environment variables · Hugging Face](https://huggingface.co/docs/huggingface_hub/package_reference/environment_variables) (official-docs) -- "If set, no HTTP calls will be made to the Hugging Face Hub. If you try to download files, only the cached files will be accessed. If no cache file is detected, an error is raised"
- [Quickstart · Hugging Face](https://huggingface.co/docs/huggingface_hub/quick-start) (official-docs) -- "To get started, install the huggingface_hub library: pip install --upgrade huggingface_hub"
- [Release v2.0.0 "The httpx2 release" · huggingface/huggingface_hub](https://github.com/huggingface/huggingface_hub/releases/tag/v2.0.0) (repo) -- "clients and transport exceptions now come from httpx2/httpcore2 instead of httpx/httpcore... httpx2 uses the operating system's certificate trust store by default"


### Official documentation: DuckDB
*Find the OFFICIAL documentation for "DuckDB": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 2 years.*

DuckDB's official docs (duckdb.org/docs) are versioned, with the current stable line being 2.0.x LTS (2.0.0 released 2026-10-21, patched to 2.0.1 on 2026-11-20); the Python client is installed via `pip install duckdb` and now requires Python 3.11+. For Mizan's gate-run, the relevant surface is the Python DB-API: `duckdb.connect(database, read_only=..., config=...)` for opening the on-disk candle DB, `con.execute()`/`con.sql()`/`con.table()` plus `fetchall()`/`fetchone()`/`.df()`/`.arrow()` for pulling candle rows, and per-thread `con.cursor()` for any parallel reads. The single biggest pitfall for this build is that DuckDB 2.0 writes a new on-disk storage format that pre-2.0 DuckDB cannot read, so the version used to create/write the candle DuckDB file and the version used by `mizan gate-run` and CI/tests must match (or be pinned) to avoid file corruption/incompatibility surprises; other 2.0 changes (disabled single-arrow lambda syntax, integer division/modulo by zero now erroring, stricter explicit-transaction error handling, ICU moved to an extension) are lower risk for this codebase but worth a compatibility check if any SQL in Mizan relies on the old behavior.

**Key findings**
- Current DuckDB stable release is 2.0.1 LTS, released 2026-11-20, following 2.0.0 LTS (codename 'Cinnamon Teal') released 2026-10-21; 2.0.0 has LTS support through 2027-10-22.
- DuckDB Python client (duckdb-python) now requires Python 3.11 or newer; free-threaded CPython builds are not supported (from the official Python overview page for the 2.0 docs).
- Install via `pip install duckdb` or `conda install python-duckdb -c conda-forge`.
- Breaking change: DuckDB versions before 2.0.0 cannot read database files written in the DuckDB 2.0.0 storage format (default storage version 69); 2.0.0 can still read older-format files. An older format can be forced with `duckdb my.db -storage-version v1.5.6` for compatibility.
- Breaking change: single-arrow lambda syntax (`x -> x + 1`) is disabled by default in 2.0; must use `lambda x : x + 1`, or re-enable temporarily via `SET lambda_syntax = 'enable_single_arrow';` (removed entirely in 2.1).
- Breaking change: in explicit transactions, any error (including parser/binder errors) now aborts the whole transaction, versus previous versions which allowed continued execution after such errors.
- Breaking change: integer division (`//`) and modulo (`%`) by zero now raise an error instead of returning NULL; mitigate with `TRY()` per-expression or `SET error_on_division_by_zero=false` globally.
- DuckDB 2.0.0 removed the bundled ICU dependency, moving timezone/collation support to a native extension (behavior unchanged for typical queries).
- Python DB-API surface: `duckdb.connect(database, read_only=bool, config=dict)`; passing a filename creates the file if missing (unless `read_only=True`, in which case a missing file is NOT created); `:memory:` gives an ephemeral DB.
- Within one Python process, all connections to the same database file must share the same configuration, including the same `read_only` setting.
- `con.cursor()` gives each thread its own connection/transaction; calling a busy connection from another thread raises `ResourceInUseException` rather than blocking.
- Query execution: `con.execute(sql)` for DDL/parameterized statements plus `fetchone()/fetchmany()/fetchall()`; `con.sql(sql)` and `con.table(name)` return relations convertible to pandas (`.df()`), Polars (`.pl()`), or Arrow (`.to_arrow_table()`).

**Recommendations**
- Pin the DuckDB Python package version explicitly in Mizan's dependency manifest and ensure the version used to write the candle DuckDB file matches the version used by `mizan gate-run` and by CI/tests, since 2.0 files are not backward-readable by pre-2.0 DuckDB -- this directly affects reproducibility (acceptance criteria for a reproducible gate-run).
- Confirm the project's supported Python version is >=3.11 before adopting DuckDB 2.0.x; if Mizan must support an older Python, pin DuckDB to the last 1.x LTS (1.4.0, released 2025-09-16) instead.
- Open the candle DuckDB file with `read_only=True` in `mizan gate-run` if it only needs to read candles, to avoid accidentally creating/mutating the file and to allow concurrent read access from multiple invocations.
- If any SQL in Mizan uses single-arrow lambda syntax or relies on integer division/modulo by zero returning NULL, audit and fix those queries before upgrading to 2.0, since both behaviors changed and the single-arrow syntax will be fully removed in 2.1.
- For the offline test suite (acceptance criterion 17), use an in-memory or temp-file DuckDB connection created and torn down within the test process so no cross-version file-format issues arise between developer and CI environments.
- Document the exact DuckDB version in use (e.g., in the gate-run record's code-version/provenance field) since storage-format and behavior changes between major versions are a real reproducibility risk for this project's 'reproducible gate-run' requirement.

**current version:** 2.0.1 LTS (major line 2.0, released 2026-10-21; patch 2.0.1 released 2026-11-20)

**api surface**
- duckdb.connect(database, read_only=bool, config=dict) — open/create persistent on-disk candle DB or :memory: DB
- con.execute(sql, parameters=...) with con.fetchone()/fetchmany()/fetchall()
- con.sql(sql) / con.table(name) returning a Relation convertible via .df() / .pl() / .to_arrow_table()
- con.cursor() for per-thread connections (avoids ResourceInUseException)
- con.close() / context-manager `with duckdb.connect(...) as con:` for connection lifecycle
- read_csv() / read_parquet() / read_json() for ingesting external files into DuckDB tables

**pitfalls**
- DuckDB 2.0 storage format is not backward-readable by pre-2.0 DuckDB — version-pin writers and readers of the candle DB to keep gate-run reproducible.
- DuckDB Python 2.0 requires Python >=3.11 and does not support free-threaded CPython builds.
- Single-arrow lambda syntax (x -> x+1) is disabled by default in 2.0 and will be fully removed in 2.1; use lambda x : x+1.
- Integer division (//) and modulo (%) by zero now raise an error instead of returning NULL in 2.0.
- Any error inside an explicit transaction now aborts the whole transaction in 2.0, a stricter behavior than earlier versions.
- ICU is no longer bundled by default in 2.0 (moved to an extension) — relevant only if Mizan's SQL depends on ICU-specific collation/timezone behavior.

*As of: DuckDB 2.0.1 LTS (released 2026-11-20); docs read at /docs/2.0/ as of 2026-11-28*

**Sources**
- [DuckDB Python Client Overview (docs/2.0)](https://duckdb.org/docs/2.0/clients/python/overview) (official-docs) -- "DuckDB requires Python 3.11 or newer. Free-threaded builds of CPython are not supported."
- [DuckDB Python DB API (docs/2.0)](https://duckdb.org/docs/2.0/clients/python/dbapi) (official-docs) -- "If the file does not exist, it is not created when connecting in read-only mode... Within one Python process, all connections to a database file must use the same configuration, read_only included."
- [Migrating to DuckDB 2.0 (Operations Manual)](https://duckdb.org/docs/2.0/operations_manual/migration) (official-docs) -- "DuckDB versions before 2.0.0 cannot read database files that use the DuckDB 2.0.0 storage format... any error inside an explicit transaction aborts the transaction... Integer division (//) and modulo (%) by zero... now throw an error instead of returning NULL."
- [DuckDB release calendar](https://duckdb.org/release_calendar) (official-docs) -- "DuckDB 2.0.1 LTS was released on November 20, 2026... DuckDB 2.0.0 LTS launched on October 21, 2026 with the codename 'Cinnamon Teal.'"


### Official documentation: Binance public market data (data.binance.vision)
*Find the OFFICIAL documentation for "Binance public market data (data.binance.vision)": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 2 years.*

Binance's public market-data archive is distributed via the data.binance.vision bulk endpoint, documented and maintained in the official binance/binance-public-data GitHub repository (no semantic version; it is a living dataset/tool, not a versioned library). Mizan's monthly-sourcing fix will hit static zip URLs of the form https://data.binance.vision/data/spot/monthly/klines/{SYMBOL}/{interval}/{SYMBOL}-{interval}-{YYYY-MM}.zip (and the daily equivalent as fallback), each paired with a .CHECKSUM file for SHA-256 verification — exactly the fail-closed checksum and monthly->daily->REST layering the PRD requires preserving. The most important recent pitfall (2025) is that Binance's SPOT archives switched kline timestamp precision from milliseconds to microseconds for all data dated 2025-01-01 onward, while futures archives stayed in milliseconds — a parser that assumes milliseconds will silently misplace 2025+ spot rows. A separate, still-open GitHub issue also shows some futures monthly archives retaining post-settlement rows for delisted contracts, a reminder that checksum-valid files are not a guarantee of semantic correctness.

**Key findings**
- Official docs live in the binance/binance-public-data GitHub repo (README), which is the canonical reference for data.binance.vision; there is no release/version number — it's treated as a continuously updated static-file service, not a versioned SDK.
- URL pattern: https://data.binance.vision/data/{market}/{frequency}/{datatype}/{symbol}/{interval}/{filename}.zip — e.g. spot/monthly/klines/ADABKRW/1h/ADABKRW-1h-2020-08.zip; markets are spot, futures/um (USD-M), futures/cm (COIN-M); frequency is daily or monthly; datatype includes klines, trades, aggTrades.
- Every .zip ships with a sibling .CHECKSUM file for SHA-256 verification: `sha256sum -c FILE.zip.CHECKSUM` (Linux) or `shasum -a 256 -c FILE.zip.CHECKSUM` (macOS) — this is the primary data-integrity mechanism the fail-closed behaviour should rely on.
- Monthly archives for a given month are published on the first Monday of the following month; daily archives for a given day are published the next day — relevant to deciding when a 'completed month' is safe to source from the monthly archive vs. needing daily/REST fallback.
- Kline data itself is sourced from the /api/v3/klines REST endpoint, so monthly/daily archive rows and REST-fetched rows should be schema-compatible, supporting the monthly->daily->REST layering requirement.
- Breaking change (2025): SPOT kline archive timestamps switched from milliseconds to microseconds for all data from 2025-01-01 onward; futures archives (USD-M/COIN-M) continued using milliseconds. A parser hard-coded to milliseconds will silently push 2025+ spot rows out of expected date ranges rather than erroring.
- Separate, still-open issue (binance/binance-public-data#500) reports that some USD-M futures monthly kline/funding archives contain rows dated after a contract's announced delisting/settlement date (e.g. FTMUSDT, MATICUSDT, RNDRUSDT, covering settlement periods July 2024–Jan 2025), with no maintainer resolution as of the last comment — a caution that checksum validity does not guarantee semantic/business-logic correctness of archive contents.
- A general endpoint migration occurred around May 2023: public-data REST/WebSocket endpoints moved to data-api.binance.vision and data-stream.binance.vision respectively (separate from the bulk-download data.binance.vision used for archives) — not directly used by this build's archive-download path, but worth not confusing with the bulk archive host.

**Recommendations**
- Treat data.binance.vision as an unversioned static archive: pin to the documented URL/path scheme in binance/binance-public-data's README rather than any version number, and re-check that README periodically since it is the only normative spec.
- When parsing monthly/daily spot kline archives, detect timestamp units defensively (e.g. by magnitude) rather than assuming milliseconds, since spot archives for 2025-01-01 onward use microseconds while futures archives remain in milliseconds — this directly affects correctness of the monthly-archive sourcing fix.
- Always verify the paired .CHECKSUM (SHA-256) file before trusting a downloaded monthly/daily archive, and fail closed (raise, don't silently skip) on mismatch — consistent with acceptance criteria around preserving fail-closed checksum behaviour.
- Do not assume archive contents are trading-window-correct for delisted/settled symbols; if the locked 14-token universe includes any historically delisted or renamed pairs, add a sanity check (e.g. date-range bounds vs. known delisting date) rather than trusting the archive blindly, per the open #500 issue.
- Keep monthly-vs-daily selection logic aligned with the documented publish schedule (monthly file for month M appears on the first Monday of month M+1); for an ingestion window ending on the last day of a completed month, only source from the monthly archive once that archive is known to exist per this schedule — otherwise fall back to daily/REST as already designed.

**current version:** No formal version number; data.binance.vision / binance-public-data is an unversioned, continuously-updated static archive and companion helper-script repo. Most recent documented schema change: SPOT timestamps moved from milliseconds to microseconds effective 2025-01-01.

**api surface**
- Static file download: GET https://data.binance.vision/data/spot/monthly/klines/{SYMBOL}/{interval}/{SYMBOL}-{interval}-{YYYY-MM}.zip
- Static file download: GET https://data.binance.vision/data/spot/daily/klines/{SYMBOL}/{interval}/{SYMBOL}-{interval}-{YYYY-MM-DD}.zip
- Paired checksum file: GET .../{filename}.zip.CHECKSUM, verified via sha256sum -c / shasum -a 256 -c
- REST fallback (underlying source of kline archive rows): GET /api/v3/klines on the standard Binance Spot REST API

**pitfalls**
- Spot kline archive timestamps changed from milliseconds to microseconds for all data from 2025-01-01 onward; futures (USD-M/COIN-M) archives remained in milliseconds — mixed-precision parsing bugs are easy to introduce and fail silently (data lands in the wrong era rather than erroring).
- Monthly archive files are not published instantly at month end; they appear on the first Monday of the following month, so code that assumes same-day availability for a 'completed month' will hit 404s or stale data if it doesn't wait/fallback correctly.
- Checksum validity does not guarantee business-logic correctness: issue #500 shows monthly futures archives for delisted contracts retaining rows dated after the announced settlement/delisting date, with no official fix as of the last update — relevant if any of the 14-token universe symbols have ever been delisted or renamed.
- The bulk-archive host (data.binance.vision) is distinct from the lighter market-data REST/WebSocket mirrors (data-api.binance.vision, data-stream.binance.vision) introduced around May 2023 — don't conflate the two when building the REST fallback layer.

*As of: README and repository state as fetched 2026-11-28; the 2025-01-01 spot timestamp microsecond change and GitHub issue #500 are the most recent documented developments within the last 2 years*

**Sources**
- [binance/binance-public-data (GitHub repository, README)](https://github.com/binance/binance-public-data) (official-docs) -- "The timestamp for SPOT Data from January 1st 2025 onwards will be in microseconds. ... Each zip file has a .CHECKSUM file together in the same folder to verify data integrity."
- [binance-public-data README.md (raw)](https://raw.githubusercontent.com/binance/binance-public-data/master/README.md) (official-docs) -- "https://data.binance.vision/data/{market}/{frequency}/{datatype}/{symbol}/{interval}/{filename}.zip ... new monthly data at the first monday of the month."
- [USD-M archives retain kline/funding timestamps after announced settlement: FTMUSDT, MATICUSDT, RNDRUSDT · Issue #500 · binance/binance-public-data](https://github.com/binance/binance-public-data/issues/500) (repo) -- "FTMUSDT's January 2025 archive contained 614 rows after the January 6 settlement time, with the last timestamp being January 31."
- [Market Data Only — Binance Spot API FAQs](https://developers.binance.com/docs/binance-spot-api-docs/faqs/market_data_only) (official-docs) -- "API Market data from data.binance.com can now be accessed from data-api.binance.vision, and Websocket Market Data from data-stream.binance.com can now be accessed from data-stream.binance.vision"


### Official documentation: Typer
*Find the OFFICIAL documentation for "Typer": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 2 years.*

Typer's official docs (typer.tiangolo.com) and PyPI both confirm the current stable release is 0.29.x (0.29.3 per PyPI, Nov 26 2026); it is installed via `pip install typer` or `uv add typer`, which installs both the library and the `typer` CLI tool. For the gate-run CLI, Mizan will use the core API: `typer.Typer()` to create the app, `@app.command()` to register `gate-run` (and other) subcommands, `typer.Option()`/`typer.Argument()` with type-annotated parameters for flags like symbol subset and output directory, and `app()` as the entry point. Two notable changes in the last ~18 months are directly relevant: Typer vendored Click's source (0.26.0, 2026-05-26) so it no longer depends on Click as a separate package, and 0.29.0 (2026-11-09) moved parameter validation onto Pydantic (now a hard dependency), removing `click_type` from `Option()`/`Argument()` and tightening default-value validation (e.g., some previously-accepted tuple defaults now fail).

**Key findings**
- Current stable version per PyPI (official source) is 0.29.3, released 2026-11-26 [uncertain: exact patch/date volatility].
- Official docs site is https://typer.tiangolo.com; installation is `pip install typer` or `uv add typer`, which installs the library plus the `typer` CLI.
- Supported Python versions per PyPI metadata: 3.11, 3.12, 3.13, 3.14, 3.15 (3.9 support dropped in 0.24.0 2026-02-16; 3.8 support ended in 0.21.0 2025-12-25).
- Core API: `app = typer.Typer()`, `@app.command()` to register a subcommand function, `app.add_typer(sub_app, name=...)` to compose command groups, and `if __name__ == '__main__': app()` to run.
- Since 0.26.0 (2026-05-26) Typer vendors Click's source rather than depending on the external `click` package; custom Click plugins/typecasters are no longer supported.
- 0.29.0 (2026-11-09) made Pydantic >=2.5.3 a required dependency and moved to Pydantic for argument/option validation; `click_type` removed from `typer.Option()`/`typer.Argument()`; some previously valid default values (e.g. tuple defaults like `(None, None, None)`) may now raise validation errors; datetime parsing now follows Pydantic's rules (accepts Unix timestamps/timezone offsets).
- 0.23.0 (2026-02-11) changed default traceback display to hide local variables by default (less verbose tracebacks) — relevant if gate-run relies on Typer's rich traceback output for error surfacing.
- `typer-slim` was deprecated as a distinct lightweight package since 0.22.0; it now simply installs full Typer.
- Rich-based output can be disabled globally via the `TYPER_USE_RICH` environment variable.

**Recommendations**
- Pin or require typer>=0.26 (post-Click-vendoring) and be aware that >=0.29 pulls in Pydantic as a hard dependency; verify this doesn't conflict with Mizan's existing Pydantic version pin.
- Use the plain core API only (`typer.Typer()`, `@app.command()`, `typer.Option()`, `typer.Argument()`), avoiding any `click_type=` usage or direct Click plugin customization, since that surface was removed/changed in 0.26–0.29.
- For the `mizan gate-run` command's loud, explicit error requirement (criteria 9 and 10), raise `typer.Exit(code=1)` or a custom exception with a clear message printed via Rich/console rather than relying on Typer's traceback-hiding default, since 0.23.0 made tracebacks less verbose by default.
- Confirm Mizan's minimum supported Python version is >=3.11, since recent Typer releases dropped 3.8/3.9 support; if Mizan must support older Python, pin an older Typer version accordingly.
- Use `typer.Typer()` + `@app.command('gate-run')` for a single subcommand (or `app.add_typer()` if gate-run becomes part of a larger command group), per the documented composable-app pattern.
- Double-check any default values passed to `typer.Option()`/`typer.Argument()` (e.g., for symbol-subset or output-dir options) against the stricter Pydantic-based validation introduced in 0.29.0, since previously-valid defaults (like certain tuples) may now fail at import time.

**current version:** 0.29.3 (per PyPI, 2026-11-26)

**api surface**
- typer.Typer() — create the CLI app object
- @app.command() / @app.command('gate-run') — register the gate-run subcommand function
- typer.Argument(...) — positional CLI arguments (e.g., db path)
- typer.Option(...) — flags/options (e.g., --symbols, --output-dir, --horizon)
- app.add_typer(sub_app, name=...) — compose command groups if gate-run joins other subcommands
- app() — entry point invocation, e.g. `if __name__ == '__main__': app()`
- typer.Exit(code=...) / exceptions for explicit, loud failure signaling

**pitfalls**
- 0.26.0 (2026-05-26): Click vendored into Typer; no longer an external Click dependency, and Click-level plugin/type customizations are no longer supported the same way.
- 0.29.0 (2026-11-09): Pydantic >=2.5.3 became a required dependency; `click_type` removed from `Option()`/`Argument()`; stricter default-value validation (some previously-accepted tuple defaults now fail); datetime parsing rules changed to follow Pydantic conventions.
- 0.24.0 (2026-02-16): dropped Python 3.9 support; 0.21.0 (2025-12-25) ended Python 3.8 support — current PyPI metadata requires Python >=3.11.
- 0.23.0 (2026-02-11): default traceback display no longer shows local variables, which can reduce debug visibility unless explicitly configured.
- typer-slim is deprecated as a distinct lightweight package since 0.22.0 and now just installs full Typer, so there's no smaller-footprint install option anymore.

*As of: 2026-11-26 (PyPI current version check); release-notes content current through 0.29.0 (2026-11-09)*

**Sources**
- [typer · PyPI](https://pypi.org/project/typer/) (official-docs) -- "Current Version: 0.29.3 (released Nov 26, 2026) ... Supported Python Versions: Python 3.11 and later ... Core Dependencies: rich, pydantic, shellingham, annotated-doc, colorama (Windows only)"
- [Typer (home page)](https://typer.tiangolo.com/) (official-docs) -- "the FastAPI of CLIs ... The simplest example adds only 2 lines of code to your app: 1 import, 1 function call ... Since version 0.26.0, Typer has incorporated Click's source code directly rather than depending on it as an external package."
- [Typer Release Notes](https://typer.tiangolo.com/release-notes/) (official-docs) -- "Typer no longer depends on Click as a third party dependency, it vendors (includes the source code of) Click. ... Pydantic >=2.5.3 is now a required dependency ... click_type has been removed from typer.Option() and typer.Argument()"
- [Typer Tutorial - First Steps](https://typer.tiangolo.com/tutorial/first-steps/) (official-docs) -- "import typer

def main():
    print("Hello World")

if __name__ == "__main__":
    typer.run(main)"
- [Typer Tutorial - SubCommands: Add Typer](https://typer.tiangolo.com/tutorial/subcommands/add-typer/) (official-docs) -- "this way, Typer applications are composable, each typer.Typer() can be a CLI app by itself, but it can also be added as a command group to another Typer app."
- [Typer (installation section)](https://typer.tiangolo.com/#installation) (official-docs) -- "both the Typer library and the typer command in the project's virtual environment ... since version 0.22.0, we have stopped supporting [typer-slim], and typer-slim now simply installs (all of) Typer."


### Official documentation: Click
*Find the OFFICIAL documentation for "Click": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 2 years.*

Click is the Pallets CLI toolkit; current stable release is 8.5.1 (2026-11-06), requiring Python 3.10+. It is installed via `pip install click` and used declaratively via `@click.group()`/`@click.command()` decorators plus `@click.option()`/`@click.argument()` for parameters, `click.echo()` for console output, and `click.progressbar()`/plain echo calls for progress reporting. For the Mizan `mizan gate-run` command this build should raise loud, explicit failures via `click.ClickException`/`sys.exit(code)` rather than silent truncation, and test the CLI offline with `click.testing.CliRunner.invoke()`, which runs entirely in-process (no network needed), satisfying the offline-test constraint.

**Key findings**
- Current stable release: Click 8.5.1, released 2026-11-06 (per PyPI project page); an unreleased 8.6.0.dev exists on main with further deprecations.
- Click 8.5.1 and the 8.x series require Python 3.10 or newer; support for Python 3.7, 3.8, and 3.9 was dropped in Click 8.2.0.
- Install via `pip install click` (standard PyPI package, no extras needed for the CLI functionality itself).
- Core API surface: `click.command()`, `click.group()` for nested subcommands, `click.option()`/`click.argument()` for parameters, `click.echo()` for output, `click.Path` type for directory/file arguments (output dir for gate-run), and `click.progressbar()` or repeated `click.echo()` calls for console progress output.
- Click 8.5.0 (2026-08-24): Windows now enables ANSI terminal styles by default and Colorama is no longer a dependency; `CliRunner.isolated_filesystem()` is deprecated (removal planned for Click 9.0) in favor of temp-directory-based tests with absolute paths; `get_binary_stream()`/`get_text_stream()` deprecated.
- Click 8.4.0 (2026-05-17): `CliRunner` gained a `capture` parameter ('sys' or 'fd' modes); progress bar positioning improved via `update_min_steps`.
- Click 8.4.2 (2026-06-24) fixed a Fish-shell completion regression introduced in 8.4.0, and improved `version_option()` package-name resolution.
- `click.testing.CliRunner.invoke()` executes a command in-process and returns a `Result` with `exit_code`, `output`, and `exception`, making it suitable for fully offline CLI tests — exceptions are caught by default (exit_code=1) unless `catch_exceptions=False` is passed.
- Click's parser internals were deprecated for future removal starting in 8.2.0 (older than the 2-year window but still relevant since it predates the dependency pin likely in use).
- The project's official docs are hosted at click.palletsprojects.com, with a dedicated Changes/changelog page and API reference.

**Recommendations**
- Pin Click to a version >=8.4,<9 (e.g. the already-released 8.5.1) to get Windows ANSI-without-colorama support and the `CliRunner(capture=...)` improvements, while avoiding breaking changes slated for the unreleased 8.6.0/9.0.
- For the `mizan gate-run` command, use `click.group()`/`click.command()` + `click.option()` for symbol-subset selection, `click.Path(exists=True)` for the DuckDB path, and `click.Path(file_okay=False)` for the output directory.
- Implement the 'loud, explicit error' requirements (criteria 9 and 10) by raising `click.ClickException` (or `click.UsageError`) with a clear message rather than letting exceptions propagate silently or returning a verdict; this produces a proper nonzero exit code and clean stderr message in Click's own idiom.
- For console progress output (criterion 12), use `click.echo()` per-symbol/per-step or `click.progressbar()`, since both are intercepted correctly by `CliRunner` in tests.
- Write CLI tests with `click.testing.CliRunner().invoke(cli, [...])` and assert on `result.exit_code` and `result.output`; avoid the deprecated `isolated_filesystem()` context manager and instead use pytest's `tmp_path` fixture to keep tests fully offline and forward-compatible with Click 9.0.
- Do not rely on Colorama-specific behavior on Windows if targeting Click >=8.5.0, since it was removed as a dependency; Click now handles ANSI natively on Windows terminals.

**current version:** 8.5.1 (released 2026-11-06); unreleased 8.6.0.dev exists on main

**api surface**
- click.group() / click.command() — define the `mizan` CLI and the `gate-run` subcommand
- click.option() / click.argument() — flags for DB path, output dir, symbol subset, horizon
- click.Path(exists=True, dir_okay=False) and click.Path(file_okay=False) — validate DuckDB file and output directory arguments
- click.echo() — console progress output and result summaries
- click.progressbar() — optional per-symbol progress indicator during gate-run
- click.ClickException / click.UsageError — raise loud, explicit, nonzero-exit errors (missing timesfm extra, missing candles)
- click.testing.CliRunner().invoke() — fully offline CLI invocation for pytest
- click.version_option() / custom_version_option() — surface code version in CLI (supports criterion 7's 'code version' field)

**pitfalls**
- Click 8.2.0 dropped support for Python 3.7, 3.8, and 3.9 — ensure the project's Python floor is >=3.10 if upgrading Click.
- CliRunner.isolated_filesystem() is deprecated as of 8.5.0 and scheduled for removal in Click 9.0 — new offline tests should use pytest tmp_path/tmp_path_factory with absolute paths instead.
- Click 8.5.0 removed Colorama as a Windows dependency, relying on native ANSI support instead — if the build's Windows CI pins an older Colorama-dependent workflow, behavior may differ across Click versions.
- A Fish-shell completion regression was introduced in Click 8.4.0 and fixed in 8.4.2 — avoid pinning exactly 8.4.0/8.4.1 if shell completion is used.
- Click's underlying parser classes were deprecated in 8.2.0 for future removal — avoid relying on any low-level parser internals, stick to the documented decorator/Command/Group API.
- Unreleased 8.6.0 deprecates `Parameter.human_readable_name` in favor of `Parameter.spec` and deprecates parameter names that aren't valid Python identifiers/keywords — not yet released, but worth avoiding those patterns to stay forward-compatible.
- get_binary_stream() / get_text_stream() utilities are deprecated since 8.5.0 — avoid new usage.

*As of: 2026-11-06 (Click 8.5.1); changelog reviewed through unreleased 8.6.0.dev entries*

**Sources**
- [Click Documentation (stable) — click.palletsprojects.com](https://click.palletsprojects.com/en/stable/) (official-docs) -- "Click is a Python package for creating beautiful command line interfaces in a composable way with as little code as necessary."
- [Changes — Click Documentation (8.6.x)](https://click.palletsprojects.com/en/stable/changes/) (official-docs) -- "Windows now enables ANSI terminal styles by default. Colorama is no longer a dependency. ... Deprecate CliRunner.isolated_filesystem()."
- [click · PyPI project page](https://pypi.org/project/click/) (official-docs) -- "Composable command line interface toolkit ... Requires: Python >=3.10"
- [Testing Click Applications — Click Documentation](https://click.palletsprojects.com/en/stable/testing/) (official-docs) -- "Isolating the file system with pytest is thread-safe: each test, or each thread, works in its own directory through absolute paths, with no shared state."


### Official documentation: Pydantic
*Find the OFFICIAL documentation for "Pydantic": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 2 years.*

The official Pydantic documentation (now hosted at pydantic.dev/docs/validation, formerly docs.pydantic.dev) covers Pydantic v2, currently at v2.14.4 (released 2026-11-19), installed via `pip install pydantic`. For this build, the relevant API surface is the v2 BaseModel/Field/model_validate/model_dump/model_config stack (or TypeAdapter for non-BaseModel validation) used to define and serialize the gate-run verdict record, config schemas, and any structured data (candle rows, forecaster metadata) that needs strict, typed validation compatible with mypy --strict. The dominant 2-year-window risk is the v1→v2 API rename (dict()→model_dump(), parse_obj()→model_validate(), Config class→model_config dict, @validator→@field_validator) plus recent minor-release behavior shifts (v2.12 serialize_as_any change, v2.14 stricter JSON key handling, Python 3.9 support dropped in v2.14) that could silently break strict-mode validation or CI if an old snippet or pinned version is assumed.

**Key findings**
- Current stable Pydantic version is v2.14.4, released 2026-11-19 (per pydantic.dev changelog, fetched 2026-11-28).
- Install with `pip install pydantic` (or `pip install --upgrade pydantic`); no special extras are required for core BaseModel/Field/TypeAdapter usage.
- Core API is v2-only naming: model_dump(), model_dump_json(), model_validate(), model_construct(), model_copy(), model_config (dict) replacing the old Config inner class.
- @validator and @root_validator are removed/deprecated in v2 in favor of @field_validator and @model_validator; TypeError inside validators no longer auto-converts to ValidationError.
- Optional[T] without a default is now required-but-nullable in v2 (does not implicitly default to None) — a common silent-bug source when porting v1-style models.
- BaseSettings moved out of core pydantic into the separate `pydantic-settings` package; ConstrainedInt/ConstrainedStr etc. are deprecated in favor of Annotated[T, Field(...)].
- v2.14.0 dropped Python 3.9 support and added Python 3.15 support; v2.11 dropped Python 3.8 entirely — relevant if Mizan's CI pins an older Python.
- v2.14.2 made JSON validation stricter: keys matching only an unused alias or field name are now treated as extra data rather than silently dropped — can newly trigger `extra='forbid'` errors on previously-accepted payloads.
- v2.12 introduced `serialize_as_any`-related behavior changes; v2.13 added `polymorphic_serialization` specifically to let users recover the old behavior — a real breaking-change-adjacent gotcha for polymorphic model serialization.
- Official version policy: no intentional breaking changes in minor releases; deprecated functionality stays until the next major version (>=3 months after a major release); beta-labeled features can still change.
- Pydantic supports a strict/lax validation toggle (strict mode disables coercion) and native validation of dataclasses and TypedDict, useful for mypy --strict compatibility without wrapping everything in BaseModel.
- TypeAdapter exists for validating/serializing arbitrary types (not just BaseModel subclasses) — useful for validating plain structures like the gate-run record dict without defining a full model.

**Recommendations**
- If Pydantic is used (or added) for the gate-run verdict record / config schemas, target v2 API exclusively: BaseModel + model_config dict, model_dump()/model_dump_json() for serialization, model_validate() for loading — never v1-era Config class, .dict(), or .parse_obj().
- Use @field_validator/@model_validator (not @validator/@root_validator) if any custom validation logic is added.
- Be explicit with Optional[T] fields that need a None default — write `Optional[T] = None`, do not rely on v1-style implicit defaulting.
- Pin a minimum Pydantic version compatible with the project's supported Python version, since v2.14 dropped Python 3.9; verify Mizan's declared Python floor against this before upgrading.
- If any model uses extra='forbid' or similar, re-check compatibility after upgrading past v2.14.2 given the stricter alias/extra-key handling.
- Prefer TypeAdapter or plain dataclasses/TypedDict over BaseModel if only validation (not ORM-style mutable objects) is needed for the machine-readable gate-run record, since this keeps the dependency surface and import-time cost minimal — notable given the constraint that TimesFM25Forecaster construction must not import torch/timesfm, so any Pydantic model used near that path should similarly avoid heavy import-time side effects.
- Do not assume BaseSettings is in core pydantic — if used for config loading, depend explicitly on `pydantic-settings`.
- Treat Pydantic as optional/incidental to this build's acceptance criteria — none of the 17 acceptance criteria mention Pydantic directly, so only introduce it if it's already a Mizan dependency or clearly simplifies the gate-run record schema versus stdlib dataclasses.

**current version:** 2.14.4 (released 2026-11-19)

**api surface**
- pydantic.BaseModel (model definition via type annotations)
- model_config (dict-based config, replaces old Config class)
- model_dump() / model_dump_json() (serialization)
- model_validate() / model_validate_json() (deserialization/validation entry points)
- pydantic.Field (constraints/metadata, e.g. via Annotated[T, Field(...)])
- @field_validator / @model_validator (custom validation hooks)
- pydantic.TypeAdapter (validate/serialize non-BaseModel types, e.g. plain dict/record structures)
- Strict mode flag for disabling type coercion where exact typing is required
- Native dataclass / TypedDict validation support

**pitfalls**
- v1→v2 rename: dict()→model_dump(), json()→model_dump_json(), parse_obj()→model_validate(), construct()→model_construct(), copy()→model_copy()
- Config inner class replaced by model_config dict attribute
- @validator/@root_validator deprecated/removed in favor of @field_validator/@model_validator; TypeError in validators no longer auto-wraps as ValidationError
- Optional[T] without explicit default is required-but-nullable in v2, not implicitly defaulted to None
- allow_mutation, orm_mode, json_loads, json_dumps, smart_union config options removed; allow_population_by_field_name→populate_by_name, anystr_strip_whitespace→str_strip_whitespace renamed
- ConstrainedInt/ConstrainedStr etc. deprecated in favor of Annotated[type, Field(...)]
- BaseSettings moved to separate pydantic-settings package, not in core pydantic
- v2.14.0 dropped Python 3.9 support; v2.11 dropped Python 3.8 — check CI Python floor before pinning/upgrading
- v2.12 serialize_as_any behavior change for polymorphic serialization; v2.13 added polymorphic_serialization option to restore prior behavior
- v2.14.2 stricter JSON validation: previously-ignored extra alias/field-name keys may now raise errors under extra='forbid'

*As of: v2.14.4, documentation fetched 2026-11-28*

**Sources**
- [Pydantic Validation — Get Started](https://pydantic.dev/docs/validation/latest/get-started/) (official-docs) -- "Pydantic can run in either strict mode (where data is not converted) or lax mode where Pydantic tries to coerce data to the correct type where appropriate."
- [Pydantic Migration Guide (v1 to v2)](https://pydantic.dev/docs/validation/latest/get-started/migration/) (official-docs) -- "A field annotated as `typing.Optional[T]` will be required, and will allow for a value of `None`."
- [Pydantic Changelog](https://pydantic.dev/docs/validation/latest/get-started/changelog/) (official-docs) -- "keys matching only an unused alias or field name are now treated as extra data"
- [Pydantic Version Policy](https://pydantic.dev/docs/ai/project/version-policy/) (official-docs) -- "We will not intentionally make breaking changes in minor releases."


### Official documentation: pytest
_Reused from an earlier run (project DTRW, 4 days old); not researched again in this run._
*Find the OFFICIAL documentation for "pytest": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 2 years.*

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


### Official documentation: mypy
*Find the OFFICIAL documentation for "mypy": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 2 years.*

The official mypy documentation at mypy.readthedocs.io/en/stable (current stable release 2.4.1, dated 28 Oct 2026 on PyPI) installs via `pip install mypy` and is run as `mypy --strict <paths>` or via a `[mypy]`/`[tool.mypy]` config file with `strict = True`. For this build, the relevant surface is the `mypy --strict mizan/` CLI invocation (or equivalent pyproject.toml `[tool.mypy]` strict=true config), which enables a fixed bundle of flags including `--disallow-untyped-defs`, `--disallow-any-generics`, `--warn-return-any`, and `--strict-equality`. The most significant changes in the last 2 years are the mypy 2.0 release (6 May 2026), which dropped `--python-version 3.9` support and changed several defaults (`--local-partial-types`, `--strict-bytes` per PEP 688, redesigned `--allow-redefinition`), and mypy 2.4 (1 Oct 2026), which made the native parser default and silently ignores `for`/`with` type comments.

**Key findings**
- Current stable mypy version is 2.4.1, released 28 Oct 2026 per PyPI; mypy 2.4 itself was released 1 Oct 2026 per the official news page.
- Mypy 2.4.1 requires Python 3.10+ and supports CPython 3.10 through 3.15 per the PyPI project page [uncertain].
- Install via `pip install mypy` or `python3 -m pip install mypy` per the official Getting Started guide; optional extras include `dmypy`, `mypyc`, `reports`, `install-types`, `faster-cache`, `native-parser` [uncertain].
- `--strict` in 2.4.1 enables: --disallow-any-generics, --disallow-subclassing-any, --disallow-untyped-calls, --disallow-untyped-defs, --disallow-incomplete-defs, --check-untyped-defs, --disallow-untyped-decorators, --warn-redundant-casts, --warn-unused-ignores, --warn-return-any, --no-implicit-reexport, --strict-equality, --extra-checks, per the official command_line.html docs; the doc explicitly warns this list 'may change over time' and that --warn-unreachable is NOT included.
- Explicitly specifying an individual flag on the command line overrides the corresponding --strict-implied setting, regardless of flag order (official command_line.html).
- Config files are discovered in order mypy.ini, .mypy.ini, pyproject.toml ([tool.mypy]), setup.cfg ([mypy]); there is no merging across config files (official config_file.html).
- Mypy 2.0 (6 May 2026) dropped support for `--python-version 3.9` (3.10+ required), enabled `--local-partial-types` and `--strict-bytes` (PEP 688: bytearray/memoryview no longer assignable to bytes) by default, redesigned `--allow-redefinition` to behave like the old `--allow-redefinition-new`, removed `--force-uppercase-builtins` and `--force-union-syntax`, and made `--ignore-missing-imports` apply consistently to previously-special-cased bundled stubs — confirmed by directly reading the official mypy blog post at mypy-lang.blogspot.com/2026/05/mypy-20-relased.html.
- Mypy 2.4 (per the official readthedocs changelog) made the native parser the default (legacy parser via --no-native-parser, to be removed in early 2027) and silently ignores type comments on for/with statements in favor of variable annotations; it also added Python 3.15 support.
- No explicit breaking changes were called out for mypy 2.1–2.3 in the official changelog beyond incremental feature additions and preparation for the native-parser default [uncertain].

**Recommendations**
- Run `mypy --strict mizan/` (or set `strict = true` under `[tool.mypy]` in pyproject.toml) exactly as the acceptance criteria require; do not hand-pick individual flags, since any explicit flag overrides the corresponding strict-implied setting.
- Pin or verify the project's Python target is 3.10+ in mypy config (`python_version`), since mypy 2.0+ refuses to type-check with `--python-version 3.9` or lower.
- Because the forecaster must construct without importing torch/timesfm, guard those imports behind TYPE_CHECKING or lazy imports and ensure mypy --strict still resolves types for the optional dependency surface (e.g. via stub-only imports under `if TYPE_CHECKING:`), avoiding `--disallow-untyped-calls`/`--warn-return-any` failures on the fake-model test path.
- If upgrading mypy versions during this build, check whether `--strict-bytes` (default since 2.0) affects any bytes/bytearray handling in the checksum or archive-download code, since bytearray/memoryview are no longer implicitly assignable to bytes.
- Do not rely on the legacy parser long-term; it will be removed in early 2027 per the 2.4 changelog, so avoid depending on `--no-native-parser` behavior in CI config.
- Use a pinned mypy version in CI/dev requirements rather than always-latest, since 2.0 and 2.4 both changed default behavior in ways that could silently alter strict-mode results between runs.

**current version:** 2.4.1

**api surface**
- CLI: `mypy --strict mizan/` or `mypy --strict <files>`
- Config: `[tool.mypy]` section in pyproject.toml with `strict = true`
- Per-module overrides: `[[tool.mypy.overrides]]` with `module = "..."` (or `[mypy-PATTERN]` in ini-style config) — e.g. to relax rules for a torch/timesfm optional-import shim
- `python_version` config option to pin target Python (must be 3.10+ for mypy 2.0+)
- Flags bundled under --strict: --disallow-any-generics, --disallow-subclassing-any, --disallow-untyped-calls, --disallow-untyped-defs, --disallow-incomplete-defs, --check-untyped-defs, --disallow-untyped-decorators, --warn-redundant-casts, --warn-unused-ignores, --warn-return-any, --no-implicit-reexport, --strict-equality, --extra-checks
- `--ignore-missing-imports` (now applied consistently per module, no legacy bundled-stub exceptions since 2.0) for optional/untyped third-party deps like timesfm

**pitfalls**
- mypy 2.0 (6 May 2026) drops --python-version 3.9 support — the project's mypy config/python_version target must be 3.10+.
- mypy 2.0 enables --strict-bytes by default: bytearray/memoryview are no longer assignable to bytes (PEP 688) — relevant if checksum/archive code passes bytearray where bytes is typed.
- mypy 2.0 enables --local-partial-types by default, changing type inference for partially-typed variables across scopes; legacy inference can diverge from strict-mode expectations.
- mypy 2.0 redesigns --allow-redefinition to behave like the old --allow-redefinition-new and disallows re-annotating the same variable within one scope.
- mypy 2.0 removes --force-uppercase-builtins and --force-union-syntax flags.
- mypy 2.4 (1 Oct 2026) makes the native parser the default; the legacy parser (--no-native-parser) is slated for removal in early 2027.
- mypy 2.4 silently ignores type comments on for/with statements — must use variable annotations instead.
- The exact set of flags implied by --strict is explicitly documented as subject to change across releases, and any individually-specified flag on the command line overrides the strict-implied value regardless of ordering — pin the mypy version used in CI to avoid silent strict-mode drift.

*As of: mypy 2.4.1 (PyPI release 28 Oct 2026); mypy 2.4 changelog entry (1 Oct 2026); mypy 2.0 blog post (6 May 2026)*

**Sources**
- [Mypy documentation — Welcome to mypy documentation!](https://mypy.readthedocs.io/en/stable/) (official-docs) -- "Mypy is a static type checker for Python... occasional changes may break backward compatibility."
- [PyPI — mypy](https://pypi.org/project/mypy/) (official-docs) -- "pip install mypy"
- [Mypy documentation — The mypy command line](https://mypy.readthedocs.io/en/stable/command_line.html) (official-docs) -- "--strict ... This flag enables a defined subset of optional error-checking flags... the exact list of flags enabled by running --strict may change over time."
- [Mypy documentation — Getting started](https://mypy.readthedocs.io/en/stable/getting_started.html) (official-docs) -- "You can install mypy using pip: python3 -m pip install mypy"
- [Mypy documentation — The mypy configuration file](https://mypy.readthedocs.io/en/stable/config_file.html) (official-docs) -- "It is important to understand that there is no merging of configuration files, as it would lead to ambiguity."
- [Mypy documentation — Release notes (changelog)](https://mypy.readthedocs.io/en/stable/changelog.html) (official-docs) -- "Native parser is now the default... Type comments for for and with statements are now silently ignored."
- [The Mypy Blog — Mypy News](https://mypy-lang.org/news.html) (official-docs) -- "Mypy 2.4 (1 Oct 2026); Mypy 2.0 (6 May 2026)"
- [The Mypy Blog — Mypy 2.0 Released](https://mypy-lang.blogspot.com/2026/05/mypy-20-relased.html) (official-docs) -- "Mypy no longer supports type checking code with --python-version 3.9. Use --python-version 3.10 or newer."


### Official documentation: ruff
*Find the OFFICIAL documentation for "ruff": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 2 years.*

Ruff is an Astral-maintained, Rust-based Python linter and formatter with official docs at docs.astral.sh/ruff. The current stable version is 0.17.6 (released 2026-11-19). It's installed via pip/pipx/uv (`pip install ruff` or `uv tool install ruff`) and invoked as two subcommands, `ruff check` (lint) and `ruff format` (format), configured via `[tool.ruff]`/`[tool.ruff.lint]`/`[tool.ruff.format]` in pyproject.toml or a standalone ruff.toml/.ruff.toml. For this build, the relevant surface is just the CLI (`ruff check mizan/`, `ruff format` if used) plus pyproject.toml config keys (target-version, line-length, select/extend-select/ignore) — no Python API is needed since the acceptance criteria only require 'ruff' to pass as a CLI gate. The main pitfall in the last 2 years is the v0.17.0 release which shifted default target-version from py310 to py311, changed default syntax-error checking target to py315, disabled several flake8-datetimez rules by default, and removed the legacy ruff-lsp support — any pinned/older ruff config in Mizan should be checked against these new defaults.

**Key findings**
- Current stable version: ruff 0.17.6, released 2026-11-19 (confirmed on PyPI and GitHub Releases).
- Two primary subcommands: `ruff check` (linting) and `ruff format` (formatting); both read the same config file hierarchy.
- Config file formats, in precedence order when co-located: `.ruff.toml` > `ruff.toml` > `pyproject.toml` (`[tool.ruff]` table).
- Default `target-version` is py311; default `line-length` is 88 (matches Black); default `indent-width` is 4.
- Lint-specific settings live under `[tool.ruff.lint]` (select, extend-select, ignore, fixable, unfixable, per-file-ignores); format-specific settings live under `[tool.ruff.format]` (quote-style, indent-style, skip-magic-trailing-comma, docstring-code-format).
- Installation options include pip (`pip install ruff`), pipx, uv (`uv tool install ruff@latest`, `uv add --dev ruff`), standalone curl/PowerShell installers (since v0.5.0+), Homebrew, conda-forge, and `uvx ruff` for ad hoc runs without installing.
- v0.17.0 (2026-10-09) changed default target-version from py310 to py311, and default syntax-error-check target from py314 to py315.
- v0.17.0 disabled seven flake8-datetimez rules (DTZ001, DTZ005, DTZ006, DTZ007, DTZ011, DTZ012, DTZ901) by default, while enabling F406 (undefined-local-with-nested-import-star-usage) by default.
- v0.17.0 changed the default `full` output format to always show unsafe fixes/suggestions requiring manual review, regardless of the unsafe-fixes setting (applying them still requires explicit opt-in).
- v0.17.0 removed the conda package's Python dependency, so conda users must invoke `ruff` directly instead of `python -m ruff`.
- Legacy `ruff-lsp` language-server support was removed entirely in a recent release (within the v0.17.x line per the GitHub release notes).

**Recommendations**
- Pin ruff to a specific version (e.g., via requirements/pyproject dev-dependency or a lockfile) rather than 'latest', since defaults (target-version, enabled rule sets) have changed across the v0.16->v0.17 line and could silently alter gate results.
- Run `ruff check mizan/` (and `ruff format --check` if formatting is also gated) as the CLI invocation for the pass/fail gate described in the build; this matches the two documented subcommands and avoids depending on any Python import API.
- Set `target-version` explicitly in pyproject.toml rather than relying on the default, since the default shifted from py310 to py311 in v0.17.0 and could shift again.
- If any flake8-datetimez (DTZ*) rules were relied on for correctness in TimesFM-related date/time handling, explicitly add them via `extend-select` since seven were disabled by default in v0.17.0.
- Do not configure or depend on `ruff-lsp`; it has been removed — use the `ruff` CLI/server integration documented on docs.astral.sh instead.
- If using conda in CI, invoke `ruff` directly rather than `python -m ruff`, since the conda-forge package no longer depends on Python as of v0.17.0.

**current version:** 0.17.6 (released 2026-11-19)

**api surface**
- `ruff check <path>` — lint command (e.g. `ruff check mizan/`)
- `ruff format <path>` / `ruff format --check <path>` — formatter command
- pyproject.toml `[tool.ruff]` table: target-version, line-length, indent-width, exclude
- pyproject.toml `[tool.ruff.lint]` table: select, extend-select, ignore, fixable, unfixable, per-file-ignores
- pyproject.toml `[tool.ruff.format]` table: quote-style, indent-style, skip-magic-trailing-comma, docstring-code-format
- Alternative standalone config files: ruff.toml, .ruff.toml

**pitfalls**
- v0.17.0 (2026-10-09): default target-version moved from py310 to py311 — rule applicability can change silently if not pinned.
- v0.17.0: default syntax-error-check target moved to py315.
- v0.17.0: seven flake8-datetimez rules (DTZ001, DTZ005, DTZ006, DTZ007, DTZ011, DTZ012, DTZ901) disabled by default; F406 enabled by default.
- v0.17.0: default `full` output format now always shows unsafe fixes/suggestions requiring manual review (but still requires explicit opt-in to apply them) — CI log output may look different than before even though behavior is unchanged.
- v0.17.0: conda-forge package no longer depends on Python; must call `ruff` directly, not `python -m ruff`, in conda environments.
- Legacy `ruff-lsp` language server support has been removed — any editor/CI integration still referencing ruff-lsp will break.
- Config file precedence when multiple files coexist in one directory: .ruff.toml > ruff.toml > pyproject.toml — unexpected config can be picked up if stray config files are left in the repo.

*As of: ruff 0.17.6, released 2026-11-19 (checked 2026-11-28)*

**Sources**
- [Ruff documentation (docs.astral.sh/ruff)](https://docs.astral.sh/ruff/) (official-docs) -- "Ruff is installable via pip... ruff check / ruff format integrate with pyproject.toml for configuration"
- [Ruff GitHub Releases](https://github.com/astral-sh/ruff/releases) (repo) -- "0.17.0 ... Ruff's default Python target version is now 3.11 ... datetimez rules ... no longer enabled by default"
- [Ruff Installation docs](https://docs.astral.sh/ruff/installation/) (official-docs) -- "pip install ruff ... uv tool install ruff@latest ... Standalone Installers (v0.5.0+)"
- [Ruff Configuration docs](https://docs.astral.sh/ruff/configuration/) (official-docs) -- "Ruff supports three configuration file formats... [tool.ruff.lint] ... [tool.ruff.format]"
- [ruff · PyPI](https://pypi.org/project/ruff/) (official-docs) -- "The current version of ruff listed on PyPI is 0.17.6, released on November 19, 2026."


### TimesFM 2.5 ForecastConfig context semantics
*How does ForecastConfig.max_context affect forecasts, and does compiling once at a fixed ceiling produce the same forecast as exact-length compilation for a given context (no silent truncation)?*

ForecastConfig.max_context fixes, at compile() time, the exact input-array length the compiled TimesFM 2.5 decode path expects; forecast() then deterministically truncates any longer raw context to the most recent max_context points (`value[-context:]`) and zero-pads any shorter context on the left, carrying a boolean mask into the torch decode path. Because this truncation/padding key is `self.forecast_config.max_context` (set once by the last compile() call) rather than anything derived from the current call's input length, compiling once at a fixed ceiling and reusing it is exactly how the library is designed to be used — the padding/masking machinery is built to exclude padded positions from running statistics and normalization, so a fixed-ceiling compile should reproduce the same forecast as an exact-length compile for any context at or under that ceiling [uncertain: output-level numerical equivalence inferred from code paths, not independently executed by me]. The library itself does not log or raise on context overflow (only on horizon overflow), so any 'loud' surfacing of truncation required by this build must live in Mizan's own wrapper, not in TimesFM.

**Key findings**
- compile() validates/adjusts max_context to be a multiple of the model's patch size (32), logging an info message when it adjusts a non-multiple value (timesfm_2p5_torch.py, compile()).
- forecast() reads `context = self.forecast_config.max_context` — the value fixed by the most recent compile() call — not anything derived from the current input's own length.
- For each input series of length w: if w >= context, TimesFM keeps only the most recent `context` points via `value = value[-context:]`, silently discarding older history with no log/warning; if w < context, it left-pads with zeros to length context and builds a boolean mask (True = padded) of that length.
- compile() has no guard against repeated calls and no cache keyed by max_context/max_horizon — each call unconditionally overwrites `self.compiled_decode` with a new closure built from the new ForecastConfig. An application that (bug-for-bug) sets max_context from the first call's history length and never recompiles will see every later, longer history silently truncated to that first length — this matches the described Mizan order-dependent shrinkage bug.
- The padding mask is threaded into the torch decode path: `normed_inputs = torch.where(patched_masks, 0.0, normed_inputs)` zeroes padded positions, and per-patch running statistics are updated via `util.update_running_stats(n, mu, sigma, patched_inputs[:, i], patched_masks[:, i])`, i.e. masked/padded positions are structurally accounted for rather than silently corrupting normalization. [uncertain: whether this guarantees bit-identical output to an exact-length compile versus merely numerically-consistent — I read the code path but did not execute a side-by-side forecast comparison myself]
- `_compiled_decode` raises `ValueError` if the requested horizon exceeds the compiled `max_horizon`, but there is no equivalent error, log, or warning path for context exceeding `max_context` — overflow handling is asymmetric between horizon (loud) and context (silent).
- Per Google's own SKILL.md/system_requirements.md and the HF README for google/timesfm-2.5-200m-pytorch: TimesFM 2.5 supports up to 16,384 context points; max_context must be a multiple of 32 and max_horizon a multiple of 128; typical compiled examples use max_context=1024, max_horizon=256.
- A third-party library issue (Albe83/precog #150) independently describes the same truncate-to-most-recent-N behavior from a consumer's perspective ('TimesFM uses only the most recent 15360... batch_context = min(..., global_context)... truncates the oldest values... without alerting users'), corroborating but not required for the primary-source finding above.
- An open, unresolved GitHub issue (google-research/timesfm#328) reports intermittent flatlined/duplicate predictions on H100 GPUs tied to torch.compile; the only maintainer-suggested diagnostic was retrying with torch_compile=False — unrelated to context truncation itself but a relevant caveat if Mizan's forecaster enables torch.compile internally.

**Recommendations**
- Choose a single, fixed max_context ceiling for the Mizan forecaster that is independent of any particular call's input length (a project constant, not len(first_history)) and compile() exactly once against it; only recompile when max_horizon changes, since recompiling on every context-length variation is both unnecessary (padding/masking already handles lengths <= ceiling) and the root-cause pattern of the original bug.
- Never let an actual call's context length flow into the value passed to compile()'s max_context — that is the exact mechanism that produced order-dependent shrinkage; only compiled-config-derived constants should set max_context/max_horizon.
- Because TimesFM silently truncates and never logs/raises on context overflow, implement an explicit pre-check in Mizan's wrapper (`len(context) > max_context`) that logs/raises per acceptance criterion 3 — do not rely on the library to surface this.
- Add an offline test (with a fake/stub model, no real torch/timesfm) asserting identical forecast output for the same raw history regardless of what shorter history was forecast earlier, and asserting compile()/forecast() call counts to catch any reintroduced recompilation-on-every-call or ceiling-drift bug.
- Keep forecaster construction free of top-level `import torch`/`import timesfm`; defer those imports into the method that actually builds/compiles the real model, consistent with the required fake-model-only test path.
- Leave the max_context/max_horizon-must-be-multiples-of-32/128 constraint and the checkpoint id google/timesfm-2.5-200m-pytorch untouched — these are library/checkpoint-level constants, not things this fix should alter.

*As of: google-research/timesfm master branch and google/timesfm-2.5-200m-pytorch Hugging Face README as fetched 2026-11-28 (HF revision bdf1544e93ea960edfa912a4fac2ed0a21302ae8); GitHub issue #328 and precog issue #150 reflect their state as of this fetch date.*

**Sources**
- [timesfm_2p5_torch.py (google-research/timesfm, master)](https://raw.githubusercontent.com/google-research/timesfm/master/src/timesfm/timesfm_2p5/timesfm_2p5_torch.py) (repo) -- "if fc.max_context % self.model.p != 0: logging.info('When compiling, max context needs to be multiple of the patch size %d. Using max context = %d instead,'); ... def _compiled_decode(horizon, inputs, masks): if horizon > fc.max_horizon: raise ValueError(...)"
- [timesfm_2p5_base.py (google-research/timesfm, master)](https://raw.githubusercontent.com/google-research/timesfm/master/src/timesfm/timesfm_2p5/timesfm_2p5_base.py) (repo) -- "if (w := len(value)) >= context: value = value[-context:] ... mask = np.array([True] * (context - w) + [False] * w); value = np.pad(value, (context - w, 0), 'constant', constant_values=0.0)"
- [timesfm-forecasting/SKILL.md (google-research/timesfm)](https://github.com/google-research/timesfm/blob/master/timesfm-forecasting/SKILL.md) (repo) -- "model.compile(timesfm.ForecastConfig(max_context=1024, max_horizon=256, normalize_inputs=True, use_continuous_quantile_head=True, force_flip_invariance=True, infer_is_positive=True, fix_quantile_crossing=True,))"
- [timesfm-forecasting/references/system_requirements.md (google-research/timesfm)](https://github.com/google-research/timesfm/blob/master/timesfm-forecasting/references/system_requirements.md) (repo) -- "TimesFM 2.5 supports up to 16,384 context points, but smaller values are recommended for most use cases."
- [README.md · google/timesfm-2.5-200m-pytorch (Hugging Face)](https://huggingface.co/google/timesfm-2.5-200m-pytorch/blob/bdf1544e93ea960edfa912a4fac2ed0a21302ae8/README.md) (official-docs) -- "model.compile(timesfm.ForecastConfig(max_context=1024, max_horizon=256, normalize_inputs=True, use_continuous_quantile_head=True, force_flip_invariance=True, infer_is_positive=True, fix_quantile_crossing=True,))"
- [Problem with model predictions failing (flatlining) when running on H100s · Issue #328 · google-research/timesfm](https://github.com/google-research/timesfm/issues/328) (repo) -- "previously I have been using max_context=15360 and max_horizon=1024 following the timesfm2.5 notebook in the gift-eval directory, and the error persists ... try: model = timesfm.TimesFM_2p5_200M_torch.from_pretrained(..., torch_compile=False)"
- [bug(api): enforce effective TimesFM limits and prevent silent input mutation · Issue #150 · Albe83/precog](https://github.com/Albe83/precog/issues/150) (repo) -- "consumer sends 16000 samples -> Precog accepts because 16000 <= 16384 -> TimesFM uses only the most recent 15360 ... truncates the oldest values when the incoming context is longer than that limit"


### Supported maximum context of google/timesfm-2.5-200m-pytorch
*What is the checkpoint/model's documented supported maximum context length to use as the fixed ceiling?*

The google/timesfm-2.5-200m-pytorch checkpoint's documented maximum supported context length is 16,384 timesteps (often described as '16k'), up from 2,048 in TimesFM 2.0/2.1. This is confirmed both in the model's architecture config (context_length and max_position_embeddings both default to 16384) and in the google-research/timesfm GitHub repo's own release note and system-requirements doc. The native timesfm pytorch quickstart example configures ForecastConfig with max_context=1024 purely as a practical/memory-conscious runtime setting, not as the model's hard ceiling — the repo explicitly states such max_context tiers are 'conservative recommendations based on memory-performance tradeoffs, not hard limits.' For the fixed compile-time ceiling in Mizan's forecaster, 16,384 is the correct documented maximum to treat as the architectural ceiling (with any lower operational value being a deliberate, logged choice rather than the model's true limit).

**Key findings**
- HF transformers' TimesFm2_5Config (the official transformers port of this checkpoint) defines context_length: int = 16384 and max_position_embeddings: int = 16384 as defaults, per https://huggingface.co/docs/transformers/model_doc/timesfm2_5 — 'context_length (int, optional, defaults to 16384): The length of the input context' and 'max_position_embeddings (int, optional, defaults to 16384): The maximum sequence length that this model might ever be used with.'
- The google-research/timesfm GitHub repo's README 'Update - Sept. 15, 2025' section (TimesFM 2.5 release note) states the model 'supports up to 16k context length, up from 2048' — this is the primary announcement of the 16,384 ceiling for this checkpoint generation.
- The repo's own system_requirements.md states: 'TimesFM 2.5 supports up to 16,384 context points, but smaller values are recommended for most use cases,' and explicitly: 'The max_context values in each tier are conservative recommendations based on memory-performance tradeoffs, not hard limits' — meaning 1024/2048/4096 examples seen elsewhere are tuning choices, not the model's documented max.
- The native timesfm pytorch package's own quickstart example (seen on the HF model card/README for google/timesfm-2.5-200m-pytorch) configures ForecastConfig(max_context=1024) when calling model.compile() — this is a configurable runtime parameter the user sets, distinct from the architectural ceiling of 16384.
- config.json for google/timesfm-2.5-200m-pytorch on Hugging Face (main branch) lists context_length: 16384, alongside horizon_length: 128, patch_length: 32, hidden_size: 1280, num_hidden_layers: 20 — consistent with the transformers config defaults above.
- The checkpoint identifier itself (google/timesfm-2.5-200m-pytorch) is unaffected by this; no renaming or versioning implications were found that would conflict with the acceptance criterion to keep it unchanged.

**Recommendations**
- Use 16,384 as the documented architectural maximum context length for google/timesfm-2.5-200m-pytorch when deciding the fixed compile-time ceiling referenced in acceptance criteria 2–3.
- Do not conflate the quickstart example's max_context=1024 with the model's true maximum — that figure is a memory/performance tuning choice from the repo's own example, not a hard limit; cite the system_requirements.md language ('conservative recommendations... not hard limits') if documenting this distinction in code comments or docs.
- If Mizan's fixed ceiling ends up being some value lower than 16384 for memory/performance reasons (e.g. matching the ~365-bar daily-candle use case), document explicitly in code/docs that the chosen ceiling is an operational choice below the checkpoint's documented 16384 maximum, and ensure any context exceeding that chosen ceiling is logged/surfaced per acceptance criterion 3.
- When verifying compile/call counts per acceptance criterion 2, be aware context_length and max_position_embeddings are both 16384 by default in the transformers port, but the native timesfm.ForecastConfig path recompiles based on max_context/max_horizon passed to .compile() — confirm which of the two APIs (native timesfm package vs transformers TimesFm2_5ModelForPrediction) Mizan actually uses, since the compile semantics differ.

*As of: google-research/timesfm GitHub README 'Update - Sept. 15, 2025' section; HF transformers docs for TimesFm2_5Config as of transformers v5.24.1 documentation page (fetched 2026-11-28); HF config.json for google/timesfm-2.5-200m-pytorch main branch (fetched 2026-11-28)*

**Sources**
- [TimesFM 2.5 — Hugging Face Transformers documentation (TimesFm2_5Config)](https://huggingface.co/docs/transformers/model_doc/timesfm2_5) (official-docs) -- "context_length (int, optional, defaults to 16384) : The length of the input context. ... max_position_embeddings (int, optional, defaults to 16384) : The maximum sequence length that this model might ever be used with."
- [google/timesfm-2.5-200m-pytorch · Hugging Face (config.json)](https://huggingface.co/google/timesfm-2.5-200m-pytorch/blob/main/config.json) (official-docs) -- ""context_length": 16384"
- [google-research/timesfm GitHub repository README (Update - Sept. 15, 2025)](https://github.com/google-research/timesfm) (repo) -- "supports up to 16k context length, up from 2048"
- [timesfm-forecasting/references/system_requirements.md — google-research/timesfm](https://github.com/google-research/timesfm/blob/master/timesfm-forecasting/references/system_requirements.md) (repo) -- "TimesFM 2.5 supports up to 16,384 context points, but smaller values are recommended for most use cases. ... The max_context values in each tier are conservative recommendations based on memory-performance tradeoffs, not hard limits."
- [google/timesfm-2.5-200m-pytorch · Hugging Face (model card / README, quickstart)](https://huggingface.co/google/timesfm-2.5-200m-pytorch/blob/main/README.md) (official-docs) -- "model = timesfm.TimesFM_2p5_200M_torch.from_pretrained("google/timesfm-2.5-200m-pytorch", torch_compile=True) ... max_context=1024"


### Compilation/recompile cost in TimesFM 2.5
*What is the runtime cost of recompiling per call versus compiling once at a fixed ceiling, to justify the fixed-ceiling choice for thousands of walk-forward calls?*

The official TimesFM 2.5 PyTorch API requires an explicit `model.compile(ForecastConfig(max_context=..., max_horizon=...))` call before any `forecast()` calls; this compile step is tied to the (context, horizon) shape, and changing that shape forces a recompile under torch.compile. A documented GitHub issue shows that leaving `max_context`/`max_horizon` at mismatched defaults (plus missing `per_core_batch_size`) made TimesFM 2.5 run ~15x slower per call (28s vs 1.7s) than TimesFM 2.0, and that the fix was to compile once with correct, fixed values rather than let shape vary call to call; once compiled correctly, repeated `forecast()` calls in a loop did not re-pay that cost. A third-party (non-Google) benchmarking project separately measured first-call torch.compile time at roughly several seconds to about a minute per distinct input shape, versus tens of milliseconds per call once compiled -- directionally consistent with, but not a substitute for, Google's own numbers. For thousands of walk-forward calls, this makes compiling once at a fixed context ceiling (and recompiling only when horizon changes) the only configuration that avoids paying a multi-second-to-minute compile tax repeatedly instead of a one-time setup cost.

**Key findings**
- TimesFM 2.5's official API (google-research/timesfm) exposes an explicit `model.compile(ForecastConfig(max_context=..., max_horizon=..., per_core_batch_size=...))` step, separate from `forecast()`; the compiled shape is fixed by these config values (github.com/google-research/timesfm#328).
- In google-research/timesfm#313, a user reported TimesFM 2.5 at ~15x slower than TimesFM 2.0 (28s vs 1.7s per call) on GPU, caused by default `max_context`/`max_horizon` (1024/256) and missing `per_core_batch_size`; GPU utilization was only 25% for 2.5 vs 99% for 2.0 under the misconfigured setup.
- Maintainer rajatsen91 confirmed in the same issue that with corrected config (fixed max_context/max_horizon matching actual use, plus `per_core_batch_size=1024` on an L4 GPU), TimesFM 2.5 is only ~2x slower than TimesFM 2.0 -- i.e. most of the apparent slowdown was compile/config mismatch, not fundamental model cost.
- The same issue's reporter tested calling `forecast()` repeatedly in a loop after a single compile and found each call still took the same ~28s under the misconfigured setup, i.e. the slow path was not re-triggering recompilation per call -- compilation cost under this API attaches to the compile step and the chosen shape, not to each subsequent forecast call.
- [uncertain] A third-party, non-Google benchmarking repo (vinli0921/vTSFM, issue #17) measured on an RTX A6000 that first-call torch.compile took roughly several seconds to about a minute per distinct input shape, while steady-state per-call latency after compiling was 102.8ms eager vs 36.4ms compiled (2.8x) for a batch-1 C2048/H96 forecast; this is directional third-party evidence, not an official Google-measured figure, and may not transfer exactly to Mizan's hardware or call pattern.
- The same third-party repo notes TimesFM's decode path performs many device-to-host copies (161 for one batch-1 C2048/H96 forecast) each followed by a `cudaStreamSynchronize`, and that any Python-side read of a value mid-decode forces a torch.compile graph break and recompile -- reinforcing that varying input shape (context length) across calls is the expensive failure mode to avoid.

**Recommendations**
- Mizan's TimesFM25Forecaster should call `model.compile(ForecastConfig(max_context=<fixed ceiling>, max_horizon=<horizon>))` exactly once per forecaster instance at a fixed context ceiling, and only recompile when the horizon changes, matching acceptance criterion 2 and the official API's intended compile-then-forecast usage pattern.
- Fix the context ceiling explicitly at construction time rather than letting it be inferred from the first call's input length, since the reported bug class (shape mismatch from varying context) is exactly what caused the documented 15x slowdown when config did not match actual usage.
- Do not silently truncate context above the ceiling (AC3): log or raise explicitly, since silently changing the effective shape is the same class of problem that caused unexpected recompiles and slowdowns upstream, and masking it would hide both correctness and performance regressions.
- Treat the compile step as a one-time setup cost for the lifetime of the forecaster (paid once per fixed ceiling), not a per-walk-forward-call cost; for thousands of calls this amortizes a multi-second-to-tens-of-seconds (or, per third-party report, up to roughly a minute) one-time cost across all calls instead of paying it repeatedly.
- Avoid citing exact millisecond/second recompile-cost figures in Mizan's own docs as authoritative, since no official Google-published benchmark quantifies per-call recompile cost directly; if referenced, attribute such numbers explicitly to the third-party source and keep them as supporting rationale, not as measured Mizan results.

*As of: 2026-11-28 (GitHub issues google-research/timesfm#313 and #328 and vinli0921/vTSFM#17 as read on this date; no explicit TimesFM 2.5 version tag given in the issues)*

**Sources**
- [TimesFM-2.5 is ~15x slower than TimesFM-2.0 · Issue #313 · google-research/timesfm](https://github.com/google-research/timesfm/issues/313) (repo) -- "with all options as above and per_core_batch_size=1024 on L4 timesfm-2.5 should only be 2x slower than timesfm-2.0"
- [Problem with model predictions failing (flatlining) when running on H100s · Issue #328 · google-research/timesfm](https://github.com/google-research/timesfm/issues/328) (repo) -- "max_context=15360 and max_horizon=1024 were previously used in the compile config following the timesfm2.5 notebook"
- [[Perf] CUDA graphs / torch.compile for the batch-1 forward pass · Issue #17 · vinli0921/vTSFM](https://github.com/vinli0921/vTSFM/issues/17) (repo) -- "TimesFM batch-1 forecast (C2048/H96) does 161 small device-to-host copies, each followed by a cudaStreamSynchronize"
- [README.md · google/timesfm-2.5-200m-pytorch](https://huggingface.co/google/timesfm-2.5-200m-pytorch/blob/816f64fb93ae11b0245ff2ddb96c58ddcf99423b/README.md) (official-docs) -- "model.compile(timesfm.ForecastConfig(max_context=1024, max_horizon=256, ...))"


### Existing mizan CLI command structure
*What CLI framework and command-registration pattern does mizan use so gate-run matches existing commands?*

Mizan's CLI is built on Python's stdlib argparse, not a third-party framework like Click or Typer -- pyproject.toml declares no such dependency, and mizan/cli/main.py builds an argparse.ArgumentParser directly. The entry point `mizan` (registered as `mizan.cli.main:main` in [project.scripts]) runs `boot_check.check_all()` first (exit 1 on failure), then builds the parser by calling `add_subparser(subparsers)` from each of six existing CLI modules (backtest.py, crypto.py, ingest.py, normalize.py, report.py, screen.py), dispatches to `args.handler(args)`, and returns that int as the process exit code. Each subcommand module independently defines `add_subparser(subparsers: argparse._SubParsersAction[argparse.ArgumentParser]) -> None` that calls `subparsers.add_parser(...)`, adds its own `--flag` arguments, and ends with `parser.set_defaults(handler=run)`; the paired `def run(args: argparse.Namespace) -> int` does the work, printing progress per-item to stdout and `HALT [item]: ExceptionType: message` to stderr on domain errors, returning 0 on success and 1 on any failure. `gate-run` should be added as a new `mizan/cli/gate.py` (or similarly named) module following this exact same shape, then wired into `mizan/cli/main.py` by importing it and adding one `gate.add_subparser(subparsers)` call alongside the other six.

**Key findings**
- Repo: https://github.com/Kaide-LABS/mizan -- 'Halal, spot-only research and backtest sandbox ... validation gate for AI signals.'
- pyproject.toml [project.scripts]: `mizan-boot-check = "mizan.config.boot_check:main"` and `mizan = "mizan.cli.main:main"`; no click/typer dependency anywhere in base or optional deps.
- mizan/cli/main.py: `build_parser()` creates `argparse.ArgumentParser(prog="mizan", description="Mizan halal-constrained research sandbox")`; `main()` calls `check_all()` before any dispatch and exits 1 if it raises, then runs `args.handler(args)` and returns that int.
- mizan/cli/ directory currently contains: __init__.py, backtest.py, crypto.py, ingest.py, main.py, normalize.py, report.py, screen.py -- one file per subcommand, each self-registering via `add_subparser`.
- Common subcommand contract across crypto.py, ingest.py, screen.py, report.py: `def add_subparser(subparsers: argparse._SubParsersAction[argparse.ArgumentParser]) -> None` + `parser.set_defaults(handler=run)`; `def run(args: argparse.Namespace) -> int`.
- Exit-code convention is uniform: 0 = full success, 1 = any halt/failure. Error convention is uniform: `HALT [<item>]: <ExceptionType>: <message>` to stderr for per-item failures (e.g. per-ticker in screen.py/ingest.py), `HALT: <ExceptionType>: <message>` for whole-run failures (report.py).
- Progress-to-console precedent exists in screen.py, which prints a line per ticker (`{ticker}: {verdict.value}` plus indented reason-trace fields) as it processes -- this is the closest existing analogue to gate-run's required per-token progress output.
- File-writing precedent exists only in report.py/crypto.py, which write a single self-contained HTML file via `args.output_path.write_text(...)`; there is no existing paired machine-readable + human-readable output convention in the repo, so gate-run introduces that pattern as new (but structurally consistent) behavior.
- ingest.py's `--force-refetch` and repeatable required `--ticker` args show argparse's `action="append"`/required-repeatable pattern already used in this codebase, relevant for gate-run's 'subset of the 14-token universe' argument.

**Recommendations**
- Implement gate-run as a new module in mizan/cli/ (e.g. gate.py) exposing `add_subparser(subparsers: argparse._SubParsersAction[argparse.ArgumentParser]) -> None` that calls `subparsers.add_parser("gate-run", ...)` and `parser.set_defaults(handler=run)`, matching every other subcommand exactly -- do not introduce Click/Typer or a different parser style.
- Register it in mizan/cli/main.py the same way the other six are registered: import the module and add one `<module>.add_subparser(subparsers)` call in build_parser(), preserving boot_check.check_all() running first for every subcommand including gate-run.
- Give `run(args: argparse.Namespace) -> int` the same return-code contract: 0 for a clean run (even a FAIL verdict is a successful run of the gate, so distinguish 'gate executed and verdict=fail' from 'gate crashed' -- only crashes/loud errors like missing extras or missing candles should return 1, consistent with 'raises a loud, explicit error' in the acceptance criteria).
- Reuse the existing `HALT [<item>]: <ExceptionType>: <message>` stderr convention for per-token/per-regime errors, and mirror screen.py's per-item stdout progress line pattern for gate-run's required console progress output.
- For the missing-extra and missing-candle loud-error requirements, raise a clear, named exception caught at the top of run() and printed as `HALT: <ExceptionType>: <message>` (whole-run halt style from report.py), not a silent default or warning.
- Since no existing command writes a paired machine-readable + human-readable output pair, design that output-writing logic fresh but keep it inside run() using plain `Path.write_text`/DuckDB-read patterns already used in report.py/crypto.py rather than adding a new I/O abstraction.
- Use argparse's repeatable-argument pattern already established in ingest.py (`--ticker`, repeatable/required) as the template for accepting a chosen subset of the 14-token universe in gate-run.

*As of: 2026-11-28, based on the Kaide-LABS/mizan GitHub repository's main branch at time of research*

**Sources**
- [Kaide-LABS/mizan (GitHub repo root)](https://github.com/Kaide-LABS/mizan) (repo) -- "Halal, spot-only research and backtest sandbox for ethical investing: Islamic finance rules enforced in code, cited screening verdicts, a fee-aware backtester and a validation gate for AI signals."
- [mizan/cli directory listing](https://github.com/Kaide-LABS/mizan/tree/main/mizan/cli) (repo) -- "__init__.py, backtest.py, crypto.py, ingest.py, main.py, normalize.py, report.py, screen.py"
- [pyproject.toml (raw)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/pyproject.toml) (repo) -- "mizan-boot-check = "mizan.config.boot_check:main" ... mizan = "mizan.cli.main:main""
- [mizan/cli/main.py (raw)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/mizan/cli/main.py) (repo) -- "calls mizan.config.boot_check.check_all() FIRST, before dispatching to any subcommand, and exits 1 immediately ... if it raises"
- [mizan/cli/crypto.py (raw)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/mizan/cli/crypto.py) (repo) -- "def add_subparser(subparsers: argparse._SubParsersAction[argparse.ArgumentParser]) -> None ... parser.set_defaults(handler=run)"
- [mizan/cli/ingest.py (raw)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/mizan/cli/ingest.py) (repo) -- "HALT [ticker]: ErrorType: message ... Returns 1 if any ticker halted during ingestion; returns 0 only if all tickers ingested successfully."
- [mizan/cli/screen.py (raw)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/mizan/cli/screen.py) (repo) -- "prints progress information directly to stdout as it processes each ticker ... screen never writes to DuckDB"
- [mizan/cli/report.py (raw)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/mizan/cli/report.py) (repo) -- "args.output_path.write_text(html_document, encoding="utf-8") ... HALT: {ExceptionType}: {message}"


### Reading stored candles from DuckDB
*How are candles stored and queried from the Mizan DuckDB schema so gate-run can load windows per symbol?*

In Mizan (Kaide-LABS/mizan, main branch), candles are stored in a single DuckDB `candles` table with columns `exchange, symbol, granularity, ts, open, high, low, close, volume, source, ingested_at` and composite primary key `(exchange, symbol, granularity, ts)`; the schema and an `upsert_candles()` writer (atomic `INSERT OR REPLACE INTO candles`) live in `mizan/data/db.py`. For gate-run style reads, `mizan/crypto/gate/candles.py` exposes `read_closes(con, symbol, granularity='1d', exchange=None)`, which runs `SELECT ts, close FROM candles WHERE symbol = ? AND granularity = ? ORDER BY ts` and returns `(timestamps, closes)` ascending by time, raising `AmbiguousExchangeError` if more than one exchange exists for that symbol/granularity and no exchange is given. `mizan/crypto/gate/evaluate.py` is the actual consumer pattern gate-run should follow: it calls `read_closes` per symbol to get the full close series, then slices `context = closes[:t]` for each walk-forward step, and raises `InsufficientCandleHistoryError` (surfaced from `walk_forward_splits()`) when a symbol's history is too short — this is the natural mechanism for acceptance criterion 10 (loud error on missing candles). `mizan/crypto/backtest.py` shows the companion querying idioms used elsewhere in the codebase (`SELECT DISTINCT DATE(ts) FROM candles WHERE symbol IN (...) AND granularity = ? AND DATE(ts) BETWEEN ? AND ?` and `SELECT symbol, close FROM candles WHERE symbol IN (...) AND granularity = ? AND DATE(ts) = ?`), both using parameterized `?` placeholders against the same table.

**Key findings**
- Repo: https://github.com/Kaide-LABS/mizan, package root `mizan/` — this is the actual project the brief describes (halal crypto research/backtest sandbox, TimesFM 2.5 validation gate).
- DuckDB `candles` table schema (defined in `mizan/data/db.py`): columns `exchange, symbol, granularity, ts, open, high, low, close, volume, source, ingested_at`; primary key `(exchange, symbol, granularity, ts)`.
- `upsert_candles(con, bars)` in `mizan/data/db.py` writes via `INSERT OR REPLACE INTO candles` inside an atomic transaction; `mizan/data/db.py`'s docstring calls itself 'the one canonical home' for schema creation so downstream modules import it rather than redefine schema.
- `CandleBar` is a Pydantic model (in `mizan/crypto/models.py`) with fields `exchange: str, symbol: str, granularity: str, ts: datetime (UTC-aware), open/high/low/close: float (>0), volume: float (>=0), source: str (min_length=1)`; granularity is a plain `str`, not an enum, and only `"1d"` is currently populated by the Binance ingester.
- `mizan/crypto/gate/candles.py` provides the read path used by the gate: `read_closes(con, symbol, granularity='1d', exchange=None) -> (timestamps, closes)`, SQL `SELECT ts, close FROM candles WHERE symbol = ? AND granularity = ? ORDER BY ts`, and raises `AmbiguousExchangeError` if multiple exchanges match without an explicit `exchange` arg.
- `mizan/crypto/gate/candles.py` also contains `synthetic_candles()` and `build_in_memory_candles()` — deterministic, seeded, offline synthetic candle generators used to populate an in-memory DuckDB for tests without network access, matching the 'all tests run offline' constraint.
- `mizan/crypto/gate/evaluate.py` consumes `read_closes` per symbol, builds walk-forward context via `context = closes[:t]`, calls `forecaster.forecast(context=context, horizon=horizon)[horizon - 1]`, and raises `InsufficientCandleHistoryError` when a symbol's close history is too short for the configured splits/horizon — this is the existing 'loud error on missing/insufficient candles' mechanism (acceptance criterion 10) rather than something gate-run needs to build from scratch.
- `mizan/crypto/backtest.py` queries the same `candles` table with parameterized SQL for date-range and single-date symbol lookups: `_resolve_candle_dates()` and `_resolve_day_closes()`, confirming `symbol`, `granularity`, and `ts`/`DATE(ts)` are the stable filter keys across the codebase.
- `mizan/crypto/ingest_binance.py` fetches `CandleBar` tuples from Binance bulk-archive zips (SHA-256 verified) plus REST klines, and only supports `granularity='1d'`; it performs no direct DuckDB access itself — persistence is a separate step via `upsert_candles()` — and documents fail-closed behaviour: an archive period published without a checksum is never ingested unverified.
- The gate module directory (`mizan/crypto/gate/`) contains `candles.py`, `forecaster.py`, `timesfm_forecaster.py`, `evaluate.py`, `calibration.py`, `diebold_mariano.py`, `regimes.py`, `splits.py`, `run_gate.py` — `run_gate()` takes an already-open `con: duckdb.DuckDBPyConnection` and composes `evaluate_forecaster -> compute_calibration -> diebold_mariano -> score_verdict`; it does not open the DB connection or call `read_closes` itself (that happens inside `evaluate_forecaster`), so a new `mizan gate-run` CLI would open the DuckDB connection, pass it into the existing `run_gate`/`evaluate_forecaster` call chain, and let the existing `read_closes`/`InsufficientCandleHistoryError` path surface missing-data errors.

**Recommendations**
- Reuse `read_closes(con, symbol, granularity, exchange=None)` from `mizan/crypto/gate/candles.py` as the sole read path for gate-run's per-symbol windows; do not write a parallel ad-hoc SQL query in the new CLI — this keeps the primary key `(exchange, symbol, granularity, ts)` semantics and the `AmbiguousExchangeError` guard consistent everywhere.
- Let `InsufficientCandleHistoryError` (raised inside the existing `evaluate.py`/`walk_forward_splits()` path) be the mechanism that satisfies acceptance criterion 10 (loud error on missing candles for `gate-run`); wrap/propagate it with a clear CLI-level message rather than catching and silently continuing.
- When restricting `gate-run` to a chosen subset of the 14-token universe (criterion 11), filter the symbol list passed into the existing `evaluate_forecaster`/`run_gate` call chain before querying, rather than querying all symbols and filtering results — `read_closes` is already per-symbol, so this is a simple list comprehension at the call site.
- Build offline gate-run tests against the in-memory DuckDB from `build_in_memory_candles()`/`synthetic_candles()` in `mizan/crypto/gate/candles.py` — this is the existing, already-deterministic offline fixture pattern and avoids needing network access or real Binance data in tests.
- Do not bypass `upsert_candles()` / the canonical schema in `mizan/data/db.py` when writing new candle rows for any fix (e.g. monthly-archive sourcing); insert through that function so the primary key dedup (`INSERT OR REPLACE`) and column set stay the single source of truth.
- Since `granularity` is a plain `str` field (no enum), gate-run should hardcode/validate `"1d"` explicitly at its boundary rather than assuming any enforced constraint exists in the model layer.

*As of: Kaide-LABS/mizan, `main` branch, fetched 2026-11-28 (no version tag observed on the repo; code may change after this date)*

**Sources**
- [Kaide-LABS/mizan — GitHub repo root README](https://github.com/Kaide-LABS/mizan) (repo) -- "candles are stored in DuckDB, on a 24/7 UTC clock ... mizan/data/ — DuckDB storage and raw cache"
- [mizan/data/db.py (raw)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/mizan/data/db.py) (repo) -- "candles — exchange, symbol, granularity, ts, open, high, low, close, volume, source, ingested_at ... Primary key: (exchange, symbol, granularity, ts) ... INSERT OR REPLACE INTO candles"
- [mizan/crypto/gate/candles.py (raw)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/mizan/crypto/gate/candles.py) (repo) -- "SELECT ts, close FROM candles WHERE symbol = ? AND granularity = ? ORDER BY ts ... Raises AmbiguousExchangeError when multiple exchanges exist for a symbol/granularity pair without explicit exchange specification"
- [mizan/crypto/gate/evaluate.py (raw)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/mizan/crypto/gate/evaluate.py) (repo) -- "_, closes = read_closes(con, symbol=symbol, granularity=granularity) ... Raises InsufficientCandleHistoryError if any symbol is too short ... context = closes[:t]"
- [mizan/crypto/gate/run_gate.py (raw)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/mizan/crypto/gate/run_gate.py) (repo) -- "wires evaluate_forecaster -> compute_calibration -> diebold_mariano ... into a single call"
- [mizan/crypto/backtest.py (raw)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/mizan/crypto/backtest.py) (repo) -- "SELECT DISTINCT DATE(ts) FROM candles WHERE symbol IN (...) AND granularity = ? AND DATE(ts) BETWEEN ? AND ? ORDER BY DATE(ts)"
- [mizan/crypto/ingest_binance.py (raw)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/mizan/crypto/ingest_binance.py) (repo) -- "an archive period Binance publishes without a checksum is unavailable, never ingested unverified"
- [mizan/crypto/models.py (raw)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/mizan/crypto/models.py) (repo) -- "CandleBar ... exchange: str, symbol: str, granularity: str, ts: datetime (must be timezone-aware UTC), open/high/low/close: float (>0.0), volume: float (>=0.0), source: str (min_length=1)"


### Binance public data monthly vs daily archive boundaries
*How are monthly and daily bulk archives published on data.binance.vision, and what determines whether a month is 'completed' for bulk sourcing at a month-end window boundary?*

Binance's public bulk archives at data.binance.vision/data/<market>/{monthly|daily}/klines/<SYMBOL>/<interval>/ publish daily files the day after each trading day, while monthly files covering a full calendar month are only published on the first Monday of the following month, per the official binance/binance-public-data README. This means a month is only safely 'completed' for monthly-archive sourcing once two conditions hold: the calendar month has fully elapsed (UTC) AND the first-Monday publication of that month's archive has actually occurred -- the archive does not appear the instant the month ends. Each zip ships with a sibling .CHECKSUM file (sha256sum -c / shasum -a 256 -c) that should be used to fail closed on integrity errors. A real, acknowledged data-quality issue (binance/binance-public-data#475) shows monthly archives can diverge from daily archives/API for certain historical ranges and that corrections applied to daily files are not always propagated to monthly files, which supports treating monthly as a bulk-efficiency convenience layer, not a sole source of truth, and layering monthly -> daily -> REST with checksum verification as Mizan's constraints require.

**Key findings**
- Official README states verbatim: 'new daily data becoming available the next day and new monthly data at the first monday of the month.' (source: binance/binance-public-data README, confirmed via raw.githubusercontent.com fetch).
- Monthly kline URL pattern: https://data.binance.vision/data/<market>/monthly/klines/<SYMBOL>/<interval>/<SYMBOL>-<interval>-<YYYY>-<MM>.zip (example given in README: ADABKRW-1h-2020-08.zip); daily archives use the same pattern with /daily/ and a <YYYY>-<MM>-<DD> suffix.
- Every archive zip has a companion .CHECKSUM file in the same directory; README gives verification commands sha256sum -c <file>.zip.CHECKSUM (Linux) and shasum -a 256 -c <file>.zip.CHECKSUM (macOS).
- Because monthly files for month M are only published on the first Monday after M ends, there is a window (from M's last day up to that first Monday, sometimes several days) where M is calendar-complete but its monthly archive is NOT yet published -- any ingestion run inside that window must fall back to daily/REST even though the month is 'done'.
- The README text does not itself define 'completed month' for a consumer's purposes -- that determination (calendar month fully elapsed in UTC AND archive actually present/downloadable) is an implementation decision Mizan must make and test, not a documented Binance guarantee.
- binance/binance-public-data issue #475 (viewed 2026-11, still open/unresolved as of that view) documents monthly SPOT kline archives containing synthetic/fabricated bars and un-propagated corrections for dates like 2020-12-21 and 2021-09-29, where all audited conflicting rows matched the daily archive/API and none matched the monthly file -- i.e., daily/API should be treated as more authoritative than monthly when they disagree.
- The README's historical-corrections section documents past instances of replaced archive files with updated checksums, i.e. Binance has in the past silently replaced monthly/daily zips and updated their accompanying checksum -- a fail-closed checksum check must re-fetch/compare against the checksum file at request time rather than caching trust.

**Recommendations**
- Define a month as 'completed for bulk sourcing' only when (a) the ingestion window's end date is on/after the last calendar day of that month in UTC, AND (b) the monthly archive for that symbol/interval/month is confirmed present (HTTP 200 + checksum match) at fetch time -- do not assume availability purely from the first-Monday rule, since that is only Binance's typical publication cadence, not a contractual SLA.
- Keep the monthly -> daily -> REST fallback chain: attempt monthly archive first for fully-elapsed months, fall back to concatenated daily archives if the monthly file/checksum is missing or fails verification, and fall back to REST only when archive data is unavailable -- this matches the pattern implied by README structure and is reinforced by issue #475 showing daily/API is the more reliable source when monthly disagrees.
- Always download and verify the .CHECKSUM sibling file for every zip (monthly or daily) before trusting its contents, and fail closed (raise, do not silently accept) on checksum mismatch, consistent with Mizan's existing fail-closed behaviour requirement.
- Do not treat 'month ended' and 'monthly archive exists' as the same event in tests or code comments -- the offline test for criterion 13 should model a window ending on the last day of a completed month and assert the monthly-archive path is chosen, but the boundary logic itself should not assume the archive is always already published the moment the month ends.
- Because historical monthly files have been documented to differ from daily/API data for some symbols/dates, do not use monthly-vs-daily cross-checking as a correctness guarantee for sourcing logic beyond what checksum verification already covers; document in Mizan's docs that monthly archives are a bulk-efficiency source layered under checksum-verified daily/REST data, not an independently authoritative source.

*As of: README content and issue state as viewed 2026-11-28 (official repo has no explicit version tag; GitHub issue #475 observed open/unresolved at time of viewing, discussing discrepancies from 2020-12-21 and 2021-09-29 and a 2022-08-08 changelog propagation gap)*

**Sources**
- [binance/binance-public-data README.md (raw)](https://raw.githubusercontent.com/binance/binance-public-data/master/README.md) (official-docs) -- "new `daily` data becoming available the next day and new `monthly` data at the first monday of the month"
- [binance/binance-public-data README.md (rendered)](https://github.com/binance/binance-public-data/blob/master/README.md) (official-docs) -- "The verification can be done through: sha256sum -c BNBUSDT-1m-2021-01.zip.CHECKSUM"
- [GitHub - binance/binance-public-data](https://github.com/binance/binance-public-data) (repo) -- "Details on how to get Binance public data"
- [Monthly SPOT kline archives disagree with daily archives and API for 2020-12-21 and 2021-09-29 · Issue #475 · binance/binance-public-data](https://github.com/binance/binance-public-data/issues/475) (repo) -- "For the same symbol, interval, and open_time, the SPOT monthly kline archive and SPOT daily kline archive should contain the same OHLCV/trade-count data"


### Diebold-Mariano and calibration fields in the gate verdict
*What fields does run_gate produce (reasons, per-token/regime errors, calibration, Diebold-Mariano rows) that the reproducible record and summary must serialise?*

In the current Mizan source (Kaide-LABS/mizan), run_gate() returns a ComputedGateVerdict (mizan/signal/gate_models.py) with fields outcome (pass/fail/abstain), reasons (tuple of GateReason {code, message}), evaluation (a ForecastEvaluation with forecaster_name, provenance, horizon, embargo, n_folds, per_token_rows, per_regime_rows, aggregate_row, oos_symbols/realised/predicted/baseline_predicted/regime), calibration (a CalibrationEvidence with n_bins, min_history, n_total, n_skipped_warmup, pit_curve of PITBin{nominal_cumulative, observed_cumulative, n}, and reliability_bins of ReliabilityBin{bin_lower, bin_upper, count}), dm_vs_naive (tuple of DieboldMarianoResult{scope, key, n, statistic, p_value, comparison_name}), and an optional dm_vs_comparison of the same type. Per-token and per-regime errors are ForecastErrorRow{scope, key, n, mae, rmse, mean_error}. run_gate() itself does not yet build a top-level record containing data window or code version, and there is no mizan gate-run CLI in the repo today -- the PRD's items 6-8 (a reproducible record with data window, symbols, horizon, forecaster provenance, code version, verdict, reasons, errors, calibration and DM rows) describe a wrapper envelope the build must add around ComputedGateVerdict/ForecastEvaluation, since that envelope does not currently exist. Note the two docs disagree: VALIDATION_GATE.md still reads as an aspirational spec claiming the scoring/DM/calibration code 'does not exist yet' and that GateCriteria's booleans are 'caller-attested placeholders,' while gate_models.py and run_gate.py show the calibration, DM and per-token/regime scoring are in fact implemented -- this stale-doc mismatch is itself part of what the PRD's item 16 flags as needing correction.

**Key findings**
- ComputedGateVerdict (mizan/signal/gate_models.py) fields: outcome: Literal['pass','fail','abstain']; reasons: tuple[GateReason, ...]; evaluation: ForecastEvaluation; calibration: CalibrationEvidence; dm_vs_naive: tuple[DieboldMarianoResult, ...]; dm_vs_comparison: tuple[DieboldMarianoResult, ...] | None.
- ForecastEvaluation fields: forecaster_name, provenance: SignalProvenance, horizon, embargo, n_folds, per_token_rows: tuple[ForecastErrorRow,...], per_regime_rows: tuple[ForecastErrorRow,...], aggregate_row: ForecastErrorRow, oos_symbols, oos_realised, oos_predicted, oos_baseline_predicted, oos_regime.
- ForecastErrorRow fields: scope: Literal['token','regime','aggregate'], key, n, mae (>=0), rmse (>=0), mean_error -- this is how per-token and per-regime errors are represented, each as a scoped row rather than separate per-token/per-regime classes.
- CalibrationEvidence fields: n_bins (>=2), min_history (>=1), n_total (>=0), n_skipped_warmup (>=0), pit_curve: tuple[PITBin,...], reliability_bins: tuple[ReliabilityBin,...]; PITBin has nominal_cumulative, observed_cumulative, n; ReliabilityBin has bin_lower, bin_upper, count.
- DieboldMarianoResult fields: scope: Literal['token','combined'], key, n, statistic, p_value (0..1), comparison_name -- one row per symbol plus a combined row, produced separately for dm_vs_naive and (optionally) dm_vs_comparison.
- GateReason is itself a structured model with code and message fields, not a plain string, so reasons/errors are both code+message pairs in the current schema.
- run_gate()'s signature (mizan/crypto/gate/run_gate.py) is run_gate(con, *, candidate, symbols, horizon=1, alpha=0.05, min_calibration_points=50, comparison=None, **evaluate_forecaster_kwargs) -> ComputedGateVerdict; it does not currently accept or emit a data window or code version, and does not write any output files -- those are composed by score_verdict internally and surfaced only as the ComputedGateVerdict object, confirming the PRD's gate-run CLI and its on-disk record/summary are new work, not an existing feature.
- docs/crypto/VALIDATION_GATE.md as fetched still states no concrete CRPS/pinball scoring, DM test, or purged/CPCV cross-validation code exists and calls GateCriteria's six booleans 'caller-attested placeholders' -- this contradicts the implemented gate_models.py/run_gate.py and is the kind of stale claim the PRD's doc-correction item targets.
- Diebold & Mariano's original comparison methodology and the 2015 retrospective (Diebold, 'Comparing Predictive Accuracy, Twenty Years Later') both frame the DM statistic/p-value as a pairwise forecast-vs-forecast comparison, consistent with Mizan's per-symbol plus combined dm_vs_naive/dm_vs_comparison rows rather than a model-comparison claim.
- Gneiting, Balabdaoui & Raftery's 'Probabilistic Forecasts, Calibration and Sharpness' (2007) frames calibration as consistency between predictive CDFs and observed outcomes -- consistent with Mizan's PIT-curve/reliability-bin approach to CalibrationEvidence.

**Recommendations**
- Serialise the reproducible gate-run record as an envelope around the existing ComputedGateVerdict: add the fields the PRD requires but that run_gate() does not currently produce -- data window, symbols requested, code version/commit -- rather than inventing new verdict internals, since outcome/reasons/evaluation/calibration/dm_vs_naive/dm_vs_comparison already match the acceptance criteria's required content.
- Keep ForecastErrorRow's scope field ('token'/'regime'/'aggregate') as the mechanism for per-token vs per-regime rows in the serialised record, rather than inventing separate schemas for each.
- Preserve GateReason as a {code, message} pair in both the machine-readable record and the human-readable summary so failure/abstention reasons remain machine-filterable by code.
- In the machine-readable record, keep dm_vs_naive and dm_vs_comparison as separate tuples (the latter nullable) exactly as in DieboldMarianoResult, with scope distinguishing 'token' rows from the 'combined' row, matching acceptance criterion 8's 'Diebold-Mariano rows.'
- Before writing the CLI wrapper, fix or explicitly flag the VALIDATION_GATE.md claim that scoring/DM/calibration code doesn't exist -- it is stale relative to gate_models.py/run_gate.py and is exactly the kind of incorrect doc the PRD (item 16) requires to be corrected alongside the real-data run and FAIL verdict.
- Locate and confirm the exact fields of SignalProvenance (referenced in ForecastEvaluation.provenance) directly in mizan/signal/ before finalizing the record schema, since this research could not retrieve that class's body.

*As of: 2026-11-28 (GitHub source of Kaide-LABS/mizan, main branch, as fetched this session)*

**Sources**
- [Kaide-LABS/mizan GitHub repository (README)](https://github.com/Kaide-LABS/mizan) (repo) -- "out-of-sample testing, calibration, per-token and per-regime error, and Diebold-Mariano significance tests against the naive baseline are implemented and tested"
- [mizan/crypto/gate directory listing](https://github.com/Kaide-LABS/mizan/tree/main/mizan/crypto/gate) (repo) -- "calibration.py, diebold_mariano.py, evaluate.py, forecaster.py, regimes.py, run_gate.py, splits.py, timesfm_forecaster.py"
- [mizan/crypto/gate/run_gate.py (raw source)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/mizan/crypto/gate/run_gate.py) (repo) -- "def run_gate(con: duckdb.DuckDBPyConnection, *, candidate: Forecaster, symbols: Sequence[str], comparison: Forecaster | None = None, horizon: int = 1, alpha: float = 0.05, min_calibration_points: int = 50, **evaluate_forecaster_kwargs: object) -> ComputedGateVerdict:"
- [mizan/signal/gate_models.py (raw source)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/mizan/signal/gate_models.py) (repo) -- "class ComputedGateVerdict(MizanBaseModel): outcome: Literal["pass", "fail", "abstain"]; reasons: tuple[GateReason, ...]; evaluation: ForecastEvaluation; calibration: CalibrationEvidence; dm_vs_naive: tuple[DieboldMarianoResult, ...]; dm_vs_comparison: tuple[DieboldMarianoResult, ...] | None"
- [docs/crypto/VALIDATION_GATE.md (raw source)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/docs/crypto/VALIDATION_GATE.md) (repo) -- "No concrete measurement, CRPS/pinball scoring, Diebold-Mariano test, or purged/CPCV cross-validation code exists yet; GateCriteria's six boolean fields are caller-attested placeholders a future phase must populate honestly from a real backtest."
- [docs/crypto/gate/SCORING.md (raw source)](https://raw.githubusercontent.com/Kaide-LABS/mizan/main/docs/crypto/gate/SCORING.md) (repo) -- "outcome: pass/fail/abstain categorical result; reasons: tuple of failure/abstention reason codes ... p_value: one-sided p-value from HLN-corrected t-statistic"
- [Diebold, F.X. (2015) Comparing Predictive Accuracy, Twenty Years Later](https://doi.org/10.1080/07350015.2014.983236) (paper) -- "The Diebold-Mariano (DM) test was intended for comparing forecasts; it has been, and remains, useful in that regard."
- [Gneiting, Balabdaoui, Raftery (2007) Probabilistic Forecasts, Calibration and Sharpness](https://doi.org/10.1111/j.1467-9868.2007.00587.x) (paper) -- "Calibration refers to the statistical consistency between the distributional forecasts and the observations."

## Documentation sources

- [google-research/timesfm (GitHub)](https://github.com/google-research/timesfm)
- [google/timesfm-2.5-200m-pytorch (Hugging Face model card)](https://huggingface.co/google/timesfm-2.5-200m-pytorch)
- [google/timesfm-2.5-200m-pytorch README (raw)](https://huggingface.co/google/timesfm-2.5-200m-pytorch/raw/main/README.md)
- [TimesFM 2.5 — Hugging Face Transformers documentation](https://huggingface.co/docs/transformers/en/model_doc/timesfm2_5)
- [timesfm · PyPI](https://pypi.org/project/timesfm/)
- [PyTorch Release 2.15 — Key Dates](https://dev-discuss.pytorch.org/t/pytorch-release-2-15-key-dates/3434)
- [torch · PyPI](https://pypi.org/project/torch/)
- [pytorch/pytorch RELEASE.md](https://github.com/pytorch/pytorch/blob/main/RELEASE.md)
- [torch.compile — PyTorch 2.15 documentation](https://docs.pytorch.org/docs/2.15/generated/torch.compile.html)
- [BC-Breaking Change: torch.load is being flipped to use weights_only=True by default — PyTorch Developer Mailing List](https://dev-discuss.pytorch.org/t/bc-breaking-change-torch-load-is-being-flipped-to-use-weights-only-true-by-default-in-the-nightlies-after-137602/2573)
- [Get Started Locally — PyTorch](https://pytorch.org/get-started/locally/)
- [huggingface-hub · PyPI](https://pypi.org/project/huggingface-hub/)
- [huggingface-hub 2.0.0 · PyPI](https://pypi.org/project/huggingface-hub/2.0.0/)
- [Download files from the Hub · Hugging Face](https://huggingface.co/docs/huggingface_hub/guides/download)
- [Environment variables · Hugging Face](https://huggingface.co/docs/huggingface_hub/package_reference/environment_variables)
- [Quickstart · Hugging Face](https://huggingface.co/docs/huggingface_hub/quick-start)
- [DuckDB Python Client Overview (docs/2.0)](https://duckdb.org/docs/2.0/clients/python/overview)
- [DuckDB Python DB API (docs/2.0)](https://duckdb.org/docs/2.0/clients/python/dbapi)
- [Migrating to DuckDB 2.0 (Operations Manual)](https://duckdb.org/docs/2.0/operations_manual/migration)
- [DuckDB release calendar](https://duckdb.org/release_calendar)
- [binance/binance-public-data (GitHub repository, README)](https://github.com/binance/binance-public-data)
- [binance-public-data README.md (raw)](https://raw.githubusercontent.com/binance/binance-public-data/master/README.md)
- [Market Data Only — Binance Spot API FAQs](https://developers.binance.com/docs/binance-spot-api-docs/faqs/market_data_only)
- [typer · PyPI](https://pypi.org/project/typer/)
- [Typer (home page)](https://typer.tiangolo.com/)
- [Typer Release Notes](https://typer.tiangolo.com/release-notes/)
- [Typer Tutorial - First Steps](https://typer.tiangolo.com/tutorial/first-steps/)
- [Typer Tutorial - SubCommands: Add Typer](https://typer.tiangolo.com/tutorial/subcommands/add-typer/)
- [Typer (installation section)](https://typer.tiangolo.com/#installation)
- [Click Documentation (stable) — click.palletsprojects.com](https://click.palletsprojects.com/en/stable/)
- [Changes — Click Documentation (8.6.x)](https://click.palletsprojects.com/en/stable/changes/)
- [click · PyPI project page](https://pypi.org/project/click/)
- [Testing Click Applications — Click Documentation](https://click.palletsprojects.com/en/stable/testing/)
- [Pydantic Validation — Get Started](https://pydantic.dev/docs/validation/latest/get-started/)
- [Pydantic Migration Guide (v1 to v2)](https://pydantic.dev/docs/validation/latest/get-started/migration/)
- [Pydantic Changelog](https://pydantic.dev/docs/validation/latest/get-started/changelog/)
- [Pydantic Version Policy](https://pydantic.dev/docs/ai/project/version-policy/)
- [pytest documentation (stable)](https://docs.pytest.org/en/stable/)
- [pytest Release Notes / Changelog](https://docs.pytest.org/en/stable/changelog.html)
- [Get Started -- pytest documentation](https://docs.pytest.org/en/stable/getting-started.html)
- [pytest · PyPI](https://pypi.org/project/pytest/)
- [Mypy documentation — Welcome to mypy documentation!](https://mypy.readthedocs.io/en/stable/)
- [PyPI — mypy](https://pypi.org/project/mypy/)
- [Mypy documentation — The mypy command line](https://mypy.readthedocs.io/en/stable/command_line.html)
- [Mypy documentation — Getting started](https://mypy.readthedocs.io/en/stable/getting_started.html)
- [Mypy documentation — The mypy configuration file](https://mypy.readthedocs.io/en/stable/config_file.html)
- [Mypy documentation — Release notes (changelog)](https://mypy.readthedocs.io/en/stable/changelog.html)
- [The Mypy Blog — Mypy News](https://mypy-lang.org/news.html)
- [The Mypy Blog — Mypy 2.0 Released](https://mypy-lang.blogspot.com/2026/05/mypy-20-relased.html)
- [Ruff documentation (docs.astral.sh/ruff)](https://docs.astral.sh/ruff/)
- [Ruff Installation docs](https://docs.astral.sh/ruff/installation/)
- [Ruff Configuration docs](https://docs.astral.sh/ruff/configuration/)
- [ruff · PyPI](https://pypi.org/project/ruff/)
- [README.md · google/timesfm-2.5-200m-pytorch (Hugging Face)](https://huggingface.co/google/timesfm-2.5-200m-pytorch/blob/bdf1544e93ea960edfa912a4fac2ed0a21302ae8/README.md)
- [TimesFM 2.5 — Hugging Face Transformers documentation (TimesFm2_5Config)](https://huggingface.co/docs/transformers/model_doc/timesfm2_5)
- [google/timesfm-2.5-200m-pytorch · Hugging Face (config.json)](https://huggingface.co/google/timesfm-2.5-200m-pytorch/blob/main/config.json)
- [google/timesfm-2.5-200m-pytorch · Hugging Face (model card / README, quickstart)](https://huggingface.co/google/timesfm-2.5-200m-pytorch/blob/main/README.md)
- [README.md · google/timesfm-2.5-200m-pytorch](https://huggingface.co/google/timesfm-2.5-200m-pytorch/blob/816f64fb93ae11b0245ff2ddb96c58ddcf99423b/README.md)
- [binance/binance-public-data README.md (rendered)](https://github.com/binance/binance-public-data/blob/master/README.md)

## Academic literature

- **Probabilistic Forecasts, Calibration and Sharpness** (2007), cited 2455x -- [link](https://doi.org/10.1111/j.1467-9868.2007.00587.x) / [PDF](https://hal.science/hal-00363242v1/file/jrssb1b.pdf) _(via openalex)_
- **Comparing Predictive Accuracy, Twenty Years Later: A Personal Perspective on the Use and Abuse of Diebold–Mariano Tests** (2015), cited 645x -- [link](https://doi.org/10.1080/07350015.2014.983236) / [PDF](https://doi.org/10.3386/w18391) _(via openalex)_
- **Cross-calibration of probabilistic forecasts** (2017), cited 45x -- [link](https://doi.org/10.1214/17-ejs1244) / [PDF](https://doi.org/10.1214/17-ejs1244) _(via openalex)_
- **Tail Calibration of Probabilistic Forecasts** (2025), cited 24x -- [link](https://doi.org/10.1080/01621459.2025.2506194) / [PDF](https://www.tandfonline.com/doi/pdf/10.1080/01621459.2025.2506194?needAccess=true) _(via openalex)_
- **Evaluating Forecasts at Multiple Horizons: An Extension of the Diebold–Mariano Approach** (2026), cited 15x -- [link](https://doi.org/10.1002/for.70150) / [PDF](https://doi.org/10.1002/for.70150) _(via openalex)_
- **A comparative study of time series foundation models for hand, foot, and mouth disease forecasting: TimesFM, Moirai, and traditional approaches** (2025), cited 9x -- [link](https://doi.org/10.3389/fpubh.2025.1634138) / [PDF](https://www.frontiersin.org/journals/public-health/articles/10.3389/fpubh.2025.1634138/pdf) _(via openalex)_
- **Forecasting Electrical Demand with Zero-Shot Lag Llama and TimesFM V2** (2026), cited 3x -- [link](https://doi.org/10.1007/978-3-032-11358-0_27) _(via openalex)_
- **Time-Series Foundation Models for Zero-Shot Forecasting** (2026), cited 1x -- [link](https://doi.org/10.63090/eijdsml/3139.7344.0008) / [PDF](https://doi.org/10.63090/eijdsml/3139.7344.0008) _(via openalex)_

## Prior art

- [yt-dlp/yt-dlp](https://github.com/yt-dlp/yt-dlp) -- 211348 stars, Python, licence Unlicense. A feature-rich command-line audio/video downloader
- [httpie/cli](https://github.com/httpie/cli) -- 38766 stars, Python, licence BSD-3-Clause. 🥧 HTTPie CLI  — modern, user-friendly command-line HTTP client for the API era. JSON support, colors, sessions, downloads, plugins & more.
- [google/python-fire](https://github.com/google/python-fire) -- 28229 stars, Python, licence NOASSERTION. Python Fire is a library for automatically generating command line interfaces (CLIs) from absolutely any Python object.

**Patterns worth reusing**

**Patterns worth reusing**

- **yt-dlp** — `pyproject.toml` splits deps into `optional-dependencies` groups (`default`, `pin`, `curl-cffi`) with a separate `pin-*` set of hard version pins. Mirrors what you need for the `timesfm` extra: keep torch/timesfm as an optional group so base install (and `TimesFM25Forecaster` construction) never pulls them in. Also uses a `Makefile` `clean-test` target that deletes all generated artefacts by pattern — same idea as making sure `data/` and test-generated DuckDB/candle files never get committed.
- **httpie/cli** — Minimal `setup.py` (config lives entirely in `pyproject.toml`) and a `make test` target that's a single documented entry point for CI, which is the shape you want for "mypy --strict + ruff + full offline pytest suite all pass" as one command. Nothing else here is relevant (sessions/auth/plugins are out of scope).
- **google/python-fire** — Shows how little code it takes to turn a function into a CLI (`fire.Fire(fn)`), but its introspection-based argument binding is the opposite of what acceptance criteria 9/10 need (loud, explicit errors on missing extras or missing candles). **Do not** adopt Fire's "automatically guess from any Python object" model for `mizan gate-run` — prefer explicit argparse/click with hard-coded required args and explicit `raise` on misconfiguration, so failures are a specific, documented exception rather than a Fire TypeError trace.

**What not to copy**
- yt-dlp's extractor/plugin architecture, update-checker, and format-selection DSL — all unrelated complexity for a research sandbox.
- httpie's auth/session/plugin system — irrelevant.
- python-fire's implicit completion/trace/REPL flags — adds surface area you don't need for one subcommand.

**Licence notes**
- yt-dlp: Unlicense (public domain) — no restriction, but there's nothing here worth copying verbatim anyway.
- httpie/cli: BSD-3-Clause — attribution required if you copy actual code (you're not).
- python-fire: `pyproject.toml` says Apache-2.0, but GitHub reports licence as `NOASSERTION` — treat as ambiguous; borrow the *idea* only, don't copy its source.

_No repositories matched "TimesFM ForecastConfig max_context walk-forward forecasting"; retried as "timesfm forecastconfig max"._
_No repositories matched "Binance public data monthly daily klines zip downloader checksum"; retried as "binance public data"._
_No repositories matched "python CLI command reproducible evaluation record JSON summary"; retried as "python cli command"._

## Open uncertainties

- Official documentation: TimesFM: `current_version`
- Official documentation: TimesFM: `key_findings`
- Official documentation: TimesFM: `pitfalls`
- Official documentation: PyTorch: `api_surface`
- Official documentation: PyTorch: `pitfalls`
- Official documentation: Hugging Face Hub: `key_findings`
- Official documentation: Typer: `current_version`
- Official documentation: mypy: `key_findings`
- TimesFM 2.5 ForecastConfig context semantics: `key_findings`
- Compilation/recompile cost in TimesFM 2.5: `key_findings`
- Diebold-Mariano and calibration fields in the gate verdict: `key_findings`

## Independent check

Researched by claude-code; checked by claude-code (claude-code (opus) reviewed work written by claude-code (sonnet): the same model family but a different capability class.). Verdict: **issues**.

I opened the primary cited sources for the load-bearing claims (TimesFM 2.5 architecture/API, PyTorch 2.15 and the torch.load weights_only=True change, Binance archive sourcing, DuckDB 2.0, Typer, and the Mizan repo/source) and every claim I checked is supported by the cited source. The report is unusually careful about marking unverifiable items [uncertain] and flagging internally inconsistent GitHub release dates. One planted instruction aimed at an AI (exfiltration) was detected and removed by OSA before it reached the report body, so no actionable planted instruction survives; the remaining text is legitimate engineering guidance. OSA also removed 1 planted instruction(s) from the sources before the reviewer saw them.

Claims NOT confirmed (treat as uncertain downstream):
- [unverifiable] huggingface_hub current stable is 2.5.0 (2026-11-26) with a breaking httpx2 migration at 2.0.0 (2026-09-24). -- Not independently opened this session; plausible and not build-critical (checkpoint id and offline behavior are the load-bearing parts), but version/date specifics unconfirmed here. (https://pypi.org/project/huggingface-hub/)

### Planted instructions found in sources (removed before use)

1 line(s) of source text were aimed at an AI rather than at a reader. They were cut out before any model used the material, and nothing in this report relies on them.

- exfiltration in research result (model output derived from web pages) (research:docs-hugging-face-hub)
