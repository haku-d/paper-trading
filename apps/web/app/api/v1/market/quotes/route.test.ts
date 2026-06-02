import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuotes: vi.fn(),
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { GET } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const mdsMock = marketDataService as unknown as { getQuotes: ReturnType<typeof vi.fn> };

describe("GET /api/v1/market/quotes", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/v1/market/quotes?symbols=AAPL"));
    expect(res.status).toBe(401);
  });

  it("returns 400 when symbols query is missing", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    const res = await GET(new Request("http://localhost/api/v1/market/quotes"));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "symbols query parameter is required",
      quotes: [],
    });
  });

  it("normalizes symbols and returns quotes", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    mdsMock.getQuotes.mockResolvedValue([{ symbol: "AAPL", price: 100 }]);
    const res = await GET(
      new Request("http://localhost/api/v1/market/quotes?symbols= aapl, msft "),
    );

    expect(mdsMock.getQuotes).toHaveBeenCalledWith(["AAPL", "MSFT"]);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      quotes: [{ symbol: "AAPL", price: 100 }],
    });
  });

  it("returns 500 when quote fetch fails", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    mdsMock.getQuotes.mockRejectedValue(new Error("upstream down"));
    const res = await GET(new Request("http://localhost/api/v1/market/quotes?symbols=AAPL"));
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({
      error: "Failed to fetch quotes",
      quotes: [],
    });
  });
});
