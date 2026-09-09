import type { BacktestFillModel, ReplayBacktestResult } from "./backtesting";

export type ReplayGateResult = {
  passed: boolean;
  reasonCodes: string[];
  metrics: {
    datasetVersion: string;
    engineVersion: string;
    randomSeed: string;
    trades: number;
    closedTrades: number;
    outOfSampleExpectancy: string;
    profitFactor: string;
    maxDrawdown: string;
  };
};

export const REPLAY_GATE_REASON_CODES = {
  noSpreadModeled: "REPLAY_GATE_NO_SPREAD_MODELED",
  noSlippageModeled: "REPLAY_GATE_NO_SLIPPAGE_MODELED",
  noCommissionModeled: "REPLAY_GATE_NO_COMMISSION_MODELED",
  lookaheadDetected: "REPLAY_GATE_LOOKAHEAD_DETECTED",
  survivorshipDetected: "REPLAY_GATE_SURVIVORSHIP_DETECTED",
  timestampMismatchDetected: "REPLAY_GATE_TIMESTAMP_MISMATCH_DETECTED",
  insufficientTrades: "REPLAY_GATE_INSUFFICIENT_TRADES",
  nonPositiveExpectancy: "REPLAY_GATE_NON_POSITIVE_EXPECTANCY",
  lowProfitFactor: "REPLAY_GATE_LOW_PROFIT_FACTOR",
} as const;

const MIN_TRADES = 30;
const MIN_PROFIT_FACTOR = 1.2;

export function evaluateReplayGate(
  result: ReplayBacktestResult,
  fillModel: BacktestFillModel
): ReplayGateResult {
  const reasonCodes: string[] = [];

  if (fillModel.spreadBps <= 0) reasonCodes.push(REPLAY_GATE_REASON_CODES.noSpreadModeled);
  if (fillModel.slippageBps <= 0) reasonCodes.push(REPLAY_GATE_REASON_CODES.noSlippageModeled);
  if (Number(fillModel.commissionPerShare) <= 0) reasonCodes.push(REPLAY_GATE_REASON_CODES.noCommissionModeled);

  const hasLookahead = result.trades.some((t) => t.reasonCodes.includes("REPLAY_LOOKAHEAD_DETECTED"));
  if (hasLookahead) reasonCodes.push(REPLAY_GATE_REASON_CODES.lookaheadDetected);

  const hasSurvivorship = result.trades.some((t) => t.reasonCodes.includes("REPLAY_UNIVERSE_MEMBERSHIP_REJECTED"));
  if (hasSurvivorship) reasonCodes.push(REPLAY_GATE_REASON_CODES.survivorshipDetected);

  const hasTimestampMismatch = result.trades.some((t) => t.reasonCodes.includes("REPLAY_INPUT_TIMESTAMP_MISMATCH"));
  if (hasTimestampMismatch) reasonCodes.push(REPLAY_GATE_REASON_CODES.timestampMismatchDetected);

  if (result.metrics.closedTrades < MIN_TRADES) reasonCodes.push(REPLAY_GATE_REASON_CODES.insufficientTrades);
  if (Number(result.metrics.expectancy) <= 0) reasonCodes.push(REPLAY_GATE_REASON_CODES.nonPositiveExpectancy);
  if (Number(result.metrics.profitFactor) <= MIN_PROFIT_FACTOR) reasonCodes.push(REPLAY_GATE_REASON_CODES.lowProfitFactor);

  return {
    passed: reasonCodes.length === 0,
    reasonCodes,
    metrics: {
      datasetVersion: result.datasetVersion,
      engineVersion: result.engineVersion,
      randomSeed: result.randomSeed,
      trades: result.metrics.trades,
      closedTrades: result.metrics.closedTrades,
      outOfSampleExpectancy: result.metrics.expectancy,
      profitFactor: result.metrics.profitFactor,
      maxDrawdown: result.metrics.maxDrawdown,
    },
  };
}
