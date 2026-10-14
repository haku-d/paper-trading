import { describe, expect, it } from "vitest";
import type { Bar, Quote } from "@/lib/market-data/types";
import { evaluateChartSignalQuality, type ChartSignalQualityInput } from "../chart-signal-entry";
import { DEFAULT_TRADING_PROFILE } from "../trading-profile";

function qualityInput(at: string, entryStartMinutes = 9 * 60 + 40, entryEndMinutes = 15 * 60 + 30): ChartSignalQualityInput {
  const asOf = new Date(at);
  const latestBarTime = Math.floor(asOf.getTime() / 300_000) * 300 - 300;
  const bars: Bar[] = Array.from({ length: 35 }, (_, index) => ({
    time: latestBarTime - (34 - index) * 300,
    open: 10,
    high: 10.35,
    low: 9.65,
    close: 10,
    volume: 100_000,
  }));
  const priorDay = Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate()) / 1000 - 86_400;
  const dailyBars: Bar[] = [];
  for (let time = priorDay; dailyBars.length < 20; time -= 86_400) {
    const weekday = new Date(time * 1000).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    dailyBars.unshift({ time, open: 10, high: 10.35, low: 9.65, close: 10, volume: 1_000_000 });
  }
  const quote: Quote = {
    symbol: "TEST.TO",
    shortName: "TEST.TO",
    longName: "TEST.TO",
    price: 10,
    previousClose: 10,
    change: 0,
    changePercent: 0,
    open: 10,
    high: 10.35,
    low: 9.65,
    volume: 1_000_000,
    bidPrice: 9.99,
    askPrice: 10.01,
    currency: "CAD",
    exchange: "TOR",
    exchangeName: "Toronto",
    marketState: "REGULAR",
    updatedAt: asOf.toISOString(),
  };
  return {
    asOf,
    quote,
    bars,
    dailyBars,
    signal: {
      id: "liquidity_sweep_displacement_bullish",
      direction: "in",
      time: latestBarTime,
      barIndex: bars.length - 1,
      strength: "confirmed",
      confidence: 75,
      reasons: ["Latest completed-bar breakout"],
      evidence: { close: 10 },
    },
    entryPrice: 10,
    stopPrice: 9.6,
    targetPrice: 10.8,
    entryInterval: "5m",
    profile: {
      ...DEFAULT_TRADING_PROFILE,
      session: { entryStartMinutes, entryEndMinutes },
    },
  };
}

const outside = ["ENTRY_OUTSIDE_SESSION_WINDOW"];
const cutoff = ["ENTRY_AFTER_FORCED_EXIT_CUTOFF", "ENTRY_OUTSIDE_SESSION_WINDOW"];

describe("chart entry session quality gate", () => {
  it.each([
    ["just before configured 14:30 end", "2026-01-15T19:29:59.999Z", []],
    ["exact configured 14:30 end", "2026-01-15T19:30:00.000Z", outside],
    ["after configured 14:30 end", "2026-01-15T19:30:00.001Z", outside],
  ])("uses the stricter configured end: %s", (_, at, expected) => {
    const result = evaluateChartSignalQuality(qualityInput(at as string, 9 * 60 + 40, 14 * 60 + 30));
    expect(result.rejectedReasons).toEqual(expected);
    expect(result.passed).toBe((expected as string[]).length === 0);
    expect(result.factors.find((factor) => factor.name === "session")?.score).toBe(result.passed ? 5 : 0);
  });

  it.each([
    ["just before regular forced 15:30 cutoff", "2026-01-15T20:29:59.999Z", []],
    ["exact regular forced 15:30 cutoff", "2026-01-15T20:30:00.000Z", cutoff],
    ["after regular forced 15:30 cutoff", "2026-01-15T20:30:00.001Z", cutoff],
    ["just before Christmas Eve 12:30 cutoff", "2026-12-24T17:29:59.999Z", []],
    ["exact Christmas Eve 12:30 cutoff", "2026-12-24T17:30:00.000Z", cutoff],
    ["after Christmas Eve 12:30 cutoff", "2026-12-24T17:30:00.001Z", cutoff],
    ["Christmas Eve exact 13:00 market close", "2026-12-24T18:00:00.000Z", cutoff],
  ])("caps a later configured end at the safe session end: %s", (_, at, expected) => {
    const result = evaluateChartSignalQuality(qualityInput(at as string, 9 * 60 + 40, 17 * 60));
    expect(result.rejectedReasons).toEqual(expected);
    expect(result.passed).toBe((expected as string[]).length === 0);
  });

  it.each([
    ["pre-open despite an earlier configured start", "2026-01-15T14:29:59.999Z", outside],
    ["exact regular market open", "2026-01-15T14:30:00.000Z", []],
    ["just after regular market open", "2026-01-15T14:30:00.001Z", []],
    ["just before regular market close", "2026-01-15T20:59:59.999Z", cutoff],
    ["exact regular market close", "2026-01-15T21:00:00.000Z", cutoff],
    ["after regular market close", "2026-01-15T21:00:00.001Z", cutoff],
    ["Saturday", "2026-01-17T16:00:00.000Z", cutoff],
    ["Sunday", "2026-01-18T16:00:00.000Z", cutoff],
    ["Canada Day holiday", "2026-07-01T15:00:00.000Z", cutoff],
    ["Christmas holiday", "2026-12-25T16:00:00.000Z", cutoff],
  ])("requires the market to be open: %s", (_, at, expected) => {
    const result = evaluateChartSignalQuality(qualityInput(at as string, 8 * 60, 17 * 60));
    expect(result.rejectedReasons).toEqual(expected);
    expect(result.passed).toBe((expected as string[]).length === 0);
  });

  it.each([
    ["before configured 09:40 start", "2026-01-15T14:39:59.999Z", outside],
    ["exact configured 09:40 start", "2026-01-15T14:40:00.000Z", []],
    ["after configured 09:40 start", "2026-01-15T14:40:00.001Z", []],
    ["March before DST, before start", "2026-03-06T14:39:59.999Z", outside],
    ["March before DST, exact start", "2026-03-06T14:40:00.000Z", []],
    ["March after DST, before start", "2026-03-09T13:39:59.999Z", outside],
    ["March after DST, exact start", "2026-03-09T13:40:00.000Z", []],
    ["November before DST, before start", "2026-10-30T13:39:59.999Z", outside],
    ["November before DST, exact start", "2026-10-30T13:40:00.000Z", []],
    ["November after DST, before start", "2026-11-02T14:39:59.999Z", outside],
    ["November after DST, exact start", "2026-11-02T14:40:00.000Z", []],
    ["March before DST, before cutoff", "2026-03-06T20:29:59.999Z", []],
    ["March before DST, exact cutoff", "2026-03-06T20:30:00.000Z", cutoff],
    ["March after DST, before cutoff", "2026-03-09T19:29:59.999Z", []],
    ["March after DST, exact cutoff", "2026-03-09T19:30:00.000Z", cutoff],
    ["November before DST, before cutoff", "2026-10-30T19:29:59.999Z", []],
    ["November before DST, exact cutoff", "2026-10-30T19:30:00.000Z", cutoff],
    ["November after DST, before cutoff", "2026-11-02T20:29:59.999Z", []],
    ["November after DST, exact cutoff", "2026-11-02T20:30:00.000Z", cutoff],
    ["March DST transition Sunday", "2026-03-08T14:00:00.000Z", cutoff],
    ["November DST transition Sunday", "2026-11-01T15:00:00.000Z", cutoff],
  ])("uses Toronto-local boundaries: %s", (_, at, expected) => {
    const result = evaluateChartSignalQuality(qualityInput(at as string));
    expect(result.rejectedReasons).toEqual(expected);
    expect(result.passed).toBe((expected as string[]).length === 0);
  });

  it.each([
    ["March before DST, before 14:00", "2026-03-06T18:59:59.999Z", false],
    ["March before DST, exact 14:00", "2026-03-06T19:00:00.000Z", true],
    ["March after DST, before 14:00", "2026-03-09T17:59:59.999Z", false],
    ["March after DST, exact 14:00", "2026-03-09T18:00:00.000Z", true],
    ["November before DST, before 14:00", "2026-10-30T17:59:59.999Z", false],
    ["November before DST, exact 14:00", "2026-10-30T18:00:00.000Z", true],
    ["November after DST, before 14:00", "2026-11-02T18:59:59.999Z", false],
    ["November after DST, exact 14:00", "2026-11-02T19:00:00.000Z", true],
  ])("preserves the late VWAP guard with cached zoned parts: %s", (_, at, late) => {
    const input = qualityInput(at as string);
    input.signal = { ...input.signal, id: "fvg_retrace_bullish" };
    const result = evaluateChartSignalQuality(input);
    expect(result.rejectedReasons).toEqual(late ? ["LATE_VWAP_RECLAIM_DISTANCE_TOO_SMALL"] : []);
    expect(result.passed).toBe(!late);
    expect(result.factors.find((factor) => factor.name === "session")?.score).toBe(5);
  });
});
