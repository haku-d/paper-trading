# Implementation Plan: Trade Candidate IN/OUT Markers

## Overview

Replace chart-facing candle-pattern-only `IN`/`OUT` markers with higher-level **trade candidate markers** that combine multiple evidence families: breakout candidate, momentum breakout, range expansion, VWAP/SMA reclaim, and volume expansion. The goal is to catch abnormal but tradable-looking cases like the KEEL.TO Sept 16 5m move, where the current candle-pattern detector may skip the early entry area because it is not a textbook engulfing/reversal/continuation pattern.

This feature should keep the chart simple for normal users:

- Show only `IN` for bullish long candidates.
- Show only `OUT` for bearish/avoid-long candidates.
- Keep advanced pattern/source configuration out of the chart dropdown and move it to a future settings page.

The markers remain **decision support only**. They must not place trades, bypass mandate/data/hard gates, or bypass risk checks.

## Current Codebase Context

Verified context:

- `apps/web/lib/trading-engine/candlestick-patterns.ts` detects reversal/continuation candle patterns and emits typed evidence.
- `apps/web/components/market/candlestick-pattern-markers.ts` currently maps candle-pattern signals into simplified `IN`/`OUT` markers.
- `apps/web/components/market/CandlestickChart.tsx` renders chart markers through `lightweight-charts` series markers.
- `apps/web/lib/trading-engine/rules-analysis.ts` already computes useful setup/scanner features:
  - `priorHigh`, `priorLow`, `recentResistance`, `recentSupport`
  - `vwap`, `ema20`, `ema50`
  - `atr14`, `rvol`, `volumeSma20`, `increasingVolume`
  - setup states for `breakout`, `breakout_retest`, `vwap_reclaim`, `pullback_in_trend`, and `range_break_compression`
- Existing rules-analysis is long-biased and evidence-only; this plan should preserve that model.

## Problem Statement

A common intraday move can begin as:

```text
small base / compression → strong green range expansion → volume expansion → follow-through
```

That move may not produce a classic candlestick pattern such as bullish engulfing, hammer, morning star, or rising three methods. If chart markers are driven only by candlestick patterns, the chart can miss the most useful early `IN` candidate.

For KEEL.TO Sept 16 5m, the suspected early opportunity looks closer to a **momentum breakout / range expansion from a base** than to a strict engulfing candle. We need a detector that can identify that price-action structure.

## Product Semantics

### Chart-facing markers

| Marker | Meaning | User-facing detail |
|---|---|---|
| `IN` | Potential bullish long candidate | Display only a simple green `IN` marker below the candle |
| `OUT` | Potential exit / avoid-long candidate | Display only a red `OUT` marker above the candle |

### Internal evidence

The marker may be backed by one or more internal signals:

- `breakout_candidate`
- `momentum_breakout`
- `range_expansion`
- `vwap_reclaim`
- `sma_reclaim`
- `volume_expansion`
- candle-pattern reversal/continuation evidence

The chart should not show all source names by default. Detailed reasons belong in hover/details later or in the settings/analysis UI.

## Proposed Architecture

### 1. Add a pure trade-candidate detector

Create a detector separate from candlestick patterns, for example:

- `apps/web/lib/trading-engine/trade-candidate-markers.ts`
- tests in `apps/web/lib/trading-engine/__tests__/trade-candidate-markers.test.ts`

Suggested contract:

```ts
export type TradeCandidateMarkerId =
  | "breakout_candidate"
  | "momentum_breakout"
  | "range_expansion"
  | "vwap_reclaim"
  | "sma_reclaim"
  | "volume_expansion"
  | "candle_pattern_entry"
  | "candle_pattern_exit";

export interface TradeCandidateSignal {
  id: TradeCandidateMarkerId;
  direction: "in" | "out";
  time: number;
  barIndex: number;
  strength: "watch" | "confirmed" | "strong";
  confidence: number;
  reasons: string[];
  evidence: Record<string, number | string | boolean | null>;
  sourcePatternId?: string;
}

export interface DetectTradeCandidateSignalsOptions {
  activeLastBar?: boolean;
  lookback?: number;
  compressionLookback?: number;
  minCloseLocation?: number;
  minRangeExpansionRatio?: number;
  minVolumeExpansionRatio?: number;
  minRvol?: number;
  smaPeriod?: number;
  enabledSignalIds?: readonly TradeCandidateMarkerId[];
}

export function detectTradeCandidateSignals(
  bars: Bar[],
  options?: DetectTradeCandidateSignalsOptions,
): TradeCandidateSignal[];
```

### 2. Keep candidate detection pure and chart-independent

The detector should:

- Accept only `Bar[]` plus options.
- Normalize/sort bars and handle malformed/zero-range bars safely.
- Avoid React and lightweight-charts imports.
- Return deterministic, testable signal objects.

### 3. Use a chart adapter for display

Add or replace the existing chart marker adapter with:

- `createTradeCandidateChartMarkers(signals)`

Mapping:

| Signal | Chart marker |
|---|---|
| `direction: "in"` | green arrow below bar, text `IN` |
| `direction: "out"` | red arrow above bar, text `OUT` |

Collapse same-bar collisions to one visible marker. Suggested priority:

1. Strong `OUT`
2. Strong `IN`
3. Confirmed `OUT`
4. Confirmed `IN`
5. Watch signals, if shown at all

For normal chart users, default to confirmed/strong only.

### 4. Preserve advanced configuration for settings page

The chart dropdown should stay simple:

```text
[ ] Candle trade candidates
```

Advanced settings later can control:

- enabled signal sources
- thresholds
- whether watch-only signals display
- whether candle pattern sources are included
- whether volume expansion is required or optional

Do not add the advanced controls back into the chart dropdown.

## Signal Definitions

### 1. Breakout candidate

Purpose: catch a close above a recent local range high.

Suggested rule:

```text
IN if:
- latest candle is bullish
- latest close > prior local high over lookback window
- close location >= 60-70% of candle range
- optional volume condition: latest volume >= volume SMA * threshold or RVOL >= threshold
```

Evidence:

```ts
{
  close,
  priorHigh,
  closeLocation,
  lookback,
  volumeExpansionRatio,
}
```

### 2. Momentum breakout

Purpose: catch the KEEL.TO-style stair-step acceleration even without textbook candle patterns.

Suggested rule:

```text
IN if:
- 2-3 recent candles show higher closes
- at least 2 of last 3 candles are bullish
- current close breaks above recent local high
- current candle range is expanding or close location is strong
- volume is expanding or RVOL is constructive
```

Evidence:

```ts
{
  higherCloses,
  bullishCandlesInWindow,
  rangeExpansionRatio,
  volumeExpansionRatio,
  recentHighBreak,
}
```

### 3. Range expansion

Purpose: detect a candle that leaves a base with unusual candle range.

Suggested rule:

```text
IN if:
- prior N candles had compressed range
- current candle range >= average prior range * threshold
- current candle closes above prior compressed range high
- current candle closes in upper part of range
```

Evidence:

```ts
{
  currentRange,
  averagePriorRange,
  rangeExpansionRatio,
  compressionPercent,
  compressedRangeHigh,
}
```

### 4. VWAP reclaim

Purpose: catch price reclaiming VWAP from below.

Suggested rule:

```text
IN if:
- previous close <= VWAP
- current close > VWAP
- current candle is bullish
- optional: current close also above SMA/EMA trend filter
```

Evidence:

```ts
{
  previousClose,
  close,
  vwap,
  reclaimDistancePercent,
}
```

### 5. SMA reclaim

Purpose: catch reclaim of a visible/tracked moving average, likely SMA20 on chart.

Suggested rule:

```text
IN if:
- previous close <= SMA period
- current close > SMA period
- current candle is bullish
- SMA slope is flat/up, or price is reclaiming after a shallow pullback
```

Evidence:

```ts
{
  previousClose,
  close,
  sma,
  smaPeriod,
  smaSlope,
}
```

### 6. Volume expansion

Purpose: confirm that move is not just a low-volume wiggle.

This should usually be evidence that boosts confidence rather than a standalone `IN`.

Suggested rule:

```text
Volume expansion evidence if:
- latest volume >= average recent volume * threshold
- or RVOL >= threshold
- or latest volume > previous volume and latest candle is a breakout/reclaim candle
```

Evidence:

```ts
{
  latestVolume,
  averageVolume,
  volumeExpansionRatio,
  rvol,
}
```

### 7. OUT candidates

Initial `OUT` rules can be conservative:

```text
OUT if:
- bearish candle closes back below VWAP/SMA after failed reclaim/breakout
- bearish range expansion breaks below recent support
- bearish candle pattern exit signal is confirmed
- loss of prior breakout level after an IN candidate
```

Keep these warnings evidence-only. Do not build full autonomous exit management here; that belongs to `autonomous-exit-management-plan.md`.

## Integration Strategy

### Chart integration

Current chart should switch from direct candlestick-pattern marker rendering to trade-candidate marker rendering:

```text
realtimeBars → detectTradeCandidateSignals(...) → createTradeCandidateChartMarkers(...) → lightweight-charts markers
```

Candlestick patterns can still be an internal input to candidate signals, but chart users see only `IN`/`OUT`.

### Rules-analysis integration

`rules-analysis.ts` already has setup/scanner concepts. Candidate detector should reuse compatible helper logic where possible but avoid entangling chart rendering with quality gates.

Two viable options:

1. Extract shared feature helpers from `rules-analysis.ts` into a pure module.
2. Implement a lightweight candidate-specific feature calculation in the new detector and keep rules-analysis unchanged initially.

Recommendation: start with option 2 for speed and lower coupling, then refactor shared helpers if duplication grows.

## Proposed Implementation Phases

### Phase 1: Pure candidate detector foundation

- Add signal contract and defaults.
- Add helper functions for range, close location, local high/low, volume average, SMA, VWAP, compression.
- Add tests for helper correctness and malformed/zero-range safety.

### Phase 2: IN candidate rules

- Implement breakout candidate.
- Implement momentum breakout.
- Implement range expansion.
- Implement VWAP reclaim.
- Implement SMA reclaim.
- Add volume expansion evidence as confidence booster.
- Add deterministic tests for KEEL.TO-like base → breakout scenarios.

### Phase 3: OUT candidate rules

- Implement confirmed bearish candle-pattern exits as `OUT` candidate source.
- Implement failed breakout / loss of recent support.
- Implement VWAP/SMA loss after reclaim.
- Add tests proving OUT markers are conservative and do not spam during normal pullbacks.

### Phase 4: Chart adapter and UI simplification

- Add `createTradeCandidateChartMarkers(...)`.
- Update `CandlestickChart.tsx` to use trade-candidate signals for chart markers.
- Keep chart dropdown simple: `Candle trade candidates` or `Trade candidates`.
- Remove pattern-specific display logic from chart-facing marker code.
- Keep advanced source enablement available through props/settings data, not chart UI.

### Phase 5: Evidence and settings-page readiness

- Add candidate reasons/evidence for future hover/details panel.
- Add settings-ready configuration type, but do not build the full settings page unless scoped separately.
- Document default thresholds and recommended advanced settings.

## Validation Commands

```sh
pnpm --filter web test -- trade-candidate-markers
pnpm --filter web test -- candlestick-pattern-markers candlestick-patterns
pnpm --filter web type-check
```

Manual validation:

- Load KEEL.TO Sept 16 5m chart.
- Confirm early base → breakout area around candle #9 receives an `IN` candidate if data matches the expected pattern.
- Confirm chart does not show every candle pattern label.
- Confirm marker count is not visually overwhelming.
- Confirm existing candles, volume, SMA, range controls, interval controls, and realtime updates still work.

## Default Thresholds (Trade Candidates)

These are exported as `DEFAULT_TRADE_CANDIDATE_SETTINGS`:

```ts
{
  enabledSignalIds: [
    "breakout_candidate",
    "momentum_breakout",
    "range_expansion",
    "vwap_reclaim",
    "sma_reclaim",
    "volume_expansion",
    "candle_pattern_entry",
    "candle_pattern_exit",
  ],
  thresholds: {
    lookback: 8,
    compressionLookback: 6,
    minCloseLocation: 0.65,
    minRangeExpansionRatio: 1.5,
    minVolumeExpansionRatio: 1.5,
    minRvol: 1.5,
    smaPeriod: 20,
  },
}
```

### Plain-language explanation

| Threshold | Meaning |
|---|---|
| `lookback: 8` | How many prior candles are used for local high/low, range expansion, and volume expansion checks. |
| `compressionLookback: 6` | How many prior candles define a compressed base for `range_expansion`. |
| `minCloseLocation: 0.65` | Latest bullish candle must close in the upper 65% of its range to qualify. |
| `minRangeExpansionRatio: 1.5` | Latest candle range must be at least 1.5x the average range of the prior lookback window. |
| `minVolumeExpansionRatio: 1.5` | Latest bullish candle volume must be at least 1.5x the average volume of the prior lookback window. |
| `minRvol: 1.5` | Reserved for future relative-volume comparisons; defaults match the volume-expansion threshold for now. |
| `smaPeriod: 20` | SMA period used for `sma_reclaim` and `sma_loss` detection. |

## Chart-Facing Semantics

- `IN` (green, below bar): bullish long trade candidate evidence.
- `OUT` (red, above bar): bearish / avoid-long trade candidate evidence.
- `watch`-strength signals are intentionally **hidden from the chart** to keep it simple for normal users.
- Same-bar collisions collapse by priority: `OUT > IN`, then stronger strength, then higher confidence, then id.

These markers are **decision support only**. They do not place trades, do not bypass mandate/data/quality gates, and do not bypass risk checks.

## Manual Validation Notes — KEEL.TO Sept 16 5m

When reviewing KEEL.TO Sept 16 5m:

- Candle-pattern-only detector likely missed the early base → breakout area around candle #9 because the move is not a textbook engulfing, hammer, morning star, or rising three methods.
- The trade-candidate detector should now flag that area with `breakout_candidate`, `momentum_breakout`, and/or `range_expansion` because:
  - bullish close above the prior local high
  - multiple consecutive higher-close bullish candles
  - current candle range expanding out of a compressed base
- Volume expansion may not always be available on free intraday feeds; markers will still appear, but with `confirmed` rather than `strong` strength when volume is not constructive.
- Subsequent bearish moves in the same session may surface `OUT` candidates via:
  - `failed_breakout` (close back below the prior swing low)
  - `vwap_loss` / `sma_loss` when the prior close was above VWAP/SMA
  - bridged bearish candle patterns such as `bearish_engulfing`, `evening_star`, or `thrusting_line`

## Settings-Page Readiness

The detector exposes `TradeCandidateSettingsConfig` and a `normalizeTradeCandidateSettings(...)` helper that:

- accepts a partial settings payload (e.g. from a future settings page)
- filters unsupported signal IDs
- clamps thresholds to safe minimums/maximums
- falls back to defaults when everything is unsupported

`tradeCandidateSettingsToDetectorOptions(...)` converts a settings config into the detector options shape. Future settings UI can persist `TradeCandidateSettingsConfig` (JSON-safe) and feed it directly into `detectTradeCandidateSignals(...)`.

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---:|---|
| Marker spam | High | Default to confirmed/strong candidates only; collapse same-bar signals; require volume/range confirmation for breakout signals. |
| Hindsight bias | High | Rules must use only prior/current candle data, never future bars. Add tests for no lookahead. |
| Missing true moves | Medium | Add configurable thresholds and fixture tests for real examples like KEEL.TO. |
| Too much coupling to rules-analysis | Medium | Start with pure candidate detector; refactor shared helpers later if needed. |
| User interprets IN as guaranteed buy | High | UI copy should say candidate/support, not order signal; keep warnings/disclaimer in analysis UI. |

## Non-Goals

- Do not place trades from `IN`/`OUT` markers.
- Do not implement a full advanced settings page in this plan unless separately requested.
- Do not remove candlestick pattern detection; it remains useful internal evidence.
- Do not implement autonomous exit management here.
- Do not loosen quality/risk gates because a chart marker appears.

## Update — Strategy-aligned detector (Liquidity Sweep → Displacement → FVG)

The original candidate detector above was too noisy for live use: every
breakout, VWAP reclaim, and candle pattern fired an `IN`/`OUT` marker
independently, so the chart could flash a half-dozen markers on a routine
intraday session even when no real setup existed. The detector was rewritten
to implement the strategy described in
`tasks/liquidity_sweep_displacement_fvg_strategy.md`:

- **Sweep** — price trades beyond a recent swing low/high but closes back
  inside. The first stage of any setup.
- **Displacement** — within `displacementWindow` bars after the sweep, a
  measurable candle with `range >= 1.20 * ATR`, `bodyRatio >= 0.65`,
  `closeLocation` in the qualifying extreme, and volume >= `1.30 * VolumeSMA`.
- **FVG** — a 3-bar imbalance window where `C1.high < C3.low` (bullish) or
  `C1.low > C3.high` (bearish), sized at least `0.15 * ATR`.
- **Retracement** — price first enters the still-active FVG zone; this is
  the model’s actual entry trigger.

The detector emits four milestones per direction, each as a separate signal ID
so the chart can distinguish them in evidence but still surface a single
arrow per setup after dedupe:

- `liquidity_sweep_*` — sweep detected (watch-only, hidden on chart).
- `liquidity_sweep_displacement_*` — sweep + displacement confirmed (`confirmed`).
- `liquidity_sweep_fvg_*` — sweep + displacement + valid FVG (`strong`).
- `fvg_retrace_*` — first time price entered an active FVG zone (`strong`,
  marks the actual entry trigger).

### Replaced IDs

The old generic IDs (`breakout_candidate`, `momentum_breakout`,
`range_expansion`, `vwap_reclaim`, `sma_reclaim`, `volume_expansion`,
`candle_pattern_entry`, `candle_pattern_exit`) are gone. Anything importing
them needs to use the new IDs above.

### Implementation notes

- `apps/web/lib/trading-engine/trade-candidate-markers.ts` now exposes
  `calculateAtr`, `getRecentSwingLow`, `getRecentSwingHigh`, `isBullishSweep`,
  `isBearishSweep`, `findBullishFvgEndingAt`, and `findBearishFvgEndingAt`
  for unit testing and future reuse.
- Swing detection uses `swingOrder` bars of context on each side of the
  candidate pivot; the most recent swing is what every sweep check anchors
  against.
- Displacement is evaluated against the **displacement bar’s** ATR, not the
  current bar’s ATR, so a high-ATR continuation bar doesn’t disqualify an
  earlier clean displacement.
- Same-direction signals are deduped inside `signalCooldownBars` (default 8)
  so a single setup only ever shows the strongest milestone. Direction
  transitions always pass.
- FVG retracement signals emit exactly once per FVG: a close that traverses
  the FVG (closes below `fvgLow` for bullish, above `fvgHigh` for bearish)
  invalidates the zone, so later bars inside the zone never re-signal.

### Threshold tuning (HOD.TO 5m audit)

The strategy doc lists conservative initial hypotheses
(`sweepMaxDepthAtr=0.30`, `minRangeAtr=1.20`, `fvgMinSizeAtr=0.15`) and
flags them as "must be tested". On 5m ranging data the as-written values
reject nearly every setup: HOD.TO 5m average ATR is 0.057, so a 0.30·ATR
sweep depth limit is 1.7 cents, 1.20·ATR displacement range is 6.8
cents, and 0.15·ATR FVG size is 0.85 cents — all tighter than a typical
5m bar’s natural noise.

The detector was re-tuned for 5m ranging data based on an offline audit
of HOD.TO 1wk (310 bars):

| Knob | Strategy doc | Production default | Why |
|---|---:|---:|---|
| `sweepMaxDepthAtr` | 0.30 | **0.55** | On 5m data, ATR(14) ≈ 0.05, so 0.30·ATR caps the sweep at ~1.7 cents and rejects almost every bar. 0.55·ATR (≈3 cents) is the first threshold where HOD.TO actually clears. |
| `minRangeAtr` | 1.20 | **0.85** | 1.20·ATR is 6.8 cents on 5m HOD.TO, which most bullish/bearish impulse candles miss. 0.85·ATR catches the typical 0.5–0.8·ATR impulse that actually appears in ranging data. |
| `fvgMinSizeAtr` | 0.15 | **0.75** | 0.15·ATR (0.85 cents) admits every minor 3-bar gap as a "setup" and floods the chart with retrace dots. 0.75·ATR (≈4.3 cents) only admits real imbalances. |

**Audit comparison on HOD.TO 1wk (Oct 14, the visible day):**

| Config | Total signals (1wk) | Oct 14 markers | Labelled IN/OUT |
|---|---:|---:|---:|
| Strategy doc (0.30 / 1.20 / 0.15) | 26 | 9 | 2 (latest per direction) |
| **Production (0.55 / 0.85 / 0.75)** | **21** | **7** | **2** |
| Plus `fvgMinSizeAtr=1.00` (extreme) | 13 | 5 | 2 |

The labelled `IN` / `OUT` markers land on real sweep → displacement → FVG
structures in either case; the difference is in the noise dots across the
rest of the chart. The audit scripts under
`apps/web/scripts/audit-hod-*.ts` are kept for future tuning.
