import { beforeEach, describe, expect, it, vi } from "vitest";

// STRATEGY_V2_ENABLED is resolved at module load from process.env. Flip it on
// before the trading-profile import below so shouldUseV2Strategy sees true.
vi.hoisted(() => {
  process.env.STRATEGY_V2_ENABLED = "true";
});

const prismaMock = vi.hoisted(() => ({
  account: { findFirst: vi.fn() },
  tradingProfile: { findFirst: vi.fn() },
  tradingProfileVersion: { findFirst: vi.fn() },
  strategyVersion: { upsert: vi.fn() },
  scoreCardRecord: { upsert: vi.fn() },
  qualityDecisionRecord: { upsert: vi.fn() },
  engineJournalEntry: { upsert: vi.fn() },
  rejectedTrigger: { upsert: vi.fn() },
  dailyRiskState: { findUnique: vi.fn() },
  marketSession: { findFirst: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ prisma: prismaMock }));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuote: vi.fn(),
    getBars: vi.fn(),
  },
}));

vi.mock("@/lib/trading-engine/xtse-calendar", () => ({
  getXtseSession: vi.fn(),
}));


import { marketDataService } from "@/lib/market-data/market-data-service";
import { getXtseSession } from "@/lib/trading-engine/xtse-calendar";
import {
  resolveV2ProfileForAccount,
  runV2AutonomousChartSignalForSymbol,
  shouldUseV2Strategy,
} from "@/lib/trading-engine/v2-runner-integration";
import { DEFAULT_TRADING_PROFILE_V2 } from "@/lib/trading-engine/trading-profile";


const getQuoteMock = marketDataService.getQuote as ReturnType<typeof vi.fn>;
const getBarsMock = marketDataService.getBars as ReturnType<typeof vi.fn>;
const getXtseSessionMock = vi.mocked(getXtseSession);

// ─────────────────────────────────────────────────────────────────────────────
//  Fixtures
// ─────────────────────────────────────────────────────────────────────────────

const ASOF = new Date("2026-09-21T15:25:00.000Z");  // Monday
const SYMBOL = "BTE.TO";
const ACCOUNT_ID = "acct-1";
const USER_ID = "user-1";

beforeEach(() => {
  vi.resetAllMocks();
  prismaMock.account.findFirst.mockResolvedValue({ id: ACCOUNT_ID });
});

function mockOpenSession() {
  getXtseSessionMock.mockReturnValue({
    venue: "XTSE",
    timezone: "America/Toronto",
    sessionDate: "2026-09-21",
    status: "OPEN",
    reason: null,
    isMarketDay: true,
    isOpen: true,
    isEarlyClose: false,
    openAt: new Date("2026-09-21T13:30:00.000Z"),
    closeAt: new Date("2026-09-21T20:00:00.000Z"),
    entryOpenAt: new Date("2026-09-21T13:40:00.000Z"),
    entryCloseAt: new Date("2026-09-21T19:30:00.000Z"),
    forcedExitAt: new Date("2026-09-21T19:30:00.000Z"),
  });
}

function mockBars(symbol: string = SYMBOL, count: number = 60): { time: number; open: number; high: number; low: number; close: number; volume: number }[] {
  const bars = [];
  for (let i = 0; i < count; i++) {
    bars.push({
      time: Math.floor(ASOF.getTime() / 1000) - (count - i) * 300,
      open: 7 + i * 0.01,
      high: 7 + i * 0.01 + 0.02,
      low: 7 + i * 0.01 - 0.02,
      close: 7 + i * 0.01,
      volume: 1000 + i * 10,
    });
  }
  return bars;
}

function mockDailyBars(count: number = 5): { time: number; open: number; high: number; low: number; close: number; volume: number }[] {
  const bars = [];
  for (let i = 0; i < count; i++) {
    const date = new Date(ASOF);
    date.setDate(date.getDate() - (count - 1 - i));
    bars.push({
      time: Math.floor(date.getTime() / 1000),
      open: 6.9 + i * 0.01,
      high: 6.95 + i * 0.01,
      low: 6.88 + i * 0.01,
      close: 6.92 + i * 0.01,
      volume: 1_000_000,
    });
  }
  return bars;
}

function mockQuote(symbol: string = SYMBOL) {
  return {
    symbol,
    price: 7.20,
    bidPrice: 7.19,
    askPrice: 7.21,
    volume: 100_000,
    providerTs: ASOF,
    receivedAt: ASOF,
    currency: "CAD",
    exchange: "XTSE",
  };
}

function mockV2Profile() {
  prismaMock.tradingProfile.findFirst.mockResolvedValue({
    id: "profile-1",
    userId: USER_ID,
    accountId: ACCOUNT_ID,
    name: DEFAULT_TRADING_PROFILE_V2.name,
    activeVersionId: "version-1",
    createdAt: new Date(),
    updatedAt: new Date(),
    activeVersion: {
      id: "version-1",
      profileId: "profile-1",
      version: 1,
      status: "ACTIVE",
      schemaVersion: "trading-profile.v2",
      config: DEFAULT_TRADING_PROFILE_V2 as never,
      createdBy: USER_ID,
      activatedAt: new Date(),
      archivedAt: null,
      createdAt: new Date(),
    },
  });
}

function mockV1Profile() {
  prismaMock.tradingProfile.findFirst.mockResolvedValue({
    id: "profile-1",
    userId: USER_ID,
    accountId: ACCOUNT_ID,
    name: "v1 profile",
    activeVersionId: "version-1",
    createdAt: new Date(),
    updatedAt: new Date(),
    activeVersion: {
      id: "version-1",
      profileId: "profile-1",
      version: 1,
      status: "ACTIVE",
      schemaVersion: "trading-profile.v1",
      config: {} as never,
      createdBy: USER_ID,
      activatedAt: new Date(),
      archivedAt: null,
      createdAt: new Date(),
    },
  });
}

function mockNoRiskState() {
  prismaMock.dailyRiskState.findUnique.mockResolvedValue(null);
  prismaMock.marketSession.findFirst.mockResolvedValue({ id: "session-1" });
  prismaMock.engineJournalEntry.upsert.mockResolvedValue({ id: "journal-1", idempotencyKey: "key" });
  prismaMock.strategyVersion.upsert.mockResolvedValue({ id: "sv-1" });
  prismaMock.scoreCardRecord.upsert.mockResolvedValue({ id: "sc-1" });
  prismaMock.qualityDecisionRecord.upsert.mockResolvedValue({ id: "qd-1" });
  prismaMock.rejectedTrigger.upsert.mockResolvedValue({ id: "rt-1", idempotencyKey: "key" });
}

// ─────────────────────────────────────────────────────────────────────────────
//  shouldUseV2Strategy
// ─────────────────────────────────────────────────────────────────────────────

describe("v2-runner-integration: shouldUseV2Strategy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns true when STRATEGY_V2_ENABLED is true AND profile is v2", async () => {
    mockV2Profile();
    const result = await shouldUseV2Strategy({ userId: USER_ID, accountId: ACCOUNT_ID });
    expect(result).toBe(true);
  });

  it("returns false when profile is v1 (even with flag on)", async () => {
    mockV1Profile();
    const result = await shouldUseV2Strategy({ userId: USER_ID, accountId: ACCOUNT_ID });
    expect(result).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  resolveV2ProfileForAccount
// ─────────────────────────────────────────────────────────────────────────────

describe("v2-runner-integration: resolveV2ProfileForAccount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the v2 profile when active profile is v2", async () => {
    mockV2Profile();
    const result = await resolveV2ProfileForAccount({ userId: USER_ID, accountId: ACCOUNT_ID });
    expect(result).not.toBeNull();
    expect(result?.profileVersionId).toBe("version-1");
    expect(result?.schemaVersion).toBe("trading-profile.v2");
  });

  it("returns null when active profile is v1", async () => {
    mockV1Profile();
    const result = await resolveV2ProfileForAccount({ userId: USER_ID, accountId: ACCOUNT_ID });
    expect(result).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  runV2AutonomousChartSignalForSymbol — early-return paths
// ─────────────────────────────────────────────────────────────────────────────

describe("v2-runner-integration: runV2AutonomousChartSignalForSymbol early returns", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("BLOCKED when accountId is missing", async () => {
    const result = await runV2AutonomousChartSignalForSymbol({
      userId: USER_ID,
      accountId: "",
      symbol: SYMBOL,
    });
    expect(result.outcome).toBe("BLOCKED");
    if (result.outcome === "BLOCKED") {
      expect(result.reasonCodes).toContain("ACCOUNT_REQUIRED");
    }
  });

  it("BLOCKED when active profile is not v2", async () => {
    mockV1Profile();
    mockOpenSession();
    getQuoteMock.mockResolvedValue(mockQuote());
    getBarsMock.mockImplementation(async (_symbol, interval) => ({
      bars: interval === "5m" ? mockBars() : mockDailyBars(),
    }));
    const result = await runV2AutonomousChartSignalForSymbol({
      userId: USER_ID,
      accountId: ACCOUNT_ID,
      symbol: SYMBOL,
      asOf: ASOF,
    });
    expect(result.outcome).toBe("BLOCKED");
    if (result.outcome === "BLOCKED") {
      expect(result.reasonCodes).toContain("V2_PROFILE_NOT_FOUND");
    }
  });

  it("NO_SIGNAL when market is closed", async () => {
    mockV2Profile();
    getXtseSessionMock.mockReturnValue({
      venue: "XTSE",
      timezone: "America/Toronto",
      sessionDate: "2026-09-21",
      status: "CLOSED",
      reason: null,
      isMarketDay: true,
      isOpen: false,
      isEarlyClose: false,
      openAt: new Date("2026-09-21T13:30:00.000Z"),
      closeAt: new Date("2026-09-21T20:00:00.000Z"),
      entryOpenAt: new Date("2026-09-21T13:40:00.000Z"),
      entryCloseAt: new Date("2026-09-21T19:30:00.000Z"),
      forcedExitAt: new Date("2026-09-21T19:30:00.000Z"),
    });
    const result = await runV2AutonomousChartSignalForSymbol({
      userId: USER_ID,
      accountId: ACCOUNT_ID,
      symbol: SYMBOL,
    });
    expect(result.outcome).toBe("NO_SIGNAL");
    if (result.outcome === "NO_SIGNAL") {
      expect(result.reason).toBe("MARKET_CLOSED");
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  runV2AutonomousChartSignalForSymbol — data loading
// ─────────────────────────────────────────────────────────────────────────────

describe("v2-runner-integration: runV2AutonomousChartSignalForSymbol data path", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockOpenSession();
    mockV2Profile();
    mockNoRiskState();
  });

  it("NO_SIGNAL when data loading fails (provider error)", async () => {
    getQuoteMock.mockRejectedValue(new Error("Provider down"));
    getBarsMock.mockRejectedValue(new Error("Provider down"));
    const result = await runV2AutonomousChartSignalForSymbol({
      userId: USER_ID,
      accountId: ACCOUNT_ID,
      symbol: SYMBOL,
    });
    expect(result.outcome).toBe("NO_SIGNAL");
    if (result.outcome === "NO_SIGNAL") {
      expect(result.reason).toMatch(/PROVIDER_ERROR/);
    }
  });

  it("NO_SIGNAL when insufficient bars", async () => {
    getQuoteMock.mockResolvedValue(mockQuote());
    getBarsMock.mockResolvedValue({
      bars: mockBars(SYMBOL, 5),  // less than CHART_ATR_MIN_BARS
      meta: { symbol: SYMBOL, currency: "CAD", exchange: "XTSE", interval: "5m", range: "1d" },
    });

    const result = await runV2AutonomousChartSignalForSymbol({
      userId: USER_ID,
      accountId: ACCOUNT_ID,
      symbol: SYMBOL,
    });
    expect(result.outcome).toBe("NO_SIGNAL");
    if (result.outcome === "NO_SIGNAL") {
      expect(result.reason).toMatch(/INSUFFICIENT_BARS|PROVIDER_ERROR/);
    }
  });
});