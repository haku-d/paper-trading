import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuote: vi.fn(),
    getBars: vi.fn(),
    getNews: vi.fn(),
  },
}));

vi.mock("@/lib/trading-engine/persistence", () => ({
  buildTradingEngineHardGateContext: vi.fn(),
  getLatestBarTime: vi.fn((bars: Array<{ time: number }>) =>
    bars.length ? new Date(bars[bars.length - 1].time * 1000) : null,
  ),
  persistTradingEngineAnalysis: vi.fn(),
}));

vi.mock("@/lib/trading-engine/trading-profile-repository", () => ({
  getOrCreateActiveTradingProfile: vi.fn(),
}));

vi.mock("@/lib/trading-engine/autonomous-paper-engine", () => ({
  executeAutonomousPaperEntryFromAnalysis: vi.fn(),
}));

import {
  getCompletedDailyBarsForMandate,
  getCompletedDecisionBars,
  runShadowAnalysisForSymbol,
} from "@/lib/trading-engine/shadow-analysis";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { type Quote } from "@/lib/market-data/types";
import {
  buildTradingEngineHardGateContext,
  persistTradingEngineAnalysis,
} from "@/lib/trading-engine/persistence";
import { getOrCreateActiveTradingProfile } from "@/lib/trading-engine/trading-profile-repository";
import { executeAutonomousPaperEntryFromAnalysis } from "@/lib/trading-engine/autonomous-paper-engine";
import { DEFAULT_TRADING_PROFILE } from "@/lib/trading-engine/trading-profile";

function makeDailyBar(date: string, volume = 1_000_000) {
  return {
    time: Date.parse(date) / 1000,
    open: 10,
    high: 11,
    low: 9,
    close: 10,
    volume,
  };
}

describe("shadow analysis decision bars", () => {
  it("excludes the currently forming five-minute bar when XTSE is open even if the provider says closed", () => {
    const bars = [
      { time: Date.parse("2026-08-31T14:00:00.000Z") / 1000 },
      { time: Date.parse("2026-08-31T14:05:00.000Z") / 1000 },
    ];

    expect(getCompletedDecisionBars(bars, "CLOSED", new Date("2026-08-31T14:09:59.000Z"))).toEqual([
      bars[0],
    ]);
    expect(getCompletedDecisionBars(bars, "CLOSED", new Date("2026-08-31T14:10:00.000Z"))).toEqual(bars);
  });

  it("keeps the latest bar when the regular session is closed", () => {
    const bars = [{ time: Date.parse("2026-08-31T21:00:00.000Z") / 1000 }];

    expect(getCompletedDecisionBars(bars, "CLOSED", new Date("2026-08-31T21:01:00.000Z"))).toEqual(bars);
  });
});

describe("shadow analysis daily mandate bars", () => {
  it("excludes the current in-progress daily bar when XTSE is open even if the provider says closed", () => {
    const now = new Date("2026-08-31T14:00:00.000Z");
    const bars = Array.from({ length: 20 }, (_, index) =>
      makeDailyBar(`2026-08-${String(index + 11).padStart(2, "0")}T20:00:00.000Z`),
    ).concat(makeDailyBar("2026-08-31T14:00:00.000Z", 25_000));

    const completedBars = getCompletedDailyBarsForMandate(bars, "CLOSED", now);

    expect(completedBars).toHaveLength(20);
    expect(completedBars.at(-1)?.time).toBe(Date.parse("2026-08-30T20:00:00.000Z") / 1000);
  });

  it("also excludes a current daily bar timestamped at UTC midnight", () => {
    const now = new Date("2026-08-31T14:00:00.000Z");
    const bars = [
      makeDailyBar("2026-08-29T20:00:00.000Z"),
      makeDailyBar("2026-08-30T20:00:00.000Z"),
      makeDailyBar("2026-08-31T00:00:00.000Z", 25_000),
    ];

    const completedBars = getCompletedDailyBarsForMandate(bars, "REGULAR", now);

    expect(completedBars.map((bar) => bar.time)).toEqual([
      Date.parse("2026-08-29T20:00:00.000Z") / 1000,
      Date.parse("2026-08-30T20:00:00.000Z") / 1000,
    ]);
  });

  it("keeps the latest daily bar after the active session has ended", () => {
    const now = new Date("2026-08-31T21:00:00.000Z");
    const bars = [makeDailyBar("2026-08-30T20:00:00.000Z"), makeDailyBar("2026-08-31T20:00:00.000Z")];

    const completedBars = getCompletedDailyBarsForMandate(bars, "CLOSED", now);

    expect(completedBars.at(-1)?.time).toBe(Date.parse("2026-08-31T20:00:00.000Z") / 1000);
  });
});

describe("runShadowAnalysisForSymbol", () => {
  const marketDataMock = vi.mocked(marketDataService);
  const contextMock = vi.mocked(buildTradingEngineHardGateContext);
  const profileMock = vi.mocked(getOrCreateActiveTradingProfile);
  const persistMock = vi.mocked(persistTradingEngineAnalysis);
  const executeAutonomousMock = vi.mocked(executeAutonomousPaperEntryFromAnalysis);

  function makeBars(count = 60) {
    const baseTime = 1725105600;
    return Array.from({ length: count }, (_, i) => ({
      time: baseTime + i * 300,
      open: 10 + i * 0.05,
      high: 10.1 + i * 0.05,
      low: 9.95 + i * 0.05,
      close: 10.05 + i * 0.05,
      volume: 100_000 + i * 1_000,
    }));
  }

  const quote: Quote = {
    symbol: "SHOP.TO",
    shortName: "Shopify Inc.",
    longName: "Shopify Inc.",
    price: 12.6,
    change: 0.6,
    changePercent: 5.0,
    volume: 2_000_000,
    open: 11.9,
    high: 12.7,
    low: 11.8,
    previousClose: 12.0,
    bidPrice: 12.595,
    askPrice: 12.605,
    fiftyTwoWeekHigh: 14.0,
    currency: "CAD",
    exchange: "TSX",
    exchangeName: "Toronto Stock Exchange",
    marketState: "REGULAR",
    instrumentType: "EQUITY",
    updatedAt: "2026-08-31T14:04:00.000Z",
  };

  function makeMomentumBars(anchor = new Date("2026-08-31T14:05:00.000Z")) {
    const latestTime = Math.floor(anchor.getTime() / 1000);
    return Array.from({ length: 60 }, (_, index) => {
      const close = index < 59 ? 10 + index * 0.035 : 12.6;
      return {
        time: latestTime - (59 - index) * 300,
        open: close - 0.04,
        high: index === 59 ? close + 0.02 : close + 0.06,
        low: close - 0.08,
        close,
        volume: index < 58 ? 100_000 : index === 58 ? 120_000 : 300_000,
      };
    });
  }

  it("passes mandateInterval to rules engine while computing technical setups on 5m decision bars", async () => {
    marketDataMock.getQuote.mockResolvedValue(quote);
    marketDataMock.getBars.mockImplementation(async (_symbol, interval, range) => ({
      bars: interval === "1d" ? Array.from({ length: 25 }, (_, i) => makeDailyBar(`2026-08-${String(i + 1).padStart(2, "0")}T20:00:00.000Z`)) : makeBars(60),
      meta: { symbol: "SHOP.TO", currency: "CAD", exchange: "TSX", interval, range },
    }));
    marketDataMock.getNews.mockResolvedValue([]);
    contextMock.mockResolvedValue({ accountId: "acct-1", hardGateContext: {} });
    profileMock.mockResolvedValue({
      profile: { id: "p1" } as never,
      version: { id: "pv1" } as never,
      snapshot: DEFAULT_TRADING_PROFILE,
    });

    const result = await runShadowAnalysisForSymbol({
      userId: "user-1",
      accountId: "acct-1",
      symbol: "SHOP.TO",
      interval: "1d",
      range: "1mo",
    });

    // Mandate should fail because requested interval is 1d (not intraday)
    expect(result.analysis.technicalSetup).toContainEqual(
      expect.stringMatching(/MANDATE FAIL:.*Daily interval is not allowed for intraday mandate decisions/),
    );
    // Decision data should still use 5m interval
    expect(result.dataContext.decisionData.interval).toBe("5m");
    expect(result.dataContext.mandateData.interval).toBe("1d");

    // Persisted record uses canonical 5m interval
    expect(persistMock).toHaveBeenCalledWith(
      expect.objectContaining({
        interval: "5m",
        symbol: "SHOP.TO",
      }),
    );
  });

  it("triggers autonomous paper entry when autonomousPaperEngine is enabled and quality passes", async () => {
    marketDataMock.getQuote.mockResolvedValue({ ...quote, marketState: "CLOSED", updatedAt: "2026-08-31T14:09:00.000Z" });
    marketDataMock.getBars.mockImplementation(async (_symbol, interval, range) => ({
      bars: interval === "1d" ? Array.from({ length: 25 }, (_, i) => makeDailyBar(`2026-08-${String(i + 1).padStart(2, "0")}T20:00:00.000Z`)) : makeMomentumBars(),
      meta: { symbol: "SHOP.TO", currency: "CAD", exchange: "TSX", interval, range },
    }));
    marketDataMock.getNews.mockResolvedValue([]);
    contextMock.mockResolvedValue({ accountId: "acct-1", hardGateContext: {} });
    profileMock.mockResolvedValue({
      profile: { id: "p1" } as never,
      version: { id: "pv1" } as never,
      snapshot: DEFAULT_TRADING_PROFILE,
    });
    persistMock.mockResolvedValue({
      id: "analysis-1",
      accountId: "acct-1",
      symbol: "SHOP.TO",
      strategyVersion: "rules-mvp-1",
      barTime: new Date("2026-08-31T14:05:00.000Z"),
      generatedAt: new Date("2026-08-31T14:05:00.000Z"),
      quoteUpdatedAt: new Date("2026-08-31T14:04:00.000Z"),
      recommendation: "bullish",
      confidence: "high",
      qualityPassed: true,
      qualityReasons: [],
      score: 85,
      analysis: {} as never,
      inputSummary: {} as never,
    });
    executeAutonomousMock.mockResolvedValue({
      outcome: "ENTRY_CREATED",
      riskDecision: { outcome: "APPROVE" } as never,
      allocationPreview: {
        symbol: "SHOP.TO",
        entryPrice: "10.0000",
        stopPrice: "9.5000",
        targetPrice: "11.0000",
        approvedQty: "100",
        riskAmount: "50.0000",
        buyingPowerRequired: "1000.0000",
        buyingPowerPercentOfEquity: 1,
        outcome: "APPROVED",
        reasonCodes: [],
      },
      riskDecisionRecordId: "risk-1",
      reservationId: "res-1",
      planId: "plan-1",
      tradeId: "trade-1",
      entryOrderId: "order-1",
    });

    const result = await runShadowAnalysisForSymbol({
      userId: "user-1",
      accountId: "acct-1",
      symbol: "SHOP.TO",
      autonomousPaperEngine: true,
      now: new Date("2026-08-31T14:10:00.000Z"),
    });

    expect(result.autonomousEntry).toEqual(
      expect.objectContaining({
        outcome: "ENTRY_CREATED",
        tradeId: "trade-1",
        entryOrderId: "order-1",
      }),
    );
    expect(executeAutonomousMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        accountId: "acct-1",
        symbol: "SHOP.TO",
        analysisId: "analysis-1",
        enabled: true,
      }),
    );
  });

  it("skips autonomous paper entry when market clock is closed", async () => {
    executeAutonomousMock.mockClear();
    const closedQuote: Quote = {
      ...quote,
      marketState: "CLOSED",
      updatedAt: "2026-08-31T21:00:00.000Z",
    };
    marketDataMock.getQuote.mockResolvedValue(closedQuote);
    marketDataMock.getBars.mockImplementation(async (_symbol, interval, range) => ({
      bars: interval === "1d" ? Array.from({ length: 25 }, (_, i) => makeDailyBar(`2026-08-${String(i + 1).padStart(2, "0")}T20:00:00.000Z`)) : makeMomentumBars(new Date("2026-08-31T21:00:00.000Z")),
      meta: { symbol: "SHOP.TO", currency: "CAD", exchange: "TSX", interval, range },
    }));
    marketDataMock.getNews.mockResolvedValue([]);
    contextMock.mockResolvedValue({ accountId: "acct-1", hardGateContext: {} });
    profileMock.mockResolvedValue({
      profile: { id: "p1" } as never,
      version: { id: "pv1" } as never,
      snapshot: DEFAULT_TRADING_PROFILE,
    });
    persistMock.mockResolvedValue({
      id: "analysis-1",
      accountId: "acct-1",
      symbol: "SHOP.TO",
      strategyVersion: "rules-mvp-1",
      barTime: new Date("2026-08-31T21:00:00.000Z"),
      generatedAt: new Date("2026-08-31T21:00:00.000Z"),
      quoteUpdatedAt: new Date("2026-08-31T21:00:00.000Z"),
      recommendation: "bullish",
      confidence: "high",
      qualityPassed: true,
      qualityReasons: [],
      score: 85,
      analysis: {} as never,
      inputSummary: {} as never,
    });

    const result = await runShadowAnalysisForSymbol({
      userId: "user-1",
      accountId: "acct-1",
      symbol: "SHOP.TO",
      autonomousPaperEngine: true,
      now: new Date("2026-08-31T21:00:00.000Z"),
    });

    expect(result.autonomousEntry).toBeNull();
    expect(executeAutonomousMock).not.toHaveBeenCalled();
  });
});
