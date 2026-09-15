import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TRADING_PROFILE } from "@/lib/trading-engine/trading-profile";
import { STRATEGY_CONTRACT_VERSION } from "@/lib/trading-engine/pipeline-contracts";
import type { ReplayBacktestInput, ReplaySignal } from "@/lib/trading-engine/backtesting";

vi.mock("@/lib/db", () => ({
  prisma: {
    backtestRun: { create: vi.fn() },
    engineMetric: { createMany: vi.fn() },
  },
}));

import { prisma } from "@/lib/db";
import {
  calculateBacktestMetrics,
  calculateBenchmarkReturnPct,
  persistBacktestRun,
  replaySignal,
  runReplayBacktest,
  splitWalkForwardSessions,
} from "@/lib/trading-engine/backtesting";

const prismaMock = prisma as unknown as {
  backtestRun: { create: ReturnType<typeof vi.fn> };
  engineMetric: { createMany: ReturnType<typeof vi.fn> };
};

const asOf = "2026-09-08T14:00:00.000Z";

type ReplaySignalOverrides = Omit<Partial<ReplaySignal>, "risk" | "planning" | "outcome"> & {
  risk?: Partial<ReplaySignal["risk"]>;
  planning?: Partial<ReplaySignal["planning"]>;
  outcome?: Partial<ReplaySignal["outcome"]>;
};

function signal(overrides: ReplaySignalOverrides = {}): ReplaySignal {
  const base: ReplaySignal = {
    signalId: "signal-1",
    qualityDecisionId: "quality-1",
    symbol: "SHOP.TO",
    sessionId: "session-1",
    universeSnapshotAt: "2026-09-08T13:30:00.000Z",
    barTime: "2026-09-08T13:55:00.000Z",
    asOf,
    universeIncluded: true,
    risk: {
      candidate: {
        analysisId: "analysis-1",
        userId: "user-1",
        accountId: "acct-1",
        symbol: "SHOP.TO",
        strategyVersion: "rules-mvp-1",
        profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
        barTime: "2026-09-08T13:55:00.000Z",
        qualityPassed: true,
        score: 82,
      },
      account: {
        id: "acct-1",
        currency: "CAD",
        equity: "100000.0000",
        cashAvailable: "90000.0000",
      },
      proposedTrade: {
        symbol: "SHOP.TO",
        direction: "long",
        entryPrice: "12.6000",
        stopPrice: "12.3000",
        targetPrice: "13.2000",
        latestPrice: "12.5900",
        estimatedSlippageBps: 10,
      },
      portfolio: {
        openPositionCount: 0,
        openRiskAmount: "0.0000",
        grossExposureAmount: "0.0000",
        symbolExposureAmount: "0.0000",
        sectorExposureAmount: "0.0000",
        dayRealizedPnl: "0.0000",
        currentDrawdownPct: 0,
        consecutiveLosses: 0,
      },
      liquidity: { averageDailyVolumeShares: 1_000_000 },
      controls: { killSwitchActive: false, inputsStale: false },
      profile: DEFAULT_TRADING_PROFILE,
      asOf,
    },
    planning: {
      signal: {
        contractVersion: STRATEGY_CONTRACT_VERSION,
        signalId: "signal-1",
        profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
        strategyVersionId: "rules-mvp-1",
        setup: "BREAKOUT",
        direction: "LONG",
        symbol: "SHOP.TO",
        barTime: "2026-09-08T13:55:00.000Z",
        state: "TRIGGERED",
        triggerPrice: "12.6030",
        invalidationPrice: "12.3040",
        targetPrice: "13.2030",
        expiresAt: "2026-09-08T14:05:00.000Z",
        evidence: [{ code: "SETUP_BREAKOUT_TRIGGERED", passed: true, message: "Breakout triggered", measured: {} }],
      },
      qualityDecisionId: "quality-1",
      market: { currentPrice: "12.5900" },
      execution: { tickSize: "0.01", lotSize: 1 },
    },
    outcome: {
      entryPrice: "12.6000",
      exitPrice: "13.2000",
      exitAt: "2026-09-08T15:30:00.000Z",
      exitReason: "target",
      availableVolumeShares: 100_000,
    },
  };
  return {
    ...base,
    ...overrides,
    risk: { ...base.risk, ...overrides.risk },
    planning: { ...base.planning, ...overrides.planning },
    outcome: { ...base.outcome, ...overrides.outcome },
  };
}

function backtestInput(overrides: Partial<ReplayBacktestInput> = {}): ReplayBacktestInput {
  return {
    userId: "user-1",
    accountId: "acct-1",
    profile: DEFAULT_TRADING_PROFILE,
    strategyVersionId: "rules-mvp-1",
    config: {
      datasetVersion: "dataset-v1",
      engineVersion: "engine-v1",
      randomSeed: "seed-1",
      fillModel: {
        spreadBps: 10,
        slippageBps: 5,
        latencyMs: 500,
        maxParticipationPct: 2,
        commissionPerShare: "0.01",
        minimumCommission: "1.00",
      },
      benchmark: "NONE",
    },
    sessions: [{ sessionId: "session-1", sessionDate: "2026-09-08", signals: [signal()] }],
    ...overrides,
  };
}

describe("replay backtesting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.backtestRun.create.mockResolvedValue({ id: "backtest-1" });
    prismaMock.engineMetric.createMany.mockResolvedValue({ count: 10 });
  });

  it("replays the same point-in-time dataset deterministically", () => {
    const input = backtestInput({
      sessions: [
        { sessionId: "session-2", sessionDate: "2026-09-09", signals: [signal({ signalId: "signal-2", qualityDecisionId: "quality-2", sessionId: "session-2", asOf: "2026-09-09T14:00:00.000Z", outcome: { exitAt: "2026-09-09T15:00:00.000Z" } })] },
        { sessionId: "session-1", sessionDate: "2026-09-08", signals: [signal()] },
      ],
    });

    expect(runReplayBacktest(input)).toEqual(runReplayBacktest({ ...input, sessions: [...input.sessions].reverse() }));
  });

  it("models bid/ask spread, slippage, fees, latency, and volume-constrained partial fills", () => {
    const result = replaySignal(signal({ outcome: { availableVolumeShares: 1_000 } }), DEFAULT_TRADING_PROFILE, backtestInput().config.fillModel);

    expect(result).toMatchObject({
      status: "COMPLETED",
      plannedQty: "833.00000000",
      filledQty: "20.00000000",
      entryFillPrice: "12.6126",
      exitFillPrice: "13.1868",
      commission: "2.0000",
      realizedPnl: "9.4840",
      rMultiple: "1.6352",
      holdTimeSeconds: 5399,
    });
  });

  it("rejects stale/invalid risk inputs fail-closed using production risk evaluation", () => {
    const result = replaySignal(signal({
      risk: { ...signal().risk, controls: { killSwitchActive: false, inputsStale: true } },
    }), DEFAULT_TRADING_PROFILE, backtestInput().config.fillModel);

    expect(result.status).toBe("REJECTED");
    expect(result.reasonCodes).toContain("RISK_STALE_INPUTS");
  });

  it("rejects lookahead and survivorship-corrupted replay rows", () => {
    const lookahead = replaySignal(signal({ universeSnapshotAt: "2026-09-08T13:56:00.000Z" }), DEFAULT_TRADING_PROFILE, backtestInput().config.fillModel);
    const survivorship = replaySignal(signal({ universeIncluded: false }), DEFAULT_TRADING_PROFILE, backtestInput().config.fillModel);

    expect(lookahead).toMatchObject({ status: "REJECTED", reasonCodes: ["REPLAY_LOOKAHEAD_DETECTED"] });
    expect(survivorship).toMatchObject({ status: "REJECTED", reasonCodes: ["REPLAY_UNIVERSE_MEMBERSHIP_REJECTED"] });
  });

  it("reports expectancy, profit factor, drawdown, exposure, and benchmark metrics", () => {
    const metrics = calculateBacktestMetrics([
      { signalId: "win", symbol: "A.TO", status: "COMPLETED", reasonCodes: [], realizedPnl: "100.0000", holdTimeSeconds: 60 },
      { signalId: "loss", symbol: "B.TO", status: "COMPLETED", reasonCodes: [], realizedPnl: "-40.0000", holdTimeSeconds: 120 },
      { signalId: "reject", symbol: "C.TO", status: "REJECTED", reasonCodes: ["RISK_STALE_INPUTS"] },
    ]);

    expect(metrics).toEqual({
      trades: 3,
      closedTrades: 2,
      rejectedSignals: 1,
      wins: 1,
      losses: 1,
      expectancy: "30.0000",
      profitFactor: "2.5000",
      totalPnl: "60.0000",
      maxDrawdown: "40.0000",
      exposureSeconds: 180,
      benchmarkReturnPct: "0.0000",
    });
  });

  it("computes equal-weight benchmark return across the run window", () => {
    const barsBySymbol = {
      // +10% over the window
      "A.TO": [
        { time: 1, open: 100, high: 100, low: 100, close: 100, volume: 1000 },
        { time: 2, open: 110, high: 110, low: 110, close: 110, volume: 1000 },
      ],
      // -5% over the window
      "B.TO": [
        { time: 1, open: 200, high: 200, low: 200, close: 200, volume: 1000 },
        { time: 2, open: 190, high: 190, low: 190, close: 190, volume: 1000 },
      ],
      // ignored: only one bar
      "C.TO": [{ time: 1, open: 50, high: 50, low: 50, close: 50, volume: 1000 }],
      // ignored: starting close is zero
      "D.TO": [
        { time: 1, open: 0, high: 0, low: 0, close: 0, volume: 1000 },
        { time: 2, open: 1, high: 1, low: 1, close: 1, volume: 1000 },
      ],
    };

    expect(calculateBenchmarkReturnPct(barsBySymbol, "EQUAL_WEIGHT_UNIVERSE")).toBe("2.5000");
  });

  it("returns 0.0000 when benchmark mode is NONE or no bars contribute", () => {
    expect(calculateBenchmarkReturnPct(undefined, "EQUAL_WEIGHT_UNIVERSE")).toBe("0.0000");
    expect(calculateBenchmarkReturnPct({}, "EQUAL_WEIGHT_UNIVERSE")).toBe("0.0000");
    expect(calculateBenchmarkReturnPct({ "X.TO": [] }, "EQUAL_WEIGHT_UNIVERSE")).toBe("0.0000");
    expect(
      calculateBenchmarkReturnPct({
        "X.TO": [{ time: 1, open: 0, high: 0, low: 0, close: 0, volume: 0 }],
      }, "EQUAL_WEIGHT_UNIVERSE"),
    ).toBe("0.0000");
    expect(
      calculateBenchmarkReturnPct(
        {
          "A.TO": [
            { time: 1, open: 100, high: 100, low: 100, close: 100, volume: 1000 },
            { time: 2, open: 110, high: 110, low: 110, close: 110, volume: 1000 },
          ],
        },
        "NONE",
      ),
    ).toBe("0.0000");
  });

  it("threads benchmark mode through runReplayBacktest metrics", () => {
    const barsBySymbol = {
      "SHOP.TO": [
        { time: 1, open: 12.5, high: 12.6, low: 12.4, close: 12.5, volume: 1000 },
        { time: 2, open: 12.7, high: 12.8, low: 12.6, close: 12.75, volume: 1000 },
      ],
    };

    const result = runReplayBacktest(
      backtestInput({
        config: {
          datasetVersion: "dataset-v1",
          engineVersion: "engine-v1",
          randomSeed: "seed-1",
          fillModel: backtestInput().config.fillModel,
          benchmark: "EQUAL_WEIGHT_UNIVERSE",
        },
        barsBySymbol,
      }),
    );

    // (12.75 - 12.5) / 12.5 * 100 = 2.0000
    expect(result.metrics.benchmarkReturnPct).toBe("2.0000");

    // Default (NONE) keeps the historical contract.
    const noBenchmark = runReplayBacktest(backtestInput({ barsBySymbol }));
    expect(noBenchmark.metrics.benchmarkReturnPct).toBe("0.0000");
  });

  it("creates anchored walk-forward train/test windows", () => {
    expect(splitWalkForwardSessions([
      { sessionDate: "2026-09-03" },
      { sessionDate: "2026-09-01" },
      { sessionDate: "2026-09-02" },
    ], 2)).toEqual([
      {
        train: [{ sessionDate: "2026-09-01" }, { sessionDate: "2026-09-02" }],
        test: [{ sessionDate: "2026-09-03" }],
      },
    ]);
  });

  it("attaches a forward-performance table to the replay result when intraday bars are provided", () => {
    // bars start at the trigger bar time and step forward at 300s (5m) intervals.
    const start = Math.floor(new Date("2026-09-08T13:55:00.000Z").getTime() / 1000);
    const closes = [10.0, 10.05, 10.10, 10.20, 10.30, 10.40, 10.50, 10.60, 10.70, 10.80, 10.90, 11.00, 11.10];
    const bars = closes.map((close, index) => ({
      time: start + index * 300,
      open: close,
      high: close + 0.05,
      low: close - 0.05,
      close,
      volume: 1000,
    }));

    const result = runReplayBacktest(backtestInput({ barsBySymbol: { "SHOP.TO": bars } }));

    expect(result.forwardPerformance.horizons.map((row) => row.horizonBars)).toEqual([1, 2, 3, 4, 6, 9, 12]);
    // +3 bar horizon: entry bar = bars[1] (10.05), +3 bar = bars[4] (10.30) → return ≈ +2.49%.
    const threeBar = result.forwardPerformance.horizons.find((row) => row.horizonBars === 3);
    expect(threeBar?.tradeCount).toBe(1);
    expect(Number(threeBar?.avgReturn)).toBeCloseTo(2.488, 2);
    expect(threeBar?.winRate).toBe("1.0000");
    // +12 bar horizon: entry bars[1] (10.05), +12 bar = bars[13]... out of range.
    const twelveBar = result.forwardPerformance.horizons.find((row) => row.horizonBars === 12);
    expect(twelveBar?.tradeCount).toBe(0);
  });

  it("persists per-horizon forward-performance engineMetric rows", async () => {
    const start = Math.floor(new Date("2026-09-08T13:55:00.000Z").getTime() / 1000);
    const bars = Array.from({ length: 14 }, (_, i) => ({
      time: start + i * 300,
      open: 10,
      high: 10.05,
      low: 9.95,
      close: 10 + i * 0.05,
      volume: 1000,
    }));

    const input = backtestInput({ barsBySymbol: { "SHOP.TO": bars } });
    const result = runReplayBacktest(input);

    await expect(persistBacktestRun({
      userId: input.userId,
      accountId: input.accountId,
      profileVersionId: input.profile.profileVersionId,
      strategyVersionId: input.strategyVersionId,
      datasetVersion: input.config.datasetVersion,
      config: { engineVersion: input.config.engineVersion, fillModel: input.config.fillModel },
      randomSeed: input.config.randomSeed,
      result,
      now: new Date("2026-09-08T20:00:00.000Z"),
    })).resolves.toEqual({ id: "backtest-1" });

    const createManyCalls = prismaMock.engineMetric.createMany.mock.calls;
    const allData = createManyCalls.flatMap((call) => (call[0] as { data: unknown[] }).data);
    const forwardMetricNames = new Set(
      (allData as Array<{ name: string }>).map((d) => d.name).filter((name) => name.startsWith("forward_")),
    );
    // 7 horizons × 5 metrics each = 35 forward metrics.
    expect(forwardMetricNames.size).toBe(35);
    expect(forwardMetricNames.has("forward_return_3bars")).toBe(true);
    expect(forwardMetricNames.has("forward_mae_3bars")).toBe(true);
    expect(forwardMetricNames.has("forward_mfe_3bars")).toBe(true);
    expect(forwardMetricNames.has("forward_winrate_3bars")).toBe(true);
    expect(forwardMetricNames.has("forward_tradecount_3bars")).toBe(true);
  });

  it("persists dataset/config/engine versions, random seed, and numeric metrics", async () => {
    const input = backtestInput();
    const result = runReplayBacktest(input);

    await expect(persistBacktestRun({
      userId: input.userId,
      accountId: input.accountId,
      profileVersionId: input.profile.profileVersionId,
      strategyVersionId: input.strategyVersionId,
      datasetVersion: input.config.datasetVersion,
      config: { engineVersion: input.config.engineVersion, fillModel: input.config.fillModel },
      randomSeed: input.config.randomSeed,
      result,
      now: new Date("2026-09-08T20:00:00.000Z"),
    })).resolves.toEqual({ id: "backtest-1" });

    expect(prismaMock.backtestRun.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: "COMPLETED",
        datasetVersion: "dataset-v1",
        randomSeed: "seed-1",
        metrics: result.metrics,
      }),
    }));
    expect(prismaMock.engineMetric.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.arrayContaining([
        expect.objectContaining({ scope: "BACKTEST", scopeId: "backtest-1", name: "expectancy" }),
        expect.objectContaining({ scope: "BACKTEST", scopeId: "backtest-1", name: "profitFactor" }),
      ]),
      skipDuplicates: true,
    }));
  });
});
