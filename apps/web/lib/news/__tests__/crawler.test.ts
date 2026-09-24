import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/news/providers/registry", () => ({
  getEnabledNewsProviderAdapters: vi.fn(),
}));

vi.mock("@/lib/news/persistence", () => ({
  ensureNewsProvider: vi.fn(),
  markNewsProviderRun: vi.fn(),
  persistNewsArticle: vi.fn(),
  readNewsProviderCursor: vi.fn(),
  updateNewsProviderCursor: vi.fn(),
}));

import { crawlNews } from "@/lib/news/crawler";
import type { NewsCrawlerConfig } from "@/lib/news/config";
import {
  ensureNewsProvider,
  markNewsProviderRun,
  persistNewsArticle,
  readNewsProviderCursor,
  updateNewsProviderCursor,
} from "@/lib/news/persistence";
import { getEnabledNewsProviderAdapters } from "@/lib/news/providers/registry";
import type { NewsProviderAdapter } from "@/lib/news/providers/types";

const registryMock = vi.mocked(getEnabledNewsProviderAdapters);
const ensureProviderMock = vi.mocked(ensureNewsProvider);
const markProviderRunMock = vi.mocked(markNewsProviderRun);
const persistArticleMock = vi.mocked(persistNewsArticle);
const readCursorMock = vi.mocked(readNewsProviderCursor);
const updateCursorMock = vi.mocked(updateNewsProviderCursor);

function makeConfig(overrides: Partial<NewsCrawlerConfig> = {}): NewsCrawlerConfig {
  return {
    enabled: true,
    intervalMs: 15 * 60_000,
    limitPerProvider: 50,
    timeoutMs: 10_000,
    userAgent: "paper-trading-news-crawler/1.0",
    yahoo: { enabled: true, source: "api" },
    tradingEconomics: { enabled: false, homepageUrl: "https://tradingeconomics.com" },
    guruFocus: { enabled: false, newsUrl: null, authCookie: null },
    reuters: { enabled: false, newsUrl: null, authCookie: null },
    ...overrides,
  };
}

function makeProvider(overrides: Partial<NewsProviderAdapter> = {}): NewsProviderAdapter {
  return {
    key: "yahoo",
    name: "Yahoo News",
    enabledByDefault: true,
    fetchLatest: vi.fn(),
    ...overrides,
  };
}

describe("crawlNews", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    readCursorMock.mockResolvedValue(null);
    ensureProviderMock.mockResolvedValue({
      id: "provider-1",
      key: "yahoo",
      name: "Yahoo News",
      enabled: true,
      baseUrl: null,
      lastRunAt: null,
      lastError: null,
    });
    markProviderRunMock.mockResolvedValue(undefined);
    updateCursorMock.mockResolvedValue(undefined);
  });

  it("returns an empty summary when the crawler is disabled", async () => {
    const summary = await crawlNews(makeConfig({ enabled: false }));

    expect(summary).toEqual({ providers: 0, fetched: 0, inserted: 0, duplicates: 0, failed: 0 });
    expect(registryMock).not.toHaveBeenCalled();
  });

  it("runs provider/topic/query batches and persists enriched articles", async () => {
    const adapter = makeProvider();
    const fetchLatest = vi.mocked(adapter.fetchLatest);
    fetchLatest
      .mockResolvedValueOnce({
        nextCursor: "cursor-1",
        items: [
          {
            providerKey: "yahoo",
            url: "https://finance.yahoo.com/news/nvidia-ai-chip.html",
            title: "Nvidia unveils new AI chip for data centers",
            sourceName: "Yahoo Finance",
            publishedAt: new Date("2026-09-24T12:00:00.000Z"),
            symbols: ["NVDA"],
          },
          {
            providerKey: "yahoo",
            url: "https://finance.yahoo.com/news/gold-safe-haven.html",
            title: "Gold climbs as investors seek safe haven",
            sourceName: "Yahoo Finance",
            publishedAt: new Date("2026-09-24T12:01:00.000Z"),
          },
        ],
      })
      .mockResolvedValue({ items: [] });
    registryMock.mockReturnValue([adapter]);
    persistArticleMock
      .mockResolvedValueOnce({ inserted: true, articleId: "article-1" })
      .mockResolvedValueOnce({ inserted: false, articleId: "article-2" });

    const summary = await crawlNews(makeConfig({ limitPerProvider: 25, timeoutMs: 5_000 }));

    expect(summary).toEqual({ providers: 1, fetched: 2, inserted: 1, duplicates: 1, failed: 0 });
    expect(ensureProviderMock).toHaveBeenCalledWith({ key: "yahoo", name: "Yahoo News", enabled: true });
    expect(fetchLatest).toHaveBeenCalledWith(expect.objectContaining({
      topic: "oil",
      query: expect.any(String),
      cursor: null,
      limit: 25,
      timeoutMs: 5_000,
      userAgent: "paper-trading-news-crawler/1.0",
    }));
    expect(persistArticleMock).toHaveBeenCalledTimes(2);
    expect(persistArticleMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
      sectors: expect.arrayContaining(["ai", "semiconductor"]),
      topics: ["oil"],
      instruments: expect.arrayContaining([
        expect.objectContaining({ symbol: "NVDA" }),
      ]),
      relevanceScore: expect.any(Number),
    }));
    expect(persistArticleMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
      sectors: ["gold"],
      instruments: expect.arrayContaining([
        expect.objectContaining({ symbol: "GLD" }),
      ]),
    }));
    expect(updateCursorMock).toHaveBeenCalledWith({
      providerId: "provider-1",
      cursorKey: expect.stringContaining("topic:oil:query:"),
      cursorValue: "cursor-1",
    });
    expect(markProviderRunMock).toHaveBeenCalledWith({ providerId: "provider-1" });
    expect(console.log).toHaveBeenCalledWith("[NewsCrawler] Batch", expect.objectContaining({
      provider: "yahoo",
      fetched: 2,
      inserted: 1,
      duplicates: 1,
      failed: 0,
      durationMs: expect.any(Number),
    }));
  });

  it("counts invalid fetched items as failed batch items without aborting the provider", async () => {
    const adapter = makeProvider();
    const fetchLatest = vi.mocked(adapter.fetchLatest);
    fetchLatest
      .mockResolvedValueOnce({
        items: [
          { providerKey: "yahoo", url: "not a url", title: "Invalid URL" },
        ],
      })
      .mockResolvedValue({ items: [] });
    registryMock.mockReturnValue([adapter]);

    const summary = await crawlNews(makeConfig());

    expect(summary).toEqual({ providers: 1, fetched: 1, inserted: 0, duplicates: 0, failed: 0 });
    expect(persistArticleMock).not.toHaveBeenCalled();
    expect(markProviderRunMock).toHaveBeenCalledWith({ providerId: "provider-1" });
    expect(console.log).toHaveBeenCalledWith("[NewsCrawler] Batch", expect.objectContaining({
      fetched: 1,
      inserted: 0,
      duplicates: 0,
      failed: 1,
    }));
  });

  it("records provider failures and continues returning a summary", async () => {
    const adapter = makeProvider();
    vi.mocked(adapter.fetchLatest).mockRejectedValue(new Error("provider down"));
    registryMock.mockReturnValue([adapter]);

    const summary = await crawlNews(makeConfig());

    expect(summary).toEqual({ providers: 1, fetched: 0, inserted: 0, duplicates: 0, failed: 1 });
    expect(markProviderRunMock).toHaveBeenCalledWith({
      providerId: "provider-1",
      lastError: "provider down",
    });
  });
});
