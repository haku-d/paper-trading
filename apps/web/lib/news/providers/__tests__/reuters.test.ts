import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isReutersBlockedPage,
  parseReutersListingPage,
  reutersNewsProvider,
} from "@/lib/news/providers/reuters";
import type { NewsProviderFetchContext } from "@/lib/news/providers/types";

const fetchMock = vi.fn();

function makeContext(overrides: Partial<NewsProviderFetchContext> = {}): NewsProviderFetchContext {
  return {
    topic: "semiconductor",
    query: "semiconductor stocks",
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

describe("parseReutersListingPage", () => {
  it("parses visible Reuters listing headlines", () => {
    const items = parseReutersListingPage(`
      <article>
        <time datetime="2026-09-24T12:00:00.000Z"></time>
        <a href="/markets/companies/nvidia-ai-chip-demand-2026-09-24/">Nvidia rises as AI chip demand accelerates</a>
      </article>
      <article>
        <a href="https://www.reuters.com/markets/commodities/gold-safe-haven-2026-09-24/">Gold climbs as investors seek safe haven assets</a>
      </article>
      <a href="/markets/">Markets</a>
    `, "https://www.reuters.com/markets/");

    expect(items).toEqual([
      expect.objectContaining({
        providerKey: "reuters",
        externalId: "https://www.reuters.com/markets/companies/nvidia-ai-chip-demand-2026-09-24/",
        url: "https://www.reuters.com/markets/companies/nvidia-ai-chip-demand-2026-09-24/",
        canonicalUrl: "https://www.reuters.com/markets/companies/nvidia-ai-chip-demand-2026-09-24/",
        title: "Nvidia rises as AI chip demand accelerates",
        sourceName: "Reuters",
        publishedAt: new Date("2026-09-24T12:00:00.000Z"),
      }),
      expect.objectContaining({
        url: "https://www.reuters.com/markets/commodities/gold-safe-haven-2026-09-24/",
        title: "Gold climbs as investors seek safe haven assets",
      }),
    ]);
  });

  it("strips nested tags, decodes entities, and deduplicates repeated links", () => {
    const items = parseReutersListingPage(`
      <a href="/technology/ai-chip-stocks/"><span>AI chip stocks &amp; semiconductor shares gain</span></a>
      <a href="/technology/ai-chip-stocks/"><strong>AI chip stocks &amp; semiconductor shares gain</strong></a>
    `, "https://www.reuters.com/markets/");

    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("AI chip stocks & semiconductor shares gain");
  });

  it("returns zero items safely when markup changes", () => {
    expect(parseReutersListingPage(`<div data-testid="headline">No anchor tags here</div>`, "https://www.reuters.com/markets/"))
      .toEqual([]);
  });
});

describe("isReutersBlockedPage", () => {
  it("detects subscription, login, challenge, and rate-limit pages", () => {
    expect(isReutersBlockedPage("<html>Sign in to continue</html>")).toBe(true);
    expect(isReutersBlockedPage("<html>Subscribe to continue reading</html>")).toBe(true);
    expect(isReutersBlockedPage("<div class='cf-challenge'>Checking your browser</div>")).toBe(true);
    expect(isReutersBlockedPage("<html>Too many requests</html>")).toBe(true);
  });

  it("does not flag normal listing pages", () => {
    expect(isReutersBlockedPage("<a href='/markets/'>Nvidia rises as AI chip demand accelerates</a>")).toBe(false);
  });
});

describe("reutersNewsProvider", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    vi.stubEnv("NEWS_PROVIDER_REUTERS_ENABLED", "true");
    vi.stubEnv("REUTERS_NEWS_URL", "https://www.reuters.com/markets/");
    vi.stubEnv("REUTERS_AUTH_COOKIE", "session=abc");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("fetches configured Reuters page with optional auth cookie and maps headlines", async () => {
    fetchMock.mockResolvedValue(htmlResponse(`
      <article>
        <time datetime="2026-09-24T12:00:00.000Z"></time>
        <a href="/markets/companies/nvidia-ai-chip-demand-2026-09-24/">Nvidia rises as AI chip demand accelerates</a>
      </article>
    `));

    const result = await reutersNewsProvider.fetchLatest(makeContext());

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://www.reuters.com/markets/");
    expect(init).toMatchObject({
      headers: expect.objectContaining({
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "paper-trading-news-crawler/1.0",
        Cookie: "session=abc",
      }),
    });
    expect(result).toEqual({
      items: [
        expect.objectContaining({
          providerKey: "reuters",
          url: "https://www.reuters.com/markets/companies/nvidia-ai-chip-demand-2026-09-24/",
          title: "Nvidia rises as AI chip demand accelerates",
          publishedAt: new Date("2026-09-24T12:00:00.000Z"),
        }),
      ],
      nextCursor: "2026-09-24T12:00:00.000Z",
    });
  });

  it("filters items older than cursor", async () => {
    fetchMock.mockResolvedValue(htmlResponse(`
      <article>
        <time datetime="2026-09-23T12:00:00.000Z"></time>
        <a href="/markets/old-oil-story/">Oil prices fall as demand concerns weigh on market</a>
      </article>
      <article>
        <time datetime="2026-09-24T13:00:00.000Z"></time>
        <a href="/markets/new-gold-story/">Gold climbs as investors seek safe haven assets</a>
      </article>
    `));

    const result = await reutersNewsProvider.fetchLatest(makeContext({ cursor: "2026-09-24T00:00:00.000Z" }));

    expect(result.items).toHaveLength(1);
    expect(result.items[0].url).toBe("https://www.reuters.com/markets/new-gold-story/");
    expect(result.nextCursor).toBe("2026-09-24T13:00:00.000Z");
  });

  it("respects context limit", async () => {
    fetchMock.mockResolvedValue(htmlResponse(`
      <a href="/markets/one/">Nvidia rises as AI chip demand accelerates</a>
      <a href="/markets/two/">Gold climbs as investors seek safe haven assets</a>
    `));

    const result = await reutersNewsProvider.fetchLatest(makeContext({ limit: 1 }));

    expect(result.items).toHaveLength(1);
  });

  it("fails closed when news URL is not configured", async () => {
    vi.stubEnv("REUTERS_NEWS_URL", "");

    await expect(reutersNewsProvider.fetchLatest(makeContext()))
      .rejects.toThrow("Reuters news URL is not configured");
  });

  it("fails closed for login, challenge, rate-limit, or blocked pages", async () => {
    fetchMock.mockResolvedValue(htmlResponse("<html>Subscribe to continue reading</html>"));

    await expect(reutersNewsProvider.fetchLatest(makeContext()))
      .rejects.toThrow("Reuters returned a login, challenge, rate-limit, or blocked page");
  });

  it("throws access-specific errors for 401, 403, and 429 responses", async () => {
    fetchMock.mockResolvedValue(htmlResponse("forbidden", { status: 403 }));

    await expect(reutersNewsProvider.fetchLatest(makeContext()))
      .rejects.toThrow("Reuters access failed with 403");
  });
});
