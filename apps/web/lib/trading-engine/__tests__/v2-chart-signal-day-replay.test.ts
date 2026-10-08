import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const forbidden = vi.hoisted(() => vi.fn(() => { throw new Error("DB/cache access forbidden in replay"); }));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get: forbidden }) }));
vi.mock("@/lib/market-data/market-data-service", () => ({ marketDataService: new Proxy({}, { get: forbidden }) }));

import { buildV2ChartSignalDayReplay, resolveV2ReplayProfile, runV2ChartSignalReplayFromCli, type V2ChartSignalDayReplayInput } from "../v2-chart-signal-day-replay";
import { DEFAULT_TRADING_PROFILE_V2, DEFAULT_TRADING_PROFILE } from "../trading-profile";
import type { Bar, BarMeta } from "@/lib/market-data/types";
import type { TradeCandidateSignal } from "../trade-candidate-markers";
import * as scoreFeatures from "../v2-chart-features";
import * as barMachine from "../bar-state-machine";
import { calculateChartAtr14 } from "../chart-entry-volatility";
import { computeMomentumScore } from "../momentum-score";
import type { Quote } from "@/lib/market-data/types";

const productionScoreBuilder = scoreFeatures.buildV2ScoreInput;

const start = Date.parse("2026-09-14T13:30:00Z") / 1000;
function bars(count = 78): Bar[] {
  return Array.from({ length: count }, (_, i) => {
    const close = 10 + i * 0.01;
    return { time: start + i * 300, open: close - 0.02, close, high: close + 0.005, low: close - 0.05, volume: i === 24 ? 2_000_000 : 500_000 };
  });
}
function daily(): Bar[] {
  return Array.from({ length: 60 }, (_, i) => ({ time: start - (61 - i) * 86_400, open: 10, close: 10, high: 10.1, low: 9.9, volume: 1_000_000 }));
}
function barResponse(symbol: string, interval: string): { bars: Bar[]; meta: BarMeta } {
  return { bars: interval === "5m" ? bars() : daily(), meta: { symbol, currency: "CAD", exchange: "TOR", interval, range: "historical-period" } };
}
function signal(prefix: Bar[]): TradeCandidateSignal[] {
  if (prefix.length !== 25) return [];
  return [{ id: "momentum_breakout", direction: "in", time: prefix.at(-1)!.time, barIndex: prefix.length - 1, strength: "strong", confidence: 95, reasons: ["fixture"], evidence: {} }];
}
function input(overrides: Partial<V2ChartSignalDayReplayInput> = {}): V2ChartSignalDayReplayInput {
  return { profile: structuredClone(DEFAULT_TRADING_PROFILE_V2), symbol: "abc.to", date: "2026-09-14", initialBalance: "10000", intradayBars: bars(), benchmarkBars: bars(), dailyBars: daily(), benchmarkDailyBars: daily(), detectSignals: signal, slippageBps: 0, ...overrides };
}
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  expect(forbidden).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe("v2 chart replay: inherited production behavior", () => {
  it("preserves fractional ATR features and reports the inherited scorer mismatch without an adapter", () => {
    const prefix = bars(25);
    const features = productionScoreBuilder(signal(prefix)[0], prefix, { price: prefix.at(-1)!.close } as Quote);
    expect(features.atrPct).toBe(calculateChartAtr14(prefix)! / prefix.at(-1)!.close);
    expect(features.atrPct).toBeLessThan(0.35);
    expect(computeMomentumScore(features).ineligible).toBe(true);
    const result = buildV2ChartSignalDayReplay(input());
    expect(result.timeline[24].reasons).toContain("SCORE_INELIGIBLE");
    expect(result.trades).toHaveLength(0);
    expect(result.summary.pendingEntry).toBe(false);
    expect(result.assumptions.join(" ")).toContain("inherited mismatch");
    expect(forbidden).not.toHaveBeenCalled();
  });

  it("keeps unadapted detection, regime and gap diagnostics invariant to future candles", () => {
    const original = buildV2ChartSignalDayReplay(input());
    const changed = input();
    changed.intradayBars = changed.intradayBars.map((b, i) => i > 24 ? { ...b, open: 20, high: 21, low: 19, close: 20 } : b);
    changed.benchmarkBars = changed.benchmarkBars.map((b, i) => i > 24 ? { ...b, open: 2, high: 3, low: 1, close: 2 } : b);
    changed.dailyBars.push({ time: start, open: 999, high: 1000, low: 998, close: 999, volume: 1 });
    changed.benchmarkDailyBars.push({ time: start, open: 999, high: 1000, low: 998, close: 999, volume: 1 });
    expect(buildV2ChartSignalDayReplay(changed).timeline.slice(0, 25)).toEqual(original.timeline.slice(0, 25));
    expect(buildV2ChartSignalDayReplay(input({ intradayBars: bars(25), benchmarkBars: bars(25) })).timeline).toEqual(original.timeline.slice(0, 25));
    expect(original.timeline[24].gapBand).toBe("NORMAL");
    expect(original.timeline[24].gapPct).toBeCloseTo(-0.2);
    expect(forbidden).not.toHaveBeenCalled();
  });
});

describe("v2 replay mechanics with explicit test-only ATR fixtures (not production entry parity)", () => {
  beforeEach(() => {
    // Realistic candles cannot reach fills with the inherited fraction/points mismatch.
    // Supply ONLY the ATR score feature in percentage points to exercise real gates,
    // fills and exits. Production and the default replay do not apply this adapter.
    vi.spyOn(scoreFeatures, "buildV2ScoreInput").mockImplementation((...args) => {
      const features = productionScoreBuilder(...args);
      return { ...features, atrPct: features.atrPct === null ? null : features.atrPct * 100 };
    });
  });
  it("passes actual v2 gates with an explicit ATR fixture, fills next open and reconciles cash without DB/cache access", () => {
    const result = buildV2ChartSignalDayReplay(input());
    expect(result.timeline[24].decision).toBe("ENTRY_PENDING");
    expect(result.timeline[24].regime?.regime).toBe("SUPPORTIVE");
    expect(result.trades).toHaveLength(1);
    const trade = result.trades[0];
    expect(trade.entryAt).toBe(new Date((start + 25 * 300) * 1000).toISOString());
    expect(trade.entryPrice).toBe("10.23000000");
    expect(trade.exitReason).toBe("BAR_5_TIME_STOP");
    expect(new Decimal(trade.quantity).mul(new Decimal(trade.entryPrice).minus(trade.stopPrice)).lte(15)).toBe(true);
    expect(new Decimal(result.summary.endingCash).equals(new Decimal("10000").plus(result.summary.realizedPnl))).toBe(true);
    expect(result.summary.endingEquity).toBe(result.summary.endingCash);
    expect(() => JSON.stringify(result)).not.toThrow();
    expect(forbidden).not.toHaveBeenCalled();
  });

  it("rejects v1, incomplete v2 and unknown root/nested profile keys instead of merging defaults", () => {
    expect(() => buildV2ChartSignalDayReplay(input({ profile: DEFAULT_TRADING_PROFILE as never }))).toThrow();
    expect(() => buildV2ChartSignalDayReplay(input({ profile: { schemaVersion: "trading-profile.v2" } as never }))).toThrow();
    const p = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    expect(() => buildV2ChartSignalDayReplay(input({ profile: { ...p, typo: true } as never }))).toThrow(/Unknown profile field/);
    expect(() => buildV2ChartSignalDayReplay(input({ profile: { ...p, quality: { ...p.quality, minScroe: 3 } } as never }))).toThrow(/minScroe/);
  });

  it("is invariant to future symbol, benchmark and same-day/future daily candles", () => {
    const base = input();
    const original = buildV2ChartSignalDayReplay(base);
    const changed = input();
    changed.intradayBars = changed.intradayBars.map((b, i) => i > 25 ? { ...b, open: 20, high: 21, low: 19, close: 20 } : b);
    changed.benchmarkBars = changed.benchmarkBars.map((b, i) => i > 25 ? { ...b, open: 2, high: 3, low: 1, close: 2 } : b);
    const future = { time: start, open: 999, high: 1000, low: 998, close: 999, volume: 1 };
    changed.dailyBars.push(future, { ...future, time: start + 86_400 });
    changed.benchmarkDailyBars.push(future);
    expect(buildV2ChartSignalDayReplay(changed).timeline.slice(0, 26)).toEqual(original.timeline.slice(0, 26));
    const truncated = buildV2ChartSignalDayReplay(input({ intradayBars: bars(25), benchmarkBars: bars(25) }));
    expect(truncated.timeline).toEqual(original.timeline.slice(0, 25));
    expect(truncated.summary.pendingEntry).toBe(true);
  });

  it("runs real detection on each completed prefix, never the full future series", () => {
    const detect = vi.fn((prefix: Bar[]) => {
      expect(prefix.at(-1)!.time).toBe(start + (prefix.length - 1) * 300);
      return [];
    });
    const result = buildV2ChartSignalDayReplay(input({ detectSignals: detect }));
    expect(detect.mock.calls.map(([prefix]) => prefix.length)).toEqual(Array.from({ length: 78 }, (_, i) => i + 1));
    expect(result.trades).toHaveLength(0);
    expect(() => buildV2ChartSignalDayReplay(input({ detectSignals: undefined }))).not.toThrow();
    expect(forbidden).not.toHaveBeenCalled();
  });

  it("rejects a hostile benchmark with the production v2 gate", () => {
    const benchmark = bars().map((b, i) => ({ ...b, open: 10 - i * 0.02, close: 9.99 - i * 0.02, high: 10.01 - i * 0.02, low: 9.98 - i * 0.02 }));
    const result = buildV2ChartSignalDayReplay(input({ benchmarkBars: benchmark }));
    expect(result.timeline[24].reasons).toContain("REGIME_HOSTILE_NO_ENTRY");
    expect(result.trades).toHaveLength(0);
  });

  it("rejects insufficient v2 score and an excluded opening gap", () => {
    const p = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    p.quality.minScoreSupportive = 99;
    p.quality.minScoreNeutral = 100;
    expect(buildV2ChartSignalDayReplay(input({ profile: p })).timeline[24].reasons).toContain("REGIME_GATE_FAILED");
    const history = daily().map(b => ({ ...b, open: 8, high: 8.1, low: 7.9, close: 8 }));
    expect(buildV2ChartSignalDayReplay(input({ dailyBars: history })).timeline[24].reasons).toContain("GAP_EXCLUDED");
  });

  it("honors production missing-spread policy and historical spread fixtures", () => {
    const p = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    p.dataQuality.allowMissingSpreadInSandbox = false;
    expect(buildV2ChartSignalDayReplay(input({ profile: p })).timeline[24].reasons).toContain("SPREAD_UNAVAILABLE");
    const result = buildV2ChartSignalDayReplay(input({ spreads: [{ time: start + 24 * 300, bid: 10, ask: 10.4 }] }));
    expect(result.timeline[24].reasons).toContain("SPREAD_TOO_WIDE");
  });

  it("uses conservative stop-first fills when both bracket legs touch", () => {
    const data = bars();
    data[25] = { ...data[25], low: 10, high: 10.5 };
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data }));
    expect(result.trades[0].exitReason).toBe("PROTECTIVE_STOP_EXECUTED");
    expect(new Decimal(result.trades[0].exitPrice!).equals(result.trades[0].stopPrice)).toBe(true);
    expect(result.trades[0].entryAt).toBe(new Date((start + 25 * 300) * 1000).toISOString());
    expect(result.trades[0].exitAt).toBe(new Date((start + 26 * 300) * 1000).toISOString());
    expect(result.trades[0].exitTiming).toBe("INTRABAR_UNKNOWN");
    expect(result.timeline[25].decision).toBe("EXITED");
    expect(result.trades).toHaveLength(1);
  });

  it("fills a protective stop gap at the worse open rather than the stop", () => {
    const data = bars();
    data[26] = { ...data[26], open: 9.9, close: 9.95, high: 10, low: 9.8 };
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data }));
    expect(result.trades[0].exitReason).toBe("PROTECTIVE_STOP_EXECUTED");
    expect(result.trades[0].exitPrice).toBe("9.90000000");
    expect(result.trades[0].exitTiming).toBe("BAR_OPEN");
    expect(result.trades[0].exitAt).toBe(new Date((start + 26 * 300) * 1000).toISOString());
  });

  it("fills targets at the limit and includes commissions in net accounting", () => {
    const data = bars();
    data[25] = { ...data[25], high: 10.5 };
    const p = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    p.risk.commissionMin = 1;
    p.risk.commissionPerShare = 0.01;
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data, profile: p }));
    const trade = result.trades[0];
    expect(trade.exitReason).toBe("TARGET_REACHED");
    expect(new Decimal(trade.exitPrice!).equals(trade.targetPrice)).toBe(true);
    const expected = new Decimal(trade.exitPrice!).minus(trade.entryPrice).mul(trade.quantity).minus(trade.entryCommission).minus(trade.exitCommission!);
    expect(trade.realizedPnl).toBe(expected.toFixed(4));
    expect(result.summary.commissions).toBe(new Decimal(trade.entryCommission).plus(trade.exitCommission!).toFixed(4));
    expect(result.summary.endingCash).toBe(new Decimal(10000).plus(expected).toFixed(4));
  });

  it("rechecks fill risk and rejects an excessive next-open chase", () => {
    const data = bars();
    data[25] = { ...data[25], open: 10.34, high: 10.4, low: 10.3, close: 10.35 };
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data }));
    expect(result.timeline[25].reasons).toContain("RISK_GAP_LIMIT_EXCEEDED");
    expect(result.trades).toHaveLength(0);
  });

  it("blocks further entries after a configurable consecutive-loss lock", () => {
    const data = bars();
    data[25] = { ...data[25], low: 10 };
    const p = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    p.risk.consecutiveLossLockCount = 1;
    const detect = (prefix: Bar[]) => signal(prefix.length === 31 ? prefix.slice(6) : prefix).map(s => ({ ...s, time: prefix.at(-1)!.time, barIndex: prefix.length - 1 }));
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data, profile: p, detectSignals: detect }));
    expect(result.timeline[30].reasons).toContain("CONSECUTIVE_LOSS_HALTED");
    expect(result.trades).toHaveLength(1);
  });

  it("uses corporate-action fixtures through the production gate", () => {
    const result = buildV2ChartSignalDayReplay(input({ corpActionEvents: [{ id: "split", symbol: "ABC.TO", type: "STOCK_SPLIT_OR_CONSOLIDATION", eventDate: new Date("2026-09-11T13:30:00Z"), resolutionDate: null }] }));
    expect(result.timeline[24].reasons).toContain("CORP_ACTION_EXCLUDED");
    expect(result.trades).toHaveLength(0);
  });

  it("halts entries on the v2 daily-loss limit independently of consecutive losses", () => {
    const data = bars();
    data[25] = { ...data[25], low: 10 };
    const p = structuredClone(DEFAULT_TRADING_PROFILE_V2);
    p.risk.maxDailyLossPct = 0.01;
    p.risk.consecutiveLossLockCount = 0;
    const detect = (prefix: Bar[]) => signal(prefix.length === 31 ? prefix.slice(6) : prefix).map(s => ({ ...s, time: prefix.at(-1)!.time, barIndex: prefix.length - 1 }));
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data, profile: p, detectSignals: detect }));
    expect(result.timeline[30].reasons).toContain("DAILY_LOSS_HALTED");
    expect(result.timeline[30].reasons).not.toContain("CONSECUTIVE_LOSS_HALTED");
  });

  it("applies adverse market-fill slippage and accounts for open positions without synthetic liquidation", () => {
    const result = buildV2ChartSignalDayReplay(input({ slippageBps: 5, intradayBars: bars(26), benchmarkBars: bars(26) }));
    const trade = result.trades[0];
    expect(trade.entryPrice).toBe("10.23511500");
    expect(trade.exitAt).toBeNull();
    expect(result.summary.closedTrades).toBe(0);
    expect(new Decimal(result.summary.endingEquity).equals(new Decimal(result.summary.endingCash).plus(new Decimal(trade.quantity).mul("10.25")))).toBe(true);
    expect(new Decimal(result.summary.endingEquity).minus(10000).toFixed(4)).toBe(result.summary.unrealizedPnl);
  });

  it("forces an existing position out at the profile's session cutoff", () => {
    const data = bars();
    data[70].volume = 2_000_000;
    const detect = (prefix: Bar[]) => prefix.length === 71 ? [{ ...signal(bars(25))[0], time: prefix.at(-1)!.time, barIndex: prefix.length - 1 }] : [];
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data, detectSignals: detect }));
    expect(result.trades[0].exitReason).toBe("END_OF_DAY_FORCED_EXIT");
    expect(result.trades[0].exitAt).toBe("2026-09-14T19:30:00.000Z");
    expect(result.trades[0].exitTiming).toBe("BAR_CLOSE");
  });

  it("passes dimensionless MFE/MAE in R to the actual bar machine and exits Bar 2 for no progress", () => {
    const data = bars();
    data[25] = { ...data[25], open: 10.23, high: 10.235, low: 10.22, close: 10.225 };
    data[26] = { ...data[26], open: 10.225, high: 10.235, low: 10.22, close: 10.225 };
    const actionSpy = vi.spyOn(barMachine, "decideBarAction");
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: data }));
    const trade = result.trades[0];
    const r = Number(trade.entryPrice) - Number(trade.stopPrice);
    expect(actionSpy.mock.calls).toHaveLength(2);
    const first = actionSpy.mock.calls[0][0].tradeState;
    const second = actionSpy.mock.calls[1][0].tradeState;
    expect(first.currentBarIndex).toBe(1);
    expect(second.currentBarIndex).toBe(2);
    expect(second.mfeInR).toBeCloseTo((10.235 - 10.23) / r);
    expect(second.maeInR).toBeCloseTo((10.23 - 10.22) / r);
    expect(second.mfeInR).toBeLessThan(0.25);
    expect(actionSpy.mock.results[0].value.kind).toBe("HOLD");
    expect(trade.exitReason).toBe("BAR_2_NO_PROGRESS");
    expect(trade.exitTiming).toBe("BAR_CLOSE");
    expect(trade.entryAt).toBe(new Date((start + 25 * 300) * 1000).toISOString());
    expect(trade.exitAt).toBe(new Date((start + 27 * 300) * 1000).toISOString());
  });

  it("does not use the fill candle's high/low/volume to size a next-open entry", () => {
    const base = buildV2ChartSignalDayReplay(input());
    const changed = bars();
    changed[25] = { ...changed[25], high: 50, low: 1, close: 20, volume: 1 };
    const result = buildV2ChartSignalDayReplay(input({ intradayBars: changed }));
    const { entryAt, entryPrice, quantity, stopPrice, targetPrice } = base.trades[0];
    expect(result.trades[0]).toMatchObject({ entryAt, entryPrice, quantity, stopPrice, targetPrice });
    expect(result.timeline[24]).toEqual(base.timeline[24]);
    expect(result.trades[0].exitReason).toBe("PROTECTIVE_STOP_EXECUTED");
  });

  it("reports signed opening gap percentage points and production bands even without a signal", () => {
    for (const [close, band] of [[10, "NORMAL"], [9.6, "ELEVATED"], [8, "EXCLUDED"]] as const) {
      const history = daily().map(b => ({ ...b, open: close, close, high: close + 0.1, low: close - 0.1 }));
      const result = buildV2ChartSignalDayReplay(input({ dailyBars: history, detectSignals: () => [] }));
      for (const row of result.timeline) {
        expect(row.gapBand).toBe(band);
        expect(row.gapPct).toBeCloseTo((9.98 - close) / close * 100);
      }
    }
  });

  it("fails on missing/invalid history or intraday gaps", () => {
    expect(() => buildV2ChartSignalDayReplay(input({ dailyBars: [] }))).toThrow(/daily history/);
    expect(() => buildV2ChartSignalDayReplay(input({ benchmarkBars: [] }))).toThrow(/benchmark/);
    expect(() => buildV2ChartSignalDayReplay(input({ benchmarkDailyBars: daily().slice(0, 20) }))).toThrow(/benchmark daily history/);
    const data = bars(); data.splice(20, 1);
    expect(() => buildV2ChartSignalDayReplay(input({ intradayBars: data }))).toThrow(/non-contiguous/);
  });

  it("resolves DEFAULT, raw files and profile wrappers with strict validation", () => {
    expect(resolveV2ReplayProfile("DEFAULT")).toEqual(DEFAULT_TRADING_PROFILE_V2);
    const cwd = mkdtempSync(join(tmpdir(), "v2-replay-"));
    try {
      writeFileSync(join(cwd, "raw.json"), JSON.stringify(DEFAULT_TRADING_PROFILE_V2));
      writeFileSync(join(cwd, "wrapper.json"), JSON.stringify({ profile: DEFAULT_TRADING_PROFILE_V2 }));
      writeFileSync(join(cwd, "v1.json"), JSON.stringify(DEFAULT_TRADING_PROFILE));
      expect(resolveV2ReplayProfile("raw.json", cwd)).toEqual(DEFAULT_TRADING_PROFILE_V2);
      expect(resolveV2ReplayProfile("wrapper.json", cwd)).toEqual(DEFAULT_TRADING_PROFILE_V2);
      expect(() => resolveV2ReplayProfile("v1.json", cwd)).toThrow();
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  it("requires a .TO TSX symbol for core fixtures and before CLI fetching", async () => {
    const getBarsForPeriod = vi.fn(async (symbol: string, interval: string) => barResponse(symbol, interval));
    for (const symbol of ["AAPL", "ABC.V", "ABC.TO,AAPL", ".TO", ""]) {
      expect(() => buildV2ChartSignalDayReplay(input({ symbol }))).toThrow(/TSX symbol ending in \.TO/);
      await expect(runV2ChartSignalReplayFromCli({ profile: "DEFAULT", symbol, date: "2026-09-14", balance: "10000" }, { getBarsForPeriod, now: new Date("2026-09-15T00:00:00Z") })).rejects.toThrow(/TSX symbol ending in \.TO/);
    }
    expect(getBarsForPeriod).not.toHaveBeenCalled();
    expect(buildV2ChartSignalDayReplay(input()).assumptions.join(" ")).toContain("caller-trusted and assumed CAD/Toronto");
  });

  it.each([0, 1, 2, 3])("fails closed on invalid or missing metadata for response %i (all four streams)", async (badIndex) => {
    const cases: { override: Partial<BarMeta> | null; error: RegExp }[] = [
      { override: { currency: "USD" }, error: /expected currency CAD/ },
      { override: { exchange: "NYQ" }, error: /expected Toronto venue/ },
      { override: null, error: /Missing bar metadata/ },
      { override: { symbol: "OTHER.TO" }, error: /symbol mismatch/ },
      { override: { interval: "2m" }, error: /expected interval/ },
    ];
    for (const { override, error } of cases) {
      let index = 0;
      const getBarsForPeriod = vi.fn(async (symbol: string, interval: string) => {
        const response = barResponse(symbol, interval);
        if (index++ === badIndex) {
          if (override === null) Reflect.deleteProperty(response, "meta"); // Malformed provider response despite its declared type.
          else response.meta = { ...response.meta, ...override };
        }
        return response;
      });
      await expect(runV2ChartSignalReplayFromCli({ profile: "DEFAULT", symbol: "abc.to", date: "2026-09-14", balance: "10000" }, { getBarsForPeriod, now: new Date("2026-09-15T00:00:00Z") })).rejects.toThrow(error);
      expect(getBarsForPeriod).toHaveBeenCalledTimes(4);
    }
  });

  it.each(["TOR", "TSX", "XTSE"])("accepts CAD metadata with venue %s and exact normalized symbols", async (exchange) => {
    const getBarsForPeriod = vi.fn(async (symbol: string, interval: string) => {
      const response = barResponse(symbol, interval);
      response.meta = { ...response.meta, exchange, symbol: ` ${symbol.toLowerCase()} ` };
      return response;
    });
    const result = await runV2ChartSignalReplayFromCli({ profile: "DEFAULT", symbol: " abc.to ", date: "2026-09-14", balance: "10000" }, { getBarsForPeriod, now: new Date("2026-09-15T00:00:00Z") });
    expect(result.run.symbol).toBe("ABC.TO");
    expect(result.run.benchmarkSymbol).toBe("XIU.TO");
  });

  it("CLI loads only bounded historical symbol/benchmark 5m and >=3mo daily periods", async () => {
    const getBarsForPeriod = vi.fn(async (symbol: string, interval: string) => barResponse(symbol, interval));
    const result = await runV2ChartSignalReplayFromCli({ profile: "DEFAULT", symbol: "abc.to", date: "2026-09-14", balance: "10000" }, { getBarsForPeriod, now: new Date("2026-09-15T00:00:00Z") });
    expect(result.run.symbol).toBe("ABC.TO");
    expect(getBarsForPeriod).toHaveBeenCalledTimes(4);
    for (const call of getBarsForPeriod.mock.calls as unknown as [string, string, number, number][]) {
      expect(call[3]).toBeLessThanOrEqual(start + 6.5 * 3600);
      expect(call[2]).toBeLessThan(call[3]);
      if (call[1] === "1d") expect(call[3] - call[2]).toBeGreaterThanOrEqual(90 * 86_400);
    }
    expect(forbidden).not.toHaveBeenCalled();
    await expect(runV2ChartSignalReplayFromCli({ profile: "DEFAULT", symbol: "ABC.TO", date: "2026-09-14", balance: "10000" }, { getBarsForPeriod: async (symbol, interval) => ({ ...barResponse(symbol, interval), bars: [] }), now: new Date("2026-09-15T00:00:00Z") })).rejects.toThrow(/Missing/);
    await expect(runV2ChartSignalReplayFromCli({ profile: "DEFAULT", symbol: "ABC.TO", date: "2026-09-14", balance: "10000" }, { getBarsForPeriod, now: new Date("2026-09-14T15:00:00Z") })).rejects.toThrow(/completed historical session/);
  });
});
