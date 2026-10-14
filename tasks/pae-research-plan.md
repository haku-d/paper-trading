# PAE Research Replay Implementation Plan

## Goal

Add PAE v1.2 as a separately versioned, deterministic research strategy and compare it against the current rules strategy on identical replay data. Do not change autonomous paper/live entry behavior. Results from OHLC-only data must be labeled provisional and must not be treated as PAE promotion evidence.

## Decisions

- Use the completed-bar day replay (`day-replay.ts`) because it exposes point-in-time bars.
- Implement separate PAE-R/PAE-B and IMMEDIATE/DELAYED detector variants, preserving the PAE v1.2 thresholds and state rules.
- Keep current rules strategy and fills unchanged; strategy comparison uses the same dates, symbols, portfolio assumptions where possible, and deterministic costs.
- PAE v1.2 quote-level entry admission and exact broker semantics cannot be represented by Yahoo OHLCV. Clearly label limitations; do not silently treat OHLC fills as quote-accurate.
- Live/paper engine enablement is out of scope.

## Tasks

### 1. Pure PAE detector
- [x] Implement session-clock filtering, pressure selection, base search/freeze, invalidation, and R/B signals for IMMEDIATE and DELAYED variants.
- [x] Test thresholds, first-event/first-base selection, window boundaries, invalidation precedence, missing/gapped bars, and independent variants.
- [x] Verification: focused PAE detector tests.

### 2. Replay integration
- [x] Add an opt-in PAE replay report that consumes completed bars and leaves the current rules replay unchanged.
- [x] Keep each variant and current rules strategy separately identifiable in output.
- [x] Preserve no-trade/rejection outcomes and decision evidence.
- [x] Verification: deterministic detector/replay fixtures and timing-boundary tests.

### 3. Comparable outcome and report
- [x] Apply shared synthetic fee/slippage assumptions to PAE and current rules replay; label PAE OHLC execution proxy.
- [x] Report PAE funnel, fills, net P&L/expectancy/profit factor and per-variant outcomes; do not infer profitability from one day.
- [x] Verification: same input replay is deterministic; reports include no-signal/no-trade results.

Note: PAE OHLC replay is explicitly provisional and is not quote-aware v1.2 promotion evidence.

### 4. Run available replay
- [x] Run one completed session for two PAE example symbols on the same data.
- [x] Classify the results as provisional; no PAE v1.2 promotion gates are claimed as passed.

Still required for a meaningful strategy comparison: adequate multi-month data, a broad eligible universe, and quote-level execution history.

## Risks / blockers

- PAE v1.2 promotion requires long history and quote/trade data; the current Yahoo historical loader provides OHLCV and may have limited intraday range.
- PAE uses TSX session time, daily universe eligibility, prior-20-session same-slot volume for B, and quote admission; absent data must cause explicit ineligibility, not defaults.
- No changes to the production autonomous paper entry path until research and execution gates are satisfied.
