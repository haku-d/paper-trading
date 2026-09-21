# Implementation Plan: Reversal Candle Pattern Markers on Candlestick Chart

## Overview

Add high-confidence reversal candle pattern detection to `apps/web/components/market/CandlestickChart.tsx` so the chart can show real-time entry and exit context directly on the candles. The implementation should not cram pattern logic into the React component. Instead, create a deterministic, tested pattern engine that consumes `Bar[]`, emits typed pattern events, and lets the chart render those events as lightweight-charts markers and optional legend/filter controls.

This plan intentionally filters the long list of classic candle names down to patterns with the best practical signal-to-noise for an intraday paper-trading product. The first release should use reversal patterns as **visual/context indicators and quality evidence**, not as standalone buy/sell orders.

## Current Codebase Context

Verified context:

- `CandlestickChart.tsx` already renders candles, volume, SMA lines, indicator controls, range controls, and live quote updates via `useMarketStream`.
- Real-time bars are maintained in component state. Supported chart intervals (`1m`–`1d`) are sourced from `useMarketStream`'s `onBar` callback. The chart starts with the shared server WS (server-aggregated bars via `/api/v1/market/ws`) and, once initial REST bars are loaded, flips to `direct: true` so the hook connects to `NEXT_PUBLIC_MARKET_WS_URL` and runs `BarAggregator` in the browser for tick-by-tick updates. The shared `MarketStreamClient` (used by the watchlist, today-trades, etc.) is unaffected — the chart uses a dedicated `MarketStreamClient` instance in direct mode. Unsupported intervals (`1wk`, etc.) fall back to `updateLastBarFromQuote`. `realtimeBars` are pushed to the chart in one update effect.
- The project uses `lightweight-charts` `^5.2.0`, so marker rendering should be implemented with the v5 marker primitive/API rather than older assumptions without verification.
- Existing trading-engine logic in `apps/web/lib/trading-engine/rules-analysis.ts` already has pure feature/setup functions and tests under `apps/web/lib/trading-engine/__tests__`.
- Existing setup detection currently uses simple candle predicates such as bullish candle, strong close, VWAP reclaim, breakout retest, and pullback in trend. Reversal candle patterns should augment this evidence rather than replace it.

## Pattern Selection

### Ship in v1: best practical patterns

These are selected because they are common, visually intuitive, relatively easy to define numerically, and useful when combined with trend/location filters.

| Pattern family | Direction | Why include | Use on chart |
|---|---|---|---|
| Hammer | Bullish | Strong rejection wick after decline; useful around support/VWAP/EMA retest | Entry candidate marker below bar |
| Inverted hammer | Bullish | Early reversal attempt after decline; weaker than hammer unless confirmed by next bar | Watch marker below bar; upgrade after confirmation |
| Shooting star | Bearish | Clear upside rejection after advance; useful as exit/take-profit warning | Exit warning marker above bar |
| Hanging man | Bearish | Same shape as hammer but after advance; weaker unless confirmed | Exit warning marker above bar |
| Bullish engulfing | Bullish | Strong two-candle reversal with momentum confirmation | Entry candidate marker below bar |
| Bearish engulfing | Bearish | Strong exit/reversal warning after advance | Exit marker above bar |
| Piercing line | Bullish | Good two-candle reversal, less strict than engulfing | Entry watch/confirmation marker |
| Dark cloud cover | Bearish | Practical bearish analogue to piercing line | Exit warning marker |
| Morning star / morning doji star | Bullish | High-value 3-candle reversal if trend/location filters pass | Strong entry candidate marker |
| Evening star / evening doji star | Bearish | High-value 3-candle exit/reversal signal | Strong exit marker |
| Three white soldiers | Bullish | Useful confirmation after reversal, not a bottom picker | Entry confirmation marker |
| Three black crows | Bearish | Strong bearish continuation/reversal after failed advance | Exit/avoid-long marker |
| Three inside up/down | Bullish/Bearish | Harami + confirmation; better than raw harami | Entry/exit confirmation marker |
| Three outside up/down | Bullish/Bearish | Engulfing + confirmation; strong and explainable | Entry/exit confirmation marker |
| Doji star | Both | Useful indecision marker only at stretched locations | Neutral warning marker; not standalone entry |

### Defer or exclude from v1

These are valid textbook patterns but are rarer, harder to define robustly across noisy intraday bars, or too redundant with the selected set.

| Pattern family | Decision | Rationale |
|---|---|---|
| Raw harami / harami cross | Defer | Too many false positives without confirmation; ship `three inside up/down` first. |
| Abandoned baby | Defer | Requires clean gaps; uncommon on intraday TSX bars and provider gap semantics may be noisy. |
| Tri star | Exclude from v1 | Very rare; high false-positive risk if loosened. |
| Upside gap two crows / two crows | Defer | Gap-dependent and uncommon; not needed for MVP. |
| Meeting lines | Defer | Ambiguous signal; lower practical edge than engulfing/piercing/dark cloud. |
| Belt hold | Defer | Often overlaps with momentum candles; better captured by breakout/strong close. |
| Unique three river | Exclude from v1 | Rare and complex; low ROI. |
| Advance block / deliberation | Defer | Useful as trend exhaustion but nuanced; add later if exit analytics show need. |
| Identical three crows | Defer | Subtype of three black crows; start with the broader pattern. |
| Breakaway | Defer | Multi-candle and gap-dependent; complex for initial release. |
| Three stars in the south | Exclude from v1 | Rare and hard to validate. |
| Concealing baby swallow | Exclude from v1 | Rare, complex, mostly bearish continuation rather than simple reversal. |
| Stick sandwich | Defer | Ambiguous; less explainable to users. |
| Kicking | Defer | Gap/marubozu dependent; may be useful later for daily charts. |
| Homing pigeon | Defer | Bullish harami subtype; defer until harami confirmation work. |
| Ladder bottom | Defer | Complex five-candle pattern; low MVP ROI. |
| Matching low | Defer | Needs support/location confirmation; can be added later as support retest evidence. |

## Architecture Decisions

### 1. Keep pattern detection pure and shared

Create a pure module such as:

- `apps/web/lib/trading-engine/candlestick-patterns.ts`
- tests in `apps/web/lib/trading-engine/__tests__/candlestick-patterns.test.ts`

The detector should accept sorted `Bar[]` and optional context settings, then return `CandlePatternSignal[]`.

Illustrative contract:

```ts
export type CandlePatternId =
  | "hammer"
  | "inverted_hammer"
  | "shooting_star"
  | "hanging_man"
  | "bullish_engulfing"
  | "bearish_engulfing"
  | "piercing_line"
  | "dark_cloud_cover"
  | "morning_star"
  | "evening_star"
  | "three_white_soldiers"
  | "three_black_crows"
  | "three_inside_up"
  | "three_inside_down"
  | "three_outside_up"
  | "three_outside_down"
  | "doji_star";

export interface CandlePatternSignal {
  id: CandlePatternId;
  label: string;
  direction: "bullish" | "bearish" | "neutral";
  strength: "watch" | "confirmed" | "strong";
  role: "entry" | "exit" | "warning";
  time: number;
  barIndex: number;
  confirmationTime?: number;
  confidence: number; // 0-100, heuristic score for chart filtering only
  reasons: string[];
  evidence: Record<string, number | string | boolean | null>;
}
```

### 2. Require trend/location filters to reduce noise

Classic pattern definitions alone are too noisy. Every pattern should be evaluated with context:

- Bullish reversal patterns require a preceding short-term decline or pullback.
- Bearish reversal patterns require a preceding short-term advance or extension.
- Stronger confidence when pattern forms near relevant levels: recent support/resistance, VWAP, EMA20, prior high/low, opening range, or elevated RVOL.
- Single-candle patterns should default to `watch` unless the next bar confirms by closing in the expected direction or breaking the pattern high/low.
- Multi-candle confirmation patterns can emit `confirmed` or `strong` immediately at the final candle.

This keeps the feature aligned with the existing engine’s bias toward explainable, gated setup evidence.

### 3. Separate chart markers from engine signals

Add a small adapter in/near the chart component, for example:

- `toCandlestickPatternMarkers(signals)` maps `CandlePatternSignal[]` to lightweight-charts marker data.
- Keep marker color, position, shape, and label decisions in UI code, not the detector.

Suggested visual mapping:

| Role | Marker position | Shape/text | Color |
|---|---|---|---|
| Bullish entry candidate | below bar | `▲` or short label like `Engulf` | emerald |
| Bullish watch | below bar | small `?` / `Watch` | muted emerald/amber |
| Bearish exit | above bar | `▼` / `Exit` | red |
| Bearish warning | above bar | `!` / pattern abbreviation | amber/red |
| Neutral doji warning | above bar | `Doji` | slate/amber |

If multiple signals land on the same candle, collapse them to the highest-priority marker and expose the full list in hover/legend later. Priority: strong exit > strong entry > confirmed exit > confirmed entry > warning > watch.

### 4. Real-time semantics

The chart currently mutates the last bar from quotes and creates a new bar only when the quote enters the next interval. Pattern detection should be explicit about incomplete bars:

- Historical/finalized bars can emit confirmed markers.
- The current active bar can emit only provisional `watch` markers unless the interval has rolled over.
- When a live quote updates the current bar, recompute only the recent window for efficiency, but replacing all markers from `realtimeBars` is acceptable initially if data size is modest.
- When a provisional marker changes or disappears before bar close, update the marker instead of accumulating stale markers.

### 5. Make the UI opt-in and non-disruptive

Extend indicator controls without cluttering existing SMA/volume controls:

- Add `showCandlePatterns?: boolean` prop plus uncontrolled internal state defaulting to `false` or `true` depending product preference. Recommended: default `true` for analysis pages only if visual noise is manageable; otherwise default `false` globally.
- Add optional `enabledCandlePatternIds?: CandlePatternId[]` and `onEnabledCandlePatternIdsChange?: (...)` later if granular filtering is needed.
- Add a single checkbox first: `Reversal candle patterns`.
- Add a compact legend when controls are hidden, similar to the existing SMA/volume legend.

### 6. Do not trade solely from chart markers

Pattern markers should support human interpretation and engine evidence. They should not directly place orders. If entry/exit automation uses these later, integrate through `rules-analysis.ts` setup/quality decisions and risk gates, not through `CandlestickChart.tsx`.

## Proposed Implementation Phases

### Phase 1: Pure pattern engine

Implement reusable candle metric helpers:

- body size, body midpoint, upper/lower wick sizes, full range
- bullish/bearish/doji thresholds
- long wick ratios
- gap/body-overlap helpers
- short-term trend context helpers

Then implement v1 pattern detectors in small functions and one orchestrator:

```ts
export function detectCandlestickPatterns(
  bars: Bar[],
  options?: DetectCandlestickPatternsOptions,
): CandlePatternSignal[]
```

Default options should include threshold values, e.g.:

- `dojiBodyToRangeMax = 0.1`
- `longWickToBodyMin = 2`
- `smallOppositeWickToRangeMax = 0.25`
- `trendLookback = 5`
- `confirmationLookahead = 1` for historical bars only
- `minConfidenceToDisplay = 55`

### Phase 2: Unit tests and fixtures

Add deterministic tests with handcrafted bars. Tests should cover:

- positive and negative examples for every v1 pattern
- edge cases: zero-range bars, equal open/close, missing warmup bars, unsorted input
- confirmation behavior: active latest bar is provisional; next bar can upgrade a signal
- overlapping signals on one candle are sorted/prioritized deterministically

### Phase 3: Chart marker integration

Update `CandlestickChart.tsx`:

- Import chart marker API/types from `lightweight-charts` after verifying v5 syntax.
- Add refs for the marker primitive or marker updater.
- Add state/props for `showCandlePatterns`.
- Compute pattern signals with `React.useMemo` from `realtimeBars` and chart interval.
- Convert signals to marker data.
- Apply/remove markers in the existing data update effect or a dedicated effect keyed by `patternMarkers`.
- Clean up marker refs when chart is removed.

Important: do not mix marker lifecycle with SMA series lifecycle unless the v5 API requires it.

### Phase 4: Controls, legend, and hover details

Add UI affordances:

- Checkbox in `Indicators` dropdown: `Reversal candle patterns`.
- Optional count badge in the legend: `Patterns 5`.
- If hover details are desired, extend `onHoverBarChange` or add `onHoverPatternSignalsChange` so parent cards can display pattern reasons. Keep this optional for v1 to avoid broad API churn.

### Phase 5: Optional engine integration

After visual markers are stable, feed the same pure detector into `rules-analysis.ts`:

- Add pattern evidence to `TechnicalFeatures` or `RulesBasedDecisionEvidence`.
- Let bullish confirmed/strong patterns boost relevant setups such as `pullback_in_trend`, `vwap_reclaim`, and `breakout_retest`.
- Let bearish confirmed/strong patterns become exit warnings in future exit-management UI.
- Add profile flags/weights only after backtest evidence shows value.

## Detailed Task List

### Task 1: Define pattern contract and thresholds

**Description:** Add a pure TypeScript contract for candle pattern signals and detector options.

**Acceptance criteria:**

- `CandlePatternId`, `CandlePatternSignal`, and `DetectCandlestickPatternsOptions` are exported from `apps/web/lib/trading-engine/candlestick-patterns.ts`.
- Default options are centralized and documented by clear names, not magic numbers scattered through detectors.
- No React or chart library imports exist in the detector module.

**Verification:**

- `pnpm --filter web type-check`

**Dependencies:** None

**Files likely touched:**

- `apps/web/lib/trading-engine/candlestick-patterns.ts`

**Estimated scope:** Small

### Task 2: Implement candle metric helpers

**Description:** Add reusable helpers for body, wick, range, candle direction, doji classification, and short-term trend context.

**Acceptance criteria:**

- Helpers safely handle zero-range and malformed bars without throwing.
- Trend helper can identify prior decline/advance over a configurable lookback.
- Helpers are either exported for tests or tested through detector behavior.

**Verification:**

- `pnpm --filter web test -- candlestick-patterns`
- `pnpm --filter web type-check`

**Dependencies:** Task 1

**Files likely touched:**

- `apps/web/lib/trading-engine/candlestick-patterns.ts`
- `apps/web/lib/trading-engine/__tests__/candlestick-patterns.test.ts`

**Estimated scope:** Medium

### Task 3: Implement v1 single- and two-candle patterns

**Description:** Detect hammer, inverted hammer, shooting star, hanging man, engulfing, piercing line, dark cloud cover, and doji star with trend/location-aware scoring.

**Acceptance criteria:**

- Bullish patterns require prior decline/pullback context.
- Bearish patterns require prior advance/extension context.
- Single-candle patterns return `watch` on an active/latest bar and can become `confirmed` with next-bar confirmation.
- Each signal includes reasons and numeric evidence.

**Verification:**

- `pnpm --filter web test -- candlestick-patterns`
- `pnpm --filter web type-check`

**Dependencies:** Tasks 1-2

**Files likely touched:**

- `apps/web/lib/trading-engine/candlestick-patterns.ts`
- `apps/web/lib/trading-engine/__tests__/candlestick-patterns.test.ts`

**Estimated scope:** Medium

### Task 4: Implement v1 three-candle confirmation patterns

**Description:** Detect morning/evening star, three white soldiers, three black crows, three inside up/down, and three outside up/down.

**Acceptance criteria:**

- Patterns require enough prior bars and return no false signal when warmup data is insufficient.
- Multi-candle signals land on the final confirming candle.
- Stronger patterns use `strength: "strong"`; ordinary confirmations use `strength: "confirmed"`.
- Overlapping signals are sorted deterministically by time, priority, then id.

**Verification:**

- `pnpm --filter web test -- candlestick-patterns`
- `pnpm --filter web type-check`

**Dependencies:** Tasks 1-3

**Files likely touched:**

- `apps/web/lib/trading-engine/candlestick-patterns.ts`
- `apps/web/lib/trading-engine/__tests__/candlestick-patterns.test.ts`

**Estimated scope:** Medium

### Task 5: Add chart marker adapter

**Description:** Create UI mapping from `CandlePatternSignal[]` to lightweight-charts marker data, including same-bar de-duplication and visual priority.

**Acceptance criteria:**

- Marker adapter is deterministic and unit-testable as a pure function where practical.
- Same-bar collisions collapse to one visible marker, retaining full signal data for future hover/tooltip usage.
- Marker labels are short enough not to clutter dense intraday charts.

**Verification:**

- `pnpm --filter web test -- candlestick-patterns`
- `pnpm --filter web type-check`

**Dependencies:** Tasks 1-4

**Files likely touched:**

- `apps/web/components/market/CandlestickChart.tsx` or `apps/web/components/market/candlestick-pattern-markers.ts`
- `apps/web/lib/trading-engine/candlestick-patterns.ts`

**Estimated scope:** Small to Medium

### Task 6: Render pattern markers in `CandlestickChart.tsx`

**Description:** Wire detected pattern signals into the existing chart lifecycle and render markers that update when live bars update.

**Acceptance criteria:**

- Markers appear when `showCandlePatterns` is enabled and disappear cleanly when disabled.
- Markers update as `realtimeBars` changes from live quotes without accumulating stale markers.
- Chart cleanup removes marker resources along with chart/series cleanup.
- Existing candles, volume, SMA, resizing, range controls, and realtime status continue to work.

**Verification:**

- `pnpm --filter web type-check`
- Manual browser check on a symbol with enough bars:
  - toggle `Reversal candle patterns`
  - confirm markers render and clear
  - confirm live/provisional marker behavior on the latest candle if realtime quotes arrive

**Dependencies:** Task 5

**Files likely touched:**

- `apps/web/components/market/CandlestickChart.tsx`

**Estimated scope:** Medium

### Task 7: Add indicator control and public props

**Description:** Extend chart props and indicator dropdown with a non-disruptive pattern toggle.

**Acceptance criteria:**

- Add `showCandlePatterns?: boolean` and `onShowCandlePatternsChange?: (show: boolean) => void`.
- Uncontrolled state works when props are omitted.
- Controlled state works when parent owns the value.
- Indicator dropdown includes `Reversal candle patterns` without breaking existing volume/SMA controls.
- Hidden-controls legend includes a compact pattern indicator when enabled.

**Verification:**

- `pnpm --filter web type-check`
- Manual check of controlled/uncontrolled behavior where the component is used.

**Dependencies:** Task 6

**Files likely touched:**

- `apps/web/components/market/CandlestickChart.tsx`
- Parent chart usages only if they opt into controlled mode

**Estimated scope:** Small

### Task 8: Optional hover/details integration

**Description:** Surface pattern details for the hovered candle without overloading the current `onHoverBarChange` contract.

**Acceptance criteria:**

- Either add optional `onHoverPatternSignalsChange?: (signals: CandlePatternSignal[]) => void`, or keep details internal if parent API churn is not worth it.
- Hover details include pattern label, direction, strength, confidence, and reasons.
- Existing hover callback remains backward compatible.

**Verification:**

- `pnpm --filter web type-check`
- Manual hover check in browser

**Dependencies:** Tasks 5-7

**Files likely touched:**

- `apps/web/components/market/CandlestickChart.tsx`
- Optional parent analysis/dashboard component if displaying details outside the chart

**Estimated scope:** Small to Medium

### Task 9: Integrate with trading-engine evidence after chart MVP

**Description:** Use the same pure detector inside `rules-analysis.ts` so pattern evidence can support setup scoring and later exit management.

**Acceptance criteria:**

- `RulesBasedDecisionEvidence` can include candle pattern evidence without breaking existing API consumers.
- Pattern evidence can boost or explain setup states but cannot bypass hard gates, quality gates, or risk checks.
- Tests prove candle patterns do not create approvals when hard gates fail.

**Verification:**

- `pnpm --filter web test -- rules-analysis candlestick-patterns`
- `pnpm --filter web type-check`

**Dependencies:** Tasks 1-4; recommended after Tasks 6-7 are stable

**Files likely touched:**

- `apps/web/lib/trading-engine/rules-analysis.ts`
- `apps/web/lib/trading-engine/__tests__/rules-analysis.test.ts`
- `apps/web/lib/trading-engine/__tests__/candlestick-patterns.test.ts`

**Estimated scope:** Medium

## Checkpoints

### Checkpoint A: Detector foundation

After Tasks 1-4:

- [ ] Pattern detector has comprehensive positive/negative tests.
- [ ] Detector is pure and reusable outside React.
- [ ] Type-check passes.
- [ ] No chart/UI behavior has changed yet.

### Checkpoint B: Chart MVP

After Tasks 5-7:

- [ ] Markers render, update, and clear correctly.
- [ ] Existing chart features still work: candles, volume, SMA, range/interval controls, realtime status, resizing.
- [ ] Toggle behavior works in controlled and uncontrolled modes.
- [ ] Manual browser check passes.

### Checkpoint C: Engine evidence integration

After Task 9:

- [ ] Pattern evidence appears in analysis decisions.
- [ ] Patterns can improve explanation/scoring but cannot bypass hard gates.
- [ ] Rules-analysis and pattern tests pass.

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Too many noisy markers clutter chart | High | Default to high-confidence subset; add one global toggle first; collapse same-bar markers. |
| Textbook patterns generate false confidence | High | Require trend/location filters and display as evidence, not trade instructions. |
| Incorrect lightweight-charts v5 marker API usage | Medium | Verify API against installed version before implementation; isolate marker lifecycle in one adapter/effect. |
| Real-time active candle markers flicker | Medium | Mark current-bar signals as provisional/watch; clear/recompute markers on every bar update. |
| Detector grows too complex | Medium | Keep helpers small, thresholds centralized, and defer rare patterns. |
| Future automated trading bypasses risk gates | High | Integrate only through `rules-analysis.ts` evidence/quality path; never place orders from chart markers. |

## Open Questions

- Should `showCandlePatterns` default to enabled for all chart usages, or only where the parent opts in?
- Should bearish signals be labeled as `Exit` only when the user currently has a position, or always as `Exit warning`/`Bearish`?
- Do we want pattern details in an external analysis panel now, or defer hover details until after marker MVP?
- Should daily charts use the same thresholds as intraday charts, or separate option profiles by interval?
- Should candle pattern evidence affect engine scoring immediately, or remain display-only until backtest evidence confirms value?

## Recommended First Release Scope

For the first shippable version, implement Tasks 1-7 only:

1. Pure detector with the selected high-confidence patterns.
2. Unit tests for all included patterns.
3. Chart markers with one `Reversal candle patterns` toggle.
4. Real-time provisional marker behavior.

Defer hover details and trading-engine scoring integration until the chart MVP proves readable and useful.
