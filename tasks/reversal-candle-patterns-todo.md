# Todo: Reversal Candle Pattern Markers

> Source of truth: `tasks/reversal-candle-patterns-plan.md`. Keep pattern detection pure; chart markers are display/evidence only and must not directly place trades.

## Phase 1 — Pure detector foundation

- [x] **Task 1: Define pattern contract and thresholds**
  - [x] Add `apps/web/lib/trading-engine/candlestick-patterns.ts`.
  - [x] Export `CandlePatternId`, `CandlePatternSignal`, and `DetectCandlestickPatternsOptions`.
  - [x] Centralize defaults for doji/body/wick/trend/confirmation thresholds.
  - [x] Ensure detector module has no React or chart-library imports.
  - [x] Verify: `pnpm --filter web type-check`.

- [x] **Task 2: Implement candle metric helpers**
  - [x] Body size, midpoint, range, upper wick, lower wick helpers.
  - [x] Bullish/bearish/doji classification helpers.
  - [x] Prior decline/advance trend-context helpers.
  - [x] Safe handling for zero-range/malformed bars.
  - [x] Add tests in `apps/web/lib/trading-engine/__tests__/candlestick-patterns.test.ts`.
  - [x] Verify: `pnpm --filter web test -- candlestick-patterns`.
  - [x] Verify: `pnpm --filter web type-check`.

- [x] **Task 3: Implement v1 single- and two-candle patterns**
  - [x] Hammer.
  - [x] Inverted hammer.
  - [x] Shooting star.
  - [x] Hanging man.
  - [x] Bullish engulfing.
  - [x] Bearish engulfing.
  - [x] Piercing line.
  - [x] Dark cloud cover.
  - [x] Doji star.
  - [x] Require bullish patterns to have prior decline/pullback context.
  - [x] Require bearish patterns to have prior advance/extension context.
  - [x] Treat active/latest single-candle signals as provisional/watch unless confirmed.
  - [x] Include reasons and numeric evidence on each signal.
  - [x] Verify: `pnpm --filter web test -- candlestick-patterns`.
  - [x] Verify: `pnpm --filter web type-check`.

- [x] **Task 4: Implement v1 three-candle confirmation patterns**
  - [x] Morning star.
  - [x] Morning doji star as a morning-star variant.
  - [x] Evening star.
  - [x] Evening doji star as an evening-star variant.
  - [x] Three white soldiers.
  - [x] Three black crows.
  - [x] Three inside up.
  - [x] Three inside down.
  - [x] Three outside up.
  - [x] Three outside down.
  - [x] Ensure insufficient warmup bars produce no false signals.
  - [x] Land multi-candle signals on the final confirming candle.
  - [x] Sort overlapping signals deterministically by time, priority, then id.
  - [x] Verify: `pnpm --filter web test -- candlestick-patterns`.
  - [x] Verify: `pnpm --filter web type-check`.

### Checkpoint A — Detector foundation

- [x] Pattern detector has comprehensive positive/negative tests.
- [x] Detector is pure and reusable outside React.
- [x] Type-check passes.
- [x] No chart/UI behavior has changed yet.

## Phase 2 — Chart markers

- [x] **Task 5: Add chart marker adapter**
  - [x] Verify lightweight-charts v5 marker API for installed `^5.2.0`.
  - [x] Add marker adapter in `CandlestickChart.tsx` or `apps/web/components/market/candlestick-pattern-markers.ts`.
  - [x] Map bullish entry candidates below bars.
  - [x] Map bearish exit/warning signals above bars.
  - [x] Map neutral doji warnings with non-alarming styling.
  - [x] Collapse same-bar collisions to one visible marker by priority.
  - [x] Keep marker labels short for dense intraday charts.
  - [x] Verify: `pnpm --filter web test -- candlestick-patterns`.
  - [x] Verify: `pnpm --filter web type-check`.

- [x] **Task 6: Render pattern markers in `CandlestickChart.tsx`**
  - [x] Add marker refs/lifecycle management.
  - [x] Compute pattern signals from `realtimeBars` with `React.useMemo`.
  - [x] Apply markers when enabled.
  - [x] Clear markers when disabled.
  - [x] Recompute markers on live quote/bar updates without accumulating stale markers.
  - [x] Clean up marker resources when chart is removed.
  - [x] Confirm candles, volume, SMA, resizing, range controls, interval controls, and realtime status still work.
  - [x] Verify: `pnpm --filter web type-check`.
  - [x] Manual browser check: toggle markers on/off and inspect live/provisional behavior.

- [x] **Task 7: Add indicator control and public props**
  - [x] Add `showCandlePatterns?: boolean` prop.
  - [x] Add `onShowCandlePatternsChange?: (show: boolean) => void` prop.
  - [x] Add uncontrolled internal state when prop is omitted.
  - [x] Add `Reversal candle patterns` checkbox in the Indicators dropdown.
  - [x] Add compact legend text/icon when `showIndicatorControls={false}`.
  - [x] Verify controlled and uncontrolled behavior.
  - [x] Verify: `pnpm --filter web type-check`.

### Checkpoint B — Chart MVP

- [x] Markers render, update, and clear correctly.
- [x] Existing chart features still work.
- [x] Toggle behavior works in controlled and uncontrolled modes.
- [x] Manual browser check passes.

## Phase 3 — Optional polish and engine evidence

- [x] **Task 8: Optional hover/details integration**
  - [x] Decide whether to add `onHoverPatternSignalsChange` or defer external details. Deferred for now to avoid public API churn before the chart MVP manual check.
  - [ ] If implemented, return pattern label, direction, strength, confidence, reasons, and evidence for hovered candle.
  - [x] Keep existing `onHoverBarChange` backward compatible.
  - [x] Verify: `pnpm --filter web type-check`.
  - [ ] Manual browser hover check.

- [x] **Task 9: Integrate with trading-engine evidence after chart MVP**
  - [x] Add candle pattern evidence to `RulesBasedDecisionEvidence` or nearby setup evidence.
  - [x] Let confirmed/strong bullish patterns support `pullback_in_trend`, `vwap_reclaim`, and `breakout_retest` explanations/scoring.
  - [x] Let bearish patterns surface as exit warnings for future exit-management UI.
  - [x] Prove patterns cannot bypass hard gates, quality gates, or risk checks.
  - [x] Verify: `pnpm --filter web test -- rules-analysis candlestick-patterns`.
  - [x] Verify: `pnpm --filter web type-check`.

### Checkpoint C — Engine evidence integration

- [x] Pattern evidence appears in analysis decisions.
- [x] Patterns can improve explanation/scoring but cannot bypass hard gates.
- [x] Rules-analysis and pattern tests pass.

## Deferred pattern families

- [ ] Raw harami / harami cross.
- [ ] Abandoned baby.
- [ ] Upside gap two crows / two crows.
- [ ] Meeting lines.
- [ ] Belt hold.
- [ ] Advance block / deliberation.
- [ ] Identical three crows.
- [ ] Breakaway.
- [ ] Stick sandwich.
- [ ] Kicking.
- [ ] Homing pigeon.
- [ ] Ladder bottom.
- [ ] Matching low.

## Excluded from v1 unless future evidence supports them

- [ ] Tri star.
- [ ] Unique three river.
- [ ] Three stars in the south.
- [ ] Concealing baby swallow.
