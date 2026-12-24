# Stage 1 (final)

## What was built

The research tool now gets all its price history from Binance's free public data instead of Coinbase and Kraken, which the developer could no longer reach. The old Coinbase and Kraken connections have been fully removed. The same 14 coins are still screened and tested the same way — only the source of the numbers changed. The tool now reports plainly which coins exist on Binance and for which dates, rather than quietly skipping or inventing missing data. All automated checks pass without needing an internet connection.

## What was decided

Binance was made the single price source with no fallback, because the old sources were unreachable. A trading-fee figure was set to a lower Binance rate, marked as provisional because it came from a secondary source. Older historical notes were left in place, as the plan allowed.

## What is uncertain

The stage completed. But a few things need your attention: the new fee figure should be double-checked against Binance's official page; the tool has only been tested with stand-in data, so someone should run it once against the real Binance service; one planned data-fetching shortcut was built but never actually wired in; and the religious-compliance notes still await scholarly review.
