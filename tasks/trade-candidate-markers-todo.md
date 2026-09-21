# Todo: Trade Candidate IN/OUT Markers

> Source of truth: `tasks/trade-candidate-markers-plan.md`. Chart markers should show simple `IN`/`OUT` candidates, while advanced source configuration belongs on a future settings page. Signals are evidence-only and must not directly place trades.

## Phase 1 — Pure candidate detector foundation

- [x] **Task 1: Define trade candidate signal contract**
  - [x] Add `apps/web/lib/trading-engine/trade-candidate-markers.ts`.
  - [x] Export `TradeCandidateMarkerId`.
  - [x] Export `TradeCandidateSignal`.
  - [x] Export `DetectTradeCandidateSignalsOptions`.
  - [x] Add conservative defaults for lookback, compression, close-location, range-expansion, volume-expansion, RVOL, and SMA period thresholds.
  - [x] Keep module pure: no React or chart-library imports.
  - [x] Verify: `pnpm --filter web type-check`.

- [x] **Task 2: Implement candidate metric helpers**
  - [x] Add bar normalization/sorting and malformed-bar filtering.
  - [x] Add candle range and close-location helpers.
  - [x] Add local high/low helpers over configurable lookback.
  - [x] Add average range and range-expansion-ratio helpers.
  - [x] Add average volume and volume-expansion-ratio helpers.
  - [x] Add VWAP helper.
  - [x] Add SMA helper and simple SMA slope helper.
  - [x] Add compression helper for prior N-candle base/range.
  - [x] Add tests in `apps/web/lib/trading-engine/__tests__/trade-candidate-markers.test.ts`.
  - [x] Verify: `pnpm --filter web test -- trade-candidate-markers`.
  - [x] Verify: `pnpm --filter web type-check`.

### Checkpoint A — Candidate detector foundation

- [x] Contract is typed and pure.
- [x] Metric helpers are tested.
- [x] Malformed and zero-range bars are handled safely.
- [x] Type-check passes.

## Phase 2 — IN candidate rules

- [x] **Task 3: Implement breakout candidate detection**
  - [x] Detect bullish close above prior local high.
  - [x] Require bullish candle.
  - [x] Require strong close location.
  - [x] Add optional volume/range evidence to confidence.
  - [x] Emit `direction: "in"` with `id: "breakout_candidate"`.
  - [x] Include reasons and numeric evidence.
  - [x] Add positive/negative tests.
  - [x] Verify: `pnpm --filter web test -- trade-candidate-markers`.

- [x] **Task 4: Implement momentum breakout detection**
  - [x] Detect 2–3 candle higher-close push.
  - [x] Require at least 2 bullish candles in the recent window.
  - [x] Require recent local high break.
  - [x] Require either range expansion or constructive close location.
  - [x] Boost confidence with volume expansion/RVOL.
  - [x] Emit `direction: "in"` with `id: "momentum_breakout"`.
  - [x] Add KEEL.TO-like base → breakout fixture test.
  - [x] Verify: `pnpm --filter web test -- trade-candidate-markers`.

- [x] **Task 5: Implement range expansion detection**
  - [x] Detect prior compressed/base range.
  - [x] Require current range >= average prior range * threshold.
  - [x] Require close above compressed range high.
  - [x] Require upper-range close.
  - [x] Emit `direction: "in"` with `id: "range_expansion"`.
  - [x] Add tests for true expansion vs noisy wide candles.
  - [x] Verify: `pnpm --filter web test -- trade-candidate-markers`.

- [x] **Task 6: Implement VWAP and SMA reclaim detection**
  - [x] Detect previous close <= VWAP and current close > VWAP.
  - [x] Detect previous close <= SMA and current close > SMA.
  - [x] Require bullish candle.
  - [x] Include reclaim distance and trend evidence.
  - [x] Emit `direction: "in"` with `id: "vwap_reclaim"` and `id: "sma_reclaim"`.
  - [x] Add tests for reclaim vs already-above/watch state.
  - [x] Verify: `pnpm --filter web test -- trade-candidate-markers`.

- [x] **Task 7: Add volume expansion as confidence evidence**
  - [x] Add `volume_expansion` evidence to candidate signals when volume confirms the move.
  - [x] Avoid standalone `IN` markers from volume alone unless paired with price action.
  - [x] Add tests proving high volume alone does not create an `IN` signal.
  - [x] Verify: `pnpm --filter web test -- trade-candidate-markers`.
  - [x] Verify: `pnpm --filter web type-check`.

### Checkpoint B — IN candidate MVP

- [x] Breakout candidate tests pass.
- [x] Momentum breakout tests pass, including KEEL.TO-like fixture.
- [x] Range expansion tests pass.
- [x] VWAP/SMA reclaim tests pass.
- [x] Volume expansion boosts confidence but does not stand alone.
- [x] Type-check passes.

## Phase 3 — OUT candidate rules

- [x] **Task 8: Bridge confirmed bearish candle patterns into OUT candidates**
  - [x] Convert confirmed/strong bearish candle-pattern exits into `direction: "out"` trade candidate signals.
  - [x] Keep watch-only bearish candle warnings hidden by default.
  - [x] Preserve source pattern ID in evidence.
  - [x] Add tests for bearish reversal and bearish continuation pattern sources.
  - [x] Verify: `pnpm --filter web test -- trade-candidate-markers candlestick-patterns`.

- [x] **Task 9: Implement failed breakout / support-loss OUT candidates**
  - [x] Detect close back below prior breakout/local support level after bullish candidate context.
  - [x] Detect bearish range expansion below recent support.
  - [x] Avoid repeated OUT spam on every down candle.
  - [x] Add tests for conservative OUT behavior.
  - [x] Verify: `pnpm --filter web test -- trade-candidate-markers`.

- [x] **Task 10: Implement VWAP/SMA loss OUT candidates**
  - [x] Detect bearish close below VWAP after price was above VWAP.
  - [x] Detect bearish close below SMA after price was above SMA.
  - [x] Require meaningful body/range or volume confirmation.
  - [x] Add tests for normal pullbacks that should not emit OUT.
  - [x] Verify: `pnpm --filter web test -- trade-candidate-markers`.
  - [x] Verify: `pnpm --filter web type-check`.

### Checkpoint C — OUT candidate MVP

- [x] Bearish candle patterns can become `OUT` candidate sources.
- [x] Failed breakout/support-loss OUT tests pass.
- [x] VWAP/SMA loss OUT tests pass.
- [x] OUT markers are conservative and do not spam normal pullbacks.
- [x] Type-check passes.

## Phase 4 — Chart adapter and UI integration

- [x] **Task 11: Add trade candidate chart marker adapter**
  - [x] Add `apps/web/components/market/trade-candidate-markers.ts` or replace the old chart-facing candle marker adapter.
  - [x] Map `direction: "in"` to green `IN` marker below bar.
  - [x] Map `direction: "out"` to red `OUT` marker above bar.
  - [x] Collapse same-bar collisions by priority.
  - [x] Add adapter tests.
  - [x] Verify: `pnpm --filter web test -- trade-candidate-markers`.

- [x] **Task 12: Wire trade candidates into `CandlestickChart.tsx`**
  - [x] Compute `detectTradeCandidateSignals(realtimeBars, ...)` with `React.useMemo`.
  - [x] Use trade candidate markers instead of raw candlestick-pattern markers for normal chart markers.
  - [x] Keep the chart dropdown simple: `Trade candidates` or `Candle trade candidates`.
  - [x] Keep existing advanced ID/source props internal-compatible for future settings page if needed.
  - [x] Verify markers update/clear on realtime bar updates.
  - [x] Verify: `pnpm --filter web type-check`.

- [x] **Task 13: Remove chart-facing pattern-name clutter**
  - [x] Ensure the chart does not expose a list of every candlestick pattern.
  - [x] Ensure marker text is only `IN` / `OUT`.
  - [x] Keep detailed candidate source data available in signal evidence for future hover/details.
  - [x] Verify marker count remains visually manageable on dense intraday charts.
  - [x] Verify: `pnpm --filter web type-check`.

### Checkpoint D — Chart integration

- [x] Chart displays simple `IN`/`OUT` markers only.
- [x] Marker count is not overwhelming.
- [x] Existing chart features still work: candles, volume, SMA, resizing, range controls, interval controls, realtime status.
- [x] Type-check passes.
- [ ] Manual browser check passes.

## Phase 5 — Settings-page readiness and documentation

- [x] **Task 14: Add settings-ready configuration types**
  - [x] Define a serializable trade-candidate configuration type.
  - [x] Include enabled signal IDs and threshold overrides.
  - [x] Keep defaults conservative.
  - [x] Do not build full settings UI unless separately scoped.
  - [x] Verify: `pnpm --filter web type-check`.

- [x] **Task 15: Document thresholds and behavior**
  - [x] Document default detection sources and thresholds.
  - [x] Document that `IN`/`OUT` are candidate markers, not trade orders.
  - [x] Add manual validation notes for KEEL.TO Sept 16 5m.
  - [x] Verify docs reference the new detector, not only candlestick patterns.

### Checkpoint E — Ready for advanced settings

- [x] Configuration is serializable and settings-page ready.
- [x] Defaults remain conservative.
- [x] Documentation explains candidate marker meaning clearly.
- [x] Manual validation notes are recorded.

## Deferred work

- [ ] Full advanced settings page UI.
- [ ] Hover/details panel showing internal reasons/evidence for each `IN`/`OUT` marker.
- [ ] Backtest evaluation of candidate-marker precision/recall.
- [ ] Autonomous order placement from markers.
- [ ] Full exit-management integration beyond conservative `OUT` candidates.
