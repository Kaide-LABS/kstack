# The blind test of the ambition push: the plan

Written and committed before the first run. The repair is the parent commit; no discussion prompt changes after the first real answer.

## Ideas

The five in `ideas.json`, different in kind: a file tool, a web page, a library, a scheduled script, a data report. None is about this repository.

## A run

- KStack's own `runSpecDiscussion` (discussion, then its spec writer). Nothing is built. No intake, no web research and no agents after the spec, so both runs of an idea get the same input.
- Input: a short PRD made from the idea and its acceptance criteria, the research stage's own "research was disabled" text, and an empty git repository.
- Two debaters and the writer, all `claude-sonnet-5-6` through the `claude` program with its present sign-in. Everything else is the KStack default; `spec.discussion.push` is the only difference between the two runs.
- Which run goes first, and which is called A, is drawn by lot. Runs are stored under random names.
- An interrupted or failed run counts as failed and is not repeated. A discussion that falls back to the one-agent spec counts as failed.

## Money

Cap: $15 at list prices, as the `claude` program reports them, for every model call started (runs, summaries, counting, and the one check that a nested call works).
A call with no reported cost is booked as $0.75. Idea 1 goes first; a further idea starts only if 1.4 times the dearest pair so far, plus $1.50 for summaries and counting, still fits. No call starts once $14 is booked.

## Summaries and counts

Made by separate `claude-sonnet-5-6` calls that see one spec at a time and are not told which run it came from; the prompts are in `judge.mjs`.
Counted, as totals with and without the push: tokens and cost; runs that reached a spec, debater plans still standing at the end and attacks that changed a plan;
claims about files or facts that do not exist; things in the spec the idea did not ask for; replies refused, fields thrown away and push fields dropped.
