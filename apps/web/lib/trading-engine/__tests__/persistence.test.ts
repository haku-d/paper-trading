import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    account: { findFirst: vi.fn() },
    position: { findUnique: vi.fn() },
    order: { findFirst: vi.fn() },
    tradingEngineAnalysis: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      upsert: vi.fn(),
    },
  },
}));

import { prisma } from "@/lib/db";
import { QUALITY_REJECTION_REASONS } from "@/lib/trading-engine/rules-analysis";
import {
  buildTradingEngineHardGateContext,
  getLatestBarTime,
  persistTradingEngineAnalysis,
  qualityReasonCode,
  TRADING_ENGINE_REASON_CATALOG_VERSION,
  TRADING_ENGINE_STRATEGY_VERSION,
} from "@/lib/trading-engine/persistence";

const prismaMock = prisma as unknown as {
  account: { findFirst: ReturnType<typeof vi.fn> };
  position: { findUnique: ReturnType<typeof vi.fn> };
  order: { findFirst: ReturnType<typeof vi.fn> };
  tradingEngineAnalysis: {
    findUnique: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
    upsert: ReturnType<typeof vi.fn>;
  };
};

const analysis = {
  symbol: "AAPL",
  generatedAt: "2026-08-31T14:05:00.000Z",
  recommendation: "watch" as const,
  confidence: "medium" as const,
  summary: "Quality gate REJECT with score 75/100: Duplicate signal already exists.",
  technicalSetup: ["PASS momentum"],
  newsSummary: [],
  keyLevels: { support: [120], resistance: [140] },
  entryConsiderations: [],
  riskManagement: ["Quality gate rejected: Duplicate signal already exists for this symbol, bar, and strategy version."],
  warnings: [],
  disclaimer: "Educational rules-based analysis only, not financial advice.",
};

const quote = {
  symbol: "AAPL",
  shortName: "Apple",
  longName: "Apple Inc.",
  price: 126,
  previousClose: 120,
  change: 6,
  changePercent: 5,
  open: 119,
  high: 127,
  low: 118,
  volume: 2_000_000,
  bidPrice: 125.95,
  askPrice: 126.05,
  currency: "USD",
  exchange: "NASDAQ",
  exchangeName: "NasdaqGS",
  marketState: "REGULAR" as const,
  updatedAt: "2026-08-31T14:04:00.000Z",
};

const bars = [
  { time: 1_777_647_900, open: 125, high: 127, low: 124, close: 126, volume: 300_000 },
];

const dailyBars = [
  { time: 1_777_622_400, open: 119, high: 128, low: 118, close: 126, volume: 2_000_000 },
];

const news = [
  {
    uuid: "news-1",
    title: "Apple update",
    publisher: "Example",
    link: "https://example.com",
    publishedAt: "2026-08-31T14:00:00.000Z",
  },
];

const planner = {
  direction: "long" as const,
  entryPrice: 126,
  targetProfitPercent: 10,
  maxLossPercent: 5,
  targetPrice: 138.6,
  stopLossPrice: 119.7,
  riskRewardRatio: 2,
};

const decisionEvidence = {
  mandate: { passed: true, reasons: ["Mandate passed"], evidence: { currency: "USD" } },
  dataQuality: { passed: true, reasons: ["Data fresh"], evidence: { quoteAgeSeconds: 60 } },
  scannerHits: [{ scanner: "momentum" as const, passed: true, reasons: ["RVOL is at least 1.5"], evidence: { rvol: 2 } }],
  setupSignals: [{ setup: "breakout" as const, state: "triggered" as const, reasons: ["Close broke above prior range high"], evidence: { close: 126 } }],
  quality: { passed: false, rejectedReasons: ["Duplicate signal already exists for this symbol, bar, and strategy version"], scoreCard: null },
};

describe("trading engine persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("derives latest bar time from the final bar", () => {
    expect(getLatestBarTime(bars)?.toISOString()).toBe("2026-05-01T15:05:00.000Z");
    expect(getLatestBarTime([])).toBeNull();
  });

  it("builds duplicate, position, and active-entry hard-gate context", async () => {
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    prismaMock.position.findUnique.mockResolvedValue({ quantity: 10 });
    prismaMock.order.findFirst.mockResolvedValue({ id: "ord-1" });
    prismaMock.tradingEngineAnalysis.findUnique.mockResolvedValue({ id: "analysis-1", qualityPassed: true });
    prismaMock.tradingEngineAnalysis.findFirst.mockResolvedValue(null);

    const result = await buildTradingEngineHardGateContext({
      userId: "user-1",
      symbol: "AAPL",
      latestBarTime: new Date("2026-08-31T14:05:00.000Z"),
    });

    expect(result).toEqual({
      accountId: "acct-1",
      hardGateContext: {
        hasOpenPosition: true,
        hasActivePlanOrEntry: true,
        hasDuplicateSignal: true,
        isInCooldown: false,
        isSandboxAccount: true,
      },
    });
    expect(prismaMock.account.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        userId: "user-1",
        active: true,
      },
    }));
    expect(prismaMock.order.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        accountId: "acct-1",
        symbol: "AAPL",
        side: { in: ["BUY"] },
      }),
    }));
  });

  it("uses a resolved account id instead of hard-coding the sandbox account", async () => {
    prismaMock.account.findFirst.mockResolvedValue({ id: "live-acct-1", mode: "LIVE" });
    prismaMock.position.findUnique.mockResolvedValue(null);
    prismaMock.order.findFirst.mockResolvedValue(null);
    prismaMock.tradingEngineAnalysis.findUnique.mockResolvedValue(null);
    prismaMock.tradingEngineAnalysis.findFirst.mockResolvedValue(null);

    const result = await buildTradingEngineHardGateContext({
      userId: "user-1",
      accountId: "live-acct-1",
      symbol: "AAPL",
      latestBarTime: new Date("2026-08-31T14:05:00.000Z"),
    });

    expect(result.accountId).toBe("live-acct-1");
    expect(prismaMock.account.findFirst).toHaveBeenCalledWith({
      where: {
        id: "live-acct-1",
        userId: "user-1",
        active: true,
      },
      select: { id: true, mode: true },
    });
    expect(result.hardGateContext.isSandboxAccount).toBe(false);
  });

  it("builds cooldown hard-gate context from recent approved analyses", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-31T14:30:00.000Z"));
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1" });
    prismaMock.position.findUnique.mockResolvedValue(null);
    prismaMock.order.findFirst.mockResolvedValue(null);
    prismaMock.tradingEngineAnalysis.findUnique.mockResolvedValue(null);
    prismaMock.tradingEngineAnalysis.findFirst.mockResolvedValue({ id: "analysis-recent" });

    const result = await buildTradingEngineHardGateContext({
      userId: "user-1",
      symbol: "AAPL",
      latestBarTime: new Date("2026-08-31T14:05:00.000Z"),
    });

    expect(result.hardGateContext).toMatchObject({ isInCooldown: true });
    expect(prismaMock.tradingEngineAnalysis.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        generatedAt: { gte: new Date("2026-08-31T14:00:00.000Z") },
        NOT: { barTime: new Date("2026-08-31T14:05:00.000Z") },
      }),
    }));
    vi.useRealTimers();
  });

  it("maps every current quality hard-gate reason to a stable catalog code", () => {
    const codes = Object.values(QUALITY_REJECTION_REASONS).map(qualityReasonCode);

    expect(codes).toHaveLength(Object.values(QUALITY_REJECTION_REASONS).length);
    expect(codes.every((code) => !code.startsWith("UNMAPPED_QUALITY_REASON_"))).toBe(true);
    expect(qualityReasonCode(QUALITY_REJECTION_REASONS.duplicateSignal)).toBe("DUPLICATE_SIGNAL");
    expect(qualityReasonCode(QUALITY_REJECTION_REASONS.spreadTooWide)).toBe("SPREAD_TOO_WIDE");
    expect(qualityReasonCode(QUALITY_REJECTION_REASONS.rewardRiskBelow2R)).toBe("REWARD_RISK_BELOW_2R");
  });

  it("uses a deterministic unmapped code for uncataloged quality reasons", () => {
    const first = qualityReasonCode("A new hard gate reason that has not been cataloged yet");
    const second = qualityReasonCode("A new hard gate reason that has not been cataloged yet");

    expect(first).toMatch(/^UNMAPPED_QUALITY_REASON_[0-9A-Z]+$/);
    expect(second).toBe(first);
  });

  it("upserts one persisted decision per user, symbol, strategy version, and bar", async () => {
    prismaMock.tradingEngineAnalysis.upsert.mockResolvedValue({ id: "analysis-1" });

    await persistTradingEngineAnalysis({
      userId: "user-1",
      accountId: "acct-1",
      symbol: "AAPL",
      range: "1mo",
      interval: "5m",
      planner,
      quote,
      bars,
      dailyBars,
      news,
      decisionEvidence,
      analysis,
    });

    expect(prismaMock.tradingEngineAnalysis.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        userId_symbol_strategyVersion_barTime: {
          userId: "user-1",
          symbol: "AAPL",
          strategyVersion: TRADING_ENGINE_STRATEGY_VERSION,
          barTime: new Date("2026-05-01T15:05:00.000Z"),
        },
      },
      create: expect.objectContaining({
        userId: "user-1",
        accountId: "acct-1",
        symbol: "AAPL",
        qualityPassed: false,
        qualityReasons: ["Duplicate signal already exists for this symbol, bar, and strategy version"],
        score: 75,
        inputSummary: {
          request: {
            range: "1mo",
            interval: "5m",
            planner,
          },
          quote,
          bars,
          dailyBars,
          news,
          decisionEvidence,
          tradingProfile: null,
          summary: {
            quoteUpdatedAt: "2026-08-31T14:04:00.000Z",
            latestBarTime: "2026-05-01T15:05:00.000Z",
            barsUsed: 1,
            dailyBarsUsed: 1,
            newsUsed: 1,
          },
          reasonCodes: expect.objectContaining({
            catalogVersion: TRADING_ENGINE_REASON_CATALOG_VERSION,
            mandate: [expect.stringMatching(/^MANDATE_[0-9A-Z]+$/)],
            dataQuality: [expect.stringMatching(/^DATA_[0-9A-Z]+$/)],
            scannerHits: { momentum: [expect.stringMatching(/^SCANNER_MOMENTUM_[0-9A-Z]+$/)] },
            setupSignals: { breakout: [expect.stringMatching(/^SETUP_BREAKOUT_[0-9A-Z]+$/)] },
            quality: ["DUPLICATE_SIGNAL"],
          }),
        },
      }),
      update: expect.objectContaining({
        inputSummary: expect.objectContaining({
          request: { range: "1mo", interval: "5m", planner },
          reasonCodes: expect.objectContaining({
            catalogVersion: TRADING_ENGINE_REASON_CATALOG_VERSION,
            quality: ["DUPLICATE_SIGNAL"],
          }),
        }),
      }),
    }));
  });
});
