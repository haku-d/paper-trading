import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BarAggregator } from "@/lib/market-data/bar-aggregator";
import {
  aggregateQuoteIntoBars,
  buildMarketStreamWebSocketUrls,
  decodeYahooPricingMessage,
  MarketStreamClient,
} from "../use-market-stream";
import { type Quote } from "@/lib/market-data/types";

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

describe("MarketStreamSubscriber interval semantics", () => {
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

  it("omits intervals from the subscribe message when no subscriber requested them", () => {
    const client = new MarketStreamClient({ configuredWebSocketUrl: "" });

    client.subscribe({
      symbols: ["AAPL"],
      onQuote: vi.fn(),
      onAlert: vi.fn(),
    });
    vi.advanceTimersByTime(0);
    FakeWebSocket.instances[0].onopen?.();

    expect(FakeWebSocket.instances[0].send).toHaveBeenLastCalledWith(
      JSON.stringify({ type: "subscribe", symbols: ["AAPL"], intervals: [] }),
    );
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

  it("does not reconnect when another symbol subscribes before the websocket opens", () => {
    const client = new MarketStreamClient({ configuredWebSocketUrl: "" });

    client.subscribe({ symbols: ["MU.TO"], onQuote: vi.fn(), onAlert: vi.fn() });
    vi.advanceTimersByTime(0);

    client.subscribe({ symbols: ["K.TO"], onQuote: vi.fn(), onAlert: vi.fn() });
    vi.advanceTimersByTime(0);

    expect(FakeWebSocket.instances).toHaveLength(1);

    FakeWebSocket.instances[0].onopen?.();

    expect(FakeWebSocket.instances[0].send).toHaveBeenLastCalledWith(
      JSON.stringify({ type: "subscribe", symbols: ["K.TO", "MU.TO"], intervals: [] }),
    );
  });

  it("sends a subscribe update instead of reconnecting when another symbol subscribes after open", () => {
    const client = new MarketStreamClient({ configuredWebSocketUrl: "" });

    client.subscribe({ symbols: ["MU.TO"], onQuote: vi.fn(), onAlert: vi.fn() });
    vi.advanceTimersByTime(0);
    FakeWebSocket.instances[0].onopen?.();

    client.subscribe({ symbols: ["BMO.TO"], onQuote: vi.fn(), onAlert: vi.fn() });
    vi.advanceTimersByTime(0);

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0].send).toHaveBeenLastCalledWith(
      JSON.stringify({ type: "subscribe", symbols: ["BMO.TO", "MU.TO"], intervals: [] }),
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

  it("sends intervals in the subscribe message and on resubscribe", () => {
    const client = new MarketStreamClient({ configuredWebSocketUrl: "" });
    const onBar = vi.fn();

    client.subscribe({
      symbols: ["AAPL"],
      intervals: ["1m", "5m"],
      onQuote: vi.fn(),
      onAlert: vi.fn(),
      onBar,
    });

    vi.advanceTimersByTime(0);
    FakeWebSocket.instances[0].onopen?.();

    expect(FakeWebSocket.instances[0].send).toHaveBeenLastCalledWith(
      JSON.stringify({
        type: "subscribe",
        symbols: ["AAPL"],
        intervals: ["1m", "5m"],
      }),
    );

    // Adding a second subscriber that requests a *subset* of intervals still
    // keeps the union alive until the original subscriber unsubscribes.
    client.subscribe({
      symbols: ["AAPL", "MSFT"],
      intervals: ["1m"],
      onQuote: vi.fn(),
      onAlert: vi.fn(),
      onBar,
    });
    vi.advanceTimersByTime(0);

    expect(FakeWebSocket.instances[0].send).toHaveBeenLastCalledWith(
      JSON.stringify({
        type: "subscribe",
        symbols: ["AAPL", "MSFT"],
        intervals: ["1m", "5m"],
      }),
    );
  });

  it("fans bar updates out to subscribers matching symbol AND interval", () => {
    const client = new MarketStreamClient({ configuredWebSocketUrl: "" });
    const aaplOneMin = vi.fn();
    const aaplFiveMin = vi.fn();
    const msftOneMin = vi.fn();

    client.subscribe({
      symbols: ["AAPL"],
      intervals: ["1m"],
      onQuote: vi.fn(),
      onAlert: vi.fn(),
      onBar: aaplOneMin,
    });
    client.subscribe({
      symbols: ["AAPL"],
      intervals: ["5m"],
      onQuote: vi.fn(),
      onAlert: vi.fn(),
      onBar: aaplFiveMin,
    });
    client.subscribe({
      symbols: ["MSFT"],
      intervals: ["1m"],
      onQuote: vi.fn(),
      onAlert: vi.fn(),
      onBar: msftOneMin,
    });

    vi.advanceTimersByTime(0);
    FakeWebSocket.instances[0].onmessage?.({
      data: JSON.stringify({
        type: "bar",
        data: {
          symbol: "AAPL",
          interval: "1m",
          isNew: false,
          bar: { time: 1, open: 100, high: 110, low: 90, close: 105, volume: 1000 },
        },
      }),
    });

    expect(aaplOneMin).toHaveBeenCalledOnce();
    expect(aaplFiveMin).not.toHaveBeenCalled();
    expect(msftOneMin).not.toHaveBeenCalled();
  });

  it("ignores bar payloads with malformed data", () => {
    const client = new MarketStreamClient({ configuredWebSocketUrl: "" });
    const onBar = vi.fn();

    client.subscribe({
      symbols: ["AAPL"],
      intervals: ["1m"],
      onQuote: vi.fn(),
      onAlert: vi.fn(),
      onBar,
    });
    vi.advanceTimersByTime(0);

    FakeWebSocket.instances[0].onmessage?.({
      data: JSON.stringify({ type: "bar", data: { symbol: "AAPL" } }),
    });

    expect(onBar).not.toHaveBeenCalled();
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

describe("aggregateQuoteIntoBars", () => {
  function makeQuote(overrides: Partial<Quote> = {}): Quote {
    return {
      symbol: "AAPL",
      shortName: "Apple Inc.",
      longName: "Apple Inc.",
      price: 100,
      previousClose: 99,
      change: 1,
      changePercent: 1,
      open: 99,
      high: 101,
      low: 98,
      volume: 1000,
      currency: "USD",
      exchange: "NASDAQ",
      exchangeName: "NasdaqGS",
      marketState: "REGULAR",
      updatedAt: "2026-01-15T14:30:00.000Z",
      ...overrides,
    };
  }

  it("returns one update per interval when the quote seeds a new bar", () => {
    const aggregators = new Map<string, BarAggregator>();

    const updates = aggregateQuoteIntoBars(
      makeQuote({ price: 150, updatedAt: "2026-01-15T14:30:30.000Z" }),
      ["1m", "5m"],
      aggregators,
    );

    expect(updates).toHaveLength(2);
    expect(updates.map((update) => update.interval).sort()).toEqual(["1m", "5m"]);
    expect(updates.every((update) => update.isNew)).toBe(true);
    expect(updates.every((update) => update.bar.open === 150)).toBe(true);
  });

  it("returns an empty array when no intervals are subscribed", () => {
    const aggregators = new Map<string, BarAggregator>();

    const updates = aggregateQuoteIntoBars(
      makeQuote({ updatedAt: "2026-01-15T14:30:00.000Z" }),
      [],
      aggregators,
    );

    expect(updates).toEqual([]);
    expect(aggregators.size).toBe(0);
  });

  it("updates an existing bar when a subsequent quote lands in the same interval", () => {
    const aggregators = new Map<string, BarAggregator>();
    aggregateQuoteIntoBars(
      makeQuote({ price: 100, updatedAt: "2026-01-15T14:30:00.000Z" }),
      ["1m"],
      aggregators,
    );

    const updates = aggregateQuoteIntoBars(
      makeQuote({ price: 110, updatedAt: "2026-01-15T14:30:45.000Z" }),
      ["1m"],
      aggregators,
    );

    expect(updates).toHaveLength(1);
    expect(updates[0].isNew).toBe(false);
    expect(updates[0].bar).toMatchObject({ open: 100, close: 110, high: 110, low: 100 });
  });

  it("persists the aggregator map across calls so interval state survives", () => {
    const aggregators = new Map<string, BarAggregator>();

    aggregateQuoteIntoBars(
      makeQuote({ price: 100, updatedAt: "2026-01-15T14:30:00.000Z" }),
      ["1m"],
      aggregators,
    );
    expect(aggregators.get("1m")).toBeInstanceOf(BarAggregator);

    aggregateQuoteIntoBars(
      makeQuote({ price: 110, updatedAt: "2026-01-15T14:30:45.000Z" }),
      ["1m"],
      aggregators,
    );
    // Same aggregator instance — confirms caller-owned state.
    expect(aggregators.size).toBe(1);
  });
});
