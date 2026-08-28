import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/auth", () => ({
  auth: vi.fn(),
}));

vi.mock("@vercel/functions", () => ({
  experimental_upgradeWebSocket: vi.fn(() => new Response(null, { status: 200 })),
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuotes: vi.fn(),
  },
}));

vi.mock("@/lib/services/price-alerts", () => ({
  checkPriceAlertsForQuotes: vi.fn(),
}));

import { experimental_upgradeWebSocket } from "@vercel/functions";
import { auth } from "@/auth";
import { GET } from "./route";

const authMock = auth as ReturnType<typeof vi.fn>;
const upgradeMock = experimental_upgradeWebSocket as ReturnType<typeof vi.fn>;

describe("GET /api/v1/market/ws", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);

    const res = await GET(
      new Request("http://localhost/api/v1/market/ws?symbols=AAPL"),
    );

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(upgradeMock).not.toHaveBeenCalled();
  });

  it("returns 400 when symbols are missing", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });

    const res = await GET(new Request("http://localhost/api/v1/market/ws"));

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "symbols query parameter is required",
    });
    expect(upgradeMock).not.toHaveBeenCalled();
  });

  it("upgrades authenticated requests with valid symbols", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });

    const res = await GET(
      new Request("http://localhost/api/v1/market/ws?symbols=aapl,msft"),
    );

    expect(res.status).toBe(200);
    expect(upgradeMock).toHaveBeenCalledOnce();
    expect(upgradeMock).toHaveBeenCalledWith(expect.any(Function));
  });
});
