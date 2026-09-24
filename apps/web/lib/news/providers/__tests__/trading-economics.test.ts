import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseTradingEconomicsHomepageHeadlines,
  tradingEconomicsNewsProvider,
} from "@/lib/news/providers/trading-economics";
import type { NewsProviderFetchContext } from "@/lib/news/providers/types";

const fetchMock = vi.fn();

function makeContext(overrides: Partial<NewsProviderFetchContext> = {}): NewsProviderFetchContext {
  return {
    topic: "oil",
    query: "oil prices",
    limit: 10,
    timeoutMs: 5_000,
    userAgent: "paper-trading-news-crawler/1.0",
    cursor: null,
    ...overrides,
  };
}

function htmlResponse(body: string, init: ResponseInit = {}): Response {
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/html" },
    ...init,
  });
}

describe("parseTradingEconomicsHomepageHeadlines", () => {
  it("parses visible headline links into RawNewsItem records", () => {
    const items = parseTradingEconomicsHomepageHeadlines(`
      <html>
        <body>
          <a href="/news/2026/9/24/oil-prices-rise-after-opec-cuts">Oil prices rise after OPEC announces production cuts</a>
          <a href="https://tradingeconomics.com/news/gold-safe-haven">Gold climbs as investors seek safe haven assets</a>
          <a href="/calendar">Calendar</a>
        </body>
      </html>
    `, "https://tradingeconomics.com");

    expect(items).toEqual([
      expect.objectContaining({
        providerKey: "trading-economics",
        externalId: "https://tradingeconomics.com/news/2026/9/24/oil-prices-rise-after-opec-cuts",
        url: "https://tradingeconomics.com/news/2026/9/24/oil-prices-rise-after-opec-cuts",
        canonicalUrl: "https://tradingeconomics.com/news/2026/9/24/oil-prices-rise-after-opec-cuts",
        title: "Oil prices rise after OPEC announces production cuts",
        sourceName: "Trading Economics",
      }),
      expect.objectContaining({
        url: "https://tradingeconomics.com/news/gold-safe-haven",
        title: "Gold climbs as investors seek safe haven assets",
      }),
    ]);
  });

  it("decodes HTML entities and strips nested tags", () => {
    const items = parseTradingEconomicsHomepageHeadlines(`
      <a href="/news/ai-chip-demand"><span>Nvidia &amp; chip stocks gain as AI demand improves</span></a>
    `);

    expect(items[0].title).toBe("Nvidia & chip stocks gain as AI demand improves");
  });

  it("deduplicates repeated headline links", () => {
    const items = parseTradingEconomicsHomepageHeadlines(`
      <a href="/news/oil">Oil prices rise after OPEC announces production cuts</a>
      <a href="/news/oil">Oil prices rise after OPEC announces production cuts</a>
    `);

    expect(items).toHaveLength(1);
  });

  it("returns zero items safely when homepage markup changes", () => {
    const items = parseTradingEconomicsHomepageHeadlines(`
      <main><div data-card="headline">No anchor tags here</div></main>
    `);

    expect(items).toEqual([]);
  });
});

describe("tradingEconomicsNewsProvider", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("fetches configured homepage and maps headlines", async () => {
    vi.stubEnv("TRADING_ECONOMICS_HOMEPAGE_URL", "https://example.test");
    fetchMock.mockResolvedValue(htmlResponse(`
      <a href="/news/oil-prices">Oil prices rise after OPEC announces production cuts</a>
    `));

    const result = await tradingEconomicsNewsProvider.fetchLatest(makeContext());

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://example.test");
    expect(init).toMatchObject({
      headers: expect.objectContaining({
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "paper-trading-news-crawler/1.0",
      }),
    });
    expect(result).toEqual({
      items: [
        expect.objectContaining({
          providerKey: "trading-economics",
          url: "https://example.test/news/oil-prices",
          title: "Oil prices rise after OPEC announces production cuts",
        }),
      ],
      nextCursor: null,
    });
  });

  it("respects context limit", async () => {
    fetchMock.mockResolvedValue(htmlResponse(`
      <a href="/news/one">Oil prices rise after OPEC announces production cuts</a>
      <a href="/news/two">Gold climbs as investors seek safe haven assets</a>
    `));

    const result = await tradingEconomicsNewsProvider.fetchLatest(makeContext({ limit: 1 }));

    expect(result.items).toHaveLength(1);
  });

  it("throws a useful error for non-OK responses", async () => {
    fetchMock.mockResolvedValue(htmlResponse("blocked", { status: 403 }));

    await expect(tradingEconomicsNewsProvider.fetchLatest(makeContext()))
      .rejects.toThrow("Trading Economics homepage request failed with 403");
  });
});
