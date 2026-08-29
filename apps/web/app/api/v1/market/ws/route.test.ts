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
import { marketDataService } from "@/lib/market-data/market-data-service";
import { checkPriceAlertsForQuotes } from "@/lib/services/price-alerts";
import { GET } from "./route";

const authMock = auth as ReturnType<typeof vi.fn>;
const upgradeMock = experimental_upgradeWebSocket as ReturnType<typeof vi.fn>;
const getQuotesMock = marketDataService.getQuotes as ReturnType<typeof vi.fn>;
const checkAlertsMock = checkPriceAlertsForQuotes as ReturnType<typeof vi.fn>;

describe("GET /api/v1/market/ws", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getQuotesMock.mockResolvedValue([]);
    checkAlertsMock.mockResolvedValue([]);
  });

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

  it("updates symbols on subscribe messages without a new upgrade", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    const listeners = new Map<string, (data?: unknown) => void>();
    const ws = {
      send: vi.fn(),
      on: vi.fn((event: string, listener: (data?: unknown) => void) => {
        listeners.set(event, listener);
      }),
    };

    await GET(new Request("http://localhost/api/v1/market/ws?symbols=MU.TO"));
    const upgradeHandler = upgradeMock.mock.calls[0][0] as (socket: typeof ws) => void;

    upgradeHandler(ws);
    expect(getQuotesMock).toHaveBeenLastCalledWith(["MU.TO"]);

    listeners.get("message")?.(
      JSON.stringify({ type: "subscribe", symbols: ["BMO.TO", "K.TO", "MU.TO"] }),
    );

    expect(upgradeMock).toHaveBeenCalledOnce();
    expect(getQuotesMock).toHaveBeenLastCalledWith(["BMO.TO", "K.TO", "MU.TO"]);
  });
});
