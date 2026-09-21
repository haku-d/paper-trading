import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/auth", () => ({
  auth: vi.fn(),
}));

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuotes: vi.fn(),
  },
}));

vi.mock("@/lib/services/price-alerts", () => ({
  checkPriceAlertsForQuotes: vi.fn(),
}));

import { auth } from "@/auth";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { checkPriceAlertsForQuotes } from "@/lib/services/price-alerts";
import { GET } from "./route";

const authMock = auth as ReturnType<typeof vi.fn>;
const getQuotesMock = marketDataService.getQuotes as ReturnType<typeof vi.fn>;
const checkAlertsMock = checkPriceAlertsForQuotes as ReturnType<typeof vi.fn>;

function makeQuote(symbol: string, price: number) {
  return {
    symbol,
    shortName: symbol,
    longName: symbol,
    price,
    previousClose: price - 1,
    change: 1,
    changePercent: 0.5,
    open: price - 1,
    high: price + 1,
    low: price - 2,
    volume: 1000,
    currency: "USD",
    exchange: "NASDAQ",
    exchangeName: "NasdaqGS",
    marketState: "REGULAR" as const,
    updatedAt: "2026-01-15T14:30:00.000Z",
  };
}

async function readInitialEvents(response: Response, maxChunks = 8) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const events: unknown[] = [];

  try {
    for (let i = 0; i < maxChunks; i += 1) {
      const timeout = new Promise<{ done: boolean; value?: Uint8Array }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), 100),
      );
      const result = await Promise.race([reader.read(), timeout]);
      if (result.done) break;
      const chunk = decoder.decode(result.value);
      for (const raw of chunk.split("\n\n")) {
        if (!raw.startsWith("data: ")) continue;
        events.push(JSON.parse(raw.slice("data: ".length)));
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Stream may already be closed.
    }
  }
  return events;
}

describe("GET /api/v1/market/stream", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getQuotesMock.mockResolvedValue([]);
    checkAlertsMock.mockResolvedValue([]);
  });

  it("returns 401 when unauthenticated", async () => {
    authMock.mockResolvedValue(null);
    const res = await GET(
      new Request("http://localhost/api/v1/market/stream?symbols=AAPL"),
    );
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

  it("emits one bar per subscribed interval alongside the initial quote", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    getQuotesMock.mockResolvedValue([makeQuote("AAPL", 100)]);

    const res = await GET(
      new Request(
        "http://localhost/api/v1/market/stream?symbols=AAPL&intervals=1m,5m",
      ),
    );
    expect(res.status).toBe(200);

    const events = await readInitialEvents(res);
    const quotes = events.filter((event) => (event as { type: string }).type === "quote");
    const bars = events.filter((event) => (event as { type: string }).type === "bar");

    expect(quotes).toHaveLength(1);
    expect(bars).toHaveLength(2);
    expect(
      bars
        .map((event) => (event as { data: { interval: string } }).data.interval)
        .sort(),
    ).toEqual(["1m", "5m"]);
  });

  it("emits no bar events when intervals are absent", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    getQuotesMock.mockResolvedValue([makeQuote("AAPL", 100)]);

    const res = await GET(
      new Request("http://localhost/api/v1/market/stream?symbols=AAPL"),
    );
    expect(res.status).toBe(200);

    const events = await readInitialEvents(res);
    expect(events.some((event) => (event as { type: string }).type === "bar")).toBe(
      false,
    );
  });

  it("ignores unsupported intervals in the query string", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    getQuotesMock.mockResolvedValue([makeQuote("AAPL", 100)]);

    const res = await GET(
      new Request(
        "http://localhost/api/v1/market/stream?symbols=AAPL&intervals=1m,3m,weekly",
      ),
    );
    expect(res.status).toBe(200);

    const events = await readInitialEvents(res);
    const bars = events.filter((event) => (event as { type: string }).type === "bar");
    expect(bars).toHaveLength(1);
    expect((bars[0] as { data: { interval: string } }).data.interval).toBe("1m");
  });
});