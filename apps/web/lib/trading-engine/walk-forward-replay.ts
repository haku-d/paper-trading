/**
 * Walk-Forward Replay Harness — measures out-of-sample R-expectancy per
 * setup, regime, and gap band per v2 §26.
 *
 * Per R-12: training window = 30 trades, test window = 30 trades, step = 10.
 * Per R-13: cost modeling must include spread, slippage, commissions,
 * bar-close decision delay, next-executable-price behavior.
 *
 * This module is pure with respect to its inputs (a pre-computed sequence
 * of trade results). The runner (Phase 9) populates the sequence by running
 * the strategy over historical data; this module then computes walk-forward
 * statistics.
 */
import { Decimal } from "@prisma/client/runtime/library";

// ─────────────────────────────────────────────────────────────────────────────
//  Public types
// ─────────────────────────────────────────────────────────────────────────────

/** A single trade result, expressed in R-multiples and dollars. */
export type ReplayTrade = Readonly<{
  /** Trade identifier (for debugging only). */
  id: string;
  /** The setup that triggered this trade. */
  setup: "BREAKOUT" | "BREAKOUT_RETEST" | "VWAP_RECLAIM" | "TREND_PULLBACK" | "RANGE_BREAK";
  /** The market regime at trade entry. */
  regime: "SUPPORTIVE" | "NEUTRAL" | "HOSTILE";
  /** The gap band at trade entry. */
  gapBand: "NORMAL" | "ELEVATED" | "EXCLUDED";
  /** The exit reason (v2 §31). */
  exitReason: "TARGET" | "STOP" | "BAR_1" | "BAR_2" | "BAR_3" | "BAR_5" | "TIME_STOP" | "PROTECTIVE_STOP";
  /** Realized P&L in R-multiples. */
  rMultiple: number;
  /** Realized P&L in dollars (after costs). */
  pnlDollars: number;
  /** Number of bars the trade was held. */
  holdingBars: number;
  /** Slippage in bps vs. planned entry. */
  slippageBps: number;
}>;

/** Walk-forward configuration per R-12. */
export type WalkForwardConfig = Readonly<{
  trainingWindowTrades: number;   // default 30
  testWindowTrades: number;       // default 30
  stepTrades: number;             // default 10
}>;

export const DEFAULT_WALK_FORWARD_CONFIG: WalkForwardConfig = Object.freeze({
  trainingWindowTrades: 30,
  testWindowTrades: 30,
  stepTrades: 10,
});

/** Per-fold result. */
export type WalkForwardFold = Readonly<{
  foldIndex: number;
  trainingPeriod: { from: number; to: number };  // trade indices
  testPeriod: { from: number; to: number };
  testResults: ReplayAggregate;
}>;

/** Aggregate metrics over a set of trades. */
export type ReplayAggregate = Readonly<{
  tradeCount: number;
  expectancyInR: number;          // mean rMultiple
  profitFactor: number;            // sum(winners) / |sum(losers)|
  winRate: number;                 // 0..1
  averageWinnerR: number;
  averageLoserR: number;
  medianR: number;
  averageHoldingBars: number;
  maxR: number;
  minR: number;
  pctReached1RWithin3Bars: number;
  pctReached2RWithin3Bars: number;
  pctClosedByTimeStop: number;
  pctInvalidatedBar1: number;
  pctExtendedOnce: number;
  pctExtendedTwice: number;
  pnlDollars: number;
}>;

/** Full walk-forward result. */
export type WalkForwardResult = Readonly<{
  folds: ReadonlyArray<WalkForwardFold>;
  aggregate: ReplayAggregate;
  stability: Readonly<{
    expectancyStdDev: number;
    perFoldProfitFactors: ReadonlyArray<number>;
    perFoldExpectancies: ReadonlyArray<number>;
  }>;
}>;

// ─────────────────────────────────────────────────────────────────────────────
//  Pure aggregate computation
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pure: compute aggregate metrics for a set of trades.
 *
 * Used both for individual test-window results and for the overall aggregate.
 */
export function computeAggregate(trades: ReadonlyArray<ReplayTrade>): ReplayAggregate {
  const n = trades.length;
  if (n === 0) {
    return {
      tradeCount: 0,
      expectancyInR: 0,
      profitFactor: 0,
      winRate: 0,
      averageWinnerR: 0,
      averageLoserR: 0,
      medianR: 0,
      averageHoldingBars: 0,
      maxR: 0,
      minR: 0,
      pctReached1RWithin3Bars: 0,
      pctReached2RWithin3Bars: 0,
      pctClosedByTimeStop: 0,
      pctInvalidatedBar1: 0,
      pctExtendedOnce: 0,
      pctExtendedTwice: 0,
      pnlDollars: 0,
    };
  }

  const rValues = trades.map((t) => t.rMultiple).sort((a, b) => a - b);
  const winners = trades.filter((t) => t.rMultiple > 0);
  const losers = trades.filter((t) => t.rMultiple <= 0);
  const sumWinners = winners.reduce((s, t) => s + t.rMultiple, 0);
  const sumLosers = Math.abs(losers.reduce((s, t) => s + t.rMultiple, 0));

  const pct = (n: number) => n / trades.length;
  const reaching1R = trades.filter((t) => t.rMultiple >= 1).length;
  const reaching2R = trades.filter((t) => t.rMultiple >= 2).length;
  const timeStopExits = trades.filter((t) => t.exitReason === "BAR_5" || t.exitReason === "TIME_STOP").length;
  const bar1Exits = trades.filter((t) => t.exitReason === "BAR_1").length;
  const extendedOnce = trades.filter((t) => t.holdingBars === 4).length;  // Bar 4 = 1 extension
  const extendedTwice = trades.filter((t) => t.holdingBars === 5).length;  // Bar 5 = 2 extensions

  return {
    tradeCount: n,
    expectancyInR: rValues.reduce((s, v) => s + v, 0) / n,
    profitFactor: sumLosers > 0 ? sumWinners / sumLosers : sumWinners > 0 ? Number.POSITIVE_INFINITY : 0,
    winRate: pct(winners.length),
    averageWinnerR: winners.length > 0 ? sumWinners / winners.length : 0,
    averageLoserR: losers.length > 0 ? -sumLosers / losers.length : 0,
    medianR: rValues[Math.floor(n / 2)],
    averageHoldingBars: trades.reduce((s, t) => s + t.holdingBars, 0) / n,
    maxR: rValues[n - 1],
    minR: rValues[0],
    pctReached1RWithin3Bars: pct(reaching1R),
    pctReached2RWithin3Bars: pct(reaching2R),
    pctClosedByTimeStop: pct(timeStopExits),
    pctInvalidatedBar1: pct(bar1Exits),
    pctExtendedOnce: pct(extendedOnce),
    pctExtendedTwice: pct(extendedTwice),
    pnlDollars: trades.reduce((s, t) => s + t.pnlDollars, 0),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Walk-forward
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pure: run a walk-forward evaluation on a sequence of replay trades.
 *
 * Per R-12:
 *   - Training window of N trades → estimate per-setup expectancy.
 *   - Test window of M trades → measure out-of-sample expectancy.
 *   - Step K trades → advance and recompute.
 *
 * Returns per-fold results plus an aggregate over all test windows and a
 * stability metric (std-dev of per-fold expectancies).
 */
export function runWalkForward(
  trades: ReadonlyArray<ReplayTrade>,
  config: WalkForwardConfig = DEFAULT_WALK_FORWARD_CONFIG,
): WalkForwardResult {
  const { trainingWindowTrades, testWindowTrades, stepTrades } = config;
  const folds: WalkForwardFold[] = [];

  for (let i = 0; i + trainingWindowTrades + testWindowTrades <= trades.length; i += stepTrades) {
    const testFrom = i + trainingWindowTrades;
    const testTo = Math.min(testFrom + testWindowTrades, trades.length);
    const testTrades = trades.slice(testFrom, testTo);
    const testResults = computeAggregate(testTrades);
    folds.push({
      foldIndex: folds.length + 1,
      trainingPeriod: { from: i, to: i + trainingWindowTrades - 1 },
      testPeriod: { from: testFrom, to: testTo - 1 },
      testResults,
    });
  }

  // Aggregate: combine all test-window trades across folds.
  const allTestTrades = folds.flatMap((f) => trades.slice(f.testPeriod.from, f.testPeriod.to + 1));
  const aggregate = computeAggregate(allTestTrades);

  // Stability: std-dev of per-fold expectancies.
  const expectancies = folds.map((f) => f.testResults.expectancyInR);
  const meanExpectancy = expectancies.length > 0
    ? expectancies.reduce((s, v) => s + v, 0) / expectancies.length
    : 0;
  const variance = expectancies.length > 0
    ? expectancies.reduce((s, v) => s + (v - meanExpectancy) ** 2, 0) / expectancies.length
    : 0;
  const expectancyStdDev = Math.sqrt(variance);

  return Object.freeze({
    folds: Object.freeze(folds),
    aggregate: Object.freeze(aggregate),
    stability: Object.freeze({
      expectancyStdDev,
      perFoldProfitFactors: Object.freeze(folds.map((f) => f.testResults.profitFactor)),
      perFoldExpectancies: Object.freeze(expectancies),
    }),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  Setup / regime / gap-band filters
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Run walk-forward filtered to a specific setup, regime, gap band, or
 * any combination. Used by Phase 11 reporting for the per-setup
 * performance table (§31).
 */
export function runWalkForwardFiltered(
  trades: ReadonlyArray<ReplayTrade>,
  filter: {
    setup?: ReplayTrade["setup"];
    regime?: ReplayTrade["regime"];
    gapBand?: ReplayTrade["gapBand"];
  },
  config: WalkForwardConfig = DEFAULT_WALK_FORWARD_CONFIG,
): WalkForwardResult {
  const filtered = trades.filter((t) =>
    (filter.setup === undefined || t.setup === filter.setup) &&
    (filter.regime === undefined || t.regime === filter.regime) &&
    (filter.gapBand === undefined || t.gapBand === filter.gapBand)
  );
  return runWalkForward(filtered, config);
}