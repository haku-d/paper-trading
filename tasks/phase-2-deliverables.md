# Phase 2 — Momentum Opportunity Score: Deliverables

**Phase:** Phase 2 — Pure scoring logic
**Status:** ✅ Code complete (terminal commands intermittently unavailable for verification)
**Files added:** 1 source, 1 test

This phase implements the v2 strategy's 100-point candidate ranking rubric (§10) as a **pure, deterministic TypeScript module** with no I/O dependencies.

---

## Files

| File | Status |
|---|---|
| `apps/web/lib/trading-engine/momentum-score.ts` | ✅ New module — 100-point scoring rubric |
| `apps/web/lib/trading-engine/__tests__/momentum-score.test.ts` | ✅ New test file — ~50 test cases |

---

## What this module does

The `computeMomentumScore(input)` function takes a `MomentumScoreInput` (pre-computed features) and returns a `MomentumScore` containing:

1. **Six factor scores** (each with name, points earned, max, structured reasons, evidence)
2. **Total** (0–100)
3. **Band** (`A_PLUS`, `A`, `WATCH`, `IGNORE` per §10.7)
4. **Ineligibility flag** with reason (per §10.1 ATR < 0.35% and §10.6 spread > 20 bps / notional > 1%)
5. **Regime gate helpers** (`minScoreForRegime`, `passesRegimeGate`) per §22.3
6. **Elevated-gap gate helper** (`passesElevatedGapGate`) per §5.2 + R-15

The function is **pure** (no Prisma, no market-data calls, no `Date.now()`), **deterministic** (same input → same output), and **frozen** (`Object.freeze` on result, frozen factors array).

---

## Public API

```ts
export const MOMENTUM_SCORE_FACTORS: readonly ["volatility", "relative_volume",
  "trend_alignment", "structure_quality", "trigger_quality", "execution_quality"];
export type MomentumScoreFactorName = (typeof MOMENTUM_SCORE_FACTORS)[number];

export const MOMENTUM_SCORE_BANDS: readonly ["A_PLUS", "A", "WATCH", "IGNORE"];
export type MomentumScoreBand = (typeof MOMENTUM_SCORE_BANDS)[number];

export interface MomentumScoreFactor {
  name: MomentumScoreFactorName;
  score: number;
  max: number;
  reasons: readonly string[];
  evidence: Readonly<Record<string, number | boolean | string | null>>;
}

export interface MomentumScoreInput {
  atrPct: number | null;          // e.g. 0.008 = 0.8%
  rvol: number | null;            // current RVOL ratio
  trend: {
    priceAboveVwap: boolean;
    priceAboveEma20: boolean;
    ema20AboveEma50: boolean;
    vwapReclaimTrigger: boolean;  // §10.3 special case for VWAP Reclaim setups
  };
  structure: {
    clearReferenceLevel: boolean;
    levelRespectedByPriorBars: boolean;
    structuralStopFitsAtrLimits: boolean;
    sufficientHeadroom: boolean;
  };
  triggerCandle: {
    closeLocationValue: number;            // 0 = low, 1 = high
    isBullish: boolean;
    closesBeyondRequiredLevel: boolean;
    volumeGreaterThanPrior: boolean | null; // null = no prior bar
  };
  execution: {
    spreadBps: number | null;
    orderNotionalPctOfFiveMinBarVolume: number | null; // PERCENT, e.g. 0.4 = 0.4%
  };
}

export interface MomentumScore {
  total: number;
  factors: readonly MomentumScoreFactor[];
  band: MomentumScoreBand;
  ineligible: boolean;
  ineligibleReason: string | null;
  minScoreForRegime: (regime: "SUPPORTIVE" | "NEUTRAL" | "HOSTILE") => number;
  passesRegimeGate: (regime: "SUPPORTIVE" | "NEUTRAL" | "HOSTILE") => boolean;
  elevatedGapScorePremium: number;        // always 5
  passesElevatedGapGate: (regime) => boolean;
}

export const DEFAULT_MOMENTUM_SCORE_GATE: Readonly<{
  supportive: 75;
  neutral: 80;
  hostileNoEntry: true;
  elevatedGapPremium: 5;
}>;

export function computeMomentumScore(input: MomentumScoreInput): MomentumScore;
```

---

## How each factor is scored

### §10.1 Volatility (max 20)

| ATR% | Score | Ineligible? |
|---|---|---|
| < 0.35% | 0 | **Yes** (v2 §10.1) |
| 0.35–0.49% | 8 | No |
| 0.50–0.74% | 14 | No |
| 0.75–1.50% | 20 (preferred) | No |
| 1.51–2.00% | 14 | No |
| > 2.00% | 8 (caution) | No |
| null/unavailable | 0 | No (unavailable ≠ ineligible) |

### §10.2 Relative Volume (max 20)

| RVOL | Score |
|---|---|
| < 1.20 | 0 |
| 1.20–1.49 | 8 |
| 1.50–1.99 | 14 |
| 2.00–2.99 | 18 |
| ≥ 3.00 | 20 |

### §10.3 Trend Alignment (max 15)

5 points each for:
- `priceAboveVwap` (special case: VWAP Reclaim trigger closing above VWAP also counts)
- `priceAboveEma20`
- `ema20AboveEma50`

### §10.4 Structure Quality (max 20)

5 points each for:
- `clearReferenceLevel`
- `levelRespectedByPriorBars`
- `structuralStopFitsAtrLimits`
- `sufficientHeadroom`

### §10.5 Trigger Quality (max 15)

5 points each for:
- `closeLocationValue >= 0.65` (closes in upper 35% of range)
- `isBullish && closesBeyondRequiredLevel`
- `volumeGreaterThanPrior === true` (null counts as 0)

### §10.6 Execution Quality (max 10)

Spread (max 5):
| Spread (bps) | Score | Ineligible? |
|---|---|---|
| ≤ 10 | 5 | No |
| 10–15 | 3 | No |
| 15–20 | 1 | No |
| > 20 | 0 | **Yes** |
| null | 0 | No |

Liquidity (max 5):
| Notional (% of bar volume) | Score | Ineligible? |
|---|---|---|
| ≤ 0.50% | 5 | No |
| 0.50–0.75% | 3 | No |
| 0.75–1.00% | 1 | No |
| > 1.00% | spread points | **Yes** (resize or reject) |
| null | 0 | No |

**Important:** `orderNotionalPctOfFiveMinBarVolume` is in **PERCENT** (e.g. 0.4 = 0.4%, not 0.4 = 40%).

---

## §10.7 Score bands

| Total | Band |
|---|---|
| ≥ 85 | A_PLUS |
| 75–84 | A |
| 65–74 | WATCH |
| < 65 | IGNORE |

---

## §22.3 Regime gate (built into the score result)

`momentumScore.minScoreForRegime(regime)` returns:
- `SUPPORTIVE` → 75
- `NEUTRAL` → 80
- `HOSTILE` → `Infinity` (no entries)

`momentumScore.passesRegimeGate(regime)` is a convenience boolean.

## §5.2 Elevated-gap gate (R-15)

`momentumScore.passesElevatedGapGate(regime)` checks if the score clears `minScoreForRegime + 5`. The runner consults this when `gapBand === "ELEVATED"`.

---

## How to verify

```bash
cd apps/web
pnpm test lib/trading-engine/__tests__/momentum-score.test.ts
```

Expected test count: ~50 (covering each sub-bucket, each boundary, each ineligible path, and the regime/elevated gates).

---

## Integration with the rest of v2 (preview of later phases)

- **Phase 3 (Market Regime Classifier)** will provide the `V2MarketRegime` value that the runner passes to `passesRegimeGate()`.
- **Phase 4 (Bar State Machine)** is independent of the score.
- **Phase 5 (Gap + Corp-Action Gates)** will provide the `V2GapBand` value that selects between `passesRegimeGate()` and `passesElevatedGapGate()`.
- **Phase 9 (Wire Runner)** is where the runner calls `computeMomentumScore(input)` and uses `passesRegimeGate` / `passesElevatedGapGate` to decide whether to produce a trade plan.

---

## Edge cases & design notes

1. **Pure function:** No `Date.now()`, no `Math.random()`, no I/O. Same input always produces same output. The result is `Object.freeze`-d to prevent mutation.
2. **Ineligibility is detected at the factor level.** A factor returns `{ ineligible: true, ineligibleReason: "..." }` and the orchestrator surfaces the first one. This is forward-compatible: if more §10 ineligibility conditions are added (e.g. by an updated strategy doc), they're added in their factor function without changing the orchestrator.
3. **Null vs ineligible distinction:** A `null` ATR% is *unavailable* (score 0, not ineligible). An ATR% of 0.20 is *available and below threshold* (score 0, ineligible). This distinction matters for diagnostic reporting.
4. **VWAP Reclaim §10.3 special case:** When `vwapReclaimTrigger` is true, the `priceAboveVwap` credit is awarded even if `priceAboveVwap` is false. The test `VWAP Reclaim special case does not double-credit` ensures the credit isn't doubled when both are true.
5. **Percent vs fraction:** `orderNotionalPctOfFiveMinBarVolume` is a **percent**, not a fraction. The docstring and input type both say so. Test cases use values like `0.4` (0.4%), `1.0` (1.0%), `1.5` (1.5%).

---

**End of Phase 2 deliverables.**