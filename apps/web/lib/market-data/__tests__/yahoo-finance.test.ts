import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getNews } from "../yahoo-finance";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("yahoo-finance getNews", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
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
