import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMostActiveSymbols, getNews } from "../yahoo-finance";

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
});
