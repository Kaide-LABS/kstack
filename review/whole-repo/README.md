# Whole-repo review: working notes and test scripts

Reviewed commit: `729d347d606606509c3e3cbad4bc95de6d5ecb30` (`main`, 2026-12-24).

This folder holds the scripts and raw notes behind `docs/osa/WHOLE_REPO_REVIEW.md` (which is added last; until it exists the review is not finished).
Nothing here is product code and nothing here is run by `npm test` (the suite globs `src/**` and `bench/**` only).

- `combos/harness.ts` – drives the real pipeline with fake providers (no model, no network).
- `combos/*.ts` – the feature-combination scenarios; each prints what happened.
- `combos/results.md` – the raw output of the 28 scenarios.
- `repros/` – the repro scripts of the area reviews.
- `notes/full-suite.md` – the one full test run.
