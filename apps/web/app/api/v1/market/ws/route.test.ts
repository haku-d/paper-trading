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

function makeFakeWs() {
  const listeners = new Map<string, (data?: unknown) => void>();
  const ws = {
    send: vi.fn(),
    on: vi.fn((event: string, listener: (data?: unknown) => void) => {
      listeners.set(event, listener);
    }),
  };
  return { ws, listeners };
}

async function invokeUpgrade(url: string) {
  await GET(new Request(url));
  return upgradeMock.mock.calls[upgradeMock.mock.calls.length - 1][0] as (
    socket: ReturnType<typeof makeFakeWs>["ws"],
  ) => void;
}

function decodeSent(ws: { send: ReturnType<typeof vi.fn> }, index: number) {
  return JSON.parse((ws.send.mock.calls[index]?.[0] as string) ?? "null");
}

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
    const { ws, listeners } = makeFakeWs();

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

  it("emits a bar update for each subscribed interval when a quote is polled", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    getQuotesMock.mockResolvedValue([makeQuote("AAPL", 100)]);
    const { ws } = makeFakeWs();

    await GET(
      new Request(
        "http://localhost/api/v1/market/ws?symbols=AAPL&intervals=1m,5m",
      ),
    );
    const upgradeHandler = upgradeMock.mock.calls[0][0] as (socket: typeof ws) => void;
    upgradeHandler(ws);

    await vi.waitFor(() => expect(ws.send).toHaveBeenCalled());

    const messages = ws.send.mock.calls.map((call) => JSON.parse(call[0] as string));
    const quoteMessages = messages.filter((msg) => msg.type === "quote");
    const barMessages = messages.filter((msg) => msg.type === "bar");

    expect(quoteMessages).toHaveLength(1);
    // Two intervals -> two bar updates per quote.
    expect(barMessages).toHaveLength(2);
    expect(barMessages.map((msg) => msg.data.interval).sort()).toEqual(["1m", "5m"]);
    expect(barMessages.every((msg) => msg.data.symbol === "AAPL")).toBe(true);
    expect(barMessages.every((msg) => msg.data.isNew === true)).toBe(true);
  });

  it("updates intervals on subscribe without dropping unrelated symbol state", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    getQuotesMock.mockResolvedValue([makeQuote("AAPL", 100)]);
    const { ws, listeners } = makeFakeWs();

    await GET(
      new Request(
        "http://localhost/api/v1/market/ws?symbols=AAPL&intervals=1m",
      ),
    );
    const upgradeHandler = upgradeMock.mock.calls[0][0] as (socket: typeof ws) => void;
    upgradeHandler(ws);

    await vi.waitFor(() => expect(ws.send).toHaveBeenCalled());
    ws.send.mockClear();

    listeners.get("message")?.(
      JSON.stringify({ type: "subscribe", symbols: ["AAPL"], intervals: ["1m", "5m"] }),
    );

    getQuotesMock.mockResolvedValue([makeQuote("AAPL", 110)]);
    // Wait for the re-poll triggered by the subscribe update.
    await vi.waitFor(() => expect(ws.send).toHaveBeenCalled());

    const barMessages = ws.send.mock.calls
      .map((call) => JSON.parse(call[0] as string))
      .filter((msg) => msg.type === "bar");
    expect(barMessages).toHaveLength(2);
    expect(barMessages.map((msg) => msg.data.interval).sort()).toEqual(["1m", "5m"]);
  });

  it("skips unsupported intervals when parsing the initial URL", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    getQuotesMock.mockResolvedValue([makeQuote("AAPL", 100)]);
    const { ws } = makeFakeWs();

    await GET(
      new Request(
        "http://localhost/api/v1/market/ws?symbols=AAPL&intervals=1m,3m,weekly",
      ),
    );
    const upgradeHandler = upgradeMock.mock.calls[0][0] as (socket: typeof ws) => void;
    upgradeHandler(ws);

    await vi.waitFor(() => expect(ws.send).toHaveBeenCalled());

    const barMessages = ws.send.mock.calls
      .map((call) => JSON.parse(call[0] as string))
      .filter((msg) => msg.type === "bar");
    expect(barMessages).toHaveLength(1);
    expect(barMessages[0].data.interval).toBe("1m");
  });

  it("emits no bar updates when no intervals are subscribed", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    getQuotesMock.mockResolvedValue([makeQuote("AAPL", 100)]);
    const { ws } = makeFakeWs();

    await GET(new Request("http://localhost/api/v1/market/ws?symbols=AAPL"));
    const upgradeHandler = upgradeMock.mock.calls[0][0] as (socket: typeof ws) => void;
    upgradeHandler(ws);

    await vi.waitFor(() => expect(ws.send).toHaveBeenCalled());

    const barMessages = ws.send.mock.calls
      .map((call) => JSON.parse(call[0] as string))
      .filter((msg) => msg.type === "bar");
    expect(barMessages).toHaveLength(0);
  });

  it("emits pong on ping messages", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    const { ws, listeners } = makeFakeWs();

    await GET(new Request("http://localhost/api/v1/market/ws?symbols=AAPL"));
    const upgradeHandler = upgradeMock.mock.calls[0][0] as (socket: typeof ws) => void;
    upgradeHandler(ws);

    listeners.get("message")?.("ping");

    const pongs = ws.send.mock.calls
      .map((call) => JSON.parse(call[0] as string))
      .filter((msg) => msg.type === "pong");
    expect(pongs).toHaveLength(1);
    expect(typeof pongs[0].data.timestamp).toBe("string");
  });
});