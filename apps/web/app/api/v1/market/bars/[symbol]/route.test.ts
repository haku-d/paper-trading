import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/request-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getBars: vi.fn(),
  },
}));

import { authenticateRequest } from "@/lib/auth/request-auth";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { GET } from "./route";

const authMock = authenticateRequest as ReturnType<typeof vi.fn>;
const mdsMock = marketDataService as unknown as { getBars: ReturnType<typeof vi.fn> };

describe("GET /api/v1/market/bars/[symbol]", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/v1/market/bars/AAPL"), {
      params: Promise.resolve({ symbol: "AAPL" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 400 for invalid interval", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    const res = await GET(new Request("http://localhost/api/v1/market/bars/AAPL?interval=bad"), {
      params: Promise.resolve({ symbol: "AAPL" }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 for invalid range", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    const res = await GET(new Request("http://localhost/api/v1/market/bars/AAPL?range=bad"), {
      params: Promise.resolve({ symbol: "AAPL" }),
    });
    expect(res.status).toBe(400);
  });

  it("normalizes symbol and returns bars", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    mdsMock.getBars.mockResolvedValue({ bars: [{ c: 100 }], meta: { symbol: "AAPL" } });
    const res = await GET(new Request("http://localhost/api/v1/market/bars/aapl?interval=1d&range=1y"), {
      params: Promise.resolve({ symbol: "aapl" }),
    });

    expect(mdsMock.getBars).toHaveBeenCalledWith("AAPL", "1d", "1y");
    expect(res.status).toBe(200);
  });

  it("returns 502 when bars fetch fails", async () => {
    authMock.mockResolvedValue({ userId: "user-1" });
    mdsMock.getBars.mockRejectedValue(new Error("upstream"));
    const res = await GET(new Request("http://localhost/api/v1/market/bars/AAPL"), {
      params: Promise.resolve({ symbol: "AAPL" }),
    });
    expect(res.status).toBe(502);
  });
});
