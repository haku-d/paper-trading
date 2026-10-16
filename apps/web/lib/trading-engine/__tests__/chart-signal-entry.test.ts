import { describe, expect, it } from "vitest";
import { type Bar, type Quote } from "@/lib/market-data/types";
import { type TradeCandidateSignal } from "@/lib/trading-engine/trade-candidate-markers";
import {
  DEFAULT_TRADING_PROFILE,
  ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
} from "@/lib/trading-engine/trading-profile";
import {
  buildChartSignalAllocationPreview,
  buildSequentialChartSignalAllocationPreviews,
  classifyChartEntrySequence,
  evaluateChartSignalQuality,
  selectChartEntrySignal,
} from "../chart-signal-entry";

function bar(index: number): Bar {
  return {
    time: 1_700_000_000 + index * 120,
    open: 10,
    high: 10.5,
    low: 9.8,
    close: 10.2,
    volume: 100_000,
  };
}

function quote(overrides: Partial<Quote> = {}): Quote {
  return {
    symbol: "SHOP.TO",
    shortName: "SHOP.TO",
    longName: "SHOP.TO",
    price: 10.2,
    previousClose: 10,
    change: 0.2,
    changePercent: 2,
    open: 10,
    high: 10.5,
    low: 9.8,
    volume: 1_000_000,
    bidPrice: 10.19,
    askPrice: 10.21,
    currency: "CAD",
    exchange: "TOR",
    exchangeName: "Toronto",
    marketState: "REGULAR",
    updatedAt: "2026-01-15T15:00:00.000Z",
    ...overrides,
  };
}

function dailyBars(count = 20, volume = 1_000_000): Bar[] {
  return Array.from({ length: count }, (_, index) => ({ ...bar(index), time: Date.parse("2026-01-15T15:05:00Z") / 1000 - (count - index) * 86_400, volume }));
}

function quietBars(count: number, close = 12.69): Bar[] {
  return Array.from({ length: count }, (_, index) => ({
    time: 1_700_000_000 + index * 300,
    open: close,
    high: close + 0.01,
    low: close - 0.01,
    close,
    volume: 100_000,
  }));
}

function signal(overrides: Partial<TradeCandidateSignal> = {}): TradeCandidateSignal {
  return {
    id: "liquidity_sweep_displacement_bullish",
    direction: "in",
    time: bar(2).time,
    barIndex: 2,
    strength: "confirmed",
    confidence: 75,
    reasons: ["test signal"],
    evidence: { close: 10.2 },
    ...overrides,
  };
}

const bars = [bar(0), bar(1), bar(2)];

describe("selectChartEntrySignal", () => {
  it("skips when there are no chart signals", () => {
    expect(selectChartEntrySignal([], bars)).toEqual({ action: "SKIPPED", reason: "NO_CHART_SIGNAL" });
  });

  it("skips out-only signals", () => {
    const out = signal({ direction: "out", id: "fvg_retrace_bearish" });

    expect(selectChartEntrySignal([out], bars)).toEqual({ action: "SKIPPED", reason: "OUT_ONLY", signal: out });
  });

  it("skips watch-only entry signals by default", () => {
    const watch = signal({ strength: "watch" });

    expect(selectChartEntrySignal([watch], bars)).toEqual({ action: "SKIPPED", reason: "WATCH_ONLY", signal: watch });
  });

  it("requires the latest completed bar by default", () => {
    const stale = signal({ time: bar(1).time, barIndex: 1 });

    expect(selectChartEntrySignal([stale], bars)).toEqual({ action: "SKIPPED", reason: "STALE_SIGNAL", signal: stale });
  });

  it("fails closed when an out signal appears on the same bar", () => {
    const entry = signal();
    const exit = signal({ direction: "out", id: "fvg_retrace_bearish", confidence: 60 });

    expect(selectChartEntrySignal([entry, exit], bars)).toEqual({ action: "SKIPPED", reason: "OUT_SIGNAL_VETO", signal: exit });
  });

  it("suppresses entry when a newer out signal exists", () => {
    const entry = signal({ time: bar(1).time, barIndex: 1 });
    const exit = signal({ direction: "out", id: "fvg_retrace_bearish", time: bar(2).time, barIndex: 2 });

    expect(selectChartEntrySignal([entry, exit], bars)).toEqual({ action: "SKIPPED", reason: "OUT_SIGNAL_VETO", signal: exit });
  });

  it("selects the strongest latest-bar entry signal deterministically", () => {
    const lowerPriority = signal({ id: "fvg_retrace_bullish", strength: "strong", confidence: 70 });
    const higherPriority = signal({ id: "liquidity_sweep_displacement_bullish", strength: "strong", confidence: 70 });
    const weaker = signal({ id: "liquidity_sweep_fvg_bullish", strength: "confirmed", confidence: 99 });

    expect(selectChartEntrySignal([lowerPriority, weaker, higherPriority], bars)).toEqual({
      action: "SELECTED",
      signal: higherPriority,
    });
  });

  it("skips latest-bar entry signals that are disabled", () => {
    const disabled = signal({ id: "liquidity_sweep_fvg_bullish" });

    expect(selectChartEntrySignal([disabled], bars, { enabledEntrySignalIds: ["liquidity_sweep_displacement_bullish"] })).toEqual({
      action: "SKIPPED",
      reason: "UNMAPPED_SIGNAL",
      signal: disabled,
    });
  });
});

describe("evaluateChartSignalQuality", () => {
  const qualityInput = {
    signal: signal({ strength: "strong", confidence: 80 }),
    quote: quote(),
    bars: Array.from({ length: 35 }, (_, index) => ({ ...bar(index), time: Date.parse("2026-01-15T15:05:00Z") / 1000 - (35 - index) * 300 })),
    dailyBars: dailyBars(),
    entryPrice: 10.2,
    stopPrice: 9.8,
    targetPrice: 11.0,
    asOf: new Date("2026-01-15T15:05:00.000Z"),
  };

  it("passes a fresh confirmed chart signal with valid prices and liquidity", () => {
    const decision = evaluateChartSignalQuality(qualityInput);

    expect(decision.passed).toBe(true);
    expect(decision.rejectedReasons).toEqual([]);
    expect(decision.score).toBe(100);
  });

  it("accepts a v3 signal when required evidence passes every strategy gate", () => {
    const asOf = new Date("2026-01-15T15:05:00.000Z");
    const entryBars = Array.from({ length: 35 }, (_, index) => ({
      time: asOf.getTime() / 1000 - (35 - index) * 300,
      open: 10,
      high: index === 34 ? 10.25 : 10.1,
      low: 9.75,
      close: 10,
      volume: 100_000,
    }));
    const decision = evaluateChartSignalQuality({
      signal: signal({
        time: entryBars.at(-1)!.time,
        barIndex: entryBars.length - 1,
        evidence: { low: 9.5, patternLow: 9.5, vwap: 9.9, failedBreakout: false, signalPrice: 9.81 },
      }),
      quote: quote({ price: 10, bidPrice: 9.995, askPrice: 10.005, updatedAt: asOf.toISOString() }),
      bars: entryBars,
      dailyBars: dailyBars(),
      entryPrice: 10,
      stopPrice: 9.5,
      targetPrice: 11,
      asOf,
      entryInterval: "5m",
      profile: ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
    });

    expect(decision.rejectedReasons).toEqual([]);
    expect(decision.passed).toBe(true);
  });

  it("applies Ross v3 gates only to the v3 profile and rejects missing gate evidence", () => {
    const decision = evaluateChartSignalQuality({
      ...qualityInput,
      signal: signal({ id: "liquidity_sweep_bullish", strength: "strong", confidence: 80 }),
      quote: quote({ updatedAt: "2026-01-15T15:05:00.000Z" }),
      profile: ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
      entryInterval: "5m",
    });

    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toEqual(expect.arrayContaining([
      "MOMENTUM_SETUP_UNSUPPORTED",
      "MOMENTUM_VWAP_UNAVAILABLE",
      "MOMENTUM_BREAKOUT_STATUS_UNAVAILABLE",
    ]));
  });

  it("fails closed on stale quotes", () => {
    const decision = evaluateChartSignalQuality({
      ...qualityInput,
      quote: quote({ updatedAt: "2026-01-15T14:00:00.000Z" }),
    });

    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toContain("QUOTE_STALE_OR_INVALID");
  });

  it("fails closed on insufficient bars", () => {
    const decision = evaluateChartSignalQuality({ ...qualityInput, bars: [bar(0), bar(1)] });

    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toContain("INSUFFICIENT_BARS");
  });

  it("fails closed on invalid entry stop target geometry", () => {
    const decision = evaluateChartSignalQuality({ ...qualityInput, stopPrice: 10.3 });

    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toContain("INVALID_ENTRY_STOP_TARGET");
  });

  it("fails closed when stop distance is too tight versus ATR", () => {
    const decision = evaluateChartSignalQuality({
      ...qualityInput,
      stopPrice: 10.195,
      targetPrice: 10.28,
    });

    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toEqual(expect.arrayContaining([
      "STOP_DISTANCE_BELOW_MINIMUM",
      "STOP_DISTANCE_BELOW_MIN_ATR",
    ]));
    expect(decision.rejectedReasons).not.toContain("INVALID_ENTRY_STOP_TARGET");
  });

  it.each([
    [0.5 - 1e-6, "STOP_DISTANCE_BELOW_MIN_ATR"],
    [0.5, null],
    [0.5 + 1e-6, null],
    [2 - 1e-6, null],
    [2, null],
    [2 + 1e-6, "STOP_DISTANCE_ABOVE_MAX_ATR"],
  ] as const)("enforces inclusive stop ATR bounds at %s", (multiple, reason) => {
    const riskDistance = 0.7 * multiple;
    const decision = evaluateChartSignalQuality({ ...qualityInput, stopPrice: 10.2 - riskDistance, targetPrice: 10.2 + riskDistance * 2 });
    expect(decision.passed).toBe(reason === null);
    expect(decision.rejectedReasons).not.toContain("INVALID_ENTRY_STOP_TARGET");
    if (reason) expect(decision.rejectedReasons).toContain(reason);
    expect(decision.factors.find((item) => item.name === "planPrices")?.evidence).toMatchObject({
      atr14: expect.closeTo(0.7), riskDistance: expect.closeTo(riskDistance),
      rewardDistance: expect.closeTo(riskDistance * 2), stopAtrMultiple: expect.closeTo(multiple), rewardRisk: expect.closeTo(2),
    });
  });

  it("fails closed on missing ATR even when callers lower the bar minimum", () => {
    const decision = evaluateChartSignalQuality({ ...qualityInput, bars: qualityInput.bars.slice(-14), minBars: 3 });
    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toEqual(expect.arrayContaining(["ATR_UNAVAILABLE", "INSUFFICIENT_BARS"]));
    expect(decision.rejectedReasons).not.toContain("INVALID_ENTRY_STOP_TARGET");
  });

  it("fails closed on zero volatility and malformed bars", () => {
    const flatBars = qualityInput.bars.map((item) => ({ ...item, open: 10.2, high: 10.2, low: 10.2, close: 10.2 }));
    const invalidBars = qualityInput.bars.map((item, index) => index === 0 ? { ...item, high: 1 } : item);
    for (const bars of [flatBars, invalidBars]) {
      const decision = evaluateChartSignalQuality({ ...qualityInput, bars });
      expect(decision.passed).toBe(false);
      expect(decision.rejectedReasons).toContain("ATR_UNAVAILABLE");
    }
  });

  it.each([
    [{ stopPrice: 10.195, targetPrice: 11 }, "STOP_DISTANCE_BELOW_MINIMUM"],
    [{ stopPrice: 9.8, targetPrice: 10.215 }, "REWARD_DISTANCE_BELOW_MINIMUM"],
    [{ stopPrice: 9.8, targetPrice: 10.9 }, "REWARD_RISK_BELOW_MINIMUM"],
  ] as const)("distinguishes bracket policy failures from geometry: %s", (prices, reason) => {
    const decision = evaluateChartSignalQuality({ ...qualityInput, ...prices });
    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toContain(reason);
    expect(decision.rejectedReasons).not.toContain("INVALID_ENTRY_STOP_TARGET");
  });

  it("exposes valid ATR alongside invalid structural geometry", () => {
    const decision = evaluateChartSignalQuality({ ...qualityInput, stopPrice: 10.3 });
    expect(decision.rejectedReasons).toContain("INVALID_ENTRY_STOP_TARGET");
    expect(decision.rejectedReasons).not.toContain("ATR_UNAVAILABLE");
    expect(decision.factors.find((item) => item.name === "planPrices")?.evidence).toMatchObject({ atr14: expect.closeTo(0.7), rewardRisk: null, stopAtrMultiple: null });
  });

  it("fails closed when the signal is below autonomous threshold", () => {
    const decision = evaluateChartSignalQuality({ ...qualityInput, signal: signal({ strength: "watch", confidence: 95 }) });

    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toContain("SIGNAL_BELOW_THRESHOLD");
  });

  it("fails closed outside the configured entry session window", () => {
    const decision = evaluateChartSignalQuality({
      ...qualityInput,
      asOf: new Date("2026-09-30T18:55:00.000Z"),
      quote: quote({ updatedAt: "2026-09-30T18:55:00.000Z" }),
      profile: {
        ...DEFAULT_TRADING_PROFILE,
        session: { ...DEFAULT_TRADING_PROFILE.session, entryEndMinutes: 14 * 60 + 30 },
      },
    });

    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toContain("ENTRY_OUTSIDE_SESSION_WINDOW");
  });

  it.each([
    ["ATR below", 10.2, 0.7, 0.50, 1.00, false],
    ["ATR boundary", 10.2, 0.7, 0.525, 1.05, true],
    ["reward below", 10.2, 0.7, 0.525, 1.04, false],
    ["price below", 500, 0.02, 1.24, 2.48, false],
    ["price boundary", 500, 0.02, 1.25, 2.50, true],
  ] as const)("uses fresh data for late VWAP %s thresholds", (_, price, atr, risk, reward, passed) => {
    const asOf = new Date("2026-09-30T18:05:00Z");
    const bars = qualityInput.bars.map((item, index) => ({ ...item, time: asOf.getTime() / 1000 - (35 - index) * 300, open: price, high: price + atr / 2, low: price - atr / 2, close: price }));
    const decision = evaluateChartSignalQuality({
      ...qualityInput, signal: signal({ id: "fvg_retrace_bullish", strength: "strong", confidence: 80 }), bars,
      quote: quote({ price, bidPrice: price - 0.01, askPrice: price + 0.01, updatedAt: asOf.toISOString() }),
      asOf, entryPrice: price, stopPrice: price - risk, targetPrice: price + reward,
      profile: { ...DEFAULT_TRADING_PROFILE, mandate: { ...DEFAULT_TRADING_PROFILE.mandate, maxPriceCad: 1000 }, quality: { ...DEFAULT_TRADING_PROFILE.quality, maxStopAtrMultiple: 100 } },
    });
    expect(decision.passed).toBe(passed);
    expect(decision.rejectedReasons).not.toContain("INVALID_ENTRY_STOP_TARGET");
    if (!passed) expect(decision.rejectedReasons).toContain("LATE_VWAP_RECLAIM_DISTANCE_TOO_SMALL");
  });

  it("rejects late VWAP reclaims whose stop and target are too small for price and ATR", () => {
    const decision = evaluateChartSignalQuality({
      ...qualityInput,
      signal: signal({ id: "fvg_retrace_bullish", strength: "confirmed", confidence: 80 }),
      bars: quietBars(35, 12.69),
      quote: quote({ price: 12.69, bidPrice: 12.68, askPrice: 12.70, updatedAt: "2026-09-30T18:55:00.000Z" }),
      entryPrice: 12.69,
      stopPrice: 12.67,
      targetPrice: 12.75,
      asOf: new Date("2026-09-30T18:55:00.000Z"),
      profile: {
        ...DEFAULT_TRADING_PROFILE,
        session: { ...DEFAULT_TRADING_PROFILE.session, entryEndMinutes: 15 * 60 + 30 },
      },
    });

    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toContain("LATE_VWAP_RECLAIM_DISTANCE_TOO_SMALL");
  });

  it("scales late VWAP reclaim distance checks by symbol price instead of raw cents", () => {
    const decision = evaluateChartSignalQuality({
      ...qualityInput,
      signal: signal({ id: "fvg_retrace_bullish", strength: "confirmed", confidence: 80 }),
      bars: quietBars(35, 500),
      quote: quote({ price: 500, bidPrice: 499.99, askPrice: 500.01, updatedAt: "2026-09-30T18:05:00.000Z" }),
      entryPrice: 500,
      stopPrice: 499.97,
      targetPrice: 500.10,
      asOf: new Date("2026-09-30T18:05:00.000Z"),
      profile: {
        ...DEFAULT_TRADING_PROFILE,
        mandate: { ...DEFAULT_TRADING_PROFILE.mandate, maxPriceCad: 1000 },
        session: { ...DEFAULT_TRADING_PROFILE.session, entryEndMinutes: 15 * 60 + 30 },
      },
    });

    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toContain("LATE_VWAP_RECLAIM_DISTANCE_TOO_SMALL");
  });

  it.each([
    [undefined, null, false, "SPREAD_UNAVAILABLE"],
    ["LIVE", undefined, false, "SPREAD_UNAVAILABLE"],
    ["SANDBOX", null, true, null],
    ["PAPER", undefined, true, null],
  ] as const)("requires explicit eligible context %s for missing spreads", (executionContext, absent, passed, reason) => {
    const decision = evaluateChartSignalQuality({ ...qualityInput, executionContext, quote: quote({ bidPrice: absent, askPrice: absent }) });
    expect(decision.passed).toBe(passed);
    if (reason) expect(decision.rejectedReasons).toContain(reason);
    expect(decision.factors.find((item) => item.name === "spread")?.evidence).toMatchObject({ status: "MISSING", midpoint: null, spreadBps: null, missingSpreadAllowed: passed });
  });

  it.each(["SANDBOX", "PAPER"] as const)("requires profile allowance even in %s", (executionContext) => {
    const decision = evaluateChartSignalQuality({
      ...qualityInput, executionContext, quote: quote({ bidPrice: null, askPrice: undefined }),
      profile: { ...DEFAULT_TRADING_PROFILE, dataQuality: { ...DEFAULT_TRADING_PROFILE.dataQuality, allowMissingSpreadInSandbox: false } },
    });
    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toContain("SPREAD_UNAVAILABLE");
  });

  it.each([
    [10.21, 10.19], [undefined, 10.21], [10.19, null],
    [0, 10.21], [10.19, 0], [-1, 10.21], [10.19, -1],
    [NaN, 10.21], [10.19, NaN], [Infinity, Infinity], [-Infinity, 10.21],
  ] as const)("rejects malformed bid %s / ask %s even in sandbox", (bidPrice, askPrice) => {
    const decision = evaluateChartSignalQuality({ ...qualityInput, executionContext: "SANDBOX", quote: quote({ bidPrice, askPrice }) });
    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toContain("SPREAD_INVALID");
    expect(decision.rejectedReasons).not.toContain("SPREAD_UNAVAILABLE");
    expect(decision.factors.find((item) => item.name === "spread")?.evidence).toMatchObject({ status: "INVALID", missingSpreadAllowed: true });
  });

  it.each([75 - 1e-6, 75, 75 + 1e-6])("enforces valid spread boundary %s bps without context", (spread) => {
    const halfSpread = 10 * spread / 20_000;
    const decision = evaluateChartSignalQuality({ ...qualityInput, quote: quote({ bidPrice: 10 - halfSpread, askPrice: 10 + halfSpread }) });
    expect(decision.passed).toBe(spread <= 75);
    if (spread > 75) expect(decision.rejectedReasons).toContain("SPREAD_TOO_WIDE");
    expect(decision.factors.find((item) => item.name === "spread")?.evidence).toMatchObject({
      status: "VALID", bidPrice: 10 - halfSpread, askPrice: 10 + halfSpread, midpoint: 10, spreadBps: expect.closeTo(spread, 6), maxSpreadBps: 75, missingSpreadAllowed: false,
    });
  });

  it("preserves malformed non-finite bid/ask evidence through JSON persistence", () => {
    const decision = evaluateChartSignalQuality({ ...qualityInput, executionContext: "SANDBOX", quote: quote({ bidPrice: NaN, askPrice: Infinity }) });
    const persistedFactor = JSON.parse(JSON.stringify(decision.factors.find((item) => item.name === "spread")));
    expect(persistedFactor).toMatchObject({ reasons: ["SPREAD_INVALID"], evidence: { bidPrice: "NaN", askPrice: "Infinity", midpoint: null, spreadBps: null, status: "INVALID" } });
  });

  it("accepts locked positive spreads but rejects zero bid/ask", () => {
    expect(evaluateChartSignalQuality({ ...qualityInput, quote: quote({ bidPrice: 10.2, askPrice: 10.2 }) }).passed).toBe(true);
    expect(evaluateChartSignalQuality({ ...qualityInput, executionContext: "PAPER", quote: quote({ bidPrice: 0, askPrice: 0 }) }).rejectedReasons).toContain("SPREAD_INVALID");
  });

  it("requires daily history instead of treating omission as a liquidity pass", () => {
    const decision = evaluateChartSignalQuality({ ...qualityInput, dailyBars: undefined });
    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toEqual(["DAILY_HISTORY_UNAVAILABLE"]);
  });

  it("enforces median daily dollar volume independently of ADV and persists both measurements", () => {
    const decision = evaluateChartSignalQuality({ ...qualityInput, dailyBars: dailyBars(20, 400_000) });
    expect(decision.rejectedReasons).toEqual(["LIQUIDITY_BELOW_DOLLAR_VOLUME"]);
    expect(decision.factors.find((item) => item.name === "liquidity")?.evidence).toMatchObject({
      requiredCount: 20, historyCount: 20, windowCount: 20, advShares: 400_000,
      medianDollarVolumeCad: expect.closeTo(4_080_000), minMedianDollarVolumeCad: 5_000_000,
    });
  });

  it("fails closed on liquidity, spread, mandate price, and forced-exit cutoff violations", () => {
    const decision = evaluateChartSignalQuality({
      ...qualityInput,
      quote: quote({ bidPrice: 9.5, askPrice: 10.5, updatedAt: "2026-01-15T20:50:00.000Z" }),
      dailyBars: dailyBars(20, 10_000),
      entryPrice: 31,
      stopPrice: 30,
      targetPrice: 34,
      asOf: new Date("2026-01-15T20:51:00.000Z"),
    });

    expect(decision.passed).toBe(false);
    expect(decision.rejectedReasons).toEqual(expect.arrayContaining([
      "ENTRY_AFTER_FORCED_EXIT_CUTOFF",
      "LIQUIDITY_BELOW_ADV",
      "PRICE_OUTSIDE_MANDATE",
      "SPREAD_TOO_WIDE",
    ]));
  });
});

describe("buildChartSignalAllocationPreview", () => {
  function riskInput(overrides: Record<string, unknown> = {}) {
    return {
      candidate: {
        analysisId: "analysis-1",
        userId: "user-1",
        accountId: "acct-1",
        symbol: "SHOP.TO",
        strategyVersion: "chart-signal-v1",
        profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
        barTime: "2026-01-15T15:00:00.000Z",
        qualityPassed: true as const,
        score: 80,
      },
      account: { id: "acct-1", currency: "CAD" as const, equity: "100000.0000", cashAvailable: "100000.0000" },
      proposedTrade: {
        symbol: "SHOP.TO",
        direction: "long" as const,
        entryPrice: "10.0000",
        stopPrice: "9.5000",
        targetPrice: "11.0000",
        latestPrice: "10.0000",
        estimatedSlippageBps: 10,
      },
      portfolio: {
        openPositionCount: 0,
        openRiskAmount: "0.0000",
        grossExposureAmount: "0.0000",
        symbolExposureAmount: "0.0000",
        sectorExposureAmount: "0.0000",
        dayRealizedPnl: "0.0000",
        currentDrawdownPct: 0,
        consecutiveLosses: 0,
      },
      liquidity: { averageDailyVolumeShares: 1_000_000 },
      controls: { killSwitchActive: false, inputsStale: false },
      profile: DEFAULT_TRADING_PROFILE,
      asOf: "2026-01-15T15:00:00.000Z",
      ...overrides,
    };
  }

  it("previews approved quantity, risk amount, and buying power using risk sizing", () => {
    const preview = buildChartSignalAllocationPreview(riskInput());

    expect(preview).toMatchObject({
      outcome: "APPROVED",
      symbol: "SHOP.TO",
      approvedQty: "500",
      riskAmount: "250.0000",
      buyingPowerRequired: "5000.0000",
      reasonCodes: [],
    });
    expect(preview.buyingPowerPercentOfEquity).toBe(5);
  });

  it("returns risk rejection reasons without an allocation when limits are exhausted", () => {
    const preview = buildChartSignalAllocationPreview(riskInput({
      portfolio: {
        openPositionCount: 0,
        openRiskAmount: "1000.0000",
        grossExposureAmount: "0.0000",
        symbolExposureAmount: "0.0000",
        sectorExposureAmount: "0.0000",
        dayRealizedPnl: "0.0000",
        currentDrawdownPct: 0,
        consecutiveLosses: 0,
      },
    }));

    expect(preview.outcome).toBe("REJECTED");
    expect(preview.buyingPowerRequired).toBeNull();
    expect(preview.reasonCodes).toContain("RISK_OPEN_RISK_LIMIT_EXCEEDED");
  });

  it("previews multiple simultaneous signals in deterministic priority order", () => {
    const previews = buildSequentialChartSignalAllocationPreviews([
      { priority: 2, riskInput: riskInput({ candidate: { ...riskInput().candidate, symbol: "BNS.TO", score: 90 }, proposedTrade: { ...riskInput().proposedTrade, symbol: "BNS.TO" } }) },
      { priority: 1, riskInput: riskInput({ candidate: { ...riskInput().candidate, symbol: "SHOP.TO", score: 70 } }) },
    ]);

    expect(previews.map((preview) => preview.symbol)).toEqual(["SHOP.TO", "BNS.TO"]);
    expect(previews.map((preview) => preview.outcome)).toEqual(["APPROVED", "APPROVED"]);
    expect(previews[1].riskInput.portfolio.openRiskAmount).toBe("250.0000");
    expect(previews[1].riskInput.portfolio.grossExposureAmount).toBe("5000.0000");
  });

  it("recomputes later allocations after earlier buying power is reserved", () => {
    const first = riskInput({ account: { id: "acct-1", currency: "CAD" as const, equity: "100000.0000", cashAvailable: "8000.0000" } });
    const second = riskInput({
      account: { id: "acct-1", currency: "CAD" as const, equity: "100000.0000", cashAvailable: "8000.0000" },
      candidate: { ...riskInput().candidate, symbol: "BNS.TO" },
      proposedTrade: { ...riskInput().proposedTrade, symbol: "BNS.TO" },
    });

    const previews = buildSequentialChartSignalAllocationPreviews([
      { priority: 1, riskInput: first },
      { priority: 2, riskInput: second },
    ]);

    expect(previews[0]).toMatchObject({ outcome: "APPROVED", approvedQty: "500", buyingPowerRequired: "5000.0000" });
    expect(previews[1]).toMatchObject({ outcome: "APPROVED", approvedQty: "300", buyingPowerRequired: "3000.0000" });
    expect(previews[1].buyingPowerPercentOfEquity).toBe(3);
    expect(previews[1].riskInput.account.cashAvailable).toBe("3000.0000");
  });
});

describe("classifyChartEntrySequence", () => {
  it("allows a fresh signal while flat", () => {
    const entry = signal();

    expect(classifyChartEntrySequence(entry)).toMatchObject({ outcome: "ENTER", signal: entry });
  });

  it("blocks repeated entry while an entry is pending", () => {
    expect(classifyChartEntrySequence(signal(), { hasActiveEntryOrder: true })).toMatchObject({
      outcome: "ENTRY_ALREADY_PENDING",
    });
    expect(classifyChartEntrySequence(signal(), { hasActivePlan: true })).toMatchObject({
      outcome: "ENTRY_ALREADY_PENDING",
    });
  });

  it("blocks repeated entry while a position or trade is open", () => {
    expect(classifyChartEntrySequence(signal(), { hasOpenPosition: true })).toMatchObject({
      outcome: "PYRAMIDING_DISABLED",
    });
    expect(classifyChartEntrySequence(signal(), { hasOpenTrade: true })).toMatchObject({
      outcome: "PYRAMIDING_DISABLED",
    });
  });

  it("suppresses entry after a newer or same-time exit signal", () => {
    expect(classifyChartEntrySequence(signal(), { latestExitSignalTime: bar(2).time })).toMatchObject({
      outcome: "EXIT_INDICATED",
    });
    expect(classifyChartEntrySequence(signal(), { latestExitSignalTime: bar(3).time })).toMatchObject({
      outcome: "EXIT_INDICATED",
    });
  });

  it("allows entry when a newer in signal appears after an exit", () => {
    expect(classifyChartEntrySequence(signal({ time: bar(3).time }), { latestExitSignalTime: bar(2).time })).toMatchObject({
      outcome: "ENTER",
    });
  });

  it("blocks entry during cooldown", () => {
    expect(classifyChartEntrySequence(signal(), { inCooldown: true })).toMatchObject({ outcome: "COOLDOWN" });
  });
});
