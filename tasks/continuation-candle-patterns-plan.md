# Implementation Plan: Continuation Candle Pattern Family

## Overview

Add a separate continuation candle pattern family to the existing candlestick-pattern infrastructure. Continuation patterns should identify pauses, weak countertrend reactions, and gap-hold structures that suggest the existing trend may resume. They must remain **evidence and chart context only**: they should not directly place trades, bypass hard gates, or replace existing setup/risk logic.

This work is intentionally separate from `tasks/reversal-candle-patterns-plan.md`. Reversal patterns answer "is the prior move reversing?" Continuation patterns answer "is the current trend likely resuming after a pause?"

## Current Codebase Context

Verified context from the reversal work:

- `apps/web/lib/trading-engine/candlestick-patterns.ts` already exports a pure detector contract with `CandlePatternId`, `CandlePatternSignal`, and `DetectCandlestickPatternsOptions`.
- `CandlestickChart.tsx` can render candle pattern markers through a chart marker adapter.
- `rules-analysis.ts` already consumes candle pattern evidence without letting it bypass hard gates, quality gates, or risk checks.
- Current UI copy/todo refers to **Reversal candle patterns**, so continuation patterns should not be silently folded into that label without renaming or adding a separate toggle.

## Product Semantics

Continuation patterns should be interpreted as trend-resumption evidence:

| Family | Required context | Meaning |
|---|---|---|
| Bullish continuation | Existing uptrend, followed by pause/pullback/gap hold | Uptrend may resume |
| Bearish continuation | Existing downtrend, followed by pause/bounce/gap hold | Downtrend may resume |

For long-biased or long-only flows:

- Bullish continuation can support entry/add-on/explanation quality.
- Bearish continuation should generally be an exit/avoid-long warning, not a short entry unless short trading is explicitly supported later.

## Pattern Selection

### Ship in v1: practical continuation patterns

These are selected because they are explainable, relatively common, and can be numerically defined with trend/gap/pattern-boundary confirmation.

| Pattern | Direction | Why include | Chart/engine use |
|---|---|---|---|
| Rising Three Methods | Bullish | Classic pause-inside-uptrend structure; easy to explain | Long continuation candidate after breakout above pattern high |
| Falling Three Methods | Bearish | Bearish analogue; useful avoid-long/exit warning | Bearish continuation warning after breakdown below pattern low |
| Mat Hold | Bullish | Stronger bullish continuation variant with early gap/hold behavior | Strong bullish continuation evidence if breakout confirms |
| Upside Tasuki Gap | Bullish | Buyers defend an upside gap; useful on daily/high-volume bars | Bullish continuation watch/confirmed marker |
| Downside Tasuki Gap | Bearish | Sellers defend a downside gap | Bearish continuation warning |
| Upside Gap Three Methods | Bullish | Gap remains constructive despite partial fill | Bullish continuation evidence |
| Downside Gap Three Methods | Bearish | Downside gap remains constructive for sellers | Bearish continuation warning |
| On Neck Line | Bearish | Weak bullish response after selloff; downside may resume | Bearish continuation warning |
| In Neck Line | Bearish | Slightly stronger but still weak bullish response | Bearish continuation warning |
| Thrusting Line | Bearish | Bullish response fails below midpoint; important distinction from Piercing Line | Bearish continuation warning; mutually exclusive with Piercing Line |

### Defer from v1

| Pattern | Decision | Rationale |
|---|---|---|
| Three-Line Strike | Defer | High conflict risk with engulfing/reversal logic; should require explicit post-pattern breakout confirmation and likely lower confidence. |
| Separating Lines | Defer | Context-sensitive and easier to misclassify; add after core continuation family has tests. |
| Side-by-Side White Lines | Defer | Gap-context dependent and can be confusing because bearish variant uses white/green candles. |

## Architecture Decisions

### 1. Make pattern family explicit

The existing signal contract has `direction`, `strength`, and `role`, but not pattern family. Add a field such as:

```ts
export type CandlePatternFamily = "reversal" | "continuation";

export interface CandlePatternSignal {
  // existing fields...
  family: CandlePatternFamily;
}
```

Existing reversal signals should emit `family: "reversal"`. New continuation signals should emit `family: "continuation"`.

This avoids treating a bullish reversal after a pullback and a bullish continuation in a primary uptrend as the same thing.

### 2. Preserve backward-compatible semantics where possible

Adding `family` is a contract change. Update all signal construction, tests, marker adapter logic, and engine evidence code in the same phase so TypeScript catches missing cases.

If public component props or external consumers expose signals later, document the field. If not externally exposed, this remains an internal contract improvement.

### 3. Require trend context plus breakout confirmation

Continuation patterns should not be treated as confirmed merely because their candle sequence appears.

Recommended default confirmation:

- Bullish continuation: confirmed only if price breaks above the pattern high, or a finalized candle closes above it.
- Bearish continuation: confirmed only if price breaks below the pattern low, or a finalized candle closes below it.
- Active/latest-bar signals may emit only `watch` unless the bar is finalized and the confirmation rule is satisfied.

Recommended evidence fields:

```ts
evidence: {
  patternHigh,
  patternLow,
  confirmationLevel,
  confirmationMode: "intrabar_break" | "close_break" | "unconfirmed",
  priorTrend: "up" | "down",
  gapPreserved?: boolean,
  midpointRespected?: boolean,
}
```

### 4. Avoid known conflicts with reversal patterns

Some continuation and reversal patterns share candle ingredients. Define mutually exclusive thresholds where needed.

Important examples:

| Continuation pattern | Reversal conflict | Required separation |
|---|---|---|
| Thrusting Line | Piercing Line | Thrusting closes below prior bearish midpoint; Piercing closes above midpoint. Add a small buffer if needed. |
| On Neck / In Neck | Piercing Line | On/In Neck close near or slightly inside prior bearish body, but below midpoint. |
| Three-Line Strike | Engulfing | Defer until a stricter confirmation model exists. |
| Three White Soldiers / Three Black Crows | Continuation interpretation | Keep existing IDs as reversal-family only for now; do not reuse them for continuation without family-specific semantics. |

### 5. Keep detection pure and shared

Continuation detection should live in the existing pure detector module unless it becomes too large. If the file grows too much, split helpers internally while preserving the public import path.

Potential internal structure:

- `candlestick-patterns.ts` keeps exported types and orchestrator.
- `candlestick-pattern-metrics.ts` or local helper sections contain reusable metrics.
- `detectReversalPatterns(...)` and `detectContinuationPatterns(...)` can be private helpers.

### 6. UI controls should not mislabel continuation markers

Preferred UI options:

1. Separate toggles:
   - `Reversal candle patterns`
   - `Continuation candle patterns`
2. Or rename to a broader toggle:
   - `Candle pattern markers`

For initial clarity, use separate toggles if implementation scope allows. If using one broad toggle, marker labels and legend text must distinguish `REV` vs `CONT` or equivalent concise labels.

### 7. Engine evidence integration

Continuation evidence can support existing setup explanations/scoring, but only inside existing gates.

Potential uses:

- Bullish continuation supports `pullback_in_trend`, `breakout_retest`, and momentum-continuation explanations when other conditions already exist.
- Bearish continuation appears as exit/avoid-long evidence.
- Continuation evidence should not create a triggered setup by itself.
- Continue testing that hard gates, quality gates, and risk checks cannot be bypassed by candle patterns.

## Proposed Implementation Phases

### Phase 1: Contract and family separation

- Add `CandlePatternFamily = "reversal" | "continuation"`.
- Add `family` to `CandlePatternSignal`.
- Update all existing reversal signal constructors/tests to include `family: "reversal"`.
- Update marker adapter and engine evidence code to preserve current behavior for reversal signals.

### Phase 2: Continuation helpers and confirmation model

Add pure helper functions for:

- Pattern high/low over a candle window.
- Bullish/bearish primary trend context.
- Gap up/down detection and gap-preservation checks.
- Midpoint boundary checks for Thrusting vs Piercing separation.
- Breakout confirmation above pattern high / below pattern low.
- Active latest-bar watch-only behavior.

### Phase 3: Implement v1 continuation patterns

Implement v1 detectors in focused groups:

1. Three-method family:
   - `rising_three_methods`
   - `falling_three_methods`
   - `mat_hold`
2. Gap continuation family:
   - `upside_tasuki_gap`
   - `downside_tasuki_gap`
   - `upside_gap_three_methods`
   - `downside_gap_three_methods`
3. Bearish weak-response family:
   - `on_neck_line`
   - `in_neck_line`
   - `thrusting_line`

### Phase 4: Tests

Add deterministic tests for:

- Positive/negative examples for every v1 continuation pattern.
- Required primary-trend context.
- Breakout confirmation rules.
- Active latest-bar watch semantics.
- No false signals on insufficient warmup bars.
- Thrusting Line / On Neck / In Neck do not conflict with Piercing Line.
- Existing reversal tests continue to pass unchanged except for `family` assertions.
- Same-bar signal sorting remains deterministic across reversal and continuation families.

### Phase 5: Chart markers and controls

- Add marker mapping for continuation family.
- Prefer separate `showContinuationCandlePatterns?: boolean` prop and internal uncontrolled state.
- Add `onShowContinuationCandlePatternsChange?: (show: boolean) => void` if the existing chart API pattern uses controlled props.
- Add a `Continuation candle patterns` checkbox, or rename the broader control intentionally.
- Keep labels short for dense intraday charts, e.g. `R3M`, `F3M`, `Tasuki`, `Neck`, `Thrust`.

### Phase 6: Trading-engine evidence integration

- Add continuation-family evidence to rules analysis in a way that is visible in explanations.
- Let bullish continuation support existing long setup quality only when setup context is already present.
- Let bearish continuation surface as exit/avoid-long warning evidence.
- Add regression tests proving continuation patterns cannot trigger trades by themselves or bypass gates.

## Validation Commands

Run focused validation after each implementation phase:

```sh
pnpm --filter web test -- candlestick-patterns
pnpm --filter web test -- rules-analysis candlestick-patterns
pnpm --filter web type-check
```

Manual chart validation after UI work:

- Toggle reversal and continuation markers independently.
- Confirm markers appear, update, and clear on live/provisional bar updates.
- Confirm same-bar marker collisions collapse predictably.
- Confirm existing candles, volume, SMA, range controls, interval controls, and realtime status still work.

## Non-Goals

- Do not place trades directly from continuation markers.
- Do not add short-selling behavior unless explicitly scoped later.
- Do not silently relabel reversal markers as continuation markers.
- Do not implement Three-Line Strike in v1.
- Do not let continuation patterns override risk management or quality gates.
