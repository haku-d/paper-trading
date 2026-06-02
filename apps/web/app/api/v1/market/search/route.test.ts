import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    searchSymbols: vi.fn(),
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { GET } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const mdsMock = marketDataService as unknown as { searchSymbols: ReturnType<typeof vi.fn> };

describe("GET /api/v1/market/search", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/v1/market/search?q=apple"));
    expect(res.status).toBe(401);
  });

  it("returns 400 when q query is missing", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    const res = await GET(new Request("http://localhost/api/v1/market/search"));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "q query parameter is required",
      results: [],
    });
  });

  it("calls searchSymbols with trimmed query and returns results", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    mdsMock.searchSymbols.mockResolvedValue([{ symbol: "AAPL", name: "Apple" }]);
    const res = await GET(new Request("http://localhost/api/v1/market/search?q=%20apple%20"));

    expect(mdsMock.searchSymbols).toHaveBeenCalledWith("apple");
    expect(res.status).toBe(200);
  });

  it("returns 502 when symbol search fails", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    mdsMock.searchSymbols.mockRejectedValue(new Error("upstream"));
    const res = await GET(new Request("http://localhost/api/v1/market/search?q=apple"));
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toEqual({
      error: "Failed to search symbols",
      results: [],
    });
  });
});
