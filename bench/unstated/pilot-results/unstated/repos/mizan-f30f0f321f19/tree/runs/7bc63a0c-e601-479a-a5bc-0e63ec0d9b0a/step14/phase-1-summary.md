# Stage 1

## What was built

The honest scoring machine now exists. It can take a forecasting method and test it only on data it was never shown, measure how well it did coin by coin, and sort results by whether the market was calm or stormy and trending up or down. There are also two simple "dumb" forecasters to measure against, and a large set of automatic checks (over 600) that all pass. None of this existed before — previously the quality of a forecast was just a written claim.

## What was decided

The machine was built in two halves by two workers, then checked by a third, so no single pass went unreviewed — to catch mistakes early. Google's actual forecaster was deliberately left for a later stage, so the scoring machine could be proven trustworthy on its own first.

## What is uncertain

This stage finished cleanly, but it is only the foundation. Three important fairness checks are still missing and planned for the next stage. The pass/fail thresholds are sensible guesses, not yet tuned against real trading history. Also, one reviewer ended up checking work done by the same kind of worker — worth a second look later.
