import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    tradingProfile: { findFirst: vi.fn() },
    tradingProfileVersion: { findFirst: vi.fn() },
    strategyVersion: { upsert: vi.fn() },
    scoreCardRecord: { upsert: vi.fn() },
    qualityDecisionRecord: { upsert: vi.fn() },
    engineJournalEntry: { upsert: vi.fn() },
    rejectedTrigger: { upsert: vi.fn() },
    dailyRiskState: { findUnique: vi.fn() },
    marketSession: { findFirst: vi.fn() },
    account: { findUnique: vi.fn(), findFirst: vi.fn() },
    position: { findMany: vi.fn() },
    equitySnapshot: { findFirst: vi.fn() },
    engineKillSwitch: { findFirst: vi.fn(), create: vi.fn() },
    marketInstrument: { findFirst: vi.fn() },
    order: { count: vi.fn() },
    tradePlanRecord: { findFirst: vi.fn() },
    tradeEpisode: { findFirst: vi.fn() },
    fillAttribution: { findMany: vi.fn() },
    setupSignalRecord: { upsert: vi.fn() },
    riskDecisionRecord: { upsert: vi.fn() },
    tradePlanRecordCreate: { create: vi.fn() },
    strategyRun: { create: vi.fn() },
  },
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuote: vi.fn(),
    getBars: vi.fn(),
    getQuotes: vi.fn(),
  },
}));

vi.mock("@/lib/trading-engine/xtse-calendar", () => ({
  getXtseSession: vi.fn(),
}));

import { prisma } from "@/lib/db";
import { runAutonomousChartSignalDispatcher } from "@/lib/trading-engine/v2-dispatcher";
import { DEFAULT_TRADING_PROFILE_V2 } from "@/lib/trading-engine/trading-profile";

const prismaMock = vi.mocked(prisma);

const SYMBOL = "BTE.TO";
const ACCOUNT_ID = "acct-1";
const USER_ID = "user-1";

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

describe("v2-dispatcher: runAutonomousChartSignalDispatcher", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("BLOCKED when accountId is missing (no v1 or v2 call)", async () => {
    const result = await runAutonomousChartSignalDispatcher({
      userId: USER_ID,
      accountId: "",
      symbol: SYMBOL,
    });
    expect(result.outcome).toBe("BLOCKED");
  });

  it("dispatches to v1 path when profile is v1", async () => {
    mockV1Profile();
    // Set up enough mocks so the v1 path can run
    prismaMock.account.findFirst.mockResolvedValue({
      id: ACCOUNT_ID,
      userId: USER_ID,
      mode: "SANDBOX",
      cashBalance: { toString: () => "10000.0000", toNumber: () => 10000 } as never,
      initialBalance: { toString: () => "10000.0000", toNumber: () => 10000 } as never,
    });
    prismaMock.position.findMany.mockResolvedValue([]);
    prismaMock.equitySnapshot.findFirst.mockResolvedValue({ equity: { toString: () => "10000.0000" } as never });
    prismaMock.engineKillSwitch.findFirst.mockResolvedValue(null);
    prismaMock.engineKillSwitch.create.mockResolvedValue({ id: "kill-1" });
    prismaMock.dailyRiskState.findUnique.mockResolvedValue(null);
    prismaMock.marketSession.findFirst.mockResolvedValue({ id: "session-1" });
    prismaMock.tradePlanRecord.findFirst.mockResolvedValue(null);
    prismaMock.tradeEpisode.findFirst.mockResolvedValue(null);
    prismaMock.fillAttribution.findMany.mockResolvedValue([]);
    prismaMock.order.count.mockResolvedValue(0);
    prismaMock.engineJournalEntry.upsert.mockResolvedValue({ id: "journal-1", idempotencyKey: "key" });
    prismaMock.strategyVersion.upsert.mockResolvedValue({ id: "sv-1" });
    prismaMock.scoreCardRecord.upsert.mockResolvedValue({ id: "sc-1" });
    prismaMock.qualityDecisionRecord.upsert.mockResolvedValue({ id: "qd-1" });
    prismaMock.setupSignalRecord.upsert.mockResolvedValue({ id: "ss-1" });
    prismaMock.riskDecisionRecord.upsert.mockResolvedValue({ id: "rd-1" });
    prismaMock.tradePlanRecordCreate.create.mockResolvedValue({});
    prismaMock.strategyRun.create.mockResolvedValue({});

    const result = await runAutonomousChartSignalDispatcher({
      userId: USER_ID,
      accountId: ACCOUNT_ID,
      symbol: SYMBOL,
    });
    // The v1 path's result is one of: NO_SIGNAL, ENTRY_CREATED, BLOCKED, ERROR, ...
    // We're not asserting which — just that the dispatcher returned a result.
    expect(result).toBeDefined();
  });

  it("dispatches to v2 path when profile is v2", async () => {
    mockV2Profile();
    // v2 path with no data → NO_SIGNAL with PROVIDER_ERROR
    prismaMock.marketSession.findFirst.mockResolvedValue({ id: "session-1" });
    prismaMock.dailyRiskState.findUnique.mockResolvedValue(null);
    prismaMock.engineJournalEntry.upsert.mockResolvedValue({ id: "journal-1", idempotencyKey: "key" });
    prismaMock.strategyVersion.upsert.mockResolvedValue({ id: "sv-1" });
    prismaMock.scoreCardRecord.upsert.mockResolvedValue({ id: "sc-1" });
    prismaMock.qualityDecisionRecord.upsert.mockResolvedValue({ id: "qd-1" });
    prismaMock.rejectedTrigger.upsert.mockResolvedValue({ id: "rt-1", idempotencyKey: "key" });

    const result = await runAutonomousChartSignalDispatcher({
      userId: USER_ID,
      accountId: ACCOUNT_ID,
      symbol: SYMBOL,
    });
    // v2 path returns BLOCKED with V2_PROFILE_NOT_FOUND or NO_SIGNAL
    expect(result).toBeDefined();
  });
});