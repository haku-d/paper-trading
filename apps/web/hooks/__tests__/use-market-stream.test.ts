import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildMarketStreamWebSocketUrls,
  decodeYahooPricingMessage,
  MarketStreamClient,
} from "../use-market-stream";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];

  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  send = vi.fn();
  close = vi.fn();

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
}

describe("buildMarketStreamWebSocketUrls", () => {
  const baseUrl = "http://localhost:3000/dashboard";

  it("tries configured websocket URL before the local websocket fallback", () => {
    expect(
      buildMarketStreamWebSocketUrls(["HBM.TO"], {
        configuredUrl: "wss://streamer.finance.yahoo.com/?version=2",
        baseUrl,
      }),
    ).toEqual([
      "wss://streamer.finance.yahoo.com/?version=2&symbols=HBM.TO",
      "ws://localhost:3000/api/v1/market/ws?symbols=HBM.TO",
    ]);
  });

  it("uses the local websocket fallback when no configured URL is set", () => {
    expect(
      buildMarketStreamWebSocketUrls(["AAPL", "MSFT"], {
        configuredUrl: "",
        baseUrl,
      }),
    ).toEqual(["ws://localhost:3000/api/v1/market/ws?symbols=AAPL%2CMSFT"]);
  });

  it("does not duplicate the local fallback when it is explicitly configured", () => {
    expect(
      buildMarketStreamWebSocketUrls(["AAPL"], {
        configuredUrl: "/api/v1/market/ws",
        baseUrl,
      }),
    ).toEqual(["ws://localhost:3000/api/v1/market/ws?symbols=AAPL"]);
  });
});

describe("MarketStreamClient", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("window", {
      location: { href: "http://localhost:3000/dashboard" },
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("coalesces multiple hook subscriptions into one union-symbol websocket", () => {
    const client = new MarketStreamClient({ configuredWebSocketUrl: "" });

    client.subscribe({ symbols: ["MSFT"], onQuote: vi.fn(), onAlert: vi.fn() });
    client.subscribe({ symbols: ["AAPL"], onQuote: vi.fn(), onAlert: vi.fn() });

    vi.advanceTimersByTime(0);

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0].url).toBe(
      "ws://localhost:3000/api/v1/market/ws?symbols=AAPL%2CMSFT",
    );
  });

  it("fans quotes out only to subscribers for the quote symbol", () => {
    const client = new MarketStreamClient({ configuredWebSocketUrl: "" });
    const aaplQuoteHandler = vi.fn();
    const msftQuoteHandler = vi.fn();

    client.subscribe({
      symbols: ["AAPL"],
      onQuote: aaplQuoteHandler,
      onAlert: vi.fn(),
    });
    client.subscribe({
      symbols: ["MSFT"],
      onQuote: msftQuoteHandler,
      onAlert: vi.fn(),
    });

    vi.advanceTimersByTime(0);
    FakeWebSocket.instances[0].onmessage?.({
      data: JSON.stringify({ type: "quote", data: { symbol: "AAPL", price: 190 } }),
    });

    expect(aaplQuoteHandler).toHaveBeenCalledWith({ symbol: "AAPL", price: 190 });
    expect(msftQuoteHandler).not.toHaveBeenCalled();
  });
});

describe("decodeYahooPricingMessage", () => {
  it("maps Yahoo streamer pricing messages to app quotes", () => {
    const quote = decodeYahooPricingMessage(
      "CgZIQk0uVE8VUrgjQhigg++RiWgqA1RPUjAIOAFFZPwrwEie8jtl4KOQv9gBBA==",
    );

    expect(quote).toMatchObject({
      symbol: "HBM.TO",
      currency: "CAD",
      exchange: "TOR",
      marketState: "REGULAR",
    });
    expect(quote?.price).toBeGreaterThan(0);
  });
});
