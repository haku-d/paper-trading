import { describe, expect, it } from "vitest";
import type { BacktestFillModel, ReplayBacktestResult } from "../backtesting";
import { evaluateReplayGate, REPLAY_GATE_REASON_CODES } from "../replay-gate";

const validFillModel: BacktestFillModel = {
  spreadBps: 10,
  slippageBps: 5,
  latencyMs: 500,
  maxParticipationPct: 2,
  commissionPerShare: "0.01",
  minimumCommission: "1.00",
};

const passingResult: ReplayBacktestResult = {
  datasetVersion: "v1",
  engineVersion: "v1",
  randomSeed: "seed",
  trades: [], // the gate only checks the `metrics` numbers and reasonCodes within trades
  metrics: {
    trades: 40,
    closedTrades: 35,
    rejectedSignals: 5,
    wins: 20,
    losses: 15,
    expectancy: "1.5000",
    profitFactor: "1.2500",
    totalPnl: "100.0000",
    maxDrawdown: "5.0000",
    exposureSeconds: 10000,
    benchmarkReturnPct: "0.0000",
  },
  forwardPerformance: { horizons: [] },
};

describe("evaluateReplayGate", () => {
  it("passes when all modeling, structural, and performance criteria are met", () => {
    const result = evaluateReplayGate(passingResult, validFillModel);
    
    expect(result.passed).toBe(true);
    expect(result.reasonCodes).toEqual([]);
    expect(result.metrics).toMatchObject({
      outOfSampleExpectancy: "1.5000",
      profitFactor: "1.2500",
      closedTrades: 35,
    });
  });

  it("fails if realistic execution costs are not modeled", () => {
    const zeroSpreadModel = { ...validFillModel, spreadBps: 0 };
    const zeroSlippageModel = { ...validFillModel, slippageBps: 0 };
    const zeroCommissionModel = { ...validFillModel, commissionPerShare: "0.00" };

    expect(evaluateReplayGate(passingResult, zeroSpreadModel).reasonCodes).toContain(REPLAY_GATE_REASON_CODES.noSpreadModeled);
    expect(evaluateReplayGate(passingResult, zeroSlippageModel).reasonCodes).toContain(REPLAY_GATE_REASON_CODES.noSlippageModeled);
    expect(evaluateReplayGate(passingResult, zeroCommissionModel).reasonCodes).toContain(REPLAY_GATE_REASON_CODES.noCommissionModeled);
  });

  it("fails if lookahead, survivorship bias, or timestamp mismatches are detected in the trade results", () => {
    const compromisedResult: ReplayBacktestResult = {
      ...passingResult,
      trades: [
        { signalId: "1", symbol: "A.TO", status: "REJECTED", reasonCodes: ["REPLAY_LOOKAHEAD_DETECTED"] },
        { signalId: "2", symbol: "B.TO", status: "REJECTED", reasonCodes: ["REPLAY_UNIVERSE_MEMBERSHIP_REJECTED"] },
        { signalId: "3", symbol: "C.TO", status: "REJECTED", reasonCodes: ["REPLAY_INPUT_TIMESTAMP_MISMATCH"] },
      ],
    };

    const evaluated = evaluateReplayGate(compromisedResult, validFillModel);
    
    expect(evaluated.passed).toBe(false);
    expect(evaluated.reasonCodes).toEqual(expect.arrayContaining([
      REPLAY_GATE_REASON_CODES.lookaheadDetected,
      REPLAY_GATE_REASON_CODES.survivorshipDetected,
      REPLAY_GATE_REASON_CODES.timestampMismatchDetected,
    ]));
  });

  it("fails if the backtest produced insufficient trades", () => {
    const lowTradesResult: ReplayBacktestResult = {
      ...passingResult,
      metrics: { ...passingResult.metrics, closedTrades: 29 },
    };

    const evaluated = evaluateReplayGate(lowTradesResult, validFillModel);
    expect(evaluated.passed).toBe(false);
    expect(evaluated.reasonCodes).toContain(REPLAY_GATE_REASON_CODES.insufficientTrades);
  });

  it("fails if expectancy is not strictly positive or profit factor is below threshold", () => {
    const badMetricsResult: ReplayBacktestResult = {
      ...passingResult,
      metrics: { 
        ...passingResult.metrics, 
        expectancy: "0.0000", 
        profitFactor: "1.2000" // Requires > 1.2, not >= 1.2
      },
    };

    const evaluated = evaluateReplayGate(badMetricsResult, validFillModel);
    expect(evaluated.passed).toBe(false);
    expect(evaluated.reasonCodes).toContain(REPLAY_GATE_REASON_CODES.nonPositiveExpectancy);
    expect(evaluated.reasonCodes).toContain(REPLAY_GATE_REASON_CODES.lowProfitFactor);
  });
});
