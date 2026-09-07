import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";

vi.mock("@/lib/db", () => ({
  prisma: {
    quoteCache: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      upsert: vi.fn(),
    },
  },
}));

vi.mock("../yahoo-finance", () => ({
  getQuote: vi.fn(),
  getQuotes: vi.fn(),
  getBars: vi.fn(),
  searchSymbols: vi.fn(),
  getMarketClock: vi.fn(),
  getNews: vi.fn(),
  getMostActiveSymbols: vi.fn(),
}));

import { prisma } from "@/lib/db";
import { getQuote as yahooGetQuote } from "../yahoo-finance";
import { marketDataService } from "../market-data-service";

const prismaMock = prisma as unknown as {
  quoteCache: {
    findUnique: ReturnType<typeof vi.fn>;
  };
};
const yahooGetQuoteMock = vi.mocked(yahooGetQuote);

function cachedQuote(overrides: Record<string, unknown> = {}) {
  return {
    symbol: "SHOP.TO",
    shortName: "Shopify Inc.",
    lastPrice: new Decimal("12.60"),
    bidPrice: new Decimal("12.59"),
    askPrice: new Decimal("12.61"),
    volume: BigInt(1_000_000),
    changeAmt: new Decimal("0.30"),
    changePct: new Decimal("2.4390"),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe("MarketDataService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("getQuote", () => {
    it("reconstructs previousClose from cached absolute change", async () => {
      prismaMock.quoteCache.findUnique.mockResolvedValue(cachedQuote());

      const quote = await marketDataService.getQuote("SHOP.TO");

      expect(yahooGetQuoteMock).not.toHaveBeenCalled();
      expect(quote.price).toBe(12.6);
      expect(quote.change).toBe(0.3);
      expect(quote.previousClose).toBe(12.3);
      expect(quote.currency).toBe("CAD");
    });

    it("reconstructs previousClose from cached percent change when absolute change is unavailable", async () => {
      prismaMock.quoteCache.findUnique.mockResolvedValue(cachedQuote({
        symbol: "ABC",
        lastPrice: new Decimal("102.00"),
        changeAmt: null,
        changePct: new Decimal("2.0000"),
      }));

      const quote = await marketDataService.getQuote("ABC");

      expect(yahooGetQuoteMock).not.toHaveBeenCalled();
      expect(quote.price).toBe(102);
      expect(quote.previousClose).toBe(100);
      expect(quote.currency).toBe("USD");
    });
  });
});
