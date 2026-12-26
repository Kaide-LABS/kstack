# Harnessify -- Attribution and third-party notices

## Deep-Research-skills (MIT) -- pattern source for the spec-phase research

- Project: **Deep-Research-skills** -- <https://github.com/Weizhena/Deep-Research-skills>
- Licence: **MIT**, `Copyright (c) 2026 Lan Zheng` (verified from the repository's `LICENSE` file on 2026-10-17;
  default branch `master`).
- What Harnessify adapted (patterns and structure, re-implemented in TypeScript; no source file is vendored):
  - the two-file outline per run -- `outline.yaml` (topic, items, execution settings) and `fields.yaml`
    (field schema) -> `src/research/outline.ts`, `src/domain/research.ts`;
  - one web-search research agent per item, batched, each writing a JSON result file ->
    `src/research/agent.ts` (`results/<item_slug>.json`);
  - the `[uncertain]` marker plus an `uncertain` array per result, and the `validate_json.py` idea -- a result
    is complete only when every field in `fields.yaml` is covered -> `src/research/validate.ts` (ported from
    Python; Harnessify has no Python dependency);
  - resume by skipping items whose JSON already validates -> `runItem` in `agent.ts`;
  - the four search modules `general-web`, `github-debug`, `stackoverflow`, `academic-papers` ->
    `src/research/modules.ts` (the upstream `chinese-tech` module is not adopted);
  - a final `report.md` compiled from the JSONs -> `src/research/report.ts`.
- What Harnessify deliberately changed: every `AskUserQuestion` stop in the upstream skills (outline confirmation,
  time range, existing-fields question, batch size, approve-next-batch) is removed. Each becomes a field of the
  baby PRD's *Research plan* (or a config default) and is settled at the lock, so research runs unattended.
  Research runs on each provider's own built-in web search/fetch rather than a skill-host tool. A
  cross-provider check of the compiled report and a mandatory official-documentation requirement are Harnessify
  additions.

The MIT licence text, as published by the upstream project:

> MIT License
>
> Copyright (c) 2026 Lan Zheng
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without
> limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
> the Software, and to permit persons to whom the Software is furnished to do so, subject to the following
> conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial
> portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
> TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL
> THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
> CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
> DEALINGS IN THE SOFTWARE.

## trim-1 (Apache-2.0) -- optional context trimmer (WS4)

- Project: **trim-1** -- <https://github.com/caveman-ai/trim-1>; weights at
  <https://huggingface.co/caveman-so/trim-1>. Licence of code and weights: **Apache-2.0** (a copy of Go's
  `math.Exp` embedded in its source is BSD-3-Clause). "Caveman" is the author's trademark.
- Harnessify does **not** vendor, bundle or redistribute it. It shells out to a `trim` binary the operator installed
  themselves (see `TRIM1_NOTES.md`); when absent, a no-op trimmer runs and the skip is logged.

## Idea sources for the spec discussion (the ambition push, `spec.discussion.push`, off by default)

The push text (`src/osa/spec-discussion-push-text.ts`) is written in our own words from the ideas below. No sentence, script, word list or example is
copied, and nothing of either project is run or shipped, so no licence notice is required; this is credit. Read on 2026-12-25.

- Project: **antialgorithm** -- <https://github.com/mankidev/antialgorithm> (commit `71e13cd`). Licence: **MIT**, `Copyright (c) 2026 mankidev`.
  - Adapted: name the obvious answer and move off it for a fact of this project; the well-known opposite is not a different answer; an escape
    that is used again becomes the new obvious answer, so the debaters' moves are compared.
  - Changed: applied to software design choices, which its own description does not name (it excludes code identifiers and choices the user
    already made, and the push keeps both out). No Python scripts, no random seed, no cross-run history: one `moves.json` per run.
- Project: **DannyMac180/skills** -- <https://github.com/DannyMac180/skills> (commit `5f9885d`). Licence: **MIT**, `Copyright (c) 2026 Dan McAteer`.
  - `move-37`: rule out the obvious answers first, one candidate per structural axis, drop weak ones, allow the plain design to win, name the
    sharpest failure and a cheap first test. Changed: no stop to ask the person. Its bar for keeping a candidate is a step change, with about ten times
    as one example; here about ten times is only a target, and the bar is "beats the plain design on something counted". Its axis "change the product
    rule or SLA" became the narrower `remove-seam`, because the push may not change what the product does.
  - `be-delusional` (which credits Lauren Tan, @poteto): push one thing that matters by an order of magnitude, never scope, with an invariant, a
    proof and an honest floor. Changed: it rewrites a prompt and stops; here the debater proposes.
  - `be-ambitious` (which credits Felix Rieseberg): deeper, not bigger; a suggestion that makes the job larger is dropped; a check that is not the
    author's own word.

## Public data sources (no keys bundled, no data redistributed)

- **arXiv API** -- <https://info.arxiv.org/help/api/> -- used within arXiv's usage guidance (one connection,
  at least 3 s between calls). arXiv content remains under each paper's own licence; Harnessify stores only metadata
  and abstracts in the run's research artifacts, with links.
- **OpenAlex** -- <https://openalex.org/> -- open scholarly metadata (CC0). Unauthenticated use shares a small
  free daily budget; an optional `OPENALEX_API_KEY` is read from the environment (see `.env.example`).
- **GitHub REST API** -- public repositories only; an optional `GITHUB_TOKEN` is read from the environment.
  Fetched READMEs/files are summarised, never copied into the build; repository licences are surfaced so
  nobody copies code under an incompatible licence.
- **Semantic Scholar Graph API** -- optional, off by default, requires the operator's own `S2_API_KEY`.
