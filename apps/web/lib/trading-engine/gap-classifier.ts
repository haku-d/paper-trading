/**
 * Gap Classifier — pure logic for the v2 strategy's gap-band classification
 * (§5) and elevated-risk score premium (R-15).
 *
 * Pure: no Prisma, no market-data calls, no I/O. The caller is responsible
 * for computing todayOpen and priorClose and feeding them in.
 *
 * Per v2 §5.2 + R-15:
 *   - |Gap| < 3%        → NORMAL    (allowed, no extra constraint)
 *   - 3% ≤ |Gap| ≤ 8%   → ELEVATED  (allowed, but score ≥ minScoreSupportive + 5)
 *   - |Gap| > 8%        → EXCLUDED  (no setups triggered regardless of score)
 */
import type { V2GapBand } from "./pipeline-contracts";

// ─────────────────────────────────────────────────────────────────────────────
//  Public types
// ─────────────────────────────────────────────────────────────────────────────

/** Configuration for gap-band classification, sourced from the v2 profile. */
export type GapClassifierConfig = Readonly<{
  /** Lower bound of the ELEVATED band (default 3.0%). */
  elevatedMinPct: number;
  /** Upper bound of the ELEVATED band (default 8.0%). */
  elevatedMaxPct: number;
  /** Absolute exclusion threshold above which symbols are EXCLUDED (default 8.0%). */
  exclusionPct: number;
  /** Score premium required in the ELEVATED band (default 5 points, R-15). */
  elevatedScorePremium: number;
}>;

/** Default config matching v2 strategy doc §28 + R-15. */
export const DEFAULT_GAP_CLASSIFIER_CONFIG: GapClassifierConfig = Object.freeze({
  elevatedMinPct: 3.0,
  elevatedMaxPct: 8.0,
  exclusionPct: 8.0,
  elevatedScorePremium: 5,
});

/** Inputs to the gap classifier. */
export type GapInput = Readonly<{
  /** Today's open price. */
  todayOpen: number;
  /** Prior regular-session close. */
  priorClose: number;
  /** Optional config override. */
  config?: GapClassifierConfig;
}>;

/** The classifier's decision. */
export type GapDecision = Readonly<{
  /** Signed gap percent, e.g. +0.5 means today opened 0.5% above prior close. */
  gapPct: number;
  /** Absolute gap percent. */
  absoluteGapPct: number;
  /** The band the gap falls into. */
  band: V2GapBand;
  /** Whether setups are allowed to trigger for this symbol. */
  allowed: boolean;
  /**
   * If band = ELEVATED, this is the minimum score required to trade.
   * Computed as `supportiveMinScore + elevatedScorePremium`. Otherwise null.
   */
  requiredScoreIfElevated: number | null;
  /** Human-readable reason. */
  reason: string;
}>;

/** Result of the elevated-score gate. */
export type ElevatedScoreGate = Readonly<{
  passes: boolean;
  requiredScore: number;
  currentScore: number;
  reasonCode:
    | "GAP_ELEVATED_SCORE_BELOW_REQUIRED"
    | "GAP_ELEVATED_SCORE_OK";
}>;

// ─────────────────────────────────────────────────────────────────────────────
//  Public API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compute gap % per v2 §5.1:
 *   gapPct = (todayOpen - priorClose) / priorClose * 100
 *
 * Returns null if priorClose is non-positive (cannot compute a percent).
 */
export function computeGapPct(input: { todayOpen: number; priorClose: number }): number | null {
  if (input.priorClose <= 0) return null;
  return ((input.todayOpen - input.priorClose) / input.priorClose) * 100;
}

/**
 * Classify the gap into NORMAL / ELEVATED / EXCLUDED per §5.2 + R-15.
 */
export function classifyGap(input: GapInput): GapDecision {
  const config = input.config ?? DEFAULT_GAP_CLASSIFIER_CONFIG;

  const gapPct = computeGapPct({ todayOpen: input.todayOpen, priorClose: input.priorClose });
  if (gapPct === null) {
    return Object.freeze({
      gapPct: 0,
      absoluteGapPct: 0,
      band: "NORMAL",
      allowed: true,
      requiredScoreIfElevated: null,
      reason: "Prior close is non-positive; gap cannot be computed, defaulting to NORMAL",
    });
  }

  const absoluteGapPct = Math.abs(gapPct);

  // EXCLUDED band: |Gap| > exclusionPct (default 8%)
  if (absoluteGapPct > config.exclusionPct) {
    return Object.freeze({
      gapPct,
      absoluteGapPct,
      band: "EXCLUDED",
      allowed: false,
      requiredScoreIfElevated: null,
      reason: `Absolute gap ${absoluteGapPct.toFixed(2)}% exceeds exclusion threshold ${config.exclusionPct.toFixed(2)}% — symbol excluded from Strategy v2`,
    });
  }

  // ELEVATED band: elevatedMinPct ≤ |Gap| ≤ elevatedMaxPct (default 3% ≤ |Gap| ≤ 8%)
  if (absoluteGapPct >= config.elevatedMinPct) {
    // The required score depends on the regime, which the runner provides.
    // Here we return the premium; the runner combines it with minScoreSupportive.
    return Object.freeze({
      gapPct,
      absoluteGapPct,
      band: "ELEVATED",
      allowed: true,
      requiredScoreIfElevated: null,  // set later by evaluateElevatedScoreGate
      reason: `Absolute gap ${absoluteGapPct.toFixed(2)}% in elevated band ` +
        `[${config.elevatedMinPct.toFixed(2)}%, ${config.elevatedMaxPct.toFixed(2)}%] — ` +
        `requires elevated score threshold (SUPPORTIVE min + ${config.elevatedScorePremium})`,
    });
  }

  // NORMAL band: |Gap| < elevatedMinPct (default < 3%)
  return Object.freeze({
    gapPct,
    absoluteGapPct,
    band: "NORMAL",
    allowed: true,
    requiredScoreIfElevated: null,
    reason: `Absolute gap ${absoluteGapPct.toFixed(2)}% in normal band (< ${config.elevatedMinPct.toFixed(2)}%)`,
  });
}

/**
 * Evaluate whether a candidate score clears the elevated-score gate (R-15).
 *
 * Only meaningful when the band is ELEVATED. For NORMAL or EXCLUDED bands,
 * the runner should not call this function (the band itself gates the trade).
 */
export function evaluateElevatedScoreGate(input: {
  band: V2GapBand;
  candidateScore: number;
  minScoreSupportive: number;
  config?: GapClassifierConfig;
}): ElevatedScoreGate {
  const config = input.config ?? DEFAULT_GAP_CLASSIFIER_CONFIG;

  if (input.band !== "ELEVATED") {
    return Object.freeze({
      passes: true,
      requiredScore: 0,
      currentScore: input.candidateScore,
      reasonCode: "GAP_ELEVATED_SCORE_OK",
    });
  }

  const requiredScore = input.minScoreSupportive + config.elevatedScorePremium;
  const passes = input.candidateScore >= requiredScore;
  return Object.freeze({
    passes,
    requiredScore,
    currentScore: input.candidateScore,
    reasonCode: passes
      ? "GAP_ELEVATED_SCORE_OK"
      : "GAP_ELEVATED_SCORE_BELOW_REQUIRED",
  });
}