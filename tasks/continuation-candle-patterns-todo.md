# Todo: Continuation Candle Pattern Family

> Source of truth: `tasks/continuation-candle-patterns-plan.md`. Keep continuation patterns separate from reversal patterns. Pattern markers and engine evidence are context only and must not directly place trades.

## Phase 1 — Contract and family separation

- [x] **Task 1: Add explicit pattern family metadata**
  - [x] Add `CandlePatternFamily = "reversal" | "continuation"` in `apps/web/lib/trading-engine/candlestick-patterns.ts`.
  - [x] Add `family: CandlePatternFamily` to `CandlePatternSignal`.
  - [x] Update every existing reversal signal constructor to emit `family: "reversal"`.
  - [x] Update existing tests to assert family where useful.
  - [x] Verify existing chart marker adapter still maps reversal signals correctly.
  - [x] Verify rules-analysis evidence still treats existing reversal signals the same way.
  - [x] Verify: `pnpm --filter web test -- candlestick-patterns`.
  - [x] Verify: `pnpm --filter web test -- rules-analysis candlestick-patterns`.
  - [x] Verify: `pnpm --filter web type-check`.

### Checkpoint A — Existing reversal behavior preserved

- [x] Existing reversal pattern tests pass.
- [x] Existing rules-analysis pattern evidence tests pass.
- [x] Existing chart marker behavior is unchanged for reversal signals.
- [x] Type-check passes after the signal contract change.

## Phase 2 — Continuation helper foundation

- [x] **Task 2: Add continuation trend and boundary helpers**
  - [x] Add primary uptrend/downtrend context helpers distinct from reversal pullback/advance helpers.
  - [x] Add pattern-window high/low helpers.
  - [x] Add breakout confirmation helpers:
    - [x] Bullish confirmation above pattern high.
    - [x] Bearish confirmation below pattern low.
    - [x] Optional finalized-close confirmation mode if needed.
  - [x] Add active/latest-bar watch-only handling for continuation signals.
  - [x] Add tests for trend context, pattern high/low, and confirmation helpers.
  - [x] Verify: `pnpm --filter web test -- candlestick-patterns`.
  - [x] Verify: `pnpm --filter web type-check`.

- [x] **Task 3: Add gap and midpoint helpers**
  - [x] Add gap-up and gap-down detection helpers.
  - [x] Add gap-preserved / gap-filled checks.
  - [x] Add midpoint boundary checks for Piercing Line vs Thrusting Line separation.
  - [x] Add near-prior-low and slight-body-penetration helpers for On Neck / In Neck.
  - [x] Add negative tests for malformed bars, zero-range bars, and insufficient warmup bars.
  - [x] Verify: `pnpm --filter web test -- candlestick-patterns`.
  - [x] Verify: `pnpm --filter web type-check`.

### Checkpoint B — Continuation primitives ready

- [x] Helper tests cover trend context, gap semantics, midpoint semantics, and confirmation semantics.
- [x] Helpers are pure and reusable outside React.
- [x] Existing reversal detections still pass.
- [x] Type-check passes.

## Phase 3 — Implement v1 continuation detectors

- [x] **Task 4: Implement three-method continuation family**
  - [x] Add `rising_three_methods` to `CandlePatternId`.
  - [x] Add `falling_three_methods` to `CandlePatternId`.
  - [x] Add `mat_hold` to `CandlePatternId`.
  - [x] Require `rising_three_methods` and `mat_hold` to have primary uptrend context.
  - [x] Require `falling_three_methods` to have primary downtrend context.
  - [x] Require small internal pause candles to stay meaningfully inside the first long candle's range/body as appropriate.
  - [x] Require bullish continuation confirmation above pattern high.
  - [x] Require bearish continuation confirmation below pattern low.
  - [x] Emit `family: "continuation"` on all signals.
  - [x] Include reasons and numeric evidence on each signal.
  - [x] Add positive and negative tests.
  - [x] Verify: `pnpm --filter web test -- candlestick-patterns`.
  - [x] Verify: `pnpm --filter web type-check`.

- [x] **Task 5: Implement gap continuation family**
  - [x] Add `upside_tasuki_gap` to `CandlePatternId`.
  - [x] Add `downside_tasuki_gap` to `CandlePatternId`.
  - [x] Add `upside_gap_three_methods` to `CandlePatternId`.
  - [x] Add `downside_gap_three_methods` to `CandlePatternId`.
  - [x] Require upside variants to have primary uptrend context.
  - [x] Require downside variants to have primary downtrend context.
  - [x] Require explicit gap direction and gap-preservation evidence.
  - [x] Require bullish continuation confirmation above pattern high.
  - [x] Require bearish continuation confirmation below pattern low.
  - [x] Emit `family: "continuation"` on all signals.
  - [x] Include reasons and numeric evidence on each signal.
  - [x] Add positive and negative tests.
  - [x] Verify: `pnpm --filter web test -- candlestick-patterns`.
  - [x] Verify: `pnpm --filter web type-check`.

- [x] **Task 6: Implement bearish weak-response continuation family**
  - [x] Add `on_neck_line` to `CandlePatternId`.
  - [x] Add `in_neck_line` to `CandlePatternId`.
  - [x] Add `thrusting_line` to `CandlePatternId`.
  - [x] Require primary downtrend context.
  - [x] Ensure On Neck / In Neck / Thrusting Line are mutually exclusive where thresholds overlap.
  - [x] Ensure Thrusting Line is mutually exclusive with `piercing_line` by using the prior bearish candle midpoint boundary.
  - [x] Require bearish continuation confirmation below pattern low before confirmed/strong status.
  - [x] Emit bearish `role: "warning"` or `role: "exit"` for long-biased behavior, not short-entry semantics.
  - [x] Emit `family: "continuation"` on all signals.
  - [x] Include reasons and numeric evidence on each signal.
  - [x] Add positive and negative tests.
  - [x] Verify: `pnpm --filter web test -- candlestick-patterns`.
  - [x] Verify: `pnpm --filter web type-check`.

### Checkpoint C — Pure continuation detector MVP

- [x] All v1 continuation patterns have positive tests.
- [x] All v1 continuation patterns have negative/noise tests.
- [x] Confirmation above pattern high / below pattern low is covered.
- [x] Active latest-bar continuation signals are watch-only unless finalized confirmation is available.
- [x] Reversal and continuation signals sort deterministically by time, priority, confidence, and id.
- [x] Type-check passes.

## Phase 4 — Conflict and regression coverage

- [x] **Task 7: Add explicit conflict-regression tests**
  - [x] Prove `thrusting_line` does not also emit `piercing_line` for the same two-candle sequence.
  - [x] Prove `piercing_line` does not also emit `thrusting_line` when the close is above the midpoint threshold.
  - [x] Prove `on_neck_line` and `in_neck_line` do not emit bullish reversal signals by accident.
  - [x] Prove deferred `three_line_strike` is not detected in v1.
  - [x] Prove existing `three_white_soldiers` and `three_black_crows` remain reversal-family signals only.
  - [x] Verify same-bar collisions involving reversal and continuation signals sort deterministically.
  - [x] Verify: `pnpm --filter web test -- candlestick-patterns`.
  - [x] Verify: `pnpm --filter web type-check`.

### Checkpoint D — No unintended reversal/continuation conflicts

- [x] Known overlap cases are covered by regression tests.
- [x] Existing reversal behavior remains stable.
- [x] Deferred patterns do not accidentally appear.
- [x] Type-check passes.

## Phase 5 — Chart markers and controls

- [x] **Task 8: Add continuation marker mapping**
  - [x] Update the marker adapter to distinguish `family: "continuation"` from `family: "reversal"`.
  - [x] Map bullish continuation markers below bars.
  - [x] Map bearish continuation warnings above bars.
  - [x] Keep labels short for dense intraday charts, e.g. `R3M`, `F3M`, `Mat`, `Tasuki`, `Neck`, `Thrust`.
  - [x] Preserve existing collision collapse rules, or update priority explicitly for mixed reversal/continuation collisions.
  - [x] Verify: `pnpm --filter web test -- candlestick-patterns`.
  - [x] Verify: `pnpm --filter web type-check`.

- [x] **Task 9: Add continuation marker controls**
  - [x] Add `showContinuationCandlePatterns?: boolean` prop if using separate controls.
  - [x] Add `onShowContinuationCandlePatternsChange?: (show: boolean) => void` prop if controlled behavior is needed.
  - [x] Add uncontrolled internal state when the prop is omitted.
  - [x] Add `Continuation candle patterns` checkbox in the Indicators dropdown.
  - [x] Ensure existing `Reversal candle patterns` checkbox controls only reversal-family markers.
  - [x] If choosing a single broad control instead, intentionally rename UI copy to `Candle pattern markers` and update legend text.
  - [x] Verify controlled and uncontrolled behavior.
  - [x] Verify markers clear correctly when only continuation markers are disabled.
  - [x] Verify: `pnpm --filter web type-check`.

### Checkpoint E — Chart integration

- [x] Reversal and continuation markers can be toggled independently, or the UI is intentionally renamed to a broad candle-pattern control.
- [x] Markers render, update, and clear correctly.
- [x] Same-bar mixed-family collisions remain readable.
- [x] Existing candles, volume, SMA, resizing, range controls, interval controls, and realtime status still work.
- [ ] Manual browser check passes.

## Phase 6 — Trading-engine evidence integration

- [x] **Task 10: Add continuation evidence to rules analysis**
  - [x] Add continuation signals to `RulesBasedDecisionEvidence` or nearby candle-pattern evidence without breaking reversal evidence.
  - [x] Let confirmed/strong bullish continuation patterns support `pullback_in_trend`, `breakout_retest`, and momentum-continuation explanations/scoring only when those setups already have independent evidence.
  - [x] Let bearish continuation patterns surface as exit/avoid-long warnings.
  - [x] Keep continuation evidence from creating triggered setups by itself.
  - [x] Prove continuation patterns cannot bypass hard gates, quality gates, or risk checks.
  - [x] Add rules-analysis tests for bullish continuation support.
  - [x] Add rules-analysis tests for bearish continuation warnings.
  - [x] Verify: `pnpm --filter web test -- rules-analysis candlestick-patterns`.
  - [x] Verify: `pnpm --filter web type-check`.

### Checkpoint F — Engine evidence integration

- [x] Continuation pattern evidence appears in analysis decisions.
- [x] Bullish continuation can improve explanation/scoring only inside existing setup context.
- [x] Bearish continuation appears as exit/avoid-long warning evidence.
- [x] Continuation patterns cannot create triggered setups by themselves.
- [x] Rules-analysis and pattern tests pass.

## Deferred continuation pattern families

- [ ] Three-Line Strike.
- [ ] Separating Lines.
- [ ] Side-by-Side White Lines.

## Excluded from v1 unless future evidence supports them

- [ ] Any continuation marker that requires unreliable intraday gap semantics without sufficient volume/session context.
- [ ] Any short-entry automation based solely on bearish continuation candles.
