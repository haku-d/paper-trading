import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuote: vi.fn(),
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { GET } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const mdsMock = marketDataService as unknown as { getQuote: ReturnType<typeof vi.fn> };

describe("GET /api/v1/market/snapshot/[symbol]", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/v1/market/snapshot/AAPL"), {
      params: Promise.resolve({ symbol: "AAPL" }),
    });
    expect(res.status).toBe(401);
  });

  it("normalizes symbol and returns snapshot", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    mdsMock.getQuote.mockResolvedValue({ symbol: "AAPL", price: 100 });
    const res = await GET(new Request("http://localhost/api/v1/market/snapshot/aapl"), {
      params: Promise.resolve({ symbol: "aapl" }),
    });

    expect(mdsMock.getQuote).toHaveBeenCalledWith("AAPL");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      snapshot: { symbol: "AAPL", price: 100 },
    });
  });

  it("returns 502 when snapshot fetch fails", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    mdsMock.getQuote.mockRejectedValue(new Error("upstream"));
    const res = await GET(new Request("http://localhost/api/v1/market/snapshot/AAPL"), {
      params: Promise.resolve({ symbol: "AAPL" }),
    });
    expect(res.status).toBe(502);
  });
});
