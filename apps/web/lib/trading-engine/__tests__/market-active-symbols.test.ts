import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getMostActiveSymbols: vi.fn(),
  },
}));

import { marketDataService } from "@/lib/market-data/market-data-service";
import { getMostActiveMarketSymbols } from "@/lib/trading-engine/market-active-symbols";

const marketDataMock = marketDataService as unknown as {
  getMostActiveSymbols: ReturnType<typeof vi.fn>;
};

describe("getMostActiveMarketSymbols", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns most-active TSX common shares and leaves mandate rejection to analysis", async () => {
    marketDataMock.getMostActiveSymbols.mockResolvedValue([
      { symbol: "SHOP.TO", shortName: "Shopify", exchange: "TOR", quoteType: "EQUITY", volume: 2_000_000, regularMarketPrice: 120.5, currency: "CAD" },
      { symbol: "SPY", shortName: "SPY ETF", exchange: "PCX", quoteType: "ETF", volume: 10_000_000, regularMarketPrice: 450, currency: "USD" },
      { symbol: "PENNY.TO", shortName: "Penny", exchange: "TOR", quoteType: "EQUITY", volume: 100_000, regularMarketPrice: 2.5, currency: "CAD" },
      { symbol: "RY.TO", shortName: "Royal Bank", exchange: "TOR", quoteType: "EQUITY", volume: 900_000, regularMarketPrice: 145.5, currency: "CAD" },
      { symbol: "RY.TO", shortName: "Royal Bank", exchange: "TOR", quoteType: "EQUITY", volume: 800_000, regularMarketPrice: 145.5, currency: "CAD" },
    ]);

    await expect(getMostActiveMarketSymbols(10)).resolves.toEqual(["SHOP.TO", "PENNY.TO", "RY.TO"]);
    expect(marketDataMock.getMostActiveSymbols).toHaveBeenCalledWith(30);
  });

  it("respects the requested scan limit", async () => {
    marketDataMock.getMostActiveSymbols.mockResolvedValue([
      { symbol: "A.TO", shortName: "A", exchange: "TOR", quoteType: "EQUITY", volume: 2_000_000, regularMarketPrice: 12.5, currency: "CAD" },
      { symbol: "B.TO", shortName: "B", exchange: "TOR", quoteType: "EQUITY", volume: 1_000_000, regularMarketPrice: 13.5, currency: "CAD" },
    ]);

    await expect(getMostActiveMarketSymbols(1)).resolves.toEqual(["A.TO"]);
  });
});
