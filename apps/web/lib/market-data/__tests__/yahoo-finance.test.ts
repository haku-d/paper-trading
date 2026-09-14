import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMostActiveSymbols, getNews, screenSymbols } from "../yahoo-finance";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("yahoo-finance", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("uses the Canadian most-active screener", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        finance: {
          result: [
            {
              quotes: [
                {
                  symbol: "CNQ.TO",
                  shortName: "Canadian Natural Resources Limited",
                  exchange: "TOR",
                  quoteType: "EQUITY",
                  regularMarketVolume: { raw: 12_345_678 },
                  regularMarketPrice: { raw: 48.25 },
                  regularMarketChange: { raw: 1.25 },
                  regularMarketChangePercent: { raw: 2.66 },
                  averageDailyVolume3Month: { raw: 6_543_210 },
                  currency: "CAD",
                },
              ],
            },
          ],
          error: null,
        },
      }),
    );

    await expect(getMostActiveSymbols(5)).resolves.toEqual([
      {
        symbol: "CNQ.TO",
        shortName: "Canadian Natural Resources Limited",
        exchange: "TOR",
        quoteType: "EQUITY",
        volume: 12_345_678,
        regularMarketPrice: 48.25,
        regularMarketChange: 1.25,
        regularMarketChangePercent: 2.66,
        averageDailyVolume3Month: 6_543_210,
        currency: "CAD",
      },
    ]);

    const requestUrl = new URL(fetchMock.mock.calls[0][0] as string);
    expect(requestUrl.searchParams.get("scrIds")).toBe("most_actives_ca");
    expect(requestUrl.searchParams.get("region")).toBe("CA");
    expect(requestUrl.searchParams.get("lang")).toBe("en-CA");
  });

  it("uses company metadata and filters unrelated headlines for ambiguous symbols", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          chart: {
            result: [
              {
                meta: {
                  symbol: "V",
                  shortName: "Visa Inc.",
                  longName: "Visa Inc.",
                  regularMarketPrice: 250,
                  previousClose: 249,
                },
                indicators: { quote: [] },
              },
            ],
            error: null,
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          quotes: [],
          news: [
            {
              uuid: "visa-news",
              title: "Visa shares rise after earnings beat",
              publisher: "Market News",
              link: "https://example.com/visa-earnings",
              providerPublishTime: 1_700_000_000,
            },
            {
              uuid: "unrelated-news",
              title: "Vintage car auction sets record",
              publisher: "Lifestyle",
              link: "https://example.com/vintage-car-auction",
              providerPublishTime: 1_700_000_001,
            },
          ],
        }),
      );

    const news = await getNews("V", 10);

    const newsRequestUrl = new URL(fetchMock.mock.calls[1][0] as string);
    expect(newsRequestUrl.searchParams.get("q")).toBe("Visa Inc. stock");
    expect(news.map((item) => item.uuid)).toEqual(["visa-news"]);
  });

  describe("screenSymbols", () => {
    function predefinedQuote(symbol: string, price: number, volume: number, changePercent: number) {
      return {
        symbol,
        shortName: symbol,
        exchange: "TOR",
        quoteType: "EQUITY",
        regularMarketVolume: { raw: volume },
        regularMarketPrice: { raw: price },
        regularMarketChange: { raw: 0 },
        regularMarketChangePercent: { raw: changePercent },
        averageDailyVolume3Month: { raw: volume },
        currency: "CAD",
      };
    }

    it("calls the predefined screener with the Canadian most-actives preset and CA defaults", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          finance: { result: [{ quotes: [] }], error: null },
        }),
      );

      await expect(screenSymbols()).resolves.toEqual([]);

      const requestUrl = new URL(fetchMock.mock.calls[0][0] as string);
      expect(requestUrl.pathname).toBe("/v1/finance/screener/predefined/saved");
      expect(requestUrl.searchParams.get("scrIds")).toBe("most_actives_ca");
      expect(requestUrl.searchParams.get("region")).toBe("CA");
      expect(requestUrl.searchParams.get("lang")).toBe("en-CA");
      expect(requestUrl.searchParams.get("count")).toBe("50");
    });

    it("clamps the predefined fetch count at 100 even when a larger count is requested", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ finance: { result: [{ quotes: [] }], error: null } }),
      );

      await screenSymbols({ count: 10_000 });

      const requestUrl = new URL(fetchMock.mock.calls[0][0] as string);
      expect(requestUrl.searchParams.get("count")).toBe("100");
    });

    it("applies priceMin and priceMax as a client-side filter", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          finance: {
            result: [
              {
                quotes: [
                  predefinedQuote("CHEAP.TO", 4, 1_000_000, 0),
                  predefinedQuote("INBAND.TO", 18.5, 4_000_000, 2.78),
                  predefinedQuote("EXPENSIVE.TO", 80, 3_000_000, 1.5),
                ],
              },
            ],
            error: null,
          },
        }),
      );

      await expect(
        screenSymbols({ priceMin: 5, priceMax: 25 }),
      ).resolves.toMatchObject([
        { symbol: "INBAND.TO", regularMarketPrice: 18.5 },
      ]);
    });

    it("applies priceMin alone as a client-side filter", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          finance: {
            result: [
              {
                quotes: [
                  predefinedQuote("LOW.TO", 4, 1_000_000, 0),
                  predefinedQuote("HIGH.TO", 80, 3_000_000, 1.5),
                ],
              },
            ],
            error: null,
          },
        }),
      );

      await expect(screenSymbols({ priceMin: 50 })).resolves.toMatchObject([
        { symbol: "HIGH.TO" },
      ]);
    });

    it("sorts the result client-side by sortField=percentchange in ascending order", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          finance: {
            result: [
              {
                quotes: [
                  predefinedQuote("B.TO", 18.5, 4_000_000, 2.78),
                  predefinedQuote("A.TO", 18.5, 1_000_000, -1.5),
                  predefinedQuote("C.TO", 18.5, 2_000_000, 5.0),
                ],
              },
            ],
            error: null,
          },
        }),
      );

      await expect(
        screenSymbols({ sortField: "percentchange", sortType: "ASC", count: 10 }),
      ).resolves.toMatchObject([
        { symbol: "A.TO" },
        { symbol: "B.TO" },
        { symbol: "C.TO" },
      ]);
    });

    it("trims the result to the requested count", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          finance: {
            result: [
              {
                quotes: [
                  predefinedQuote("A.TO", 18.5, 1_000_000, 0),
                  predefinedQuote("B.TO", 18.5, 2_000_000, 0),
                  predefinedQuote("C.TO", 18.5, 3_000_000, 0),
                ],
              },
            ],
            error: null,
          },
        }),
      );

      await expect(screenSymbols({ count: 2 })).resolves.toHaveLength(2);
    });

    it("throws when the screener reports an error", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          finance: {
            result: [],
            error: { code: "invalid", description: "bad preset" },
          },
        }),
      );

      await expect(screenSymbols({ priceMin: 1 })).rejects.toThrow(
        /Yahoo Finance screener error: bad preset/,
      );
    });

    it("falls back to the secondary host when the primary returns a non-OK status", async () => {
      fetchMock
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ finance: { result: null, error: { code: "server", description: "boom" } } }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          ),
        )
        .mockResolvedValueOnce(
          jsonResponse({ finance: { result: [{ quotes: [] }], error: null } }),
        );

      await expect(screenSymbols()).resolves.toEqual([]);

      const [primaryUrl] = fetchMock.mock.calls[0] as [string];
      const [fallbackUrl] = fetchMock.mock.calls[1] as [string];
      expect(primaryUrl.startsWith("https://query1.finance.yahoo.com/")).toBe(true);
      expect(fallbackUrl.startsWith("https://query2.finance.yahoo.com/")).toBe(true);
    });
  });
});
