# Paper fill realism

The sandbox fill engine is intentionally conservative and paper-only. It is used for manual sandbox orders today and will later be reused by autonomous paper execution after the remaining safety checkpoints pass.

## Supported combinations

- `MARKET`, `LIMIT`, `STOP`, and `STOP_LIMIT` orders.
- `DAY` and `GTC` time-in-force values for supported order types.
- Long-side buy/sell lifecycle used by the current paper mandate.

## Explicitly rejected combinations

The sandbox engine now rejects these combinations instead of approximating them silently:

- `IOC`
- `FOK`
- `extendedHours: true`
- `TRAILING_STOP`

This is a compatibility change for manual paper orders: previously trailing stops could be approximated using `trailPrice`; now they fail closed with `REJECTED` status and a status message. IOC/FOK/extended-hours paper orders are also rejected because the simulator does not yet model their execution semantics.

## Fill price model

- Market buys use `askPrice` when available; otherwise they fall back to last price.
- Market sells use `bidPrice` when available; otherwise they fall back to last price.
- Limit orders fill only when the executable side of the quote crosses the limit.
- Stop orders fill at the current executable side of the quote, so adverse stop gaps are reflected instead of filling at the stop price.
- Stop-limit orders require both the stop trigger and limit reachability.

## Slippage, fees, and liquidity

- Account-level `slippageBps` still applies to sandbox market and pending-order fills.
- Additional participation slippage is added when an order is large enough relative to reported quote volume.
- Commission is simulated as CAD/USD 0.01 per share with a 1.00 minimum for market/pending simulator fills.
- Fills are volume-constrained to at most 2% of the quote's reported volume per fill cycle.
- If only a partial quantity can fill, the order moves to `PARTIALLY_FILLED`; remaining quantity stays open for later monitor cycles.

## Latency metadata

Filled orders receive a `statusMessage` containing simulated decision/submission latency metadata and observed submission-to-fill latency. This is not yet a full event stream; Task 24 will add structured observability.
