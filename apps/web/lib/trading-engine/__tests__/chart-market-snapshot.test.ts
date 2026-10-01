import { describe, expect, it } from "vitest";
import type { Bar, Quote } from "@/lib/market-data/types";
import { DEFAULT_TRADING_PROFILE } from "../trading-profile";
import { validateChartMarketSnapshot } from "../chart-market-snapshot";

const asOf = new Date("2026-01-15T15:05:00Z");
const bar: Bar = { time: asOf.getTime() / 1000 - 300, open: 10, high: 11, low: 9, close: 10, volume: 100 };
const quote = { price: 10, updatedAt: asOf.toISOString() } as Quote;
const input = { quote, bars: [bar], dailyBars: [bar], intervalMs: 300_000, asOf, profile: DEFAULT_TRADING_PROFILE };

describe("validateChartMarketSnapshot", () => {
  it("accepts a candle exactly completed at decision time", () => {
    expect(validateChartMarketSnapshot(input)).toMatchObject({ passed: true, evidence: { barAgeMs: 300_000, quoteAgeMs: 0 } });
  });
  it("rejects stale bars despite a fresh quote", () => {
    expect(validateChartMarketSnapshot({ ...input, bars: [{ ...bar, time: bar.time - 901 }] }).reasons).toContain("BARS_STALE");
  });
  it.each([[-1, true], [0, true], [1, false]])("handles freshness boundary %+i seconds", (offset, passed) => {
    expect(validateChartMarketSnapshot({ ...input, bars: [{ ...bar, time: asOf.getTime() / 1000 - 900 - offset }] }).passed).toBe(passed);
  });
  it.each([[5_000, true], [5_001, false]])("limits future quote tolerance to five seconds (%i)", (offset, passed) => {
    const result = validateChartMarketSnapshot({ ...input, quote: { ...quote, updatedAt: new Date(asOf.getTime() + offset).toISOString() } });
    expect(result.passed).toBe(passed);
    expect(result.evidence.quoteAgeMs).toBe(-offset);
  });
  it.each(["invalid", "2026-01-15T14:00:00Z"])("rejects invalid/stale quote timestamp %s", (updatedAt) => {
    expect(validateChartMarketSnapshot({ ...input, quote: { ...quote, updatedAt } }).passed).toBe(false);
  });
  it.each([NaN, Infinity, 0, -1])("rejects invalid quote price %s", (price) => {
    expect(validateChartMarketSnapshot({ ...input, quote: { ...quote, price } }).reasons).toContain("QUOTE_INVALID");
  });
  it.each([{ high: 9 }, { low: 11 }, { volume: -1 }, { close: NaN }, { open: 0 }, { time: Infinity }])("rejects malformed bars %j", (override) => {
    expect(validateChartMarketSnapshot({ ...input, bars: [{ ...bar, ...override }] }).reasons).toContain("BARS_INVALID");
  });
  it("rejects duplicate and unordered bars without reindexing", () => {
    for (const bars of [[bar, bar], [bar, { ...bar, time: bar.time - 300 }]]) {
      expect(validateChartMarketSnapshot({ ...input, bars }).reasons).toContain("BARS_INVALID");
    }
  });
  it("rejects absent, incomplete, or future bars", () => {
    for (const bars of [[], [{ ...bar, time: asOf.getTime() / 1000 - 299 }], [{ ...bar, time: asOf.getTime() / 1000 + 1 }]]) {
      expect(validateChartMarketSnapshot({ ...input, bars }).passed).toBe(false);
    }
  });
  it.each([[10.999999, true], [11, true], [11.000001, false]])("enforces quote/close divergence at %s", (price, passed) => {
    expect(validateChartMarketSnapshot({ ...input, quote: { ...quote, price } }).passed).toBe(passed);
  });
  it("validates supplied daily OHLCV", () => {
    expect(validateChartMarketSnapshot({ ...input, dailyBars: [{ ...bar, volume: -1 }] }).reasons).toContain("DAILY_BARS_INVALID");
  });
});
