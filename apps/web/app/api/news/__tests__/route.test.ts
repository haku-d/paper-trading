import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/news/queries", () => ({
  getNewsCrawlerStatus: vi.fn(),
  listNewsArticles: vi.fn(),
  listNewsProviderStatus: vi.fn(),
}));


import { authenticateRequest } from "@/lib/auth/request-auth";
import { GET as GET_NEWS } from "@/app/api/news/route";
import { GET as GET_STATUS } from "@/app/api/news/status/route";
import { GET as GET_INSTRUMENT_NEWS } from "@/app/api/news/instruments/[symbol]/route";

import { getNewsCrawlerStatus, listNewsArticles, listNewsProviderStatus } from "@/lib/news/queries";

const authMock = vi.mocked(authenticateRequest);
const listNewsArticlesMock = vi.mocked(listNewsArticles);
const listNewsProviderStatusMock = vi.mocked(listNewsProviderStatus);
const getNewsCrawlerStatusMock = vi.mocked(getNewsCrawlerStatus);

const authUser = { userId: "user-1", accountId: null, scopes: ["sandbox:read"], mode: "session" as const };

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://localhost${path}`, init);
}

describe("GET /api/news", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue(authUser);
    listNewsArticlesMock.mockResolvedValue([{ id: "article-1" }]);
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const response = await GET_NEWS(request("/api/news"));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
  });

  it("returns filtered news articles", async () => {
    const response = await GET_NEWS(request("/api/news?sector=ai&symbol=NVDA&provider=yahoo&limit=25&minRelevance=0.5&since=2026-09-24T00:00:00.000Z"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [{ id: "article-1" }] });
    expect(listNewsArticlesMock).toHaveBeenCalledWith({
      sector: "ai",
      provider: "yahoo",
      symbol: "NVDA",
      since: new Date("2026-09-24T00:00:00.000Z"),
      minRelevance: 0.5,
      limit: 25,
    });
  });

  it("rejects invalid sector", async () => {
    const response = await GET_NEWS(request("/api/news?sector=invalid"));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid sector", items: [] });
  });
});

describe("GET /api/news/status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue(authUser);
    getNewsCrawlerStatusMock.mockReturnValue({
      enabled: true,
      intervalMs: 900_000,
      limitPerProvider: 50,
      providers: { yahoo: true, tradingEconomics: true, guruFocus: false, reuters: false },
    });
    listNewsProviderStatusMock.mockResolvedValue([{ key: "yahoo", enabled: true }]);
  });

  it("returns crawler and provider status", async () => {
    const response = await GET_STATUS(request("/api/news/status"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      enabled: true,
      intervalMs: 900_000,
      limitPerProvider: 50,
      providers: { yahoo: true, tradingEconomics: true, guruFocus: false, reuters: false },
      providerStatus: [{ key: "yahoo", enabled: true }],
    });
  });
});


describe("GET /api/news/instruments/[symbol]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue(authUser);
    listNewsArticlesMock.mockResolvedValue([{ id: "article-1" }]);
  });

  it("returns symbol-specific news", async () => {
    const response = await GET_INSTRUMENT_NEWS(
      request("/api/news/instruments/nvda?limit=10"),
      { params: Promise.resolve({ symbol: "nvda" }) },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ symbol: "NVDA", items: [{ id: "article-1" }] });
    expect(listNewsArticlesMock).toHaveBeenCalledWith({ symbol: "NVDA", limit: 10 });
  });

  it("rejects invalid symbols", async () => {
    const response = await GET_INSTRUMENT_NEWS(
      request("/api/news/instruments/bad!"),
      { params: Promise.resolve({ symbol: "bad!" }) },
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid symbol", items: [] });
  });
});
