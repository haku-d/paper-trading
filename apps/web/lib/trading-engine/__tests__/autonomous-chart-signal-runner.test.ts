import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Bar, type Quote } from "@/lib/market-data/types";
import { DEFAULT_TRADING_PROFILE, DEFAULT_TRADING_PROFILE_V2 } from "@/lib/trading-engine/trading-profile";
import type { TradingProfileRecord } from "../trading-profile-repository";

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
    id: "momentum_breakout" as const,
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
      id: "momentum_breakout" as const,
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

  function runtimeProfile(snapshot: TradingProfileRecord["snapshot"] = DEFAULT_TRADING_PROFILE): TradingProfileRecord {
    return {
      profile: {
        id: "pinned-profile", userId: "user-1", accountId: "account-1", name: snapshot.name,
        activeVersionId: "pinned-version", createdAt: asOf, updatedAt: asOf,
      },
      version: {
        id: "pinned-version", profileId: "pinned-profile", version: 38, status: "ACTIVE",
        schemaVersion: snapshot.schemaVersion, config: {}, createdBy: "user-1",
        activatedAt: asOf, archivedAt: null, createdAt: asOf,
      },
      snapshot: { ...snapshot, profileId: "pinned-profile", profileVersionId: "pinned-version" },
    };
  }

  it("uses the pinned record for entry and attribution without rereading or using a conflicting snapshot", async () => {
    const selectedProfile = runtimeProfile();
    mocks.getOrCreateActiveTradingProfile.mockResolvedValue({ snapshot: DEFAULT_TRADING_PROFILE_V2 });

    const result = await runAutonomousChartSignalForSymbol({
      userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf,
      runtimeProfile: selectedProfile, tradingProfile: DEFAULT_TRADING_PROFILE_V2,
    });

    expect(result.outcome).toBe("ENTRY_CREATED");
    expect(mocks.getOrCreateActiveTradingProfile).not.toHaveBeenCalled();
    expect(mocks.monitorAccountDailyLoss).toHaveBeenCalledWith(expect.objectContaining({ profile: selectedProfile.snapshot }));
    expect(mocks.executeAutonomousPaperEntryFromChartSignal.mock.calls[0][0].tradingProfile).toBe(selectedProfile.snapshot);
  });

  it("attributes a persisted scan decision to the pinned version without rereading", async () => {
    mocks.detectTradeCandidateSignals.mockReturnValue([]);
    const result = await runAutonomousChartSignalForSymbol({
      userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf,
      runtimeProfile: runtimeProfile(),
    });

    expect(result.outcome).toBe("NO_SIGNAL");
    expect(mocks.getOrCreateActiveTradingProfile).not.toHaveBeenCalled();
    expect(mocks.qualityDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ profileVersionId: "pinned-version" }),
    }));
  });

  it.each(["userId", "accountId"] as const)("blocks a pinned record with mismatched %s before any processing", async (field) => {
    const selectedProfile = runtimeProfile();
    selectedProfile.profile[field] = "other-owner";

    expect(await runAutonomousChartSignalForSymbol({
      userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf,
      runtimeProfile: selectedProfile,
    })).toEqual({ outcome: "BLOCKED", symbol: "SHOP.TO", reasonCodes: ["RUNTIME_PROFILE_OWNERSHIP_MISMATCH"] });
    expect(mocks.getOrCreateActiveTradingProfile).not.toHaveBeenCalled();
    expect(marketDataMock.getQuote).not.toHaveBeenCalled();
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
    expect(mocks.executeAutonomousPaperExitFromChartSignal).not.toHaveBeenCalled();
    expect(mocks.qualityDecisionRecordUpsert).not.toHaveBeenCalled();
  });

  it.each(["profile.id", "version.id", "version.profileId", "snapshot.profileId", "snapshot.profileVersionId"])("rejects pinned identity mismatch in %s before market or persistence", async (field) => {
    const selectedProfile = runtimeProfile();
    const [record, key] = field.split(".");
    (selectedProfile[record as keyof TradingProfileRecord] as unknown as Record<string, unknown>)[key] = "mismatched-id";

    const result = await runAutonomousChartSignalForSymbol({
      userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf, runtimeProfile: selectedProfile,
    });

    expect(result).toEqual({ outcome: "BLOCKED", symbol: "SHOP.TO", reasonCodes: ["RUNTIME_PROFILE_OWNERSHIP_MISMATCH"] });
    expect(mocks.getOrCreateActiveTradingProfile).not.toHaveBeenCalled();
    expect(marketDataMock.getQuote).not.toHaveBeenCalled();
    expect(marketDataMock.getBars).not.toHaveBeenCalled();
    expect(mocks.strategyVersionUpsert).not.toHaveBeenCalled();
    expect(mocks.scoreCardRecordUpsert).not.toHaveBeenCalled();
    expect(mocks.qualityDecisionRecordUpsert).not.toHaveBeenCalled();
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
    expect(mocks.executeAutonomousPaperExitFromChartSignal).not.toHaveBeenCalled();
  });

  it.each(["invalid-field", "schema-tag-mismatch"])("rejects a pinned runtime schema: %s", async (invalid) => {
    const selectedProfile = runtimeProfile();
    if (invalid === "invalid-field") selectedProfile.snapshot.autonomous = { ...selectedProfile.snapshot.autonomous, entryInterval: "invalid" as never };
    else selectedProfile.version.schemaVersion = "trading-profile.v2";

    expect(await runAutonomousChartSignalForSymbol({
      userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf, runtimeProfile: selectedProfile,
    })).toEqual({ outcome: "BLOCKED", symbol: "SHOP.TO", reasonCodes: ["RUNTIME_PROFILE_SCHEMA_INVALID"] });
    expect(marketDataMock.getQuote).not.toHaveBeenCalled();
    expect(mocks.qualityDecisionRecordUpsert).not.toHaveBeenCalled();
    expect(mocks.getOrCreateActiveTradingProfile).not.toHaveBeenCalled();
  });

  it("accepts a valid pinned version that is no longer active", async () => {
    const selectedProfile = runtimeProfile();
    selectedProfile.profile.activeVersionId = "new-active-version";
    selectedProfile.version.status = "ARCHIVED";
    expect((await runAutonomousChartSignalForSymbol({
      userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf, runtimeProfile: selectedProfile,
    })).outcome).toBe("ENTRY_CREATED");
    expect(mocks.getOrCreateActiveTradingProfile).not.toHaveBeenCalled();
  });

  it("requires an account before autonomous chart-signal execution", async () => {
    const result = await runAutonomousChartSignalForSymbol({ userId: "user-1", symbol: "SHOP.TO", asOf });

    expect(result).toEqual({ outcome: "BLOCKED", symbol: "SHOP.TO", reasonCodes: ["ACCOUNT_REQUIRED"] });
    expect(marketDataMock.getQuote).not.toHaveBeenCalled();
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it.each(["supplied", "active", "pinned"])("blocks a %s v2 profile from v1 entry execution", async (source) => {
    mocks.getOrCreateActiveTradingProfile.mockResolvedValue({ snapshot: DEFAULT_TRADING_PROFILE_V2 });
    const result = await runAutonomousChartSignalForSymbol({
      userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf,
      ...(source === "supplied" ? { tradingProfile: DEFAULT_TRADING_PROFILE_V2 } : {}),
      ...(source === "pinned" ? { runtimeProfile: runtimeProfile(DEFAULT_TRADING_PROFILE_V2) } : {}),
    });
    expect(result).toEqual({ outcome: "BLOCKED", symbol: "SHOP.TO", reasonCodes: ["V2_PROFILE_REQUIRES_V2_RUNNER"] });
    expect(mocks.monitorAccountDailyLoss).not.toHaveBeenCalled();
    expect(mocks.executeAutonomousPaperEntryFromChartSignal).not.toHaveBeenCalled();
  });

  it.each(["supplied", "pinned"])("preserves exits with a %s v2 profile even when v2 entry execution is disabled", async (source) => {
    const outSignal = entrySignal({ id: "candle_pattern_exit", direction: "out" });
    mocks.detectTradeCandidateSignals.mockReturnValue([outSignal]);
    const result = await runAutonomousChartSignalForSymbol({
      userId: "user-1", accountId: "account-1", symbol: "SHOP.TO", asOf,
      ...(source === "supplied" ? { tradingProfile: DEFAULT_TRADING_PROFILE_V2 } : { runtimeProfile: runtimeProfile(DEFAULT_TRADING_PROFILE_V2) }),
      sequenceState: { hasOpenTrade: true, hasOpenPosition: true },
    });
    expect(result).toMatchObject({ outcome: "EXIT_CREATED", lifecycle: { exitOrderId: "exit-order-1" } });
    expect(mocks.executeAutonomousPaperExitFromChartSignal).toHaveBeenCalledOnce();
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
      signal: expect.objectContaining({ id: "momentum_breakout" }),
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
      markerId: "momentum_breakout",
      direction: "in",
      confidence: 85,
      markerTime: bar(29).time,
      barIndex: 29,
    }));
    expect(debugSpy).toHaveBeenCalledWith("[AutonomousChartSignalRunner] Sequence ignored", expect.objectContaining({
      symbol: "SHOP.TO",
      markerId: "momentum_breakout",
      direction: "in",
      sequenceOutcome: "PYRAMIDING_DISABLED",
    }));
  });

  it("creates an exit order when an out signal appears for an open trade", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    const outSignal = entrySignal({ id: "candle_pattern_exit", direction: "out", confidence: 80 });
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
      markerId: "candle_pattern_exit",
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
