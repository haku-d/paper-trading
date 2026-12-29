import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Bar, type Quote } from "@/lib/market-data/types";
import {
  DEFAULT_TRADING_PROFILE,
  ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
} from "@/lib/trading-engine/trading-profile";

const mocks = vi.hoisted(() => ({
  monitorAccountDailyLoss: vi.fn(),
  executeAutonomousPaperEntryFromChartSignal: vi.fn(),
  executeAutonomousPaperExitFromChartSignal: vi.fn(),
  detectTradeCandidateSignals: vi.fn(),
  getOrCreateActiveTradingProfile: vi.fn(),
  accountFindFirst: vi.fn(),
  orderCount: vi.fn(),
  tradePlanRecordCount: vi.fn(),
  tradeEpisodeCount: vi.fn(),
  positionFindUnique: vi.fn(),
  strategyVersionUpsert: vi.fn(),
  scoreCardRecordUpsert: vi.fn(),
  qualityDecisionRecordUpsert: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    account: { findFirst: mocks.accountFindFirst },
    order: { count: mocks.orderCount },
    tradePlanRecord: { count: mocks.tradePlanRecordCount },
    tradeEpisode: { count: mocks.tradeEpisodeCount },
    position: { findUnique: mocks.positionFindUnique },
    strategyVersion: { upsert: mocks.strategyVersionUpsert },
    scoreCardRecord: { upsert: mocks.scoreCardRecordUpsert },
    qualityDecisionRecord: { upsert: mocks.qualityDecisionRecordUpsert },
  },
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuote: vi.fn(),
    getBars: vi.fn(),
  },
}));

vi.mock("@/lib/trading-engine/daily-loss-monitor", () => ({
  monitorAccountDailyLoss: mocks.monitorAccountDailyLoss,
}));

vi.mock("@/lib/trading-engine/autonomous-paper-engine", () => ({
  executeAutonomousPaperEntryFromChartSignal: mocks.executeAutonomousPaperEntryFromChartSignal,
  executeAutonomousPaperExitFromChartSignal: mocks.executeAutonomousPaperExitFromChartSignal,
}));

vi.mock("@/lib/trading-engine/trade-candidate-markers", () => ({
  detectTradeCandidateSignals: mocks.detectTradeCandidateSignals,
}));

vi.mock("@/lib/trading-engine/trading-profile-repository", () => ({
  getOrCreateActiveTradingProfile: mocks.getOrCreateActiveTradingProfile,
}));

import { marketDataService } from "@/lib/market-data/market-data-service";
import {
  AUTONOMOUS_DAILY_RANGE,
  AUTONOMOUS_ENTRY_INTERVAL,
  AUTONOMOUS_ENTRY_INTERVAL_MS,
  AUTONOMOUS_ENTRY_RANGE,
  DEFAULT_MIN_AUTONOMOUS_ENTRY_BARS,
  executeAutonomousChartSignalEntryWithDailyLossGuard,
  getCompletedAutonomousEntryBars,
  loadAutonomousChartSignalData,
  runAutonomousChartSignalForSymbol,
} from "../autonomous-chart-signal-runner";

const marketDataMock = vi.mocked(marketDataService);

function bar(index: number, baseTime = Date.parse("2026-01-15T13:00:00.000Z") / 1000): Bar {
  return {
    time: baseTime + index * (AUTONOMOUS_ENTRY_INTERVAL_MS / 1000),
    open: 10,
    high: 10.5,
    low: 9.8,
    close: 10.2,
    volume: 100_000,
  };
}

function bars(count: number): Bar[] {
  return Array.from({ length: count }, (_, index) => bar(index));
}

function dailyBars(count = 40, volume = 1_000_000): Bar[] {
  const decisionDay = Date.parse("2026-01-15T16:00:00.000Z") / 1000;
  return Array.from({ length: count }, (_, index) => ({
    ...bar(0),
    time: decisionDay - (count - index) * 86_400,
    volume,
  }));
}

const validMomentumProviderEvidence = {
  news: {
    status: "AVAILABLE",
    source: "news-vendor-a",
    asOf: "2026-01-15T15:29:00.000Z",
    catalystPresent: true,
    headlineCount: 1,
  },
  primaryFloat: {
    status: "AVAILABLE",
    source: "quote-feed",
    asOf: "2026-01-15T14:00:00.000Z",
    floatShares: 10_000_000,
  },
  secondaryFloat: {
    status: "AVAILABLE",
    source: "float-vendor-b",
    asOf: "2026-01-15T14:00:00.000Z",
    floatShares: 11_000_000,
  },
  maxNewsAgeMs: 60 * 60_000,
  maxFloatAgeMs: 24 * 60 * 60_000,
};

function quote(symbol = "SHOP.TO"): Quote {
  return {
    symbol,
    shortName: symbol,
    longName: symbol,
    price: 10.2,
    previousClose: 10,
    change: 0.2,
    changePercent: 2,
    open: 10,
    high: 10.5,
    low: 9.8,
    volume: 1_000_000,
    currency: "CAD",
    exchange: "TOR",
    exchangeName: "Toronto",
    marketState: "REGULAR",
    updatedAt: "2026-01-15T15:30:00.000Z",
  };
}

function barsResult(symbol: string, interval: string, range: string, data: Bar[]) {
  return {
    bars: data,
    meta: { symbol, currency: "CAD", exchange: "TSX", interval, range },
  };
}

describe("getCompletedAutonomousEntryBars", () => {
  it("excludes the active entry-interval bar while the market is open", () => {
    const baseTime = Date.parse("2026-01-15T14:30:00.000Z") / 1000;
    const input = [bar(0, baseTime), bar(1, baseTime), bar(2, baseTime)];
    const asOf = new Date((bar(2, baseTime).time * 1000) + 60_000);

    expect(getCompletedAutonomousEntryBars(input, asOf).map((candidate) => candidate.time)).toEqual([
      bar(0, baseTime).time,
      bar(1, baseTime).time,
    ]);
  });

  it("keeps all bars when the market is closed", () => {
    const input = [bar(2), bar(0), bar(1)];
    const asOf = new Date("2026-01-15T21:00:00.000Z");

    expect(getCompletedAutonomousEntryBars(input, asOf).map((candidate) => candidate.time)).toEqual([
      bar(0).time,
      bar(1).time,
      bar(2).time,
    ]);
  });
});

describe("loadAutonomousChartSignalData", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    marketDataMock.getQuote.mockResolvedValue(quote());
    marketDataMock.getBars.mockImplementation(async (symbol: string, interval: string, range: string) => {
      const data = interval === "1d" ? dailyBars() : bars(30);
      return barsResult(symbol, interval, range, data);
    });
    mocks.monitorAccountDailyLoss.mockResolvedValue({
      outcome: "OK",
      accountId: "account-1",
      baselineEquity: "100000.0000",
      currentEquity: "100000.0000",
      lossAmount: "0.0000",
      lossPercent: 0,
      thresholdPercent: 2,
    });
    mocks.executeAutonomousPaperEntryFromChartSignal.mockResolvedValue({ outcome: "ENTRY_CREATED", entryOrderId: "order-1" });
  });

  it("loads quote, entry-interval bars, and daily bars for an open session", async () => {
    const result = await loadAutonomousChartSignalData({
      symbol: "shop.to",
      asOf: new Date("2026-01-15T15:45:00.000Z"),
    });

    expect(result.outcome).toBe("LOADED");
    if (result.outcome !== "LOADED") return;
    expect(result.symbol).toBe("SHOP.TO");
    expect(marketDataMock.getQuote).toHaveBeenCalledWith("SHOP.TO");
    expect(marketDataMock.getBars).toHaveBeenCalledWith("SHOP.TO", AUTONOMOUS_ENTRY_INTERVAL, AUTONOMOUS_ENTRY_RANGE);
    expect(marketDataMock.getBars).toHaveBeenCalledWith("SHOP.TO", "1d", AUTONOMOUS_DAILY_RANGE);

    expect(result.bars.length).toBeGreaterThanOrEqual(30);
    expect(result.dailyBars).toHaveLength(40);
  });


  it("skips before fetching when market-open enforcement is enabled and market is closed", async () => {
    const result = await loadAutonomousChartSignalData({
      symbol: "SHOP.TO",
      asOf: new Date("2026-01-15T21:00:00.000Z"),
    });

    expect(result).toMatchObject({ outcome: "SKIPPED", reason: "MARKET_CLOSED", symbol: "SHOP.TO" });
    expect(marketDataMock.getQuote).not.toHaveBeenCalled();
    expect(marketDataMock.getBars).not.toHaveBeenCalled();
  });


  it("returns insufficient bars when completed entry-interval history is too short", async () => {
    marketDataMock.getBars.mockImplementation(async (symbol: string, interval: string, range: string) => {
      const data = interval === "1d" ? dailyBars() : bars(5);
      return barsResult(symbol, interval, range, data);
    });

    const result = await loadAutonomousChartSignalData({
      symbol: "SHOP.TO",
      asOf: new Date("2026-01-15T15:00:00.000Z"),
      minBars: 16,
    });

    expect(result).toMatchObject({ outcome: "SKIPPED", reason: "INSUFFICIENT_BARS", barsUsed: 5 });
  });

  it.each([
    [14, undefined, "SKIPPED"],
    [15, undefined, "LOADED"],
    [14, 3, "SKIPPED"],
    [15, 3, "LOADED"],
    [15, 16, "SKIPPED"],
  ] as const)("handles %i completed bars with minBars %s as %s", async (count, minBars, outcome) => {
    marketDataMock.getBars.mockImplementation(async (symbol: string, interval: string, range: string) => {
      const data = interval === "1d" ? dailyBars() : bars(count);
      return barsResult(symbol, interval, range, data);
    });

    const result = await loadAutonomousChartSignalData({
      symbol: "SHOP.TO",
      asOf: new Date("2026-01-15T15:00:00.000Z"),
      minBars,
    });

    expect(DEFAULT_MIN_AUTONOMOUS_ENTRY_BARS).toBe(15);
    expect(result.outcome).toBe(outcome);
    if (outcome === "SKIPPED") {
      expect(result).toMatchObject({ reason: "INSUFFICIENT_BARS", barsUsed: count });
    } else {
      expect(result).toMatchObject({ bars: bars(count) });
    }
  });

  it("returns provider error when quote or bar loading fails", async () => {
    marketDataMock.getQuote.mockRejectedValueOnce(new Error("upstream down"));

    const result = await loadAutonomousChartSignalData({
      symbol: "SHOP.TO",
      asOf: new Date("2026-01-15T15:00:00.000Z"),
    });

    expect(result).toMatchObject({ outcome: "SKIPPED", reason: "PROVIDER_ERROR", error: "upstream down" });
  });

  it("can load during closed sessions when market-open enforcement is disabled", async () => {
    const result = await loadAutonomousChartSignalData({
      symbol: "SHOP.TO",
      asOf: new Date("2026-01-15T21:00:00.000Z"),
      enforceMarketOpen: false,
    });

    expect(result.outcome).toBe("LOADED");
  });
});

function entrySignal(overrides: Record<string, unknown> = {}) {
  return {
    id: "liquidity_sweep_displacement_bullish" as const,
    direction: "in" as const,
    time: bar(29).time,
    barIndex: 29,
    strength: "strong" as const,
    confidence: 85,
    reasons: ["momentum breakout"],
    evidence: { close: 10.2, low: 9.9 },
    ...overrides,
  };
}

describe("executeAutonomousChartSignalEntryWithDailyLossGuard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.monitorAccountDailyLoss.mockResolvedValue({
      outcome: "OK",
      accountId: "account-1",
      baselineEquity: "100000.0000",
      currentEquity: "99500.0000",
      lossAmount: "500.0000",
      lossPercent: 0.5,
      thresholdPercent: 2,
    });
    mocks.executeAutonomousPaperEntryFromChartSignal.mockResolvedValue({ outcome: "ENTRY_CREATED", entryOrderId: "order-1" });
  });

  const guardInput = {
    userId: "user-1",
    accountId: "account-1",
    symbol: "SHOP.TO",
    analysisId: "chart-analysis-1",
    signal: {
      id: "liquidity_sweep_displacement_bullish" as const,
      direction: "in" as const,
      time: Date.parse("2026-01-15T15:00:00.000Z") / 1000,
      barIndex: 10,
      strength: "strong" as const,
      confidence: 85,
      reasons: ["momentum breakout"],
      evidence: { close: 10.2 },
    },
    quality: { passed: true, rejectedReasons: [], score: 90, factors: [] },
    quote: quote(),
    bars: bars(35),
    dailyBars: dailyBars(),
    tradingProfile: DEFAULT_TRADING_PROFILE,
    asOf: new Date("2026-01-15T15:05:00.000Z"),
  };

  it("executes the chart-signal entrypoint when daily loss is within threshold", async () => {
    const result = await executeAutonomousChartSignalEntryWithDailyLossGuard(guardInput);

    expect(result).toMatchObject({ outcome: "EXECUTED", symbol: "SHOP.TO", lifecycle: { outcome: "ENTRY_CREATED" } });
    expect(mocks.monitorAccountDailyLoss).toHaveBeenCalledWith({
      accountId: "account-1",
      profile: DEFAULT_TRADING_PROFILE,
      now: new Date("2026-01-15T15:05:00.000Z"),
    });
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).toHaveBeenCalledWith(expect.objectContaining({
      symbol: "SHOP.TO",
      asOf: new Date("2026-01-15T15:05:00.000Z"),
    }));
  });

  it("blocks entry execution when daily loss monitor halts the account", async () => {
    mocks.monitorAccountDailyLoss.mockResolvedValueOnce({
      outcome: "HALTED",
      accountId: "account-1",
      killSwitchId: "kill-1",
      created: true,
      baselineEquity: "100000.0000",
      currentEquity: "98000.0000",
      lossAmount: "2000.0000",
      lossPercent: 2,
      thresholdPercent: 2,
    });

    const result = await executeAutonomousChartSignalEntryWithDailyLossGuard(guardInput);

    expect(result).toMatchObject({ outcome: "DAILY_LOSS_HALTED", symbol: "SHOP.TO" });
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });
});

describe("runAutonomousChartSignalForSymbol", () => {
  const asOf = new Date("2026-01-15T15:30:00.000Z");

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "debug").mockImplementation(() => {});
    marketDataMock.getQuote.mockResolvedValue(quote("SHOP.TO"));
    marketDataMock.getBars.mockImplementation(async (symbol: string, interval: string, range: string) => {
      const data = interval === "1d" ? dailyBars() : bars(30);
      return barsResult(symbol, interval, range, data);
    });
    mocks.detectTradeCandidateSignals.mockReturnValue([entrySignal()]);
    mocks.getOrCreateActiveTradingProfile.mockResolvedValue({
      snapshot: {
        ...DEFAULT_TRADING_PROFILE,
        profileId: "profile-1",
        profileVersionId: "profile-version-1",
      },
    });
    mocks.accountFindFirst.mockResolvedValue({ mode: "SANDBOX" });
    mocks.orderCount.mockResolvedValue(0);
    mocks.tradePlanRecordCount.mockResolvedValue(0);
    mocks.tradeEpisodeCount.mockResolvedValue(0);
    mocks.positionFindUnique.mockResolvedValue(null);
    mocks.strategyVersionUpsert.mockResolvedValue({ id: "chart-signal-v1" });
    mocks.scoreCardRecordUpsert.mockResolvedValue({ id: "score-card-1" });
    mocks.qualityDecisionRecordUpsert.mockResolvedValue({ id: "quality-decision-1" });
    mocks.monitorAccountDailyLoss.mockResolvedValue({
      outcome: "OK",
      accountId: "account-1",
      baselineEquity: "100000.0000",
      currentEquity: "100000.0000",
      lossAmount: "0.0000",
      lossPercent: 0,
      thresholdPercent: 2,
    });
    mocks.executeAutonomousPaperEntryFromChartSignal.mockResolvedValue({
      outcome: "ENTRY_CREATED",
      riskDecision: { outcome: "APPROVE" },
      allocationPreview: { outcome: "APPROVED", buyingPowerRequired: "5000.0000" },
      riskDecisionRecordId: "risk-1",
      reservationId: "reservation-1",
      planId: "plan-1",
      tradeId: "trade-1",
      entryOrderId: "order-1",
    });
    mocks.executeAutonomousPaperExitFromChartSignal.mockResolvedValue({
      outcome: "EXIT_CREATED",
      tradeId: "trade-1",
      exitOrderId: "exit-order-1",
      reasonCodes: [],
    });
  });

  it("requires an account before autonomous chart-signal execution", async () => {
    const result = await runAutonomousChartSignalForSymbol({ userId: "user-1", symbol: "SHOP.TO", asOf });

    expect(result).toEqual({ outcome: "BLOCKED", symbol: "SHOP.TO", reasonCodes: ["ACCOUNT_REQUIRED"] });
    expect(marketDataMock.getQuote).not.toHaveBeenCalled();
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it("blocks v3 entry when news and float evidence is unavailable", async () => {
    const result = await runAutonomousChartSignalForSymbol({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      tradingProfile: ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
      asOf,
    });

    expect(result).toMatchObject({ outcome: "NO_SIGNAL", reason: "NEWS_UNAVAILABLE" });
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it("blocks v3 entry when current-bar volume is below the rolling 4.5x surge threshold", async () => {
    const result = await runAutonomousChartSignalForSymbol({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      tradingProfile: ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
      momentumProviderEvidence: validMomentumProviderEvidence,
      asOf,
    });

    expect(result).toMatchObject({
      outcome: "NO_SIGNAL",
      reason: "INTRADAY_VOLUME_SURGE_BELOW_THRESHOLD",
    });

    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it("returns a validated candidate without placing an entry when collection is deferred", async () => {
    const result = await runAutonomousChartSignalForSymbol({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      asOf,
      deferEntryExecution: true,
    });

    expect(result).toMatchObject({
      outcome: "ENTRY_CANDIDATE",
      symbol: "SHOP.TO",
      signal: expect.objectContaining({ id: "liquidity_sweep_displacement_bullish" }),
      execution: { analysisId: `chart-signal:SHOP.TO:${bar(29).time}` },
    });
    expect(mocks.monitorAccountDailyLoss).toHaveBeenCalledOnce();
    expect(mocks.qualityDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        outcome: "PASS",
        reasonCodes: [],
        inputSnapshot: expect.objectContaining({
          outcome: "SELECTED_BY_SIGNAL_RANKING",
          lane: "MAIN",
          pattern: "liquidity_sweep_displacement_bullish",
          ranking: expect.objectContaining({ volumeSurge: null, sessionGainPercent: null }),
          riskBudget: expect.objectContaining({ status: "PENDING_ALLOCATION", maxRiskPct: 2 }),
          capBinding: { status: "NOT_ALLOCATED", binding: null },
        }),
      }),
    }));
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it("loads entry-interval data, selects a chart signal, checks sequence and quality, then creates an entry", async () => {
    const result = await runAutonomousChartSignalForSymbol({
      userId: "user-1",
      accountId: "account-1",
      symbol: "shop.to",
      asOf,
    });

    expect(result).toMatchObject({ outcome: "ENTRY_CREATED", symbol: "SHOP.TO", lifecycle: { entryOrderId: "order-1" } });
    expect(mocks.accountFindFirst).toHaveBeenCalledWith({
      where: { id: "account-1", userId: "user-1" },
      select: { mode: true },
    });
    expect(mocks.detectTradeCandidateSignals).toHaveBeenCalledWith(expect.any(Array), { activeLastBar: false });
    expect(mocks.orderCount).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ accountId: "account-1", symbol: "SHOP.TO" }) }));
    expect(mocks.getOrCreateActiveTradingProfile).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "account-1",
      actorId: "user-1",
    });
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      analysisId: `chart-signal:SHOP.TO:${bar(29).time}`,
      signal: expect.objectContaining({ id: "liquidity_sweep_displacement_bullish" }),
      quality: expect.objectContaining({ passed: true }),
      tradingProfile: expect.objectContaining({
        profileId: "profile-1",
        profileVersionId: "profile-version-1",
      }),
      asOf,
      enabled: true,
    }));
  });

  it.each([
    ["insufficient history", dailyBars(19), "INSUFFICIENT_DAILY_BARS", { completedHistoryCount: 19, requiredCount: 20, advShares: null, medianDollarVolumeCad: null }],
    ["low median dollar volume", dailyBars(40, 400_000), "LIQUIDITY_BELOW_DOLLAR_VOLUME", { completedHistoryCount: 40, advShares: 400_000, medianDollarVolumeCad: expect.closeTo(4_080_000) }],
  ])("persists %s liquidity rejection before execution", async (_label, history, reason, evidence) => {
    marketDataMock.getBars.mockImplementation(async (symbol, interval, range) =>
      barsResult(symbol, interval, range, interval === "1d" ? history as Bar[] : bars(30)));

    const result = await runAutonomousChartSignalForSymbol({ userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf });

    expect(result).toMatchObject({ outcome: "QUALITY_REJECTED", quality: {
      rejectedReasons: expect.arrayContaining([reason]),
      factors: expect.arrayContaining([expect.objectContaining({ name: "liquidity", evidence: expect.objectContaining(evidence) })]),
    } });
    expect(mocks.monitorAccountDailyLoss).not.toHaveBeenCalled();
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
    if (result.outcome !== "QUALITY_REJECTED") return;
    expect(mocks.scoreCardRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ factors: result.quality.factors }),
      update: expect.objectContaining({ factors: result.quality.factors }),
    }));
    expect(mocks.qualityDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ reasonCodes: expect.arrayContaining([reason]) }),
      update: expect.objectContaining({ reasonCodes: expect.arrayContaining([reason]) }),
    }));
  });

  it("uses a profile daily-history override in entry liquidity evidence", async () => {
    const profile = { ...DEFAULT_TRADING_PROFILE, mandate: { ...DEFAULT_TRADING_PROFILE.mandate, requiredDailyBars: 5 } };
    marketDataMock.getBars.mockImplementation(async (symbol, interval, range) =>
      barsResult(symbol, interval, range, interval === "1d" ? dailyBars(5) : bars(30)));

    const result = await runAutonomousChartSignalForSymbol({ userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf, tradingProfile: profile });

    expect(result.outcome).toBe("ENTRY_CREATED");
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).toHaveBeenCalledWith(expect.objectContaining({ quality: expect.objectContaining({
      factors: expect.arrayContaining([expect.objectContaining({ name: "liquidity", evidence: expect.objectContaining({
        historyCount: 5, completedHistoryCount: 5, requiredCount: 5, windowCount: 5, advShares: 1_000_000, medianDollarVolumeCad: 10_200_000,
      }) })]),
    }) }));
  });

  it.each([
    ["REAL", { mode: "REAL" }],
    ["missing account", null],
  ])("denies missing spread for %s before entry execution", async (_label, account) => {
    mocks.accountFindFirst.mockResolvedValue(account);
    const result = await runAutonomousChartSignalForSymbol({ userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf });

    expect(result).toMatchObject({ outcome: "QUALITY_REJECTED", quality: { rejectedReasons: expect.arrayContaining(["SPREAD_UNAVAILABLE"]) } });
    expect(mocks.monitorAccountDailyLoss).not.toHaveBeenCalled();
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it.each([
    ["crossed", { bidPrice: 10.3, askPrice: 10.1 }],
    ["partial bid", { bidPrice: 10.1 }],
    ["partial ask", { askPrice: 10.3 }],
    ["nonfinite bid", { bidPrice: NaN, askPrice: 10.3 }],
    ["nonfinite ask", { bidPrice: 10.1, askPrice: Infinity }],
  ])("rejects %s spread in SANDBOX before execution and persists factor evidence", async (_label, spread) => {
    marketDataMock.getQuote.mockResolvedValue({ ...quote("SHOP.TO"), ...spread });
    const result = await runAutonomousChartSignalForSymbol({ userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf });

    expect(result).toMatchObject({ outcome: "QUALITY_REJECTED", quality: {
      rejectedReasons: expect.arrayContaining(["SPREAD_INVALID"]),
      factors: expect.arrayContaining([expect.objectContaining({ name: "spread", score: 0, evidence: expect.any(Object) })]),
    } });
    expect(mocks.monitorAccountDailyLoss).not.toHaveBeenCalled();
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
    if (result.outcome !== "QUALITY_REJECTED") return;
    expect(mocks.scoreCardRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ factors: result.quality.factors }),
      update: expect.objectContaining({ factors: result.quality.factors }),
    }));
    expect(mocks.qualityDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ reasonCodes: expect.arrayContaining(["SPREAD_INVALID"]) }),
    }));
  });

  it("rejects an excessive stop before entry execution and persists ATR evidence", async () => {
    mocks.detectTradeCandidateSignals.mockReturnValue([entrySignal({ evidence: { low: 8.7 } })]);
    const result = await runAutonomousChartSignalForSymbol({ userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf });
    expect(result).toMatchObject({ outcome: "QUALITY_REJECTED" });
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
    expect(mocks.qualityDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        outcome: "REJECT",
        reasonCodes: expect.arrayContaining(["STOP_DISTANCE_ABOVE_MAX_ATR"]),
        inputSnapshot: expect.objectContaining({
          lane: "NOT_APPLICABLE",
          pattern: "liquidity_sweep_displacement_bullish",
          evidence: expect.any(Object),
          ranking: expect.objectContaining({ fallback: expect.any(String) }),
          riskBudget: expect.objectContaining({ status: "PENDING_ALLOCATION", maxRiskPct: 2 }),
          capBinding: { status: "NOT_ALLOCATED", binding: null },
        }),
      }),
    }));
    expect(mocks.scoreCardRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({
      factors: expect.arrayContaining([expect.objectContaining({ name: "planPrices", reasons: expect.arrayContaining(["STOP_DISTANCE_ABOVE_MAX_ATR"]), evidence: expect.objectContaining({ atr14: expect.closeTo(0.7), riskDistance: expect.closeTo(1.5) }) })]),
    }) }));
  });

  it("rejects zero ATR before entry execution", async () => {
    const flatBars = bars(30).map((item) => ({ ...item, open: 10.2, high: 10.2, low: 10.2, close: 10.2 }));
    marketDataMock.getBars.mockImplementation(async (symbol, interval, range) => barsResult(symbol, interval, range, interval === "1d" ? dailyBars() : flatBars));
    const result = await runAutonomousChartSignalForSymbol({ userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf });
    expect(result).toMatchObject({ outcome: "QUALITY_REJECTED", quality: { rejectedReasons: expect.arrayContaining(["ATR_UNAVAILABLE"]) } });
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it("rejects stale bars with a fresh quote and persists freshness evidence", async () => {
    const staleBars = bars(30).map((item) => ({ ...item, time: item.time - 3600 }));
    marketDataMock.getBars.mockImplementation(async (symbol, interval, range) => barsResult(symbol, interval, range, interval === "1d" ? dailyBars() : staleBars));
    mocks.detectTradeCandidateSignals.mockReturnValue([{ ...entrySignal(), time: staleBars[29].time }]);
    const result = await runAutonomousChartSignalForSymbol({ userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf });
    expect(result).toMatchObject({ outcome: "QUALITY_REJECTED" });
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
    expect(mocks.scoreCardRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ factors: expect.arrayContaining([expect.objectContaining({ name: "bars", evidence: expect.objectContaining({ barAgeMs: 3_900_000, maxBarAgeMs: 900_000 }) })]) }),
    }));
  });

  it.each(["malformed", "duplicate", "unordered", "future"])("rejects %s provider bars before detection", async (kind) => {
    const invalid = bars(30);
    if (kind === "malformed") invalid[0].high = 1;
    if (kind === "duplicate") invalid[1].time = invalid[0].time;
    if (kind === "unordered") invalid.reverse();
    if (kind === "future") invalid[29].time = asOf.getTime() / 1000 + 60;
    marketDataMock.getBars.mockImplementation(async (symbol, interval, range) => barsResult(symbol, interval, range, interval === "1d" ? dailyBars() : invalid));
    const result = await runAutonomousChartSignalForSymbol({ userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf });
    expect(result).toMatchObject({ outcome: "NO_SIGNAL", reason: "BARS_INVALID" });
    expect(mocks.detectTradeCandidateSignals).not.toHaveBeenCalled();
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it("uses an explicitly supplied trading profile without resolving the active account profile", async () => {
    const suppliedProfile = {
      ...DEFAULT_TRADING_PROFILE,
      profileId: "supplied-profile",
      profileVersionId: "supplied-version",
      autonomous: { ...DEFAULT_TRADING_PROFILE.autonomous, entryInterval: "2m" as const },
    };

    await runAutonomousChartSignalForSymbol({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      asOf,
      tradingProfile: suppliedProfile,
    });

    expect(mocks.getOrCreateActiveTradingProfile).not.toHaveBeenCalled();
    expect(marketDataMock.getBars).toHaveBeenCalledWith("SHOP.TO", "2m", AUTONOMOUS_ENTRY_RANGE);
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).toHaveBeenCalledWith(expect.objectContaining({
      tradingProfile: expect.objectContaining({
        profileId: "supplied-profile",
        profileVersionId: "supplied-version",
      }),
    }));
  });

  it("does not duplicate entries when sequence state shows an open trade", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});

    const result = await runAutonomousChartSignalForSymbol({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      asOf,
      sequenceState: { hasOpenTrade: true },
    });

    expect(result).toMatchObject({ outcome: "SEQUENCE_IGNORED", sequenceOutcome: "PYRAMIDING_DISABLED" });
    expect(mocks.accountFindFirst).not.toHaveBeenCalled();
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
    expect(debugSpy).toHaveBeenCalledWith("[AutonomousChartSignalRunner] Signal selected", expect.objectContaining({
      symbol: "SHOP.TO",
      markerId: "liquidity_sweep_displacement_bullish",
      direction: "in",
      confidence: 85,
      markerTime: bar(29).time,
      barIndex: 29,
    }));
    expect(debugSpy).toHaveBeenCalledWith("[AutonomousChartSignalRunner] Sequence ignored", expect.objectContaining({
      symbol: "SHOP.TO",
      markerId: "liquidity_sweep_displacement_bullish",
      direction: "in",
      sequenceOutcome: "PYRAMIDING_DISABLED",
    }));
  });

  it("creates an exit order when an out signal appears for an open trade", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    const outSignal = entrySignal({ id: "fvg_retrace_bearish", direction: "out", confidence: 80 });
    mocks.detectTradeCandidateSignals.mockReturnValueOnce([outSignal]);

    const result = await runAutonomousChartSignalForSymbol({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      asOf,
      sequenceState: { hasOpenTrade: true, hasOpenPosition: true },
    });

    expect(result).toMatchObject({ outcome: "EXIT_CREATED", symbol: "SHOP.TO", lifecycle: { exitOrderId: "exit-order-1" } });
    expect(mocks.accountFindFirst).not.toHaveBeenCalled();
    expect(mocks.executeAutonomousPaperExitFromChartSignal).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      signal: outSignal,
      asOf,
    });
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
    expect(debugSpy).toHaveBeenCalledWith("[AutonomousChartSignalRunner] Exit signal selected", expect.objectContaining({
      symbol: "SHOP.TO",
      markerId: "fvg_retrace_bearish",
      direction: "out",
    }));
  });

  it("logs out signals and does not create entries for out-only signals when no trade is open", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    mocks.detectTradeCandidateSignals.mockReturnValueOnce([
      entrySignal({ id: "vwap_loss_exit", direction: "out", confidence: 70 }),
    ]);

    const result = await runAutonomousChartSignalForSymbol({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      asOf,
    });

    expect(result).toMatchObject({ outcome: "NO_SIGNAL", reason: "OUT_ONLY" });
    expect(mocks.accountFindFirst).not.toHaveBeenCalled();
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
    expect(debugSpy).toHaveBeenCalledWith("[AutonomousChartSignalRunner] Signal skipped", expect.objectContaining({
      symbol: "SHOP.TO",
      reason: "OUT_ONLY",
      markerId: "vwap_loss_exit",
      direction: "out",
      confidence: 70,
      markerTime: bar(29).time,
      barIndex: 29,
    }));
  });
});
