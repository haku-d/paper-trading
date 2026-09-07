import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    account: { findFirst: vi.fn() },
    position: { findMany: vi.fn() },
    equitySnapshot: { findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuotes: vi.fn(),
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { GET } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const prismaMock = prisma as unknown as {
  account: { findFirst: ReturnType<typeof vi.fn> };
  position: { findMany: ReturnType<typeof vi.fn> };
  equitySnapshot: { findFirst: ReturnType<typeof vi.fn> };
};
const mdsMock = marketDataService as unknown as {
  getQuotes: ReturnType<typeof vi.fn>;
};

describe("GET /api/v1/portfolio", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/v1/portfolio"));
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("returns zeroed portfolio when sandbox account does not exist", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.account.findFirst.mockResolvedValue(null);

    const res = await GET(new Request("http://localhost/api/v1/portfolio"));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      portfolio: {
        equity: 0,
        cash: 0,
        marketValue: 0,
        initialBalance: 0,
        dailyPnl: 0,
        dailyPnlPct: 0,
        unrealizedPnl: 0,
        buyingPower: 0,
        cashBalance: 0,
      },
    });
  });

  it("calculates portfolio metrics from quotes + snapshot base", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.account.findFirst.mockResolvedValue({
      id: "acct-1",
      mode: "SANDBOX",
      cashBalance: 5000,
      initialBalance: 10000,
    });
    prismaMock.position.findMany.mockResolvedValue([
      {
        symbol: "AAPL",
        quantity: 2,
        averageCost: 100,
        currentPrice: 110,
        unrealizedPnl: 20,
      },
      {
        symbol: "MSFT",
        quantity: 1,
        averageCost: 200,
        currentPrice: null,
        unrealizedPnl: null,
      },
    ]);
    mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 120 }]);
    prismaMock.equitySnapshot.findFirst.mockResolvedValue({ equity: 5300 });

    const res = await GET(new Request("http://localhost/api/v1/portfolio"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.portfolio.equity).toBe(5440);
    expect(body.portfolio.cash).toBe(5000);
    expect(body.portfolio.marketValue).toBe(440);
    expect(body.portfolio.unrealizedPnl).toBe(20);
    expect(body.portfolio.dailyPnl).toBe(140);
    expect(body.portfolio.dailyPnlPct).toBeCloseTo(2.6415, 3);
    expect(body.portfolio.buyingPower).toBe(20000);
  });

  it("falls back to stored position prices when quote fetch fails", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.account.findFirst.mockResolvedValue({
      id: "acct-1",
      mode: "SANDBOX",
      cashBalance: 1000,
      initialBalance: 1000,
    });
    prismaMock.position.findMany.mockResolvedValue([
      {
        symbol: "AAPL",
        quantity: 2,
        averageCost: 40,
        currentPrice: 50,
        unrealizedPnl: 5,
      },
    ]);
    mdsMock.getQuotes.mockRejectedValue(new Error("quote service down"));
    prismaMock.equitySnapshot.findFirst.mockResolvedValue(null);

    const res = await GET(new Request("http://localhost/api/v1/portfolio"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.portfolio.marketValue).toBe(100);
    expect(body.portfolio.equity).toBe(1100);
    expect(body.portfolio.dailyPnl).toBe(100);
  });
});
