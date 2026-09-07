import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    account: { findFirst: vi.fn() },
    position: { findMany: vi.fn(), update: vi.fn() },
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
  position: {
    findMany: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
};
const mdsMock = marketDataService as unknown as {
  getQuotes: ReturnType<typeof vi.fn>;
};

describe("GET /api/v1/positions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.position.update.mockResolvedValue({});
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/v1/positions"));
    expect(res.status).toBe(401);
  });

  it("returns empty positions when sandbox account is missing", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.account.findFirst.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/v1/positions"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ positions: [] });
  });

  it("returns empty positions when account has none", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    prismaMock.position.findMany.mockResolvedValue([]);
    const res = await GET(new Request("http://localhost/api/v1/positions"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ positions: [] });
  });

  it("enriches positions with live quotes and updates stored prices", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    prismaMock.position.findMany.mockResolvedValue([
      {
        id: "pos-1",
        symbol: "AAPL",
        assetType: "EQUITY",
        quantity: 2,
        averageCost: 100,
        totalCost: 200,
        currentPrice: 105,
        realizedPnl: 0,
      },
    ]);
    mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 120 }]);

    const res = await GET(new Request("http://localhost/api/v1/positions"));
    const body = await res.json();

    expect(mdsMock.getQuotes).toHaveBeenCalledWith(["AAPL"]);
    expect(prismaMock.position.update).toHaveBeenCalledWith({
      where: { id: "pos-1" },
      data: {
        currentPrice: 120,
        marketValue: 240,
        unrealizedPnl: 40,
        unrealizedPnlPct: 20,
      },
    });
    expect(body.positions[0]).toMatchObject({
      symbol: "AAPL",
      quantity: 2,
      currentPrice: 120,
      marketValue: 240,
      unrealizedPnl: 40,
      unrealizedPnlPct: 20,
    });
  });

  it("falls back to stored price when quote fetch fails", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1", mode: "SANDBOX" });
    prismaMock.position.findMany.mockResolvedValue([
      {
        id: "pos-1",
        symbol: "AAPL",
        assetType: "EQUITY",
        quantity: 3,
        averageCost: 100,
        totalCost: 300,
        currentPrice: 110,
        realizedPnl: 0,
      },
    ]);
    mdsMock.getQuotes.mockRejectedValue(new Error("market down"));

    const res = await GET(new Request("http://localhost/api/v1/positions"));
    const body = await res.json();

    expect(prismaMock.position.update).not.toHaveBeenCalled();
    expect(body.positions[0]).toMatchObject({
      currentPrice: 110,
      marketValue: 330,
      unrealizedPnl: 30,
      unrealizedPnlPct: 10,
    });
  });
});
