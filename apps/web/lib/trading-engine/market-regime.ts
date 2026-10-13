/**
 * Market Regime Classifier — pure logic for the v2 strategy's
 * SUPPORTIVE / NEUTRAL / HOSTILE regime classification (§22 of
 * tasks/tsx-short-duration-momentum-strategy-v2.md).
 *
 * Pure: no Prisma, no market-data calls, no I/O. The caller is responsible
 * for fetching the proxy's bar stream and feeding it in. This keeps the
 * classifier testable with synthetic fixtures.
 *
 * The regime is a hard eligibility gate (§22.3):
 *   SUPPORTIVE: candidate score must be ≥ 75
 *   NEUTRAL:    candidate score must be ≥ 80
 *   HOSTILE:    no new long entries (regardless of score)
 *
 * Re-evaluation cadence is up to the runner (R-25: every 30 minutes by default
 * or whenever new bars arrive). The classifier itself is stateless — the same
 * bar stream always produces the same regime.
 */
import { Decimal } from "@prisma/client/runtime/library";
import type { V2MarketRegime } from "./pipeline-contracts";

// ─────────────────────────────────────────────────────────────────────────────
//  Public types
// ─────────────────────────────────────────────────────────────────────────────

/** Minimal bar shape accepted by the classifier. Compatible with
 *  `@/lib/market-data/types` Bar. */
export interface RegimeBar {
  /** Unix timestamp in seconds (Yahoo Finance convention). */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Per-§22.1 inputs the classifier needs in addition to bar history. */
export type MarketRegimeInput = Readonly<{
  /** Bars of the proxy symbol (e.g. XIU.TO) sorted ascending by time.
   *  Must include at least one bar to produce a classification. */
  bars: ReadonlyArray<RegimeBar>;
  /** Pre-computed VWAP for the proxy (typically session VWAP). */
  vwap: number | null;
  /** Pre-computed EMA over the proxy's recent closes. */
  emaShort: number;
  /** Pre-computed EMA over the proxy's longer history of closes. */
  emaLong: number;
  /** The opening-range low (lowest low of the first ~30 min of session). */
  openingRangeLow: number | null;
  /** The opening-range high (highest high of the first ~30 min of session). */
  openingRangeHigh: number | null;
  /** The session open price (used by R-08 "negative session momentum" rule). */
  sessionOpenPrice: number;
  /** The current price (typically the latest bar's close). */
  currentPrice: number;
  /** Negative session-change threshold in percentage points (R-08): -0.3 means -0.30%. */
  negativeSessionChangePct?: number;
}>;

/** Default profile-derived config (mirrors v2 §28). */
export const DEFAULT_MARKET_REGIME_CONFIG: Readonly<{
  /** EMA short period (closes) — default 20. */
  emaShortPeriod: 20;
  /** EMA long period (closes) — default 50. */
  emaLongPeriod: 50;
  /** Negative session-change threshold in percentage points (R-08): -0.3 means -0.30%. */
  negativeSessionChangePct: -0.3;
  /** Min bars required for classification. */
  minBarsForClassification: 20;
}> = Object.freeze({
  emaShortPeriod: 20,
  emaLongPeriod: 50,
  negativeSessionChangePct: -0.3,
  minBarsForClassification: 20,
});

/** A single decision produced by the classifier. */
export type MarketRegimeDecision = Readonly<{
  regime: V2MarketRegime;
  /** Diagnostic score, 0..1, for logging/dashboard purposes.
   *  SUPPORTIVE → 0.85, NEUTRAL → 0.50, HOSTILE → 0.15. */
  score: number;
  /** Stable, machine-readable reason codes. */
  reasonCodes: ReadonlyArray<string>;
  /** Human-readable messages describing which conditions held. */
  reasons: ReadonlyArray<string>;
  /** Diagnostic snapshot of the input (sanitized — no raw bar stream). */
  inputs: Readonly<{
    vwap: number | null;
    emaShort: number;
    emaLong: number;
    openingRangeLow: number | null;
    openingRangeHigh: number | null;
    sessionOpenPrice: number;
    currentPrice: number;
    /** Fractional session return: -0.003 means -0.30% (not percentage points). */
    sessionChangePct: number;
    barCount: number;
  }>;
}>;

/** A regime-gate result for the runner (§22.3 + R-10). */
export type RegimeGateDecision = Readonly<{
  allowed: boolean;
  reasonCode:
    | "REGIME_HOSTILE_NO_ENTRY"
    | "REGIME_NEUTRAL_SCORE_BELOW_THRESHOLD"
    | "REGIME_SUPPORTIVE_SCORE_BELOW_THRESHOLD"
    | "REGIME_PASS";
  /** The minimum score required to clear the gate, given the regime. */
  minRequiredScore: number;
  /** The current score (passed through for logging). */
  currentScore: number;
}>;

// ─────────────────────────────────────────────────────────────────────────────
//  Public API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Classify the current market regime from a proxy bar stream.
 *
 * Deterministic and pure: same input → same output, no side effects.
 *
 * Per §22.2 + R-08 + R-25:
 *   - SUPPORTIVE:  price > VWAP AND price > EMA20 AND EMA20 ≥ EMA50
 *   - HOSTILE:     (price below OR-low AND price < VWAP) OR
 *                 (price < VWAP AND EMA20 < EMA50 AND negative session momentum)
 *   - NEUTRAL:     everything else
 */
export function classifyMarketRegime(input: MarketRegimeInput): MarketRegimeDecision {
  const negativeSessionChangePct = input.negativeSessionChangePct ?? DEFAULT_MARKET_REGIME_CONFIG.negativeSessionChangePct;

  const sessionChangePct = computeSessionChangePct(input.currentPrice, input.sessionOpenPrice);
  const negativeSessionChangeFraction = new Decimal(negativeSessionChangePct.toString()).div(100);
  // Compare price deltas in Decimal to keep exact threshold equality non-hostile;
  // binary subtraction/division can move an equal return below the strict boundary.
  const negativeSessionMomentum = input.sessionOpenPrice > 0
    ? new Decimal(input.currentPrice.toString()).minus(input.sessionOpenPrice.toString()).lt(
        new Decimal(input.sessionOpenPrice.toString()).mul(negativeSessionChangeFraction)
      )
    : new Decimal(sessionChangePct.toString()).lt(negativeSessionChangeFraction);

  const conditions = evaluateConditions({
    currentPrice: input.currentPrice,
    vwap: input.vwap,
    emaShort: input.emaShort,
    emaLong: input.emaLong,
    openingRangeLow: input.openingRangeLow,
    negativeSessionMomentum,
  });

  let regime: V2MarketRegime;
  let score: number;
  const reasonCodes: string[] = [];
  const reasons: string[] = [];

  // HOSTILE check (per §22.2 + R-08)
  if (conditions.hostileOpeningRangeBreak || conditions.hostileTrendBreakWithNegativeMomentum) {
    regime = "HOSTILE";
    score = 0.15;
    if (conditions.hostileOpeningRangeBreak) {
      reasonCodes.push("HOSTILE_OPENING_RANGE_BREAK");
      reasons.push(
        `Price ${input.currentPrice.toFixed(2)} below opening-range low ` +
        `${input.openingRangeLow?.toFixed(2) ?? "n/a"} and below VWAP ` +
        `${input.vwap?.toFixed(2) ?? "n/a"}`
      );
    }
    if (conditions.hostileTrendBreakWithNegativeMomentum) {
      reasonCodes.push("HOSTILE_TREND_BREAK_NEGATIVE_MOMENTUM");
      reasons.push(
        `Price < VWAP, EMA20 (${input.emaShort.toFixed(2)}) < EMA50 (${input.emaLong.toFixed(2)}), ` +
        `session change ${(sessionChangePct * 100).toFixed(2)}% < ${negativeSessionChangePct.toFixed(2)}%`
      );
    }
  } else if (conditions.supportive) {
    regime = "SUPPORTIVE";
    score = 0.85;
    reasonCodes.push("SUPPORTIVE_ALL_CLAUSES");
    reasons.push(
      `Price > VWAP (${input.vwap?.toFixed(2) ?? "n/a"}), ` +
      `Price > EMA20 (${input.emaShort.toFixed(2)}), ` +
      `EMA20 ≥ EMA50 (${input.emaLong.toFixed(2)})`
    );
  } else {
    regime = "NEUTRAL";
    score = 0.50;
    reasonCodes.push("NEUTRAL_FALLTHROUGH");
    reasons.push(
      "Not all SUPPORTIVE conditions met and no HOSTILE conditions triggered. " +
      `Session change ${(sessionChangePct * 100).toFixed(2)}%.`
    );
  }

  return Object.freeze({
    regime,
    score,
    reasonCodes: Object.freeze([...reasonCodes]),
    reasons: Object.freeze([...reasons]),
    inputs: Object.freeze({
      vwap: input.vwap,
      emaShort: input.emaShort,
      emaLong: input.emaLong,
      openingRangeLow: input.openingRangeLow,
      openingRangeHigh: input.openingRangeHigh,
      sessionOpenPrice: input.sessionOpenPrice,
      currentPrice: input.currentPrice,
      sessionChangePct,
      barCount: input.bars.length,
    }),
  });
}

/**
 * Regime gate (per §22.3). Returns whether a given score is allowed to trade
 * in the given regime, with reason codes for the journal.
 *
 * Score threshold logic per §22.3:
 *   - SUPPORTIVE → 75
 *   - NEUTRAL    → 80
 *   - HOSTILE    → never (no new long entries)
 *
 * The thresholds are sourced from the v2 profile's quality.minScoreSupportive
 * and quality.minScoreNeutral. The caller passes them in to keep this
 * module pure.
 */
export function evaluateRegimeGate(input: {
  regime: V2MarketRegime;
  candidateScore: number;
  minScoreSupportive: number;
  minScoreNeutral: number;
}): RegimeGateDecision {
  if (input.regime === "HOSTILE") {
    return Object.freeze({
      allowed: false,
      reasonCode: "REGIME_HOSTILE_NO_ENTRY",
      minRequiredScore: Number.POSITIVE_INFINITY,
      currentScore: input.candidateScore,
    });
  }
  const minRequired = input.regime === "NEUTRAL" ? input.minScoreNeutral : input.minScoreSupportive;
  if (input.candidateScore < minRequired) {
    return Object.freeze({
      allowed: false,
      reasonCode:
        input.regime === "NEUTRAL"
          ? "REGIME_NEUTRAL_SCORE_BELOW_THRESHOLD"
          : "REGIME_SUPPORTIVE_SCORE_BELOW_THRESHOLD",
      minRequiredScore: minRequired,
      currentScore: input.candidateScore,
    });
  }
  return Object.freeze({
    allowed: true,
    reasonCode: "REGIME_PASS",
    minRequiredScore: minRequired,
    currentScore: input.candidateScore,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  Helper: VWAP / EMA from a bar stream
//  (Provided so the runner can derive the required inputs from a single call.
//   Pre-computing in the runner is also fine — both are exported.)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compute session VWAP from a bar stream. Uses typical price
 * ((H + L + C) / 3) × volume. Returns null if total volume is 0.
 */
export function calculateVwapFromBars(bars: ReadonlyArray<RegimeBar>): number | null {
  let sumPv = 0;
  let sumV = 0;
  for (const bar of bars) {
    const typical = (bar.high + bar.low + bar.close) / 3;
    sumPv += typical * bar.volume;
    sumV += bar.volume;
  }
  if (sumV <= 0) return null;
  return sumPv / sumV;
}

/**
 * Compute EMA of bar closes. Seed = first value. Alpha = 2 / (period + 1).
 * Returns 0 for empty input.
 *
 * Note: the seed strategy here matches `continuation-gate.ts` (single-value
 * seed) for consistency with the existing codebase.
 */
export function calculateEmaFromBars(bars: ReadonlyArray<RegimeBar>, period: number): number {
  if (bars.length === 0 || period <= 0) return 0;
  if (bars.length === 1) return bars[0].close;
  const alpha = 2 / (period + 1);
  let e = bars[0].close;
  for (let i = 1; i < bars.length; i += 1) {
    e = alpha * bars[i].close + (1 - alpha) * e;
  }
  return e;
}

/**
 * Compute the opening-range low and high from the first N bars of the session.
 * Returns nulls if no bars are provided. The caller chooses the bar count
 * (typically 6 = first 30 minutes of 5-min bars).
 */
export function calculateOpeningRange(
  bars: ReadonlyArray<RegimeBar>,
  barsToConsider: number = 6
): { low: number | null; high: number | null } {
  if (bars.length === 0 || barsToConsider <= 0) return { low: null, high: null };
  const window = bars.slice(0, Math.min(barsToConsider, bars.length));
  if (window.length === 0) return { low: null, high: null };
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const bar of window) {
    if (bar.low < low) low = bar.low;
    if (bar.high > high) high = bar.high;
  }
  return { low, high };
}

/**
 * Build a MarketRegimeInput directly from a proxy bar stream. Convenience
 * helper for the runner — computes VWAP, EMAs, opening range, session open,
 * and current price from the bar stream.
 */
export function buildMarketRegimeInputFromBars(input: {
  bars: ReadonlyArray<RegimeBar>;
  openingRangeBars?: number;
  emaShortPeriod?: number;
  emaLongPeriod?: number;
  /** Percentage points: -0.3 means -0.30%, matching MarketRegimeInput. */
  negativeSessionChangePct?: number;
  /** Use the most recent bar's open as session open if true. */
  useFirstBarOpenAsSessionOpen?: boolean;
}): MarketRegimeInput {
  const emaShortPeriod = input.emaShortPeriod ?? DEFAULT_MARKET_REGIME_CONFIG.emaShortPeriod;
  const emaLongPeriod = input.emaLongPeriod ?? DEFAULT_MARKET_REGIME_CONFIG.emaLongPeriod;
  const openingRangeBars = input.openingRangeBars ?? 6;
  const negativeSessionChangePct =
    input.negativeSessionChangePct ?? DEFAULT_MARKET_REGIME_CONFIG.negativeSessionChangePct;
  const useFirstBarOpen = input.useFirstBarOpenAsSessionOpen ?? true;

  const vwap = calculateVwapFromBars(input.bars);
  const emaShort = calculateEmaFromBars(input.bars, emaShortPeriod);
  const emaLong = calculateEmaFromBars(input.bars, emaLongPeriod);
  const openingRange = calculateOpeningRange(input.bars, openingRangeBars);
  const lastBar = input.bars[input.bars.length - 1];
  const firstBar = input.bars[0];
  const sessionOpenPrice = useFirstBarOpen && firstBar ? firstBar.open : lastBar?.close ?? 0;
  const currentPrice = lastBar?.close ?? 0;

  return {
    bars: input.bars,
    vwap,
    emaShort,
    emaLong,
    openingRangeLow: openingRange.low,
    openingRangeHigh: openingRange.high,
    sessionOpenPrice,
    currentPrice,
    negativeSessionChangePct,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Internal helpers
// ─────────────────────────────────────────────────────────────────────────────

function computeSessionChangePct(currentPrice: number, sessionOpenPrice: number): number {
  if (sessionOpenPrice <= 0) return 0;
  return (currentPrice - sessionOpenPrice) / sessionOpenPrice;
}

type ConditionEvaluation = Readonly<{
  supportive: boolean;
  hostileOpeningRangeBreak: boolean;
  hostileTrendBreakWithNegativeMomentum: boolean;
}>;

function evaluateConditions(input: {
  currentPrice: number;
  vwap: number | null;
  emaShort: number;
  emaLong: number;
  openingRangeLow: number | null;
  negativeSessionMomentum: boolean;
}): ConditionEvaluation {
  const vwapValid = input.vwap !== null;
  const aboveVwap = vwapValid && input.currentPrice > (input.vwap as number);
  const belowVwap = vwapValid && input.currentPrice < (input.vwap as number);
  const aboveEmaShort = input.currentPrice > input.emaShort;
  const emaStacked = input.emaShort >= input.emaLong;

  // §22.2 SUPPORTIVE: price > VWAP AND price > EMA20 AND EMA20 ≥ EMA50
  const supportive = aboveVwap && aboveEmaShort && emaStacked;

  // §22.2 HOSTILE clause 1: price below opening-range low AND price < VWAP
  // Both conditions are required; if vwap is unavailable, the clause cannot
  // be evaluated and is treated as not triggered.
  const hostileOpeningRangeBreak =
    input.openingRangeLow !== null &&
    input.currentPrice < input.openingRangeLow &&
    belowVwap;

  // §22.2 HOSTILE clause 2: price < VWAP AND EMA20 < EMA50 AND negative session momentum
  const hostileTrendBreakWithNegativeMomentum =
    belowVwap && input.emaShort < input.emaLong && input.negativeSessionMomentum;

  return { supportive, hostileOpeningRangeBreak, hostileTrendBreakWithNegativeMomentum };
}