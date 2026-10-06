/**
 * V2 Daily Report Extensions — pure functions that produce the v2-specific
 * metrics required by §27.3 (end-of-day review) and §31 (success metrics).
 *
 * Pure: no I/O. The runner (Phase 9) calls these and persists the results
 * to the journal.
 *
 * Categories produced:
 *   - Per-setup performance (Breakout / Breakout Retest / VWAP Reclaim / etc.)
 *   - Per-regime performance (SUPPORTIVE / NEUTRAL / HOSTILE)
 *   - Per-gap-band performance (NORMAL / ELEVATED / EXCLUDED)
 *   - Per-time-of-day performance (configurable buckets)
 *   - Per-exit-reason distribution
 *   - §31 secondary metrics (MAE/MFE, % reaching +1R/+2R within 3 bars, etc.)
 *   - Rejected-trigger cohort analysis (per R-28)
 */
import { computeAggregate, type ReplayAggregate, type ReplayTrade } from "./walk-forward-replay";

// ─────────────────────────────────────────────────────────────────────────────
//  Public types
// ─────────────────────────────────────────────────────────────────────────────

export type V2DailyReportVerdict =
  | "POSITIVE_DAY"           // expectancy > 0.05R, win rate > 40%
  | "NEUTRAL_DAY"            // expectancy in [-0.05, 0.05]
  | "NEGATIVE_DAY"           // expectancy < -0.05R
  | "NO_TRADES";             // 0 trades

export type V2DailyReport = Readonly<{
  sessionDate: string;
  verdict: V2DailyReportVerdict;
  /** Overall aggregate of the day's trades. */
  aggregate: ReplayAggregate;
  /** Per-setup breakdown. */
  perSetup: Readonly<Record<ReplayTrade["setup"], ReplayAggregate>>;
  /** Per-regime breakdown. */
  perRegime: Readonly<Record<ReplayTrade["regime"], ReplayAggregate>>;
  /** Per-gap-band breakdown. */
  perGapBand: Readonly<Record<ReplayTrade["gapBand"], ReplayAggregate>>;
  /** Per-exit-reason counts. */
  perExitReason: Readonly<Record<ReplayTrade["exitReason"], number>>;
  /** Rejected-trigger cohort analysis. */
  rejectedTriggerCohort: RejectedTriggerCohortReport;
  /** §31 secondary metrics. */
  secondaryMetrics: V2SecondaryMetrics;
}>;

/** Rejected-trigger cohort analysis per R-28. */
export type RejectedTriggerCohortReport = Readonly<{
  totalRejections: number;
  /** % of rejections that reached +1R within the lookback window. */
  pctReached1R: number;
  /** % of rejections that reached +2R within the lookback window. */
  pctReached2R: number;
  /** Average final close in R-multiples for rejected trades. */
  avgFinalCloseR: number;
  /**
   * Calibration signal: if rejectedTriggerCohort has higher success rate
   * than executed trades, the gates are too strict. This is exposed for
   * the journal so the operator can recalibrate.
   */
  gatesPotentiallyTooStrict: boolean;
}>;

/** §31 secondary metrics. */
export type V2SecondaryMetrics = Readonly<{
  /** Average MAE in R-multiples. */
  maeInR: number;
  /** Average MFE in R-multiples. */
  mfeInR: number;
  /** Median MAE. */
  medianMaeInR: number;
  /** Median MFE. */
  medianMfeInR: number;
  /** % of trades reaching +1R within 3 bars. */
  pctReached1RWithin3Bars: number;
  /** % of trades reaching +2R within 3 bars. */
  pctReached2RWithin3Bars: number;
  /** % of trades closed by time stop. */
  pctClosedByTimeStop: number;
  /** % of trades invalidated at Bar 1. */
  pctInvalidatedBar1: number;
}>;

// ─────────────────────────────────────────────────────────────────────────────
//  Pure report builders
// ─────────────────────────────────────────────────────────────────────────────

/** Inputs to the v2 daily report. */
export type V2DailyReportInput = Readonly<{
  sessionDate: string;
  trades: ReadonlyArray<ReplayTrade>;
  rejectedTriggers: ReadonlyArray<{
    outcome1RReached: boolean | null;
    outcome2RReached: boolean | null;
    outcomeFinalCloseR: number | null;
  }>;
  /** Optional MAE/MFE per trade. If omitted, secondary metrics default to 0. */
  maeMfePerTrade?: ReadonlyArray<{ tradeId: string; maeInR: number; mfeInR: number }>;
}>;

/**
 * Build the v2 daily report. Pure function of the input.
 */
export function buildV2DailyReport(input: V2DailyReportInput): V2DailyReport {
  const aggregate = computeAggregate(input.trades);
  const perSetup = aggregateBySetup(input.trades);
  const perRegime = aggregateByRegime(input.trades);
  const perGapBand = aggregateByGapBand(input.trades);
  const perExitReason = countByExitReason(input.trades);
  const rejectedTriggerCohort = buildRejectedTriggerCohort(input.rejectedTriggers, aggregate);
  const secondaryMetrics = computeSecondaryMetrics(input.trades, input.maeMfePerTrade);
  const verdict = classifyVerdict(aggregate.tradeCount, aggregate.expectancyInR, aggregate.winRate);

  return Object.freeze({
    sessionDate: input.sessionDate,
    verdict,
    aggregate: Object.freeze(aggregate),
    perSetup: Object.freeze({
      BREAKOUT: perSetup.BREAKOUT,
      BREAKOUT_RETEST: perSetup.BREAKOUT_RETEST,
      VWAP_RECLAIM: perSetup.VWAP_RECLAIM,
      TREND_PULLBACK: perSetup.TREND_PULLBACK,
      RANGE_BREAK: perSetup.RANGE_BREAK,
    }),
    perRegime: Object.freeze({
      SUPPORTIVE: perRegime.SUPPORTIVE,
      NEUTRAL: perRegime.NEUTRAL,
      HOSTILE: perRegime.HOSTILE,
    }),
    perGapBand: Object.freeze({
      NORMAL: perGapBand.NORMAL,
      ELEVATED: perGapBand.ELEVATED,
      EXCLUDED: perGapBand.EXCLUDED,
    }),
    perExitReason: Object.freeze(perExitReason),
    rejectedTriggerCohort: Object.freeze(rejectedTriggerCohort),
    secondaryMetrics: Object.freeze(secondaryMetrics),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  Internal builders
// ─────────────────────────────────────────────────────────────────────────────

function aggregateBySetup(trades: ReadonlyArray<ReplayTrade>): Record<ReplayTrade["setup"], ReplayAggregate> {
  const setups: ReplayTrade["setup"][] = ["BREAKOUT", "BREAKOUT_RETEST", "VWAP_RECLAIM", "TREND_PULLBACK", "RANGE_BREAK"];
  const result = {} as Record<ReplayTrade["setup"], ReplayAggregate>;
  for (const setup of setups) {
    result[setup] = computeAggregate(trades.filter((t) => t.setup === setup));
  }
  return result;
}

function aggregateByRegime(trades: ReadonlyArray<ReplayTrade>): Record<ReplayTrade["regime"], ReplayAggregate> {
  const regimes: ReplayTrade["regime"][] = ["SUPPORTIVE", "NEUTRAL", "HOSTILE"];
  const result = {} as Record<ReplayTrade["regime"], ReplayAggregate>;
  for (const regime of regimes) {
    result[regime] = computeAggregate(trades.filter((t) => t.regime === regime));
  }
  return result;
}

function aggregateByGapBand(trades: ReadonlyArray<ReplayTrade>): Record<ReplayTrade["gapBand"], ReplayAggregate> {
  const bands: ReplayTrade["gapBand"][] = ["NORMAL", "ELEVATED", "EXCLUDED"];
  const result = {} as Record<ReplayTrade["gapBand"], ReplayAggregate>;
  for (const band of bands) {
    result[band] = computeAggregate(trades.filter((t) => t.gapBand === band));
  }
  return result;
}

function countByExitReason(trades: ReadonlyArray<ReplayTrade>): Record<ReplayTrade["exitReason"], number> {
  const result = {} as Record<ReplayTrade["exitReason"], number>;
  for (const t of trades) {
    result[t.exitReason] = (result[t.exitReason] ?? 0) + 1;
  }
  return result;
}

function buildRejectedTriggerCohort(
  rejected: ReadonlyArray<{ outcome1RReached: boolean | null; outcome2RReached: boolean | null; outcomeFinalCloseR: number | null }>,
  executedAggregate: ReplayAggregate,
): RejectedTriggerCohortReport {
  const totalRejections = rejected.length;
  if (totalRejections === 0) {
    return {
      totalRejections: 0,
      pctReached1R: 0,
      pctReached2R: 0,
      avgFinalCloseR: 0,
      gatesPotentiallyTooStrict: false,
    };
  }
  const reached1R = rejected.filter((r) => r.outcome1RReached === true).length;
  const reached2R = rejected.filter((r) => r.outcome2RReached === true).length;
  const closeRs = rejected
    .map((r) => r.outcomeFinalCloseR)
    .filter((r): r is number => r !== null);
  const avgFinalCloseR = closeRs.length > 0
    ? closeRs.reduce((s, v) => s + v, 0) / closeRs.length
    : 0;

  // Calibration signal: if rejections reached +1R more often than executed
  // trades, gates may be too strict.
  const rejectedPct1R = reached1R / totalRejections;
  const gatesPotentiallyTooStrict = rejectedPct1R > executedAggregate.pctReached1RWithin3Bars;

  return {
    totalRejections,
    pctReached1R: rejectedPct1R,
    pctReached2R: reached2R / totalRejections,
    avgFinalCloseR,
    gatesPotentiallyTooStrict,
  };
}

function computeSecondaryMetrics(
  trades: ReadonlyArray<ReplayTrade>,
  maeMfePerTrade?: ReadonlyArray<{ tradeId: string; maeInR: number; mfeInR: number }>,
): V2SecondaryMetrics {
  if (trades.length === 0) {
    return {
      maeInR: 0,
      mfeInR: 0,
      medianMaeInR: 0,
      medianMfeInR: 0,
      pctReached1RWithin3Bars: 0,
      pctReached2RWithin3Bars: 0,
      pctClosedByTimeStop: 0,
      pctInvalidatedBar1: 0,
    };
  }

  const maeValues = (maeMfePerTrade ?? []).map((m) => m.maeInR).sort((a, b) => a - b);
  const mfeValues = (maeMfePerTrade ?? []).map((m) => m.mfeInR).sort((a, b) => a - b);

  const reached1R = trades.filter((t) => t.rMultiple >= 1).length;
  const reached2R = trades.filter((t) => t.rMultiple >= 2).length;
  const timeStopExits = trades.filter((t) => t.exitReason === "BAR_5" || t.exitReason === "TIME_STOP").length;
  const bar1Exits = trades.filter((t) => t.exitReason === "BAR_1").length;

  return {
    maeInR: maeValues.length > 0 ? maeValues.reduce((s, v) => s + v, 0) / maeValues.length : 0,
    mfeInR: mfeValues.length > 0 ? mfeValues.reduce((s, v) => s + v, 0) / mfeValues.length : 0,
    medianMaeInR: maeValues.length > 0 ? maeValues[Math.floor(maeValues.length / 2)] : 0,
    medianMfeInR: mfeValues.length > 0 ? mfeValues[Math.floor(mfeValues.length / 2)] : 0,
    pctReached1RWithin3Bars: reached1R / trades.length,
    pctReached2RWithin3Bars: reached2R / trades.length,
    pctClosedByTimeStop: timeStopExits / trades.length,
    pctInvalidatedBar1: bar1Exits / trades.length,
  };
}

function classifyVerdict(tradeCount: number, expectancy: number, winRate: number): V2DailyReportVerdict {
  if (tradeCount === 0) return "NO_TRADES";
  if (expectancy < -0.05) return "NEGATIVE_DAY";
  if (expectancy > 0.05 && winRate > 0.4) return "POSITIVE_DAY";
  return "NEUTRAL_DAY";
}