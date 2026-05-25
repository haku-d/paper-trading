import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/auth", () => ({
  auth: vi.fn(),
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuotes: vi.fn(),
  },
}));

import { auth } from "@/auth";
import { GET } from "./route";

const authMock = auth as ReturnType<typeof vi.fn>;

describe("GET /api/v1/market/stream", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/v1/market/stream?symbols=AAPL"));
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("returns 400 when symbols are missing", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    const res = await GET(new Request("http://localhost/api/v1/market/stream"));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "symbols query parameter is required",
    });
  });
});
