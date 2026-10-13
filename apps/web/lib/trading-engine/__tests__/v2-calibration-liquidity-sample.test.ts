import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => { throw new Error("Forbidden DB import"); });
vi.mock("@/lib/market-data/market-data-service", () => { throw new Error("Forbidden service import"); });
vi.mock("@/lib/market-data/yahoo-finance", () => { throw new Error("Forbidden provider import"); });

import type { Bar, BarMeta } from "../../market-data/types";
import { DEFAULT_TRADING_PROFILE_V2 } from "../trading-profile";
import { getXtseSession } from "../xtse-calendar";
import { evaluateChartDailyLiquidity } from "../chart-daily-liquidity";
import { selectV2CalibrationLiquiditySample, type V2CalibrationLiquidityCandidate } from "../v2-calibration-liquidity-sample";

const date = "2026-08-24";
const profile = {
  ...DEFAULT_TRADING_PROFILE_V2,
  mandate: { ...DEFAULT_TRADING_PROFILE_V2.mandate, minPriceCad: 1, maxPriceCad: 50 },
};
// Independent chronological fixture includes Civic Holiday in its calendar range.
const dates: string[] = [];
for (let ms = Date.parse("2026-07-01T16:00:00Z"); ms < Date.parse(`${date}T16:00:00Z`); ms += 86_400_000) {
  const session = getXtseSession(new Date(ms));
  if (session.isMarketDay) dates.push(session.sessionDate);
}
const windowDates = dates.slice(-20);
function bar(day: string, close = 10, volume = 400_000): Bar {
  return { time: Date.parse(`${day}T13:30:00Z`) / 1000, open: close, high: close + 0.1, low: close - 0.1, close, volume };
}
function candidate(symbol = "ABC.TO", close = 10, volume = 400_000): V2CalibrationLiquidityCandidate {
  return { symbol, dailyBars: windowDates.map(day => bar(day, close, volume)), meta: { symbol, currency: "CAD", exchange: "TOR", interval: "1d", range: "raw" } };
}
function select(candidates: V2CalibrationLiquidityCandidate[]) {
  return selectV2CalibrationLiquiditySample({ date, profile, candidates });
}
const universe = (count = 96) => Array.from({ length: count }, (_, i) => candidate(`S${String(i).padStart(2, "0")}.TO`));
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

describe("selectV2CalibrationLiquiditySample", () => {
  it("freezes top 20 across all 96 names at the actual XTSE open with complete evidence", () => {
    const candidates = universe();
    candidates[95].dailyBars = windowDates.map(day => bar(day, 50, 1_000_000));
    candidates[0].dailyBars.at(-1)!.close = 51;
    candidates[0].dailyBars.at(-1)!.high = 51;
    const result = select(candidates);
    expect(result.status).toBe("SELECTED");
    expect(result.evidence).toHaveLength(96);
    expect(result.eligibleRanking).toHaveLength(95);
    expect(result.selectedSymbols).toHaveLength(20);
    expect(result.selectedSymbols[0]).toBe("S95.TO");
    expect(result.selectedSymbols).not.toContain("S00.TO");
    expect(result.policy).toMatchObject({
      date, freezeAt: "2026-08-24T13:30:00.000Z", venue: "XTSE", timezone: "America/Toronto",
      originalUniverseSize: 96, candidateCount: 96, sampleSize: 20,
      minPriceCad: 1, maxPriceCad: 50, minAdv20Shares: 300_000, minMedianDollarVolumeCad: 2_000_000, requiredDailyBars: 20,
      expectedSessionDates: windowDates,
    });
    expect(windowDates).toHaveLength(20);
    expect(windowDates[0]).toBe("2026-07-24");
    expect(windowDates.at(-1)).toBe("2026-08-21");
    expect(windowDates).not.toContain("2026-08-03");
    expect(result.evidence[1]).toMatchObject({
      eligible: true, reasons: [], windowSessionDates: windowDates,
      latestCompletedSessionDate: "2026-08-21", latestCompletedCloseCad: 10,
      liquidity: evaluateChartDailyLiquidity({ dailyBars: candidates[1].dailyBars, asOf: new Date(result.policy.freezeAt), profile }).evidence,
    });
  });

  it("is invariant to current/future OHLCV, duplicates and order, filtering before validation", () => {
    const candidates = universe();
    const original = select(candidates);
    const current = bar(date, 50, 999_999_999);
    const future = { ...bar("2026-08-25"), open: NaN, high: -1, low: Infinity, close: 0, volume: -1 };
    for (const c of candidates) c.dailyBars = [future, current, ...c.dailyBars, future, current];
    expect(select(candidates)).toEqual(original);
    // No candle fields of excluded rows are accessed, even via a getter.
    const ignored = { time: bar(date).time } as Bar;
    for (const key of ["open", "high", "low", "close", "volume"]) Object.defineProperty(ignored, key, { get: () => { throw new Error("Future candle inspected"); } });
    candidates[0].dailyBars.push(ignored);
    expect(select(candidates)).toEqual(original);
  });

  it("uses Toronto dates rather than UTC dates or timestamp proximity to open", () => {
    const c = candidate();
    c.dailyBars.at(-1)!.time = Date.parse("2026-08-22T01:00:00Z") / 1000; // August 21 Toronto
    const result = select([c]);
    expect(result.evidence[0]).toMatchObject({ eligible: true, latestCompletedSessionDate: "2026-08-21" });
    c.dailyBars.push({ ...bar(date), time: Date.parse("2026-08-24T04:00:00Z") / 1000, volume: -1 });
    expect(select([c])).toEqual(result); // midnight Toronto is current, even before open
  });

  it("ranks by median dollars, then ADV, then normalized locale-independent lexical identity", () => {
    const a = candidate(" a.to ", 10, 400_000);
    const b = candidate("B.TO", 10, 400_000);
    const advTieBreak = candidate("Z.TO", 5, 800_000);
    const dollarsFirst = candidate("D.TO", 20, 300_000);
    const result = select([advTieBreak, b, dollarsFirst, a]);
    expect(result.eligibleRanking.map(e => e.symbol)).toEqual(["D.TO", "Z.TO", "A.TO", "B.TO"]);
    expect(result.eligibleRanking.map(e => e.rank)).toEqual([1, 2, 3, 4]);
    expect(select([a, dollarsFirst, b, advTieBreak])).toEqual(result);
    const names = universe();
    expect(select(names.reverse())).toEqual(select(universe()));
  });

  it.each([[0.999, false], [1, true], [50, true], [50.001, false]] as const)("uses inclusive latest-close price boundary %s", (close, eligible) => {
    const c = candidate("ABC.TO", 10, 3_000_000);
    c.dailyBars[19] = bar("2026-08-21", close, 3_000_000);
    const e = select([c]).evidence[0];
    expect(e.eligible).toBe(eligible);
    expect(e.pricePassed).toBe(eligible);
    expect(e.latestCompletedCloseCad).toBe(close);
    expect(e.reasons).toEqual(eligible ? [] : ["PRICE_OUTSIDE_MANDATE"]);
  });

  it.each([[299_999, false], [300_000, true], [300_001, true]] as const)("uses real ADV boundary %s", (volume, eligible) => {
    const e = select([candidate("ABC.TO", 10, volume)]).evidence[0];
    expect(e.eligible).toBe(eligible);
    expect(e.liquidity!.advShares).toBeCloseTo(volume, 6);
    expect(e.reasons).toEqual(eligible ? [] : ["LIQUIDITY_BELOW_ADV"]);
  });

  it.each([[1_999_999, false], [2_000_000, true], [2_000_001, true]] as const)("uses real median dollar-volume boundary %s", (dollars, eligible) => {
    const e = select([candidate("ABC.TO", 4, dollars / 4)]).evidence[0];
    expect(e.eligible).toBe(eligible);
    expect(e.liquidity!.medianDollarVolumeCad).toBe(dollars);
    expect(e.reasons).toEqual(eligible ? [] : ["LIQUIDITY_BELOW_DOLLAR_VOLUME"]);
  });

  it("does not substitute mean dollars or let one huge day rescue a low median", () => {
    const c = candidate("ABC.TO", 4, 400_000);
    c.dailyBars[19].volume = 10_000_000;
    expect(select([c]).evidence[0]).toMatchObject({ eligible: false, reasons: ["LIQUIDITY_BELOW_DOLLAR_VOLUME"], liquidity: { medianDollarVolumeCad: 1_600_000 } });
  });

  it("uses exactly the last 20 sessions but validates older history instead of repairing it", () => {
    const c = candidate();
    c.dailyBars = [...dates.slice(0, -20).map(day => bar(day, 1, 0)), ...c.dailyBars];
    const e = select([c]).evidence[0];
    expect(e).toMatchObject({ eligible: true, windowSessionDates: windowDates, liquidity: { windowCount: 20, advShares: 400_000, medianDollarVolumeCad: 4_000_000 } });
    c.dailyBars[0].volume = -1;
    expect(select([c]).evidence[0].reasons).toContain("DAILY_BARS_INVALID");
  });

  it.each(["duplicate", "same-date", "unordered", "invalid", "gap", "weekend", "holiday"])("rejects prior %s rows with evidence, never skipping or repairing", kind => {
    const c = candidate();
    if (kind === "duplicate") c.dailyBars.splice(10, 0, c.dailyBars[10]);
    if (kind === "same-date") c.dailyBars.splice(10, 0, { ...c.dailyBars[9], time: c.dailyBars[9].time + 60 });
    if (kind === "unordered") c.dailyBars.reverse();
    if (kind === "invalid") c.dailyBars[0].high = 1;
    if (kind === "gap") c.dailyBars.splice(10, 1);
    if (kind === "weekend") c.dailyBars.push(bar("2026-08-22"));
    if (kind === "holiday") c.dailyBars.splice(6, 0, bar("2026-08-03"));
    const e = select([c]).evidence[0];
    expect(e.eligible).toBe(false);
    expect(e.reasons).toContain(kind === "gap" ? "DAILY_SESSION_GAP" : kind === "weekend" || kind === "holiday" ? "NON_SESSION_DAILY_BAR" : "DAILY_BARS_INVALID");
  });

  it("rejects stale history and missing immediately previous session even with 20 valid older bars", () => {
    const c = candidate();
    c.dailyBars = dates.slice(-21, -1).map(day => bar(day));
    expect(select([c]).evidence[0]).toMatchObject({ eligible: false, reasons: ["STALE_DAILY_HISTORY"], completedHistoryCount: 20 });
  });

  it.each([NaN, Infinity, Number.MAX_VALUE, undefined, "2026-08-25"])("rejects unclassifiable time %s instead of assuming it is future", time => {
    const c = candidate();
    c.dailyBars.push({ ...bar("2026-08-25"), time } as Bar);
    const e = select([c]).evidence[0];
    expect(e.eligible).toBe(false);
    expect(e.reasons).toContain("UNCLASSIFIABLE_DAILY_TIME");
  });

  it.each([
    { currency: "USD" }, { exchange: "NYSE" }, { interval: "5m" }, { symbol: "OTHER.TO" }, { symbol: "" },
  ])("rejects bad metadata %j", meta => {
    const c = candidate();
    c.meta = { ...c.meta, ...meta };
    expect(select([c]).evidence[0]).toMatchObject({ eligible: false, reasons: ["INVALID_METADATA"] });
  });

  it.each(["TOR", "TSX", "XTSE"])("accepts CAD %s 1d metadata with normalized matching symbol", exchange => {
    const c = candidate(" abc.to ");
    c.meta = { ...c.meta, symbol: "ABC.TO", exchange };
    expect(select([c]).evidence[0]).toMatchObject({ symbol: "ABC.TO", eligible: true });
  });

  it("rejects missing metadata", () => {
    const c = candidate();
    c.meta = undefined as unknown as BarMeta;
    expect(select([c]).evidence[0].reasons).toContain("INVALID_METADATA");
  });

  it("reports short, empty and future-only history without using a smaller liquidity window", () => {
    for (const bars of [candidate().dailyBars.slice(1), [], [bar(date), bar("2026-08-25")]]) {
      const c = candidate(); c.dailyBars = bars;
      const e = select([c]).evidence[0];
      expect(e.eligible).toBe(false);
      expect(e.reasons).toContain(bars.length === 19 ? "INSUFFICIENT_DAILY_BARS" : "DAILY_HISTORY_UNAVAILABLE");
      expect(e.liquidity).toMatchObject({ windowCount: 0, advShares: null, medianDollarVolumeCad: null });
    }
  });

  it.each([0, 19, 20, 21])("never returns a reduced sample at %s eligible names", count => {
    const result = select(universe(count));
    expect(result.status).toBe(count < 20 ? "INSUFFICIENT_ELIGIBLE_SYMBOLS" : "SELECTED");
    expect(result.selectedSymbols).toHaveLength(count < 20 ? 0 : 20);
    expect(result.eligibleRanking).toHaveLength(count);
  });

  it("throws on duplicate normalized or invalid input identity", () => {
    expect(() => select([candidate("ABC.TO"), candidate(" abc.to ")])).toThrow(/Duplicate/);
    for (const symbol of ["", "ABC", "ABC.NY", "A B.TO", null]) {
      expect(() => select([candidate(symbol as string)])).toThrow();
    }
  });

  it("throws for non-session/invalid cutoff dates and non-baseline mandates", () => {
    for (const invalidDate of ["2026-08-23", "2026-08-03", "2026-02-30", "invalid"]) {
      expect(() => selectV2CalibrationLiquiditySample({ date: invalidDate, profile, candidates: [] })).toThrow();
    }
    for (const key of ["minPriceCad", "maxPriceCad", "minAdv20Shares", "minMedianDollarVolumeCad", "requiredDailyBars"] as const) {
      expect(() => selectV2CalibrationLiquiditySample({ date, profile: { ...profile, mandate: { ...profile.mandate, [key]: profile.mandate[key] + 1 } }, candidates: [] })).toThrow(/baseline mandate mismatch/);
    }
  });

  it("preserves frozen inputs and never reads intraday, coverage, PnL or score fields", () => {
    const candidates = universe();
    const input = { date, profile: structuredClone(profile), candidates };
    const before = structuredClone(input);
    for (const key of ["intradayBars", "coverage", "pnl", "score"]) {
      Object.defineProperty(input, key, { get: () => { throw new Error(`Forbidden ${key} inspected`); } });
      for (const c of candidates) Object.defineProperty(c, key, { get: () => { throw new Error(`Forbidden ${key} inspected`); } });
    }
    deepFreeze(input);
    expect(selectV2CalibrationLiquiditySample(input).status).toBe("SELECTED");
    expect(input).toEqual(before);
  });
});
