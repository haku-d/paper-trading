import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { yahooNewsProvider } from "@/lib/news/providers/yahoo";
import type { NewsProviderFetchContext } from "@/lib/news/providers/types";

const fetchMock = vi.fn();

function makeContext(overrides: Partial<NewsProviderFetchContext> = {}): NewsProviderFetchContext {
  return {
    topic: "ai",
    query: "Nvidia AI chips",
    limit: 10,
    timeoutMs: 5_000,
    userAgent: "paper-trading-news-crawler/1.0",
    cursor: null,
    ...overrides,
  };
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

describe("yahooNewsProvider", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fetches Yahoo search news and maps items to RawNewsItem", async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      news: [
        {
          uuid: "news-1",
          title: "Nvidia rises as AI chip demand accelerates",
          publisher: "Yahoo Finance",
          link: "https://finance.yahoo.com/news/nvidia-ai-chip-demand.html",
          providerPublishTime: 1789992000,
          thumbnail: { resolutions: [{ url: "https://example.com/image.jpg" }] },
          relatedTickers: ["NVDA", "AMD"],
        },
      ],
    }));

    const result = await yahooNewsProvider.fetchLatest(makeContext());

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("https://query1.finance.yahoo.com/v1/finance/search");
    expect(String(url)).toContain("q=Nvidia+AI+chips");
    expect(String(url)).toContain("newsCount=10");
    expect(init).toMatchObject({
      headers: expect.objectContaining({
        Accept: "application/json",
        "User-Agent": "paper-trading-news-crawler/1.0",
      }),
    });
    expect(result.items).toEqual([
      expect.objectContaining({
        providerKey: "yahoo",
        externalId: "news-1",
        url: "https://finance.yahoo.com/news/nvidia-ai-chip-demand.html",
        canonicalUrl: "https://finance.yahoo.com/news/nvidia-ai-chip-demand.html",
        title: "Nvidia rises as AI chip demand accelerates",
        sourceName: "Yahoo Finance",
        imageUrl: "https://example.com/image.jpg",
        symbols: ["NVDA", "AMD"],
      }),
    ]);
    expect(result.items[0].publishedAt).toBeInstanceOf(Date);
    expect((result.items[0].publishedAt as Date).toISOString()).toBe("2026-09-21T12:00:00.000Z");
    expect(result.nextCursor).toBe("2026-09-21T12:00:00.000Z");
  });

  it("skips malformed items without title or link", async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      news: [
        { uuid: "missing-title", link: "https://finance.yahoo.com/news/a.html" },
        { uuid: "missing-link", title: "Missing link" },
        { uuid: "valid", title: "Gold rises", link: "https://finance.yahoo.com/news/gold.html" },
      ],
    }));

    const result = await yahooNewsProvider.fetchLatest(makeContext({ query: "gold prices" }));

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ externalId: "valid", title: "Gold rises" });
  });

  it("filters items older than the cursor", async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      news: [
        {
          uuid: "old",
          title: "Old Nvidia news",
          link: "https://finance.yahoo.com/news/old.html",
          providerPublishTime: 1789900000,
        },
        {
          uuid: "new",
          title: "New Nvidia news",
          link: "https://finance.yahoo.com/news/new.html",
          providerPublishTime: 1790000000,
        },
      ],
    }));

    const result = await yahooNewsProvider.fetchLatest(makeContext({
      cursor: "2026-09-21T08:00:00.000Z",
    }));

    expect(result.items).toHaveLength(1);
    expect(result.items[0].externalId).toBe("new");
    expect(result.nextCursor).toBe("2026-09-21T14:13:20.000Z");
  });

  it("sorts by newest published item before applying the requested limit", async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      news: [
        { uuid: "old", title: "Older news", link: "https://finance.yahoo.com/news/old.html", providerPublishTime: 1789900000 },
        { uuid: "new", title: "Newer news", link: "https://finance.yahoo.com/news/new.html", providerPublishTime: 1790000000 },
      ],
    }));

    const result = await yahooNewsProvider.fetchLatest(makeContext({ limit: 1 }));

    expect(result.items).toHaveLength(1);
    expect(result.items[0].externalId).toBe("new");
  });

  it("throws a useful error for non-OK responses", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: "rate limited" }, { status: 429 }));

    await expect(yahooNewsProvider.fetchLatest(makeContext()))
      .rejects.toThrow("Yahoo news request failed with 429");
  });
});
