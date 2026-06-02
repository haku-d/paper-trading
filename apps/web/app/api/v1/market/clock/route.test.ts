import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getMarketClock: vi.fn(),
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { GET } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const mdsMock = marketDataService as unknown as { getMarketClock: ReturnType<typeof vi.fn> };

describe("GET /api/v1/market/clock", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/v1/market/clock"));
    expect(res.status).toBe(401);
  });

  it("returns market clock payload", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    mdsMock.getMarketClock.mockResolvedValue({ isOpen: true });
    const res = await GET(new Request("http://localhost/api/v1/market/clock"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ isOpen: true });
  });

  it("returns 502 when clock fetch fails", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    mdsMock.getMarketClock.mockRejectedValue(new Error("upstream"));
    const res = await GET(new Request("http://localhost/api/v1/market/clock"));
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toEqual({ error: "Failed to fetch market clock" });
  });
});
