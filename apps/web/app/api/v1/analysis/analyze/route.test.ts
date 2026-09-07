import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/auth/resolve-account", () => ({
  resolveAccount: vi.fn(),
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuote: vi.fn(),
    getBars: vi.fn(),
    getNews: vi.fn(),
  },
}));

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: vi.fn(() => null),
}));

vi.mock("@/lib/trading-engine/persistence", () => ({
  buildTradingEngineHardGateContext: vi.fn(),
  getLatestBarTime: vi.fn((bars: Array<{ time: number }>) => bars.length ? new Date(bars[bars.length - 1].time * 1000) : null),
  persistTradingEngineAnalysis: vi.fn(),
}));

vi.mock("@/lib/trading-engine/trading-profile-repository", () => ({
  getOrCreateActiveTradingProfile: vi.fn(),
}));

vi.mock("@/lib/trading/reservations", () => ({
  reserveCash: vi.fn(),
  reserveShares: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    order: { create: vi.fn() },
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { rateLimit } from "@/lib/rate-limit";
import {
  buildTradingEngineHardGateContext,
  persistTradingEngineAnalysis,
} from "@/lib/trading-engine/persistence";
import { getOrCreateActiveTradingProfile } from "@/lib/trading-engine/trading-profile-repository";
import { DEFAULT_TRADING_PROFILE } from "@/lib/trading-engine/trading-profile";
import { reserveCash, reserveShares } from "@/lib/trading/reservations";
import { prisma } from "@/lib/db";
import { POST } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const resolveAccountMock = resolveAccount as ReturnType<typeof vi.fn>;
const rateLimitMock = rateLimit as ReturnType<typeof vi.fn>;
const marketDataMock = marketDataService as unknown as {
  getQuote: ReturnType<typeof vi.fn>;
  getBars: ReturnType<typeof vi.fn>;
  getNews: ReturnType<typeof vi.fn>;
};
const contextMock = buildTradingEngineHardGateContext as ReturnType<typeof vi.fn>;
const persistMock = persistTradingEngineAnalysis as ReturnType<typeof vi.fn>;
const getActiveProfileMock = getOrCreateActiveTradingProfile as ReturnType<typeof vi.fn>;
const reserveCashMock = reserveCash as ReturnType<typeof vi.fn>;
const reserveSharesMock = reserveShares as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  order: { create: ReturnType<typeof vi.fn> };
};

const quote = {
  symbol: "SHOP.TO",
  shortName: "Shopify",
  longName: "Shopify Inc.",
  price: 12.6,
  previousClose: 12,
  change: 0.6,
  changePercent: 5,
  open: 11.9,
  high: 12.7,
  low: 11.8,
  volume: 2_000_000,
  bidPrice: 12.595,
  askPrice: 12.605,
  fiftyTwoWeekHigh: 14,
  currency: "CAD",
  exchange: "TSX",
  exchangeName: "Toronto Stock Exchange",
  marketState: "REGULAR",
  instrumentType: "EQUITY",
  updatedAt: "2026-08-31T12:00:00.000Z",
};

function makeBars(length = 130) {
  return Array.from({ length }, (_, index) => {
    const close = index < length - 1 ? 10 + index * 0.035 : 12.6;
    return {
      time: 1_717_000_000 + index * 300,
      open: close - 0.04,
      high: index === length - 1 ? close + 0.02 : close + 0.06,
      low: close - 0.08,
      close,
      volume: index < length - 2 ? 100_000 : index === length - 2 ? 120_000 : 300_000,
    };
  });
}

function makeDailyBars() {
  return Array.from({ length: 20 }, (_, index) => ({
    time: Date.parse(`2026-08-${String(index + 1).padStart(2, "0")}T20:00:00.000Z`) / 1000,
    open: 12,
    high: 13,
    low: 11.5,
    close: 12.6,
    volume: 400_000,
  }));
}

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/api/v1/analysis/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/v1/analysis/analyze", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ userId: "user-1", accountId: null, scopes: ["sandbox:read"], mode: "session" });
    resolveAccountMock.mockResolvedValue({ id: "acct-1" });
    rateLimitMock.mockReturnValue(null);
    marketDataMock.getQuote.mockResolvedValue(quote);
    contextMock.mockResolvedValue({ accountId: "acct-1", hardGateContext: {} });
    persistMock.mockResolvedValue(undefined);
    getActiveProfileMock.mockResolvedValue({
      profile: { id: "profile-1", name: DEFAULT_TRADING_PROFILE.name },
      version: {
        id: DEFAULT_TRADING_PROFILE.profileVersionId,
        version: 1,
        status: "ACTIVE",
        createdAt: new Date("2026-09-04T12:00:00.000Z"),
        activatedAt: new Date("2026-09-04T12:00:00.000Z"),
      },
      snapshot: DEFAULT_TRADING_PROFILE,
    });
    marketDataMock.getBars.mockImplementation(async (_symbol: string, interval: string, range: string) => ({
      bars: interval === "1d" ? makeDailyBars() : makeBars(),
      meta: { symbol: "SHOP.TO", currency: "CAD", exchange: "TSX", interval, range },
    }));
    marketDataMock.getNews.mockResolvedValue([
      {
        uuid: "news-1",
        title: "Shopify update",
        publisher: "Example",
        link: "https://example.com",
        publishedAt: "2026-08-31T12:00:00.000Z",
      },
    ]);
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await POST(jsonRequest({ symbol: "SHOP.TO" }));

    expect(res.status).toBe(401);
  });

  it("returns 400 for invalid analysis request input", async () => {
    const res = await POST(jsonRequest({ symbol: "<script>" }));

    expect(res.status).toBe(400);
    expect(marketDataMock.getQuote).not.toHaveBeenCalled();
  });

  it("does not require OpenAI credentials for rules-based analysis", async () => {
    const res = await POST(jsonRequest({ symbol: "SHOP.TO" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.analysis.disclaimer).toBe("Educational rules-based analysis only, not financial advice.");
  });

  it("returns 429 when rate limited", async () => {
    rateLimitMock.mockReturnValue(new Response(JSON.stringify({ error: "Too many requests" }), { status: 429 }));

    const res = await POST(jsonRequest({ symbol: "SHOP.TO" }));

    expect(res.status).toBe(429);
    expect(marketDataMock.getQuote).not.toHaveBeenCalled();
  });

  it("rejects unsupported long-lookback analysis payloads before calling market data", async () => {
    const res = await POST(jsonRequest({
      symbol: "MU.TO",
      range: "1y",
      interval: "1d",
      planner: {
        direction: "long",
        entryPrice: 42,
        targetProfitPercent: 10,
        maxLossPercent: 5,
        targetPrice: 46.2,
        stopLossPrice: 39.9,
        riskRewardRatio: 2,
      },
    }));

    expect(res.status).toBe(400);
    expect(marketDataMock.getQuote).not.toHaveBeenCalled();
    expect(marketDataMock.getBars).not.toHaveBeenCalled();
  });

  it("returns 502 when market data loading fails", async () => {
    marketDataMock.getQuote.mockRejectedValue(new Error("upstream"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(jsonRequest({ symbol: "SHOP.TO" }));

    expect(res.status).toBe(502);
    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining("[POST /api/v1/analysis/analyze]"),
      expect.any(Error),
    );
    consoleSpy.mockRestore();
  });

  it("does not reserve risk or place orders while running shadow analysis", async () => {
    const res = await POST(jsonRequest({
      symbol: "SHOP.TO",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 10,
        maxLossPercent: 5,
        targetPrice: 13.86,
        stopLossPrice: 11.97,
        riskRewardRatio: 2,
      },
    }));

    expect(res.status).toBe(200);
    expect(persistMock).toHaveBeenCalledOnce();
    expect(reserveCashMock).not.toHaveBeenCalled();
    expect(reserveSharesMock).not.toHaveBeenCalled();
    expect(prismaMock.order.create).not.toHaveBeenCalled();
  });

  it("uses the active trading profile for rules analysis and persistence", async () => {
    const activeProfile = {
      ...DEFAULT_TRADING_PROFILE,
      profileId: "profile-1",
      profileVersionId: "version-2",
      mandate: {
        ...DEFAULT_TRADING_PROFILE.mandate,
        minAdv20Shares: 1_000_000,
      },
    };
    getActiveProfileMock.mockResolvedValue({
      profile: { id: "profile-1", name: activeProfile.name },
      version: {
        id: "version-2",
        version: 2,
        status: "ACTIVE",
        createdAt: new Date("2026-09-04T12:00:00.000Z"),
        activatedAt: new Date("2026-09-04T12:05:00.000Z"),
      },
      snapshot: activeProfile,
    });

    const res = await POST(jsonRequest({ symbol: "SHOP.TO" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(getActiveProfileMock).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "acct-1",
      actorId: "user-1",
    });
    expect(body.analysis.technicalSetup).toEqual(expect.arrayContaining([
      expect.stringMatching(/^MANDATE FAIL: .*ADV20 is below 1M shares or unavailable.*$/),
    ]));
    expect(persistMock.mock.calls[0][0].tradingProfile).toMatchObject({
      profileId: "profile-1",
      profileVersionId: "version-2",
      mandate: expect.objectContaining({ minAdv20Shares: 1_000_000 }),
    });
  });

  it("returns structured rules-based analysis and capped data context on success", async () => {
    const res = await POST(jsonRequest({
      symbol: "shop.to",
      range: "1mo",
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 10,
        maxLossPercent: 5,
        targetPrice: 13.86,
        stopLossPrice: 11.97,
        riskRewardRatio: 2,
      },
    }));
    const body = await res.json();

    expect(marketDataMock.getQuote).toHaveBeenCalledWith("SHOP.TO");
    expect(marketDataMock.getBars).toHaveBeenCalledWith("SHOP.TO", "5m", "1mo");
    expect(marketDataMock.getBars).toHaveBeenCalledWith("SHOP.TO", "1d", "3mo");
    expect(marketDataMock.getNews).toHaveBeenCalledWith("SHOP.TO", 8);
    expect(resolveAccountMock).toHaveBeenCalledWith(
      { userId: "user-1", accountId: null, scopes: ["sandbox:read"], mode: "session" },
      expect.any(Request),
    );
    expect(contextMock).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      accountId: "acct-1",
      symbol: "SHOP.TO",
    }));
    const persisted = persistMock.mock.calls[0][0];
    expect(persisted).toMatchObject({
      userId: "user-1",
      accountId: "acct-1",
      symbol: "SHOP.TO",
      range: "1mo",
      interval: "5m",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 10,
        maxLossPercent: 5,
        targetPrice: 13.86,
        stopLossPrice: 11.97,
        riskRewardRatio: 2,
      },
      quote,
    });
    expect(persisted.bars.at(-1)).toMatchObject({ close: 12.6, volume: 300_000 });
    expect(persisted.dailyBars).toEqual(makeDailyBars());
    expect(persisted.news).toEqual(expect.arrayContaining([expect.objectContaining({ uuid: "news-1" })]));
    expect(persisted.decisionEvidence).toMatchObject({
      mandate: expect.objectContaining({ passed: true }),
      dataQuality: expect.objectContaining({
        passed: expect.any(Boolean),
        evidence: expect.objectContaining({ bars: 120 }),
      }),
      scannerHits: expect.arrayContaining([expect.objectContaining({ scanner: "momentum" })]),
      setupSignals: expect.arrayContaining([expect.objectContaining({ setup: "breakout" })]),
      quality: expect.objectContaining({ rejectedReasons: expect.any(Array) }),
    });
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      analysis: {
        symbol: "SHOP.TO",
        recommendation: expect.stringMatching(/bullish|bearish|neutral|watch/),
        confidence: expect.stringMatching(/low|medium|high/),
        technicalSetup: expect.arrayContaining([expect.stringMatching(/^(PASS|FAIL) momentum/)]),
        riskManagement: expect.arrayContaining([
          "This analysis is shadow-only: it does not reserve risk, create trade plans, or place orders.",
        ]),
      },
      dataContext: {
        symbol: "SHOP.TO",
        mandateData: {
          range: "1mo",
          interval: "5m",
          barsUsed: 120,
          purpose: "mandate_eligibility",
        },
        decisionData: {
          interval: "5m",
          purpose: "scanner_setup_and_trade_decision",
          barsUsed: 120,
          latestBarAt: new Date(makeBars().at(-1)!.time * 1000).toISOString(),
        },
        quote: {
          updatedAt: "2026-08-31T12:00:00.000Z",
        },
        newsUsed: 1,
      },
    });
    expect(Date.parse(body.analysis.generatedAt)).not.toBeNaN();
  });

  it("separates requested mandate context from finalized 5m decision bars", async () => {
    marketDataMock.getBars.mockImplementation(async (_symbol: string, interval: string, range: string) => ({
      bars: interval === "1d" ? makeDailyBars() : makeBars(interval === "30m" ? 130 : 88),
      meta: { symbol: "SHOP.TO", currency: "CAD", exchange: "TSX", interval, range },
    }));

    const res = await POST(jsonRequest({
      symbol: "hive.to",
      range: "1mo",
      interval: "30m",
      planner: {
        direction: "long",
        entryPrice: 12.6,
        targetProfitPercent: 10,
        maxLossPercent: 5,
        targetPrice: 13.86,
        stopLossPrice: 11.97,
        riskRewardRatio: 2,
      },
    }));
    const body = await res.json();

    expect(marketDataMock.getBars).toHaveBeenCalledWith("HIVE.TO", "30m", "1mo");
    expect(marketDataMock.getBars).toHaveBeenCalledWith("HIVE.TO", "5m", "1mo");
    expect(persistMock.mock.calls[0][0]).toMatchObject({
      symbol: "HIVE.TO",
      interval: "5m",
    });
    expect(persistMock.mock.calls[0][0].bars).toHaveLength(88);
    expect(body.dataContext).toMatchObject({
      symbol: "HIVE.TO",
      mandateData: {
        range: "1mo",
        interval: "30m",
        barsUsed: 120,
        purpose: "mandate_eligibility",
      },
      decisionData: {
        interval: "5m",
        purpose: "scanner_setup_and_trade_decision",
        barsUsed: 88,
        latestBarAt: new Date(makeBars(88).at(-1)!.time * 1000).toISOString(),
      },
      quote: {
        updatedAt: "2026-08-31T12:00:00.000Z",
      },
      newsUsed: 1,
    });
  });
});
