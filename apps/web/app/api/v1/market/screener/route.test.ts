import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: vi.fn(() => null),
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getMostActiveSymbols: vi.fn(),
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { rateLimit } from "@/lib/rate-limit";
import { GET } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const rateLimitMock = rateLimit as ReturnType<typeof vi.fn>;
const mdsMock = marketDataService as unknown as {
  getMostActiveSymbols: ReturnType<typeof vi.fn>;
};

function makeRequest(path = "/api/v1/market/screener") {
  return new Request(`http://localhost${path}`);
}

describe("GET /api/v1/market/screener", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ userId: "user-1" });
    rateLimitMock.mockReturnValue(null);
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await GET(makeRequest());

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("returns Canada most-active symbols with defaults", async () => {
    mdsMock.getMostActiveSymbols.mockResolvedValue([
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

    const res = await GET(makeRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(mdsMock.getMostActiveSymbols).toHaveBeenCalledWith(25);
    expect(body).toMatchObject({
      screen: "most_active",
      region: "CA",
      items: [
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
      ],
      provider: {
        name: "yahoo-finance",
        delayed: true,
      },
    });
    expect(typeof body.generatedAt).toBe("string");
  });

  it("passes a validated custom limit to the market-data service", async () => {
    mdsMock.getMostActiveSymbols.mockResolvedValue([]);

    const res = await GET(makeRequest("/api/v1/market/screener?limit=50"));

    expect(res.status).toBe(200);
    expect(mdsMock.getMostActiveSymbols).toHaveBeenCalledWith(50);
  });

  it("rejects unsupported query values", async () => {
    const res = await GET(makeRequest("/api/v1/market/screener?screen=top_gainers&region=US&limit=500"));

    expect(res.status).toBe(400);
    expect(mdsMock.getMostActiveSymbols).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.error).toBe("Invalid screener query");
    expect(body.items).toEqual([]);
  });

  it("returns rate-limit responses before fetching provider data", async () => {
    rateLimitMock.mockReturnValue(new Response(JSON.stringify({ error: "Too many requests" }), { status: 429 }));

    const res = await GET(makeRequest());

    expect(res.status).toBe(429);
    expect(mdsMock.getMostActiveSymbols).not.toHaveBeenCalled();
  });

  it("returns 502 when provider fetch fails", async () => {
    const error = new Error("upstream schema changed");
    mdsMock.getMostActiveSymbols.mockRejectedValue(error);
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await GET(makeRequest());

    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toEqual({
      error: "Failed to fetch screener results",
      items: [],
    });
    expect(consoleSpy).toHaveBeenCalledWith("[GET /api/v1/market/screener]", error);
    consoleSpy.mockRestore();
  });
});
