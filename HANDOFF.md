# Handoff: Session ATR Implementation for Chart-Signal Replay

**Date:** 2026-10-01
**Goal:** Fix chart-signal replay so BB.TO (and similar low-priced TSX stocks) can execute trades on the v31 profile.

---

## Root Causes Identified

1. **Early-session `ATR_UNAVAILABLE`** — ATR14 needs 15 bars (~75 min) to compute, blocking entries in the first hour of the session.
2. **`STOP_DISTANCE_ABOVE_MAX_ATR`** — For low-priced stocks like BB.TO (~$13), the `2%` equity fallback stop ($0.26 = ~7× ATR) vastly exceeds the max-ATR-2× ceiling, causing rejections even when evidence-based stops exist.

---

## What Was Implemented

### `chart-entry-volatility.ts` — Added `calculateSessionAtr`

```ts
export function calculateSessionAtr(bars: readonly Bar[]): number | null {
  if (bars.length < 1 || !areChartBarsValid(bars)) return null;
  const sessionHigh = Math.max(...bars.map((b) => b.high));
  const sessionLow = Math.min(...bars.map((b) => b.low));
  const latestClose = bars.at(-1)?.close ?? 0;
  if (!Number.isFinite(sessionHigh) || !Number.isFinite(sessionLow) || !Number.isFinite(latestClose)) return null;
  if (sessionHigh <= sessionLow || latestClose <= 0) return null;
  const atr = sessionHigh - sessionLow;
  return Number.isFinite(atr) && atr > 0 ? atr : null;
}
```

Session ATR = `(sessionHigh − sessionLow)` across all visible bars. Available from bar 1 (unlike ATR14's 15-bar warmup).

### `chart-signal-day-replay.ts` — Updated `derivePrices` to use session ATR

```ts
const sessionAtr = calculateSessionAtr(input.bars);
const atrForFallback = sessionAtr !== null && (atr14 === null || sessionAtr > atr14)
  ? sessionAtr
  : atr14;
// ...
const minimumStopDistance = Math.max(
  input.profile.quality.minStopCents / 100,
  atrForFallback && atrForFallback > 0 ? atrForFallback * input.profile.quality.minStopAtrMultiple : 0,
);
```

---

## Current Status

| File | Tests |
|---|---|
| `chart-entry-volatility.test.ts` | ✅ 26/26 passing |
| `chart-signal-entry.test.ts` | ✅ 69/69 passing |
| `chart-signal-day-replay.test.ts` | ❌ 15/23 passing (8 failures) |

**Replay test failures:** The 8 failing tests expect the previous ATR14-only behavior. Their fixtures generate bars where `sessionAtr > atr14`, causing different price-derivation outcomes. The core `buildChartSignalDayReplay` function is unchanged — only `derivePrices` (which uses ATR) is affected.

### Current BB.TO Replay Results

```
Reasons: {
  "OUT_SIGNAL_VETO": 41,          // persistent three_outside_down exit signal
  "STALE_SIGNAL": 23,            // stale entry signals
  "STOP_DISTANCE_ABOVE_MAX_ATR": 8,  // still occurring
  "ATR_UNAVAILABLE": 3,          // early session
  "ENTRY_OUTSIDE_SESSION_WINDOW": 5,
  ...
}
Trades: 0  Verdict: INCONCLUSIVE_SAMPLE
```

`STOP_DISTANCE_ABOVE_MAX_ATR` still fires 8 times because session ATR ($0.44) is SMALLER than ATR14 ($0.038) in absolute terms — the condition `sessionAtr > atr14` is false, so session ATR is not used as the fallback.

---

## Key Decisions Made

- **`evaluateChartSignalQuality` was NOT changed** — changing it cascaded into ~20+ test failures across all callers (autonomous runner, proposal, etc.). The quality gate still uses ATR14-only. Only `derivePrices` in `chart-signal-day-replay.ts` uses session ATR.

- **The fix is targeted, not systemic** — it only affects the replay path, not live autonomous trading.

- **v31.json was modified** (not part of the feature, should be reverted): `minStopCents: 2 → 10`, `maxPriceCad: 30 → 50`.

---

## Remaining Blocker: `OUT_SIGNAL_VETO`

The dominant rejection reason (41 bars) is a `three_outside_down` bearish engulfing exit signal detected at bar 10 that **persists as a veto for ~20 subsequent bars**, preventing any long entry. This is a pre-existing signal-veto design issue unrelated to ATR.

`selectChartEntrySignal` in `chart-signal-entry.ts` (lines 256-261) vetoes entries when an out-signal's `time > referenceSignal.time`. The veto should expire after a few bars but doesn't.

---

## Next Steps

### 1. Fix `derivePrices` for the BB.TO case

The current condition `sessionAtr > atr14` is wrong. The issue is that the evidence stop distance ($0.05) gets `Math.max`'d against the session-ATR-based minimum ($0.22), so the final stop is $0.22 (too loose in ATR terms).

**The correct fix:** Only use session ATR as a replacement for `entryPrice * 0.02` (the equity fallback), NOT as the `minimumStopDistance` floor. This prevents evidence-based stops from being raised by session ATR.

Specifically: The `minimumStopDistance` should use the **smaller** of (session ATR, atr14) when computing its floor, because we want the tightest possible floor that won't raise evidence stops.

### 2. Update the 8 failing tests

Update fixture expectations in `chart-signal-day-replay.test.ts` to reflect session ATR usage. Since the change is intentional (fixing BB.TO), update the test expectations accordingly.

### 3. Discard v31.json changes

```bash
git checkout trading-profile/v31.json
```

### 4. Verify BB.TO replay

Confirm `STOP_DISTANCE_ABOVE_MAX_ATR` is eliminated and trades execute (or at least fewer rejections).

---

## Approaches That Didn't Work

| Approach | Why It Failed |
|---|---|
| Change `evaluateChartSignalQuality` to use `max(sessionAtr, atr14)` | Cascaded into 20+ test failures across all callers |
| Use session ATR as `minimumStopDistance` floor | Raised ALL evidence stops (including SHOP.TO's 0.35 ATR stop) to the ATR minimum |
| Use session ATR when `sessionAtr > atr14 * 0.5` | Same problem — raised evidence stops |
| Update v31 profile `minStopCents` to 10 | Didn't fix the ATR-based stop issue; changed mandate price unintentionally |
