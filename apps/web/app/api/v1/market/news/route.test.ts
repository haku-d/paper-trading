import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getNews: vi.fn(),
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { GET } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const mdsMock = marketDataService as unknown as { getNews: ReturnType<typeof vi.fn> };

describe("GET /api/v1/market/news", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/v1/market/news?symbol=AAPL"));
    expect(res.status).toBe(401);
  });

  it("returns 400 when symbol is missing", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    const res = await GET(new Request("http://localhost/api/v1/market/news"));
    expect(res.status).toBe(400);
  });

  it("normalizes symbol and clamps limit", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    mdsMock.getNews.mockResolvedValue([{ id: "n1" }]);
    const res = await GET(
      new Request("http://localhost/api/v1/market/news?symbol=%20aapl%20&limit=1000"),
    );

    expect(mdsMock.getNews).toHaveBeenCalledWith("AAPL", 50);
    expect(res.status).toBe(200);
  });

  it("returns 502 when news fetch fails", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    mdsMock.getNews.mockRejectedValue(new Error("upstream"));
    const res = await GET(new Request("http://localhost/api/v1/market/news?symbol=AAPL"));
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toEqual({
      error: "Failed to fetch news",
      news: [],
    });
  });
});
