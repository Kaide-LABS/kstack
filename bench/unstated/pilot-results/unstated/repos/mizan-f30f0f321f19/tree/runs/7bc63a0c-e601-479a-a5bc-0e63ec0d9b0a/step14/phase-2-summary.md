# Stage 2

## What was built

The scoring machine for checking a forecasting method now exists and works. It judges a forecaster honestly: testing only on data the method never saw, checking whether its stated confidence matches what actually happened, and breaking the results down coin by coin and by market mood. From this, it can produce a clear pass, fail, or "not enough evidence" verdict backed by numbers rather than opinion. All of the project's automated self-checks still pass.

## What was decided

A measure of error that treats cheap and expensive coins fairly was chosen, so a coin's price size can't distort the verdict. The machine is cautious by design: it refuses to declare a pass unless the evidence genuinely supports it, and says "not enough evidence" when data is thin. The forecasting method itself was not plugged in yet — that was deliberately left for the next stage.

## What is uncertain

The pass/fail cut-offs are sensible starting points, not values tuned against a real trading track record. One statistical shortcut assumes coins move independently, which they often don't; this is known and flagged, not yet fixed. Also, the work was reviewed by the same kind of checker that did it, so a fully independent review is still missing.
