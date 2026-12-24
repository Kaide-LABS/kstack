When I run `mizan crypto-pipeline` I get a report with little more than the final value. I want to be able to judge a run, and to limit how much goes into one token. Please add the following.

**A limit per token.** `--max-weight FRACTION` limits the share of the portfolio that any one token is given at a rebalance. The baseline gives every token the same share; with `--max-weight 0.05` no token is given more than 5%, and what is not invested stays in cash. It must be more than 0 and at most 1. Anything else is refused with a message on standard error and a non-zero exit code before anything is downloaded and before any file is written. Without the option the results are exactly as they are today.

**Performance figures.** For every run, work out:

- `final_value`: the portfolio value on the last day
- `total_return`: how much the final value is above or below the initial cash, as a fraction, so 0.1 means 10% more
- `max_drawdown`: the largest fall from an earlier high, as a positive fraction of that high, measured on the daily portfolio values; 0 if it never fell
- `max_drawdown_peak_date` and `max_drawdown_trough_date`: the day of that high and the day of the lowest point after it. Both are empty if it never fell.
- `total_costs`: what fees and slippage cost over the whole run, in money. For one rebalance that is the portfolio value just before it minus the value just after it, both at that day's closing prices.
- `rebalance_count`: how many rebalances really took place. A planned day for which there are no prices does not count.

**Where they appear.** The HTML report gets a section with the heading `Performance` that shows all of these and the limit per token (`none` if there is none), with fractions as percentages with two decimals, for example `12.34%`, and money with two decimals.

`--summary-json PATH` also writes them to a file as one JSON object, using the names above plus `max_weight`, `initial_cash`, `start_date` and `end_date`. Numbers are not rounded there, dates are written like `2026-01-31`, and anything that is empty is `null`.

If there are no trading days at all, the final value is the initial cash, the return, the drawdown, the costs and the number of rebalances are 0, and the dates are empty.

Please add tests and update the README.
