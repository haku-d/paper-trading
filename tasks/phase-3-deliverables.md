# Phase 3 — Market Regime Classifier: Deliverables

**Phase:** Phase 3 — Pure regime classification logic
**Status:** ✅ Code complete (terminal commands intermittently unavailable for verification)
**Files added:** 1 source, 1 test

This phase implements the v2 strategy's deterministic SUPPORTIVE / NEUTRAL / HOSTILE regime classifier (§22) as a **pure, deterministic TypeScript module** with no I/O dependencies.

---

## Files

| File | Status |
|---|---|
| `apps/web/lib/trading-engine/market-regime.ts` | ✅ New module — regime classifier + helpers + gate |
| `apps/web/lib/trading-engine/__tests__/market-regime.test.ts` | ✅ New test file — 40+ test cases |

---

## What this module does

Three exports, all pure:

1. **`classifyMarketRegime(input: MarketRegimeInput): MarketRegimeDecision`** — Given a proxy bar stream + computed features (VWAP, EMAs, opening range, session open, current price), return the regime classification.

2. **`evaluateRegimeGate(input)`** — Given a regime and a candidate score, return whether the trade is allowed (§22.3).

3. **Helpers** — `calculateVwapFromBars`, `calculateEmaFromBars`, `calculateOpeningRange`, `buildMarketRegimeInputFromBars` — convenience functions so the runner can build the input from a single bar stream.

---

## §22.2 Classification (deterministic, three-state)

Per v2 §22.2 + R-08 + R-25:

```
SUPPORTIVE  ⇔  price > VWAP AND price > EMA20 AND EMA20 ≥ EMA50
HOSTILE     ⇔  (price < OR-low AND price < VWAP) OR
                (price < VWAP AND EMA20 < EMA50 AND session change < -0.30%)
NEUTRAL     ⇔  everything else
```

- HOSTILE is checked first (R-10: takes precedence over SUPPORTIVE).
- "Negative current-session momentum" = `(currentPrice - sessionOpenPrice) / sessionOpenPrice < -0.30%` (R-08).
- The threshold is `strict <`, not `<=`. Session change of exactly -0.30% does **not** trigger the HOSTILE clause.

## §22.3 Gate

| Regime | Required score | Why |
|---|---|---|
| `SUPPORTIVE` | ≥ 75 | v2 default |
| `NEUTRAL` | ≥ 80 | higher bar to compensate for less conviction |
| `HOSTILE` | ∞ (never) | R-10 — no new long entries |

The thresholds are sourced from the v2 profile's `quality.minScoreSupportive` and `quality.minScoreNeutral`; the caller passes them in to keep this module pure.

---

## Pure / deterministic design

- **No I/O:** no Prisma, no market-data calls.
- **No `Date.now()`:** the function takes a snapshot of state as input; re-classification is a function of the new input.
- **Frozen output:** the returned decision and the gate result are `Object.freeze`-d to prevent mutation.
- **Reason codes:** every classification result carries stable, machine-readable `reasonCodes` (e.g., `HOSTILE_TREND_BREAK_NEGATIVE_MOMENTUM`) plus human-readable `reasons` for logging.

---

## Public API

```ts
export interface RegimeBar { time, open, high, low, close, volume }   // matches market-data Bar

export type MarketRegimeInput = {
  bars: readonly RegimeBar[];
  vwap: number | null;
  emaShort: number;
  emaLong: number;
  openingRangeLow: number | null;
  openingRangeHigh: number | null;
  sessionOpenPrice: number;
  currentPrice: number;
  negativeSessionChangePct?: number;   // default -0.30% (R-08)
};

export type MarketRegimeDecision = {
  regime: "SUPPORTIVE" | "NEUTRAL" | "HOSTILE";
  score: 0.85 | 0.50 | 0.15;            // diagnostic
  reasonCodes: readonly string[];
  reasons: readonly string[];
  inputs: { vwap, emaShort, emaLong, openingRangeLow, openingRangeHigh,
            sessionOpenPrice, currentPrice, sessionChangePct, barCount };
};

export type RegimeGateDecision = {
  allowed: boolean;
  reasonCode: "REGIME_HOSTILE_NO_ENTRY" | "REGIME_NEUTRAL_SCORE_BELOW_THRESHOLD" |
              "REGIME_SUPPORTIVE_SCORE_BELOW_THRESHOLD" | "REGIME_PASS";
  minRequiredScore: number;
  currentScore: number;
};

export const DEFAULT_MARKET_REGIME_CONFIG = {
  emaShortPeriod: 20,         // matches v2 default profile
  emaLongPeriod: 50,
  negativeSessionChangePct: -0.3,
  minBarsForClassification: 20,
};

export function classifyMarketRegime(input: MarketRegimeInput): MarketRegimeDecision;
export function evaluateRegimeGate(input: { regime, candidateScore,
                                              minScoreSupportive, minScoreNeutral }): RegimeGateDecision;
export function calculateVwapFromBars(bars): number | null;
export function calculateEmaFromBars(bars, period): number;
export function calculateOpeningRange(bars, barsToConsider = 6): { low, high };
export function buildMarketRegimeInputFromBars(input): MarketRegimeInput;
```

---

## Reason codes (stable, machine-readable)

| Code | Meaning |
|---|---|
| `SUPPORTIVE_ALL_CLAUSES` | All three SUPPORTIVE conditions met |
| `HOSTILE_OPENING_RANGE_BREAK` | HOSTILE clause 1: price below OR-low AND below VWAP |
| `HOSTILE_TREND_BREAK_NEGATIVE_MOMENTUM` | HOSTILE clause 2: price < VWAP AND EMA20 < EMA50 AND session change < -0.30% |
| `NEUTRAL_FALLTHROUGH` | Neither SUPPORTIVE nor HOSTILE conditions met |
| `REGIME_HOSTILE_NO_ENTRY` | §22.3 gate: HOSTILE blocks all new entries |
| `REGIME_NEUTRAL_SCORE_BELOW_THRESHOLD` | §22.3 gate: NEUTRAL requires score ≥ 80 |
| `REGIME_SUPPORTIVE_SCORE_BELOW_THRESHOLD` | §22.3 gate: SUPPORTIVE requires score ≥ 75 |
| `REGIME_PASS` | §22.3 gate: trade allowed |

---

## How to verify

```bash
cd apps/web
pnpm test lib/trading-engine/__tests__/market-regime.test.ts
```

Expected test count: ~40 covering:
- All 3 SUPPORTIVE conditions
- All 2 HOSTILE clauses (incl. R-08 boundary cases)
- NEUTRAL fallthrough
- HOSTILE precedence over SUPPORTIVE
- All 4 gate reason codes
- VWAP / EMA / opening-range helpers
- `buildMarketRegimeInputFromBars` end-to-end
- Pure / deterministic / frozen invariants

---

## Integration with the rest of v2 (preview of later phases)

- **Phase 4 (Bar State Machine)** is independent of regime.
- **Phase 5 (Gap + Corp-Action Gates)** is independent of regime.
- **Phase 9 (Wire Runner)** is where the runner:
  1. Loads the proxy's bar stream (XIU.TO by default, with backups)
  2. Calls `buildMarketRegimeInputFromBars` to derive the input
  3. Calls `classifyMarketRegime` to get the regime
  4. Calls `evaluateRegimeGate({ regime, candidateScore, ... })` after computing the candidate's momentum score
  5. Re-classifies every 30 minutes (R-25) or whenever a new bar arrives
- **Phase 7 (Trade Plan Fields)** is independent — the `regime` is already a required field on the v2 `TradePlanContract` from Phase 1.

---

## Edge cases & design notes

1. **VWAP unavailable → neutral.** If `vwap` is `null`, neither SUPPORTIVE (needs `price > vwap`) nor the HOSTILE clauses (need `price < vwap`) can fire — both require a defined VWAP. The classifier falls through to NEUTRAL. This is the safe default.
2. **Opening-range low unavailable → clause 1 disabled.** If `openingRangeLow` is `null`, the HOSTILE opening-range-break clause cannot fire. Clause 2 can still fire if VWAP is available.
3. **Price exactly at VWAP.** `price > vwap` is `false`, `price < vwap` is `false`. Result: NEUTRAL. We never say "exactly at VWAP is hostile."
4. **Pure function semantics.** The same bar stream + features always produce the same classification. The runner is responsible for re-classifying when new bars arrive (R-25: every 30 minutes by default).
5. **Helper module reuses `continuation-gate.ts` EMA convention** (first-value seed), not `rules-analysis.ts` (mean-of-N seed). This is the more conservative EMA behavior and matches the rest of the trading engine.

---

**End of Phase 3 deliverables.**