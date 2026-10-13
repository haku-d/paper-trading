/**
 * Momentum Opportunity Score — pure logic for the v2 strategy's 100-point
 * candidate ranking rubric (§10 of tasks/tsx-short-duration-momentum-strategy-v2.md).
 *
 * Pure: no Prisma, no market-data calls, no I/O. The caller is responsible
 * for fetching market data, computing features, and feeding them in. This
 * keeps the score testable with synthetic fixtures.
 *
 * The score ranks already-eligible candidates and does NOT override hard gates.
 * A score ≥ 75 does not create an entry. A setup must still be TRIGGERED and
 * pass all hard gates (universal no-trade gates, regime gate, etc.).
 */
import type { V2MarketRegime } from "./pipeline-contracts";

// ─────────────────────────────────────────────────────────────────────────────
//  Public types
// ─────────────────────────────────────────────────────────────────────────────

/** Six factor names that compose the 100-point score. */
export const MOMENTUM_SCORE_FACTORS = [
  "volatility",
  "relative_volume",
  "trend_alignment",
  "structure_quality",
  "trigger_quality",
  "execution_quality",
] as const;
export type MomentumScoreFactorName = (typeof MOMENTUM_SCORE_FACTORS)[number];

/** Score-band classification (§10.7). */
export const MOMENTUM_SCORE_BANDS = ["A_PLUS", "A", "WATCH", "IGNORE"] as const;
export type MomentumScoreBand = (typeof MOMENTUM_SCORE_BANDS)[number];

/**
 * A single factor's contribution to the total score, with structured reasons
 * that map to v2 §10 sub-rules. Reasons are stable strings that the journal
 * can record without further mapping.
 */
export type MomentumScoreFactor = Readonly<{
  name: MomentumScoreFactorName;
  score: number;
  max: number;
  reasons: ReadonlyArray<string>;
  /** Per-clause evidence captured for diagnostics and replay. */
  evidence: Readonly<Record<string, number | boolean | string | null>>;
}>;

/**
 * Inputs to the score. All fields are explicit — the caller is responsible
 * for pre-computing VWAP, EMAs, ATR%, RVOL, etc. The score is a pure
 * function of these inputs.
 */
export type MomentumScoreInput = Readonly<{
  /** 5-minute ATR in percentage points (e.g. 0.8 = 0.8%); null if unavailable/invalid. */
  atrPct: number | null;
  /** Current relative volume ratio. */
  rvol: number | null;
  /** Trend alignment block. */
  trend: Readonly<{
    priceAboveVwap: boolean;
    priceAboveEma20: boolean;
    ema20AboveEma50: boolean;
    /**
     * For VWAP Reclaim setups, the trigger candle closing above VWAP
     * satisfies the VWAP component even if the prior bar was below.
     * §10.3 special case.
     */
    vwapReclaimTrigger: boolean;
  }>;
  /** Structure quality block (§10.4). */
  structure: Readonly<{
    clearReferenceLevel: boolean;
    levelRespectedByPriorBars: boolean;
    structuralStopFitsAtrLimits: boolean;
    sufficientHeadroom: boolean;
  }>;
  /** Trigger candle block (§10.5). */
  triggerCandle: Readonly<{
    /** Close location in the candle's range: 0 = at the low, 1 = at the high. */
    closeLocationValue: number;
    isBullish: boolean;
    closesBeyondRequiredLevel: boolean;
    /** null if no prior bar exists for comparison. */
    volumeGreaterThanPrior: boolean | null;
  }>;
  /** Execution quality block (§10.6). */
  execution: Readonly<{
    spreadBps: number | null;
    /**
     * Planned order notional as a PERCENT of the latest 5-min bar dollar
     * volume (e.g. 0.4 = 0.4%, 1.0 = 1.0%). §10.6 thresholds are 0.5/0.75/1.0
     * percent. Pass null if not yet computable.
     */
    orderNotionalPctOfFiveMinBarVolume: number | null;
  }>;
}>;

/**
 * Default profile-derived thresholds for regime-based scoring (§22.3) and
 * elevated-gap-band scoring (§5.2 / R-15).
 */
export const DEFAULT_MOMENTUM_SCORE_GATE: Readonly<{
  supportive: number;
  neutral: number;
  hostileNoEntry: true;
  elevatedGapPremium: number;
}> = Object.freeze({
  supportive: 75,
  neutral: 80,
  hostileNoEntry: true,
  elevatedGapPremium: 5,
});

export type MomentumScore = Readonly<{
  total: number;
  factors: ReadonlyArray<MomentumScoreFactor>;
  band: MomentumScoreBand;
  ineligible: boolean;
  ineligibleReason: string | null;
  /**
   * Returns the minimum score required to clear the gate, given the
   * current market regime. Per v2 §22.3:
   *   SUPPORTIVE  → 75
   *   NEUTRAL     → 80
   *   HOSTILE     → Infinity (no new entries, regardless of score)
   */
  minScoreForRegime: (regime: V2MarketRegime) => number;
  /**
   * Returns true if the score clears the gate for the given regime.
   * Convenience wrapper around minScoreForRegime.
   */
  passesRegimeGate: (regime: V2MarketRegime) => boolean;
  /**
   * For §5.2 elevated-gap-band: the additional score points required when
   * gap is in the ELEVATED band. See DEFAULT_MOMENTUM_SCORE_GATE.elevatedGapPremium.
   */
  elevatedGapScorePremium: number;
  /**
   * Returns true if the score clears the elevated-gap-band threshold
   * for the given regime (i.e. score ≥ minScoreForRegime + elevatedGapPremium).
   */
  passesElevatedGapGate: (regime: V2MarketRegime) => boolean;
}>;

// ─────────────────────────────────────────────────────────────────────────────
//  Internal helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Per-factor computation. Each factor returns its own score, reasons, and
 *  evidence. The factor is "ineligible" only when §10 explicitly says so. */
type FactorComputation = Readonly<{
  factor: MomentumScoreFactor;
  ineligible: boolean;
  ineligibleReason: string | null;
}>;

/** Volatility factor per §10.1. */
function computeVolatilityFactor(atrPct: number | null): FactorComputation {
  if (atrPct === null || !Number.isFinite(atrPct)) {
    return {
      ineligible: true,
      ineligibleReason: "ATR% unavailable or invalid (ATR14/reference price required)",
      factor: {
        name: "volatility",
        score: 0,
        max: 20,
        reasons: ["ATR% unavailable or invalid — candidate ineligible"],
        evidence: { atrPct: null },
      },
    };
  }
  // <0.35% is "ineligible" per §10.1. Hard-gate enforcement is upstream;
  // here we score 0 so the total reflects the real evaluation.
  if (atrPct < 0.35) {
    return {
      ineligible: true,
      ineligibleReason: "ATR% below 0.35% (v2 §10.1 ineligible)",
      factor: {
        name: "volatility",
        score: 0,
        max: 20,
        reasons: [`ATR% ${formatPct(atrPct)} is below 0.35%`],
        evidence: { atrPct, band: "BELOW_THRESHOLD" },
      },
    };
  }
  if (atrPct < 0.50) {
    return okFactor("volatility", 8, 20, [`ATR% ${formatPct(atrPct)} in 0.35–0.49% band`], { atrPct, band: "0.35-0.49" });
  }
  if (atrPct < 0.75) {
    return okFactor("volatility", 14, 20, [`ATR% ${formatPct(atrPct)} in 0.50–0.74% band`], { atrPct, band: "0.50-0.74" });
  }
  if (atrPct <= 1.50) {
    return okFactor("volatility", 20, 20, [`ATR% ${formatPct(atrPct)} in 0.75–1.50% preferred band`], { atrPct, band: "0.75-1.50" });
  }
  if (atrPct <= 2.00) {
    return okFactor("volatility", 14, 20, [`ATR% ${formatPct(atrPct)} in 1.51–2.00% band`], { atrPct, band: "1.51-2.00" });
  }
  return okFactor("volatility", 8, 20, [`ATR% ${formatPct(atrPct)} above 2.00% (caution band)`], { atrPct, band: "GT_2.00" });
}

/** Relative volume factor per §10.2. */
function computeRelativeVolumeFactor(rvol: number | null): FactorComputation {
  if (rvol === null || !Number.isFinite(rvol)) {
    return {
      ineligible: false,
      ineligibleReason: null,
      factor: {
        name: "relative_volume",
        score: 0,
        max: 20,
        reasons: ["RVOL unavailable — relative volume score defaulted to 0"],
        evidence: { rvol: null },
      },
    };
  }
  if (rvol < 1.20) {
    return okFactor("relative_volume", 0, 20, [`RVOL ${rvol.toFixed(2)} below 1.20 minimum`], { rvol, band: "BELOW_THRESHOLD" });
  }
  if (rvol < 1.50) {
    return okFactor("relative_volume", 8, 20, [`RVOL ${rvol.toFixed(2)} in 1.20–1.49 band`], { rvol, band: "1.20-1.49" });
  }
  if (rvol < 2.00) {
    return okFactor("relative_volume", 14, 20, [`RVOL ${rvol.toFixed(2)} in 1.50–1.99 band`], { rvol, band: "1.50-1.99" });
  }
  if (rvol < 3.00) {
    return okFactor("relative_volume", 18, 20, [`RVOL ${rvol.toFixed(2)} in 2.00–2.99 band`], { rvol, band: "2.00-2.99" });
  }
  return okFactor("relative_volume", 20, 20, [`RVOL ${rvol.toFixed(2)} ≥ 3.00`], { rvol, band: "GTE_3.00" });
}

/** Trend alignment factor per §10.3. */
function computeTrendFactor(trend: MomentumScoreInput["trend"]): FactorComputation {
  const reasons: string[] = [];
  const evidence: Record<string, boolean> = {
    priceAboveVwap: trend.priceAboveVwap,
    priceAboveEma20: trend.priceAboveEma20,
    ema20AboveEma50: trend.ema20AboveEma50,
    vwapReclaimTrigger: trend.vwapReclaimTrigger,
  };

  // §10.3 special case: VWAP Reclaim trigger closing above VWAP satisfies
  // the price-above-VWAP component even if the prior bar was below.
  const vwapSatisfied = trend.priceAboveVwap || trend.vwapReclaimTrigger;
  let score = 0;
  if (vwapSatisfied) {
    score += 5;
    reasons.push(
      trend.priceAboveVwap
        ? "Price > VWAP (5 pts)"
        : "VWAP Reclaim trigger closed above VWAP (5 pts, §10.3 special case)"
    );
  } else {
    reasons.push("Price ≤ VWAP (0 pts)");
  }
  if (trend.priceAboveEma20) {
    score += 5;
    reasons.push("Price > EMA20 (5 pts)");
  } else {
    reasons.push("Price ≤ EMA20 (0 pts)");
  }
  if (trend.ema20AboveEma50) {
    score += 5;
    reasons.push("EMA20 > EMA50 (5 pts)");
  } else {
    reasons.push("EMA20 ≤ EMA50 (0 pts)");
  }
  return okFactor("trend_alignment", score, 15, reasons, evidence);
}

/** Structure quality factor per §10.4 (5 pts each, max 20). */
function computeStructureFactor(structure: MomentumScoreInput["structure"]): FactorComputation {
  const reasons: string[] = [];
  let score = 0;
  if (structure.clearReferenceLevel) {
    score += 5;
    reasons.push("Clear reference level (5 pts)");
  } else {
    reasons.push("No clear reference level (0 pts)");
  }
  if (structure.levelRespectedByPriorBars) {
    score += 5;
    reasons.push("Level respected by prior bars (5 pts)");
  } else {
    reasons.push("Level not respected (0 pts)");
  }
  if (structure.structuralStopFitsAtrLimits) {
    score += 5;
    reasons.push("Structural stop fits ATR limits (5 pts)");
  } else {
    reasons.push("Structural stop violates ATR limits (0 pts)");
  }
  if (structure.sufficientHeadroom) {
    score += 5;
    reasons.push("Sufficient resistance headroom (5 pts)");
  } else {
    reasons.push("Insufficient resistance headroom (0 pts)");
  }
  return okFactor("structure_quality", score, 20, reasons, { ...structure });
}

/** Trigger quality factor per §10.5 (5 pts each, max 15). */
function computeTriggerFactor(trigger: MomentumScoreInput["triggerCandle"]): FactorComputation {
  const reasons: string[] = [];
  let score = 0;
  // "closes in the upper 35% of its range" → closeLocationValue ≥ 0.65
  if (trigger.closeLocationValue >= 0.65) {
    score += 5;
    reasons.push(`Close location ${trigger.closeLocationValue.toFixed(2)} in upper 35% (5 pts)`);
  } else {
    reasons.push(`Close location ${trigger.closeLocationValue.toFixed(2)} below upper 35% (0 pts)`);
  }
  // "is bullish and closes beyond the required setup level"
  if (trigger.isBullish && trigger.closesBeyondRequiredLevel) {
    score += 5;
    reasons.push("Bullish trigger closing beyond required level (5 pts)");
  } else {
    reasons.push("Trigger not bullish and beyond required level (0 pts)");
  }
  // "volume is greater than the immediately prior completed bar"
  if (trigger.volumeGreaterThanPrior === true) {
    score += 5;
    reasons.push("Trigger volume exceeds prior bar (5 pts)");
  } else if (trigger.volumeGreaterThanPrior === false) {
    reasons.push("Trigger volume ≤ prior bar (0 pts)");
  } else {
    reasons.push("Prior bar volume unavailable (0 pts)");
  }
  return okFactor("trigger_quality", score, 15, reasons, {
    closeLocationValue: trigger.closeLocationValue,
    isBullish: trigger.isBullish,
    closesBeyondRequiredLevel: trigger.closesBeyondRequiredLevel,
    volumeGreaterThanPrior: trigger.volumeGreaterThanPrior,
  });
}

/** Execution quality factor per §10.6 (max 10). */
function computeExecutionFactor(execution: MomentumScoreInput["execution"]): FactorComputation {
  const reasons: string[] = [];
  const evidence: Record<string, number | null | boolean> = {
    spreadBps: execution.spreadBps,
    orderNotionalPctOfFiveMinBarVolume: execution.orderNotionalPctOfFiveMinBarVolume,
  };

  // Spread component (max 5 pts).
  let spreadScore = 0;
  if (execution.spreadBps === null || !Number.isFinite(execution.spreadBps)) {
    reasons.push("Spread unavailable (0 pts)");
  } else if (execution.spreadBps > 20) {
    // >20 bps ⇒ ineligible per §10.6.
    return {
      ineligible: true,
      ineligibleReason: `Spread ${execution.spreadBps.toFixed(1)} bps exceeds 20 bps (v2 §10.6 ineligible)`,
      factor: {
        name: "execution_quality",
        score: 0,
        max: 10,
        reasons: [`Spread ${execution.spreadBps.toFixed(1)} bps > 20 bps`],
        evidence,
      },
    };
  } else if (execution.spreadBps <= 10) {
    spreadScore = 5;
    reasons.push(`Spread ${execution.spreadBps.toFixed(1)} bps ≤ 10 bps (5 pts)`);
  } else if (execution.spreadBps <= 15) {
    spreadScore = 3;
    reasons.push(`Spread ${execution.spreadBps.toFixed(1)} bps in 10–15 bps band (3 pts)`);
  } else {
    spreadScore = 1;
    reasons.push(`Spread ${execution.spreadBps.toFixed(1)} bps in 15–20 bps band (1 pt)`);
  }

  // Liquidity component (max 5 pts).
  // §10.6: "≤0.5% of latest 5-minute bar dollar volume".
  // The input `orderNotionalPctOfFiveMinBarVolume` is the percent value
  // (e.g. 0.4 means 0.4%, 1.0 means 1.0%, 1.5 means 1.5%).
  let liquidityScore = 0;
  const notionalPct = execution.orderNotionalPctOfFiveMinBarVolume;
  if (notionalPct === null || !Number.isFinite(notionalPct)) {
    reasons.push("Liquidity ratio unavailable (0 pts)");
  } else if (notionalPct > 1.0) {
    // >1.0% ⇒ resize or reject per §10.6.
    return {
      ineligible: true,
      ineligibleReason: `Order notional ${notionalPct.toFixed(2)}% of bar dollar volume exceeds 1.0% (v2 §10.6 ineligible)`,
      factor: {
        name: "execution_quality",
        score: spreadScore, // spread component is still recorded
        max: 10,
        reasons: [
          ...reasons,
          `Order notional ${notionalPct.toFixed(2)}% of bar dollar volume > 1.0%`,
        ],
        evidence,
      },
    };
  } else if (notionalPct <= 0.50) {
    liquidityScore = 5;
    reasons.push(`Order notional ${notionalPct.toFixed(2)}% of bar volume ≤ 0.50% (5 pts)`);
  } else if (notionalPct <= 0.75) {
    liquidityScore = 3;
    reasons.push(`Order notional ${notionalPct.toFixed(2)}% in 0.50–0.75% band (3 pts)`);
  } else {
    liquidityScore = 1;
    reasons.push(`Order notional ${notionalPct.toFixed(2)}% in 0.75–1.00% band (1 pt)`);
  }

  return okFactor("execution_quality", spreadScore + liquidityScore, 10, reasons, evidence);
}

// ─────────────────────────────────────────────────────────────────────────────
//  Public API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compute the 100-point Momentum Opportunity Score.
 *
 * The score is purely a function of the input. No I/O, no Date.now(), no
 * random — every output is deterministic for a given input.
 */
export function computeMomentumScore(input: MomentumScoreInput): MomentumScore {
  const factors: FactorComputation[] = [
    computeVolatilityFactor(input.atrPct),
    computeRelativeVolumeFactor(input.rvol),
    computeTrendFactor(input.trend),
    computeStructureFactor(input.structure),
    computeTriggerFactor(input.triggerCandle),
    computeExecutionFactor(input.execution),
  ];

  const total = factors.reduce((sum, f) => sum + f.factor.score, 0);
  const anyIneligible = factors.find((f) => f.ineligible);
  const ineligible = Boolean(anyIneligible);
  const ineligibleReason = anyIneligible?.ineligibleReason ?? null;

  const band = classifyBand(total);
  const gateConfig = DEFAULT_MOMENTUM_SCORE_GATE;

  const minScoreForRegime = (regime: V2MarketRegime): number => {
    if (regime === "HOSTILE") return Number.POSITIVE_INFINITY;
    if (regime === "NEUTRAL") return gateConfig.neutral;
    return gateConfig.supportive;
  };

  const passesRegimeGate = (regime: V2MarketRegime): boolean => {
    if (ineligible || regime === "HOSTILE") return false;
    return total >= minScoreForRegime(regime);
  };

  const elevatedGapScorePremium = gateConfig.elevatedGapPremium;

  const passesElevatedGapGate = (regime: V2MarketRegime): boolean => {
    if (ineligible || regime === "HOSTILE") return false;
    return total >= minScoreForRegime(regime) + elevatedGapScorePremium;
  };

  return Object.freeze({
    total,
    factors: Object.freeze(factors.map((f) => Object.freeze({
      ...f.factor,
      reasons: Object.freeze([...f.factor.reasons]),
      evidence: Object.freeze({ ...f.factor.evidence }),
    }))),
    band,
    ineligible,
    ineligibleReason,
    minScoreForRegime,
    passesRegimeGate,
    elevatedGapScorePremium,
    passesElevatedGapGate,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  Internal utilities
// ─────────────────────────────────────────────────────────────────────────────

function okFactor(
  name: MomentumScoreFactorName,
  score: number,
  max: number,
  reasons: ReadonlyArray<string>,
  evidence: Readonly<Record<string, number | boolean | string | null>>
): FactorComputation {
  return {
    ineligible: false,
    ineligibleReason: null,
    factor: {
      name,
      score,
      max,
      reasons,
      evidence,
    },
  };
}

/** Classify a total score into the §10.7 band. */
function classifyBand(total: number): MomentumScoreBand {
  if (total >= 85) return "A_PLUS";
  if (total >= 75) return "A";
  if (total >= 65) return "WATCH";
  return "IGNORE";
}

/** Format percentage points without another unit conversion (0.8 → "0.80%"). */
function formatPct(percentagePoints: number): string {
  return `${percentagePoints.toFixed(2)}%`;
}