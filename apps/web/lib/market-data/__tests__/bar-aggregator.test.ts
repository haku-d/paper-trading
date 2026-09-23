import { describe, expect, it } from "vitest";
import {
  BarAggregator,
  getIntervalSeconds,
  getQuoteTimeSeconds,
  type BarUpdate,
} from "../bar-aggregator";
import { type Quote } from "../types";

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

/** Compute the bar-bucket floor for an ISO timestamp at the given interval. */
function bucketTime(iso: string, intervalSeconds: number): number {
  return Math.floor(Date.parse(iso) / 1000 / intervalSeconds) * intervalSeconds;
}

describe("getIntervalSeconds", () => {
  it.each([
    ["1m", 60],
    ["2m", 120],
    ["5m", 300],
    ["15m", 900],
    ["30m", 1800],
    ["60m", 3600],
    ["1h", 3600],
    ["90m", 5400],
    ["1d", 86400],
  ])("maps %s to %i seconds", (interval, expected) => {
    expect(getIntervalSeconds(interval)).toBe(expected);
  });

  it("returns null for unsupported intervals", () => {
    expect(getIntervalSeconds("3m")).toBeNull();
    expect(getIntervalSeconds("")).toBeNull();
    expect(getIntervalSeconds("weekly")).toBeNull();
  });
});

describe("getQuoteTimeSeconds", () => {
  it("parses ISO timestamps into whole seconds", () => {
    const seconds = getQuoteTimeSeconds(
      makeQuote({ updatedAt: "2026-01-15T14:30:15.789Z" }),
    );
    expect(seconds).toBe(Math.floor(Date.parse("2026-01-15T14:30:15.789Z") / 1000));
  });

  it("falls back to now when the timestamp is unparseable", () => {
    const before = Math.floor(Date.now() / 1000);
    const result = getQuoteTimeSeconds(makeQuote({ updatedAt: "not-a-date" }));
    const after = Math.floor(Date.now() / 1000);
    expect(result).toBeGreaterThanOrEqual(before);
    expect(result).toBeLessThanOrEqual(after);
  });
});

describe("BarAggregator", () => {
  it("seeds a new bar with zero volume on the first cumulative-volume quote", () => {
    const aggregator = new BarAggregator("1m");
    const iso = "2026-01-15T14:30:30.000Z";
    const expectedTime = bucketTime(iso, 60);

    const update = aggregator.applyQuote(
      makeQuote({ price: 150, volume: 5000, updatedAt: iso }),
    );

    expect(update).toMatchObject({
      symbol: "AAPL",
      interval: "1m",
      isNew: true,
      bar: {
        time: expectedTime,
        open: 150,
        high: 150,
        low: 150,
        close: 150,
        volume: 0,
      },
    });
  });

  it("updates the open bar when a quote lands in the same interval", () => {
    const aggregator = new BarAggregator("1m");
    const first = "2026-01-15T14:30:00.000Z";
    const second = "2026-01-15T14:30:45.000Z";
    const bucket = bucketTime(first, 60);

    aggregator.applyQuote(makeQuote({ price: 100, volume: 1000, updatedAt: first }));
    const update = aggregator.applyQuote(
      makeQuote({ price: 110, volume: 2500, updatedAt: second }),
    );

    expect(update).toMatchObject({
      symbol: "AAPL",
      interval: "1m",
      isNew: false,
      bar: {
        time: bucket,
        open: 100,
        high: 110,
        low: 100,
        close: 110,
        volume: 1500,
      },
    });
  });

  it("ignores lower cumulative volumes when deriving interval volume", () => {
    const aggregator = new BarAggregator("1m");

    aggregator.applyQuote(
      makeQuote({ volume: 5000, updatedAt: "2026-01-15T14:30:00.000Z" }),
    );
    const update = aggregator.applyQuote(
      makeQuote({ volume: 1500, updatedAt: "2026-01-15T14:30:30.000Z" }),
    );

    expect(update?.bar.volume).toBe(0);
  });

  it("rolls a new bar when the interval boundary crosses", () => {
    const aggregator = new BarAggregator("5m");
    const first = "2026-01-15T14:30:00.000Z";
    const second = "2026-01-15T14:36:00.000Z";
    const expectedTime = bucketTime(second, 300);

    aggregator.applyQuote(makeQuote({ price: 100, updatedAt: first }));
    const update = aggregator.applyQuote(
      makeQuote({ price: 110, volume: 7500, updatedAt: second }),
    );

    expect(update).toMatchObject({
      symbol: "AAPL",
      interval: "5m",
      isNew: true,
      bar: {
        time: expectedTime,
        open: 100, // opens at previous bar's close
        high: 110,
        low: 100,
        close: 110,
        volume: 6500,
      },
    });
  });

  it("ignores out-of-order quotes whose timestamp is older than the current bar", () => {
    const aggregator = new BarAggregator("1m");

    aggregator.applyQuote(
      makeQuote({ price: 100, updatedAt: "2026-01-15T14:31:30.000Z" }),
    );
    const update = aggregator.applyQuote(
      makeQuote({ price: 200, updatedAt: "2026-01-15T14:30:00.000Z" }),
    );

    expect(update).toBeNull();
  });

  it("ignores quotes with non-finite prices", () => {
    const aggregator = new BarAggregator("1m");
    expect(aggregator.applyQuote(makeQuote({ price: Number.NaN }))).toBeNull();
    expect(
      aggregator.applyQuote(makeQuote({ price: Number.POSITIVE_INFINITY })),
    ).toBeNull();
  });

  it("tracks multiple symbols independently", () => {
    const aggregator = new BarAggregator("1m");
    const t0 = "2026-01-15T14:30:00.000Z";
    const t1 = "2026-01-15T14:30:45.000Z";

    aggregator.applyQuote(makeQuote({ symbol: "AAPL", price: 100, updatedAt: t0 }));
    aggregator.applyQuote(makeQuote({ symbol: "MSFT", price: 200, updatedAt: t0 }));

    const aaplTick = aggregator.applyQuote(
      makeQuote({ symbol: "AAPL", price: 110, updatedAt: t1 }),
    );
    const msftTick = aggregator.applyQuote(
      makeQuote({ symbol: "MSFT", price: 220, updatedAt: t1 }),
    );

    expect(aaplTick).toMatchObject({
      symbol: "AAPL",
      isNew: false,
      bar: { close: 110 },
    });
    expect(msftTick).toMatchObject({
      symbol: "MSFT",
      isNew: false,
      bar: { close: 220 },
    });
  });

  it("normalizes symbols to uppercase before keying state", () => {
    const aggregator = new BarAggregator("1m");
    const t0 = "2026-01-15T14:30:00.000Z";
    const t1 = "2026-01-15T14:30:30.000Z";

    aggregator.applyQuote(makeQuote({ symbol: "aapl", price: 100, updatedAt: t0 }));
    const update = aggregator.applyQuote(
      makeQuote({ symbol: "AAPL", price: 110, updatedAt: t1 }),
    );

    expect(update).toMatchObject({ symbol: "AAPL", isNew: false });
  });

  it("seeds a fresh bar for a symbol after reset(symbol)", () => {
    const aggregator = new BarAggregator("1m");
    const t0 = "2026-01-15T14:30:00.000Z";
    const t1 = "2026-01-15T14:30:30.000Z";

    aggregator.applyQuote(makeQuote({ price: 100, updatedAt: t0 }));
    aggregator.reset("AAPL");

    const update = aggregator.applyQuote(makeQuote({ price: 200, updatedAt: t1 }));

    expect(update).toMatchObject({ isNew: true, bar: { open: 200 } });
  });

  it("reset() with no argument clears every symbol", () => {
    const aggregator = new BarAggregator("1m");
    const t0 = "2026-01-15T14:30:00.000Z";
    const t1 = "2026-01-15T14:30:30.000Z";

    aggregator.applyQuote(makeQuote({ symbol: "AAPL", price: 100, updatedAt: t0 }));
    aggregator.applyQuote(makeQuote({ symbol: "MSFT", price: 200, updatedAt: t0 }));
    aggregator.reset();

    const aapl = aggregator.applyQuote(
      makeQuote({ symbol: "AAPL", price: 110, updatedAt: t1 }),
    );
    const msft = aggregator.applyQuote(
      makeQuote({ symbol: "MSFT", price: 220, updatedAt: t1 }),
    );

    expect(aapl?.isNew).toBe(true);
    expect(msft?.isNew).toBe(true);
  });

  it("rejects unsupported intervals at construction time", () => {
    expect(() => new BarAggregator("3m")).toThrow(/Unsupported bar interval/);
    expect(() => new BarAggregator("")).toThrow(/Unsupported bar interval/);
  });

  it("emits the interval label that matches the constructor argument", () => {
    const fiveMin = new BarAggregator("5m");
    const daily = new BarAggregator("1d");
    const iso = "2026-01-15T14:30:00.000Z";

    expect(fiveMin.applyQuote(makeQuote({ updatedAt: iso }))?.interval).toBe("5m");
    expect(daily.applyQuote(makeQuote({ updatedAt: iso }))?.interval).toBe("1d");
  });

  it("returns a BarUpdate with the documented shape", () => {
    const aggregator = new BarAggregator("1m");
    const update = aggregator.applyQuote(makeQuote()) as BarUpdate | null;
    expect(update).not.toBeNull();
    expect(update).toMatchObject({
      symbol: expect.any(String),
      interval: expect.any(String),
      isNew: expect.any(Boolean),
      bar: expect.objectContaining({
        time: expect.any(Number),
        open: expect.any(Number),
        high: expect.any(Number),
        low: expect.any(Number),
        close: expect.any(Number),
        volume: expect.any(Number),
      }),
    });
  });
});