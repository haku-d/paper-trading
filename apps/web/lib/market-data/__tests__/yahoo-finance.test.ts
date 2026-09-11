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
    it("calls the custom screener with region/lang/sort/count defaults", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          finance: {
            result: [{ quotes: [] }],
            error: null,
          },
        }),
      );

      await expect(screenSymbols()).resolves.toEqual([]);

      const requestUrl = new URL(fetchMock.mock.calls[0][0] as string);
      expect(requestUrl.pathname).toBe("/v1/finance/screener");
      expect(requestUrl.searchParams.get("region")).toBe("CA");
      expect(requestUrl.searchParams.get("lang")).toBe("en-CA");
      expect(requestUrl.searchParams.get("sortField")).toBe("dayvolume");
      expect(requestUrl.searchParams.get("sortType")).toBe("DESC");
      expect(requestUrl.searchParams.get("count")).toBe("50");
      expect(requestUrl.searchParams.has("query")).toBe(false);
    });

    it("includes GT/LT operands in the query payload when priceMin and priceMax are provided", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          finance: {
            result: [
              {
                quotes: [
                  {
                    symbol: "CNQ.TO",
                    shortName: "Canadian Natural",
                    exchange: "TOR",
                    quoteType: "EQUITY",
                    regularMarketVolume: { raw: 4_000_000 },
                    regularMarketPrice: { raw: 18.5 },
                    regularMarketChange: { raw: 0.5 },
                    regularMarketChangePercent: { raw: 2.78 },
                    averageDailyVolume3Month: { raw: 3_000_000 },
                    currency: "CAD",
                  },
                ],
              },
            ],
            error: null,
          },
        }),
      );

      await expect(
        screenSymbols({ priceMin: 5, priceMax: 25, sortField: "dayvolume" }),
      ).resolves.toEqual([
        {
          symbol: "CNQ.TO",
          shortName: "Canadian Natural",
          exchange: "TOR",
          quoteType: "EQUITY",
          volume: 4_000_000,
          regularMarketPrice: 18.5,
          regularMarketChange: 0.5,
          regularMarketChangePercent: 2.78,
          averageDailyVolume3Month: 3_000_000,
          currency: "CAD",
        },
      ]);

      const requestUrl = new URL(fetchMock.mock.calls[0][0] as string);
      const query = requestUrl.searchParams.get("query");
      expect(query).not.toBeNull();
      const parsed = JSON.parse(query as string);
      expect(parsed).toEqual({
        operator: "AND",
        operands: [
          { operator: "GT", operands: ["regularMarketPrice.fmt", 5] },
          { operator: "LT", operands: ["regularMarketPrice.fmt", 25] },
        ],
      });
    });

    it("includes only a GT operand when only priceMin is provided", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ finance: { result: [{ quotes: [] }], error: null } }),
      );

      await screenSymbols({ priceMin: 10 });

      const requestUrl = new URL(fetchMock.mock.calls[0][0] as string);
      const parsed = JSON.parse(requestUrl.searchParams.get("query") as string);
      expect(parsed.operands).toEqual([
        { operator: "GT", operands: ["regularMarketPrice.fmt", 10] },
      ]);
    });

    it("caps the count between 1 and 250", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ finance: { result: [{ quotes: [] }], error: null } }),
      );

      await screenSymbols({ count: 10_000 });

      const requestUrl = new URL(fetchMock.mock.calls[0][0] as string);
      expect(requestUrl.searchParams.get("count")).toBe("250");
    });

    it("throws when the screener reports an error", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          finance: {
            result: [],
            error: { code: "invalid", description: "bad query" },
          },
        }),
      );

      await expect(screenSymbols({ priceMin: 1 })).rejects.toThrow(
        /Yahoo Finance screener error: bad query/,
      );
    });

    it("honors a custom sortBy/sortType/region/lang", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ finance: { result: [{ quotes: [] }], error: null } }),
      );

      await screenSymbols({
        region: "US",
        lang: "en-US",
        sortField: "percentchange",
        sortType: "ASC",
        count: 10,
      });

      const requestUrl = new URL(fetchMock.mock.calls[0][0] as string);
      expect(requestUrl.searchParams.get("region")).toBe("US");
      expect(requestUrl.searchParams.get("lang")).toBe("en-US");
      expect(requestUrl.searchParams.get("sortField")).toBe("percentchange");
      expect(requestUrl.searchParams.get("sortType")).toBe("ASC");
      expect(requestUrl.searchParams.get("count")).toBe("10");
    });
  });
});
