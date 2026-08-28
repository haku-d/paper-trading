import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    priceAlert: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuotes: vi.fn(),
  },
}));

import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import {
  checkOpenPriceAlertsForUser,
  checkPriceAlertsForQuotes,
} from "@/lib/services/price-alerts";
import type { Quote } from "@/lib/market-data/types";

const prismaMock = prisma as unknown as {
  priceAlert: {
    findMany: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
};
const marketDataMock = vi.mocked(marketDataService);

function makeQuote(overrides: Partial<Quote> = {}): Quote {
  return {
    symbol: "AAPL",
    shortName: "AAPL",
    longName: "Apple Inc.",
    price: 151,
    previousClose: 150,
    change: 1,
    changePercent: 0.67,
    open: 150,
    high: 152,
    low: 149,
    volume: 50_000_000,
    currency: "USD",
    exchange: "NASDAQ",
    exchangeName: "NasdaqGS",
    marketState: "REGULAR",
    updatedAt: "2024-01-01T15:00:00.000Z",
    ...overrides,
  };
}

describe("price alert checks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("marks matching untriggered alerts as triggered", async () => {
    prismaMock.priceAlert.findMany.mockResolvedValue([
      {
        id: "alert-1",
        symbol: "AAPL",
        condition: "ABOVE",
        threshold: 150,
        note: "breakout",
      },
      {
        id: "alert-2",
        symbol: "AAPL",
        condition: "BELOW",
        threshold: 140,
        note: null,
      },
    ]);
    prismaMock.priceAlert.updateMany.mockResolvedValue({ count: 1 });

    const triggered = await checkPriceAlertsForQuotes("user-1", [makeQuote()]);

    expect(prismaMock.priceAlert.findMany).toHaveBeenCalledWith({
      where: {
        userId: "user-1",
        triggered: false,
        symbol: { in: ["AAPL"] },
      },
      select: {
        id: true,
        symbol: true,
        condition: true,
        threshold: true,
        note: true,
      },
    });
    expect(prismaMock.priceAlert.updateMany).toHaveBeenCalledOnce();
    expect(prismaMock.priceAlert.updateMany).toHaveBeenCalledWith({
      where: { id: "alert-1", triggered: false },
      data: { triggered: true, triggeredAt: expect.any(Date) },
    });
    expect(triggered).toEqual([
      expect.objectContaining({
        id: "alert-1",
        symbol: "AAPL",
        condition: "ABOVE",
        threshold: 150,
        price: 151,
        note: "breakout",
      }),
    ]);
  });

  it("does not emit a triggered alert when another checker already updated it", async () => {
    prismaMock.priceAlert.findMany.mockResolvedValue([
      {
        id: "alert-1",
        symbol: "AAPL",
        condition: "ABOVE",
        threshold: 150,
        note: null,
      },
    ]);
    prismaMock.priceAlert.updateMany.mockResolvedValue({ count: 0 });

    const triggered = await checkPriceAlertsForQuotes("user-1", [makeQuote()]);

    expect(triggered).toEqual([]);
  });

  it("evaluates all open alert symbols for a user", async () => {
    prismaMock.priceAlert.findMany
      .mockResolvedValueOnce([
        { symbol: "AAPL" },
        { symbol: "MSFT" },
        { symbol: "AAPL" },
      ])
      .mockResolvedValueOnce([
        {
          id: "alert-1",
          symbol: "MSFT",
          condition: "PERCENT_CHANGE_UP",
          threshold: 2,
          note: null,
        },
      ]);
    marketDataMock.getQuotes.mockResolvedValue([
      makeQuote({ symbol: "MSFT", price: 420, changePercent: 2.5 }),
    ]);
    prismaMock.priceAlert.updateMany.mockResolvedValue({ count: 1 });

    const triggered = await checkOpenPriceAlertsForUser("user-1");

    expect(marketDataMock.getQuotes).toHaveBeenCalledWith(["AAPL", "MSFT"]);
    expect(triggered).toEqual([
      expect.objectContaining({ id: "alert-1", symbol: "MSFT" }),
    ]);
  });

  it("skips quote fetching when the user has no open alerts", async () => {
    prismaMock.priceAlert.findMany.mockResolvedValue([]);

    const triggered = await checkOpenPriceAlertsForUser("user-1");

    expect(triggered).toEqual([]);
    expect(marketDataMock.getQuotes).not.toHaveBeenCalled();
  });
});
