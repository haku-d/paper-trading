import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    account: { findFirst: vi.fn() },
    tradingProfile: { findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getMostActiveSymbols: vi.fn(),
    getDayGainersSymbols: vi.fn(),
    screenSymbols: vi.fn(),
    getQuote: vi.fn(),
    getBars: vi.fn(),
  },
}));

import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import {
  getDayGainersMarketSymbols,
  getDayTradingScannerItems,
  getProfileActivityScannerItems,
  getMandateEligibleMarketSymbols,
  getMostActiveMarketSymbols,
  screenMarketSymbols,
} from "@/lib/trading-engine/market-active-symbols";
import { DEFAULT_TRADING_PROFILE } from "@/lib/trading-engine/trading-profile";

const prismaMock = prisma as unknown as {
  account: { findFirst: ReturnType<typeof vi.fn> };
  tradingProfile: { findFirst: ReturnType<typeof vi.fn> };
};
const marketDataMock = marketDataService as unknown as {
  getMostActiveSymbols: ReturnType<typeof vi.fn>;
  getDayGainersSymbols: ReturnType<typeof vi.fn>;
  screenSymbols: ReturnType<typeof vi.fn>;
  getQuote: ReturnType<typeof vi.fn>;
  getBars: ReturnType<typeof vi.fn>;
};

function makeCandidate(symbol: string, price = 10, volume = 1_000_000) {
  return {
    symbol,
    shortName: symbol,
    exchange: "TOR",
    quoteType: "EQUITY",
    volume,
    regularMarketPrice: price,
    regularMarketChange: 0,
    regularMarketChangePercent: 0,
    averageDailyVolume3Month: volume,
    currency: "CAD",
  };
}

function makeQuote(symbol: string, price = 10) {
  return {
    symbol,
    shortName: symbol,
    longName: symbol,
    price,
    previousClose: price,
    change: 0,
    changePercent: 0,
    open: price,
    high: price,
    low: price,
    volume: 1_000_000,
    currency: "CAD",
    exchange: "TOR",
    exchangeName: "Toronto",
    marketState: "REGULAR" as const,
    instrumentType: "EQUITY",
    updatedAt: "2026-09-16T15:00:00.000Z",
  };
}

function makeDailyBars(close = 10, volume = 500_000, length = 20) {
  return Array.from({ length }, (_, index) => ({
    time: 1_700_000_000 + index * 86_400,
    open: close,
    high: close,
    low: close,
    close,
    volume,
  }));
}

function makeVolatileDailyBars(close = 12.5, volume = 1_200_000, length = 25) {
  return Array.from({ length }, (_, index) => ({
    time: 1_700_000_000 + index * 86_400,
    open: close - 0.1,
    high: close + 0.35,
    low: close - 0.35,
    close,
    volume,
  }));
}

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

describe("getDayGainersMarketSymbols", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("filters day-gainers to TSX common shares", async () => {
    marketDataMock.getDayGainersSymbols.mockResolvedValue([
      { symbol: "CNQ.TO", shortName: "Canadian Natural", exchange: "TOR", quoteType: "EQUITY", volume: 5_000_000, regularMarketPrice: 85, currency: "CAD" },
      { symbol: "GLD", shortName: "Gold ETF", exchange: "PCX", quoteType: "ETF", volume: 9_000_000, regularMarketPrice: 180, currency: "USD" },
    ]);

    await expect(getDayGainersMarketSymbols(10)).resolves.toEqual(["CNQ.TO"]);
    expect(marketDataMock.getDayGainersSymbols).toHaveBeenCalledWith(30);
  });
});

describe("screenMarketSymbols", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses the trading profile's mandate price band when a profile is available", async () => {
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1" });
    prismaMock.tradingProfile.findFirst.mockResolvedValue({
      activeVersion: {
        config: {
          ...DEFAULT_TRADING_PROFILE,
          mandate: {
            ...DEFAULT_TRADING_PROFILE.mandate,
            minPriceCad: 5,
            maxPriceCad: 25,
          },
        },
      },
    });
    // Yahoo has already filtered by price server-side; the mock returns
    // only rows inside the [5, 25] band. screenMarketSymbols then narrows
    // the result to TSX common shares.
    marketDataMock.screenSymbols.mockResolvedValue([
      { symbol: "CNQ.TO", shortName: "Canadian Natural", exchange: "TOR", quoteType: "EQUITY", volume: 5_000_000, regularMarketPrice: 18.5, currency: "CAD" },
      { symbol: "B.TO", shortName: "B", exchange: "TOR", quoteType: "EQUITY", volume: 1_000_000, regularMarketPrice: 12, currency: "CAD" },
    ]);

    const symbols = await screenMarketSymbols({ userId: "user-1", accountId: "acct-1", limit: 10 });

    expect(symbols).toEqual(["CNQ.TO", "B.TO"]);
    expect(marketDataMock.screenSymbols).toHaveBeenCalledWith({
      sortField: "dayvolume",
      count: 30,
      priceMin: 5,
      priceMax: 25,
    });
  });

  it("uses the specified accountId when resolving the profile", async () => {
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-2" });
    prismaMock.tradingProfile.findFirst.mockResolvedValue({
      activeVersion: { config: DEFAULT_TRADING_PROFILE },
    });
    marketDataMock.screenSymbols.mockResolvedValue([]);

    await screenMarketSymbols({ userId: "user-1", accountId: "acct-2", limit: 25 });

    expect(prismaMock.account.findFirst).toHaveBeenCalledWith({
      where: { id: "acct-2", userId: "user-1", active: true },
      select: { id: true },
    });
  });

  it("falls back to the user's first active account when accountId is omitted", async () => {
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-first" });
    prismaMock.tradingProfile.findFirst.mockResolvedValue({
      activeVersion: { config: DEFAULT_TRADING_PROFILE },
    });
    marketDataMock.screenSymbols.mockResolvedValue([]);

    await screenMarketSymbols({ userId: "user-1", limit: 25 });

    expect(prismaMock.account.findFirst).toHaveBeenCalledWith({
      where: { userId: "user-1", active: true },
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
    expect(prismaMock.tradingProfile.findFirst).toHaveBeenCalledWith({
      where: { userId: "user-1", accountId: "acct-first" },
      select: { activeVersion: { select: { config: true } } },
    });
  });

  it("runs the custom screener without a price band when no profile is found", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1" });
    prismaMock.tradingProfile.findFirst.mockResolvedValue(null);
    marketDataMock.screenSymbols.mockResolvedValue([]);

    await screenMarketSymbols({ userId: "user-1", accountId: "acct-1", limit: 25 });

    expect(marketDataMock.screenSymbols).toHaveBeenCalledWith({
      sortField: "dayvolume",
      count: 75,
      priceMin: undefined,
      priceMax: undefined,
    });
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("No active trading profile"),
      expect.objectContaining({ userId: "user-1" }),
    );
  });

  it("runs the custom screener without a price band when no active account is found", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    prismaMock.account.findFirst.mockResolvedValue(null);
    marketDataMock.screenSymbols.mockResolvedValue([]);

    await screenMarketSymbols({ userId: "user-1", limit: 25 });

    expect(marketDataMock.screenSymbols).toHaveBeenCalledWith({
      sortField: "dayvolume",
      count: 75,
      priceMin: undefined,
      priceMax: undefined,
    });
    expect(prismaMock.tradingProfile.findFirst).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
  });

  it("skips profile lookup entirely when accountId is explicitly null", async () => {
    marketDataMock.screenSymbols.mockResolvedValue([]);

    await screenMarketSymbols({ userId: "user-1", accountId: null, limit: 25 });

    expect(prismaMock.account.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.tradingProfile.findFirst).not.toHaveBeenCalled();
    expect(marketDataMock.screenSymbols).toHaveBeenCalledWith({
      sortField: "dayvolume",
      count: 75,
      priceMin: undefined,
      priceMax: undefined,
    });
  });

  it("degrades gracefully when profile lookup throws", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    prismaMock.account.findFirst.mockRejectedValue(new Error("db down"));
    marketDataMock.screenSymbols.mockResolvedValue([]);

    await screenMarketSymbols({ userId: "user-1", accountId: "acct-1", limit: 25 });

    expect(marketDataMock.screenSymbols).toHaveBeenCalledWith({
      sortField: "dayvolume",
      count: 75,
      priceMin: undefined,
      priceMax: undefined,
    });
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("Failed to load trading profile"),
      expect.objectContaining({ userId: "user-1", error: "db down" }),
    );
  });

  it("filters screener output to TSX common shares and applies the limit", async () => {
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1" });
    prismaMock.tradingProfile.findFirst.mockResolvedValue({
      activeVersion: { config: DEFAULT_TRADING_PROFILE },
    });
    marketDataMock.screenSymbols.mockResolvedValue([
      { symbol: "A.TO", shortName: "A", exchange: "TOR", quoteType: "EQUITY", volume: 100, regularMarketPrice: 10, currency: "CAD" },
      { symbol: "SPY", shortName: "SPY", exchange: "PCX", quoteType: "ETF", volume: 100, regularMarketPrice: 450, currency: "USD" },
      { symbol: "B.TO", shortName: "B", exchange: "TOR", quoteType: "EQUITY", volume: 100, regularMarketPrice: 20, currency: "CAD" },
      { symbol: "B.TO", shortName: "B dup", exchange: "TOR", quoteType: "EQUITY", volume: 100, regularMarketPrice: 20, currency: "CAD" },
    ]);

    const symbols = await screenMarketSymbols({ userId: "user-1", accountId: "acct-1", limit: 1 });

    expect(symbols).toEqual(["A.TO"]);
  });

  it("supports an alternative sortBy such as percentchange", async () => {
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1" });
    prismaMock.tradingProfile.findFirst.mockResolvedValue({
      activeVersion: { config: DEFAULT_TRADING_PROFILE },
    });
    marketDataMock.screenSymbols.mockResolvedValue([]);

    await screenMarketSymbols({
      userId: "user-1",
      accountId: "acct-1",
      sortBy: "percentchange",
      limit: 25,
    });

    expect(marketDataMock.screenSymbols).toHaveBeenCalledWith({
      sortField: "percentchange",
      count: 75,
      priceMin: DEFAULT_TRADING_PROFILE.mandate.minPriceCad,
      priceMax: DEFAULT_TRADING_PROFILE.mandate.maxPriceCad,
    });
  });
});

describe("getProfileActivityScannerItems", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("propagates provider rate-limit errors so the scanner can back off", async () => {
    marketDataMock.screenSymbols.mockResolvedValue([makeCandidate("SHOP.TO")]);
    marketDataMock.getQuote.mockRejectedValue(new Error("HTTP 429 from Yahoo"));

    await expect(getProfileActivityScannerItems({
      profile: DEFAULT_TRADING_PROFILE,
      limit: 10,
      candidateLimit: 30,
    })).rejects.toThrow("HTTP 429");
  });
});

describe("getDayTradingScannerItems", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns TSX common shares matching day-trading criteria", async () => {
    marketDataMock.screenSymbols.mockResolvedValue([
      makeCandidate("PASS.TO", 12.5, 3_000_000),
      makeCandidate("LOWRVOL.TO", 12.5, 900_000),
      makeCandidate("EXPENSIVE.TO", 45, 5_000_000),
      makeCandidate("ETF", 12.5, 5_000_000),
    ]);
    marketDataMock.getQuote.mockImplementation(async (symbol: string) => {
      const price = symbol === "EXPENSIVE.TO" ? 45 : 12.5;
      return {
        ...makeQuote(symbol, price),
        previousClose: 12,
        open: 12.36,
        volume: symbol === "LOWRVOL.TO" ? 1_500_000 : 3_000_000,
        avgVolume: 1_200_000,
        marketState: "CLOSED" as const,
        preMarketChangePercent: 8,
      };
    });
    marketDataMock.getBars.mockImplementation(async (_symbol: string, interval: string) => ({
      bars: interval === "1d"
        ? makeVolatileDailyBars(12.5, 1_200_000)
        : makeDailyBars(12.5, 100_000, 12),
    }));

    const rows = await getDayTradingScannerItems({ limit: 10 });

    expect(rows).toMatchObject([
      {
        symbol: "PASS.TO",
        price: 12.5,
        gapPercent: 8,
        gapSource: "pre_market",
        relativeVolume: 2.5,
        atrPercent: 5.6,
        rank: 1,
      },
    ]);
    expect(marketDataMock.screenSymbols).toHaveBeenCalledWith({
      sortField: "dayvolume",
      count: 100,
      priceMin: 2,
      priceMax: 30,
    });
    expect(marketDataMock.getQuote).toHaveBeenCalledWith("PASS.TO");
    expect(marketDataMock.getQuote).toHaveBeenCalledWith("LOWRVOL.TO");
    expect(marketDataMock.getQuote).toHaveBeenCalledWith("EXPENSIVE.TO");
    expect(marketDataMock.getQuote).not.toHaveBeenCalledWith("ETF");
  });

  it("uses custom day-trading criteria for price band and filters", async () => {
    marketDataMock.screenSymbols.mockResolvedValue([
      makeCandidate("PASS.TO", 8, 4_000_000),
      makeCandidate("LOWATR.TO", 8, 4_000_000),
      makeCandidate("LOWRVOL.TO", 8, 2_000_000),
    ]);
    marketDataMock.getQuote.mockImplementation(async (symbol: string) => ({
      ...makeQuote(symbol, 8),
      volume: symbol === "LOWRVOL.TO" ? 2_000_000 : 4_000_000,
      avgVolume: 1_000_000,
      marketState: "CLOSED" as const,
    }));
    marketDataMock.getBars.mockImplementation(async (symbol: string, interval: string) => ({
      bars: interval === "1d"
        ? makeVolatileDailyBars(8, 1_000_000).map((bar) => symbol === "LOWATR.TO" ? { ...bar, high: 8.04, low: 7.96 } : bar)
        : makeDailyBars(8, 100_000, 12),
    }));

    const rows = await getDayTradingScannerItems({
      limit: 10,
      criteria: {
        minRelativeVolume: 3,
        minAverageDailyVolume: 900_000,
        minPrice: 5,
        maxPrice: 10,
        minAtrPercent: 5,
      },
    });

    expect(rows.map((row) => row.symbol)).toEqual(["PASS.TO"]);
    expect(marketDataMock.screenSymbols).toHaveBeenCalledWith({
      sortField: "dayvolume",
      count: 100,
      priceMin: 5,
      priceMax: 10,
    });
  });
});

describe("getMandateEligibleMarketSymbols", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("filters screened symbols through the full active profile mandate", async () => {
    prismaMock.account.findFirst.mockResolvedValue({ id: "acct-1" });
    prismaMock.tradingProfile.findFirst.mockResolvedValue({
      activeVersion: { config: DEFAULT_TRADING_PROFILE },
    });
    marketDataMock.screenSymbols.mockResolvedValue([
      makeCandidate("PASS.TO", 10),
      makeCandidate("THIN.TO", 10),
      makeCandidate("VENTURE.V", 10),
      makeCandidate("EXPENSIVE.TO", 100),
    ]);
    marketDataMock.getQuote.mockImplementation(async (symbol: string) => makeQuote(symbol, symbol === "EXPENSIVE.TO" ? 100 : 10));
    marketDataMock.getBars.mockImplementation(async (symbol: string) => ({
      bars: makeDailyBars(10, symbol === "THIN.TO" ? 100_000 : 500_000),
    }));

    const symbols = await getMandateEligibleMarketSymbols({
      userId: "user-1",
      accountId: "acct-1",
      limit: 10,
    });

    expect(symbols).toEqual(["PASS.TO"]);
    expect(marketDataMock.screenSymbols).toHaveBeenCalledWith({
      sortField: "dayvolume",
      count: 80,
      priceMin: DEFAULT_TRADING_PROFILE.mandate.minPriceCad,
      priceMax: DEFAULT_TRADING_PROFILE.mandate.maxPriceCad,
    });
    expect(marketDataMock.getQuote).toHaveBeenCalledWith("PASS.TO");
    expect(marketDataMock.getQuote).toHaveBeenCalledWith("THIN.TO");
    expect(marketDataMock.getQuote).not.toHaveBeenCalledWith("VENTURE.V");
  });

  it("falls back to TSX common-share filtering when no profile is available", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    prismaMock.account.findFirst.mockResolvedValue(null);
    marketDataMock.screenSymbols.mockResolvedValue([
      makeCandidate("A.TO", 10),
      makeCandidate("B.V", 10),
      makeCandidate("C.TO", 12),
    ]);

    const symbols = await getMandateEligibleMarketSymbols({ userId: "user-1", limit: 10 });

    expect(symbols).toEqual(["A.TO", "C.TO"]);
    expect(marketDataMock.getQuote).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
  });
});
