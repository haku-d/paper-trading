import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  guruFocusNewsProvider,
  isGuruFocusBlockedPage,
  parseGuruFocusHeadlinePage,
} from "@/lib/news/providers/gurufocus";
import type { NewsProviderFetchContext } from "@/lib/news/providers/types";

const fetchMock = vi.fn();

function makeContext(overrides: Partial<NewsProviderFetchContext> = {}): NewsProviderFetchContext {
  return {
    topic: "ai",
    query: "AI stocks",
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

describe("parseGuruFocusHeadlinePage", () => {
  it("parses visible GuruFocus headline links", () => {
    const items = parseGuruFocusHeadlinePage(`
      <a href="/news/2600000/nvidia-shares-rise-as-ai-demand-improves">Nvidia shares rise as AI demand improves</a>
      <a href="https://www.gurufocus.com/news/2600001/micron-stock-gains-on-memory-demand">Micron stock gains on memory demand</a>
      <a href="/login">Login</a>
    `, "https://www.gurufocus.com/news");

    expect(items).toEqual([
      expect.objectContaining({
        providerKey: "gurufocus",
        externalId: "https://www.gurufocus.com/news/2600000/nvidia-shares-rise-as-ai-demand-improves",
        url: "https://www.gurufocus.com/news/2600000/nvidia-shares-rise-as-ai-demand-improves",
        canonicalUrl: "https://www.gurufocus.com/news/2600000/nvidia-shares-rise-as-ai-demand-improves",
        title: "Nvidia shares rise as AI demand improves",
        sourceName: "GuruFocus",
      }),
      expect.objectContaining({
        url: "https://www.gurufocus.com/news/2600001/micron-stock-gains-on-memory-demand",
        title: "Micron stock gains on memory demand",
      }),
    ]);
  });

  it("extracts explicit ticker symbols from headline text", () => {
    const items = parseGuruFocusHeadlinePage(`
      <a href="/news/2600002/nasdaq-nvda-ai-growth">NASDAQ:NVDA and $AMD rise as AI demand improves</a>
    `, "https://www.gurufocus.com/news");

    expect(items[0].symbols).toEqual(["NVDA", "AMD"]);
  });

  it("strips nested tags, decodes entities, and deduplicates repeated links", () => {
    const items = parseGuruFocusHeadlinePage(`
      <a href="/news/2600003/value-stock"><span>Value stocks &amp; dividend shares attract investors</span></a>
      <a href="/news/2600003/value-stock"><strong>Value stocks &amp; dividend shares attract investors</strong></a>
    `, "https://www.gurufocus.com/news");

    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("Value stocks & dividend shares attract investors");
  });

  it("returns zero items safely when markup changes", () => {
    expect(parseGuruFocusHeadlinePage(`<section data-news="headline">No links here</section>`, "https://www.gurufocus.com/news"))
      .toEqual([]);
  });
});

describe("isGuruFocusBlockedPage", () => {
  it("detects login and challenge pages", () => {
    expect(isGuruFocusBlockedPage("<html>Please log in to continue</html>")).toBe(true);
    expect(isGuruFocusBlockedPage("<html><div class='cf-challenge'>Checking your browser</div></html>")).toBe(true);
  });

  it("does not flag normal headline pages", () => {
    expect(isGuruFocusBlockedPage("<a href='/news/1'>Nvidia shares rise as AI demand improves</a>")).toBe(false);
  });
});

describe("guruFocusNewsProvider", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    vi.stubEnv("NEWS_PROVIDER_GURUFOCUS_ENABLED", "true");
    vi.stubEnv("GURUFOCUS_NEWS_URL", "https://www.gurufocus.com/news");
    vi.stubEnv("GURUFOCUS_AUTH_COOKIE", "session=abc");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("fetches configured page with optional auth cookie and maps headlines", async () => {
    fetchMock.mockResolvedValue(htmlResponse(`
      <a href="/news/2600000/nvidia-shares-rise-as-ai-demand-improves">Nvidia shares rise as AI demand improves</a>
    `));

    const result = await guruFocusNewsProvider.fetchLatest(makeContext());

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://www.gurufocus.com/news");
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
          providerKey: "gurufocus",
          url: "https://www.gurufocus.com/news/2600000/nvidia-shares-rise-as-ai-demand-improves",
          title: "Nvidia shares rise as AI demand improves",
        }),
      ],
      nextCursor: null,
    });
  });

  it("respects context limit", async () => {
    fetchMock.mockResolvedValue(htmlResponse(`
      <a href="/news/1">Nvidia shares rise as AI demand improves</a>
      <a href="/news/2">Micron stock gains on stronger memory demand</a>
    `));

    const result = await guruFocusNewsProvider.fetchLatest(makeContext({ limit: 1 }));

    expect(result.items).toHaveLength(1);
  });

  it("fails closed when news URL is not configured", async () => {
    vi.stubEnv("GURUFOCUS_NEWS_URL", "");

    await expect(guruFocusNewsProvider.fetchLatest(makeContext()))
      .rejects.toThrow("GuruFocus news URL is not configured");
  });

  it("fails closed for login or challenge pages", async () => {
    fetchMock.mockResolvedValue(htmlResponse("<html>Please log in to continue</html>"));

    await expect(guruFocusNewsProvider.fetchLatest(makeContext()))
      .rejects.toThrow("GuruFocus returned a login, challenge, or blocked page");
  });

  it("throws a useful error for non-OK responses", async () => {
    fetchMock.mockResolvedValue(htmlResponse("forbidden", { status: 403 }));

    await expect(guruFocusNewsProvider.fetchLatest(makeContext()))
      .rejects.toThrow("GuruFocus request failed with 403");
  });
});
