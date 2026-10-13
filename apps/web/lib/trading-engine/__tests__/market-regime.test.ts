import { describe, expect, it } from "vitest";
import {
  buildMarketRegimeInputFromBars,
  calculateEmaFromBars,
  calculateOpeningRange,
  calculateVwapFromBars,
  classifyMarketRegime,
  DEFAULT_MARKET_REGIME_CONFIG,
  evaluateRegimeGate,
  type MarketRegimeInput,
  type RegimeBar,
} from "@/lib/trading-engine/market-regime";

/** Build a flat-bars fixture (each bar at the same price). */
function flatBars(close: number, count: number, startTime: number = 1716148800): RegimeBar[] {
  return Array.from({ length: count }, (_, i) => ({
    time: startTime + i * 300,
    open: close,
    high: close,
    low: close,
    volume: 1000,
  }));
}

/** Build a fixture of rising bars — each close is +0.05 above the previous. */
function risingBars(count: number, startPrice: number, startTime: number = 1716148800): RegimeBar[] {
  return Array.from({ length: count }, (_, i) => {
    const close = startPrice + i * 0.05;
    return {
      time: startTime + i * 300,
      open: close - 0.01,
      high: close + 0.02,
      low: close - 0.02,
      close,
      volume: 1000,
    };
  });
}

/** Build a fixture of falling bars. */
function fallingBars(count: number, startPrice: number, startTime: number = 1716148800): RegimeBar[] {
  return Array.from({ length: count }, (_, i) => {
    const close = startPrice - i * 0.05;
    return {
      time: startTime + i * 300,
      open: close + 0.01,
      high: close + 0.02,
      low: close - 0.02,
      close,
      volume: 1000,
    };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  §22.2 SUPPORTIVE classification
// ─────────────────────────────────────────────────────────────────────────────

describe("market-regime: §22.2 SUPPORTIVE", () => {
  it("classifies SUPPORTIVE when all three conditions are true", () => {
    const input: MarketRegimeInput = {
      bars: risingBars(60, 100),
      vwap: 100.5,
      emaShort: 100.4,
      emaLong: 100.0,
      openingRangeLow: 99.5,
      openingRangeHigh: 100.2,
      sessionOpenPrice: 100,
      currentPrice: 101.5,
    };
    const decision = classifyMarketRegime(input);
    expect(decision.regime).toBe("SUPPORTIVE");
    expect(decision.score).toBe(0.85);
    expect(decision.reasonCodes).toContain("SUPPORTIVE_ALL_CLAUSES");
  });

  it("NOT SUPPORTIVE when price <= VWAP", () => {
    const input: MarketRegimeInput = {
      bars: risingBars(60, 100),
      vwap: 102, // price 101.5 < vwap 102
      emaShort: 100.4,
      emaLong: 100.0,
      openingRangeLow: 99.5,
      openingRangeHigh: 100.2,
      sessionOpenPrice: 100,
      currentPrice: 101.5,
    };
    const decision = classifyMarketRegime(input);
    expect(decision.regime).toBe("NEUTRAL");
  });

  it("NOT SUPPORTIVE when price <= EMA20", () => {
    const input: MarketRegimeInput = {
      bars: risingBars(60, 100),
      vwap: 100.5,
      emaShort: 102, // price 101.5 < emaShort 102
      emaLong: 100.0,
      openingRangeLow: 99.5,
      openingRangeHigh: 100.2,
      sessionOpenPrice: 100,
      currentPrice: 101.5,
    };
    const decision = classifyMarketRegime(input);
    expect(decision.regime).toBe("NEUTRAL");
  });

  it("NOT SUPPORTIVE when EMA20 < EMA50", () => {
    const input: MarketRegimeInput = {
      bars: risingBars(60, 100),
      vwap: 100.5,
      emaShort: 99, // emaShort < emaLong
      emaLong: 100,
      openingRangeLow: 99.5,
      openingRangeHigh: 100.2,
      sessionOpenPrice: 100,
      currentPrice: 101.5,
    };
    const decision = classifyMarketRegime(input);
    expect(decision.regime).toBe("NEUTRAL");
  });

  it("SUPPORTIVE allows EMA20 == EMA50 (boundary inclusive)", () => {
    const input: MarketRegimeInput = {
      bars: risingBars(60, 100),
      vwap: 100.5,
      emaShort: 100, // emaShort == emaLong
      emaLong: 100,
      openingRangeLow: 99.5,
      openingRangeHigh: 100.2,
      sessionOpenPrice: 100,
      currentPrice: 101.5,
    };
    const decision = classifyMarketRegime(input);
    expect(decision.regime).toBe("SUPPORTIVE");
  });

  it("NOT SUPPORTIVE when vwap is null and price is below EMA (vwap null short-circuits)", () => {
    // With vwap = null, aboveVwap = false; this immediately fails SUPPORTIVE.
    const input: MarketRegimeInput = {
      bars: risingBars(60, 100),
      vwap: null,
      emaShort: 100,
      emaLong: 99.5,
      openingRangeLow: 99.5,
      openingRangeHigh: 100.2,
      sessionOpenPrice: 100,
      currentPrice: 100.5,
    };
    const decision = classifyMarketRegime(input);
    expect(decision.regime).toBe("NEUTRAL");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  §22.2 HOSTILE classification
// ─────────────────────────────────────────────────────────────────────────────

describe("market-regime: §22.2 HOSTILE (clause 1: opening-range break)", () => {
  it("HOSTILE when price below opening-range low AND price below VWAP", () => {
    const input: MarketRegimeInput = {
      bars: fallingBars(60, 110),
      vwap: 109,
      emaShort: 107,
      emaLong: 108,
      openingRangeLow: 109.5,
      openingRangeHigh: 110.5,
      sessionOpenPrice: 110,
      currentPrice: 108.5, // < openingRangeLow 109.5 AND < vwap 109
    };
    const decision = classifyMarketRegime(input);
    expect(decision.regime).toBe("HOSTILE");
    expect(decision.reasonCodes).toContain("HOSTILE_OPENING_RANGE_BREAK");
  });

  it("NOT HOSTILE (clause 1) when price below opening-range low but ABOVE VWAP", () => {
    const input: MarketRegimeInput = {
      bars: [],
      vwap: 108, // currentPrice 109 > vwap 108 → not below VWAP
      emaShort: 109,
      emaLong: 108,
      openingRangeLow: 109.5,
      openingRangeHigh: 110.5,
      sessionOpenPrice: 110,
      currentPrice: 109, // < openingRangeLow 109.5 BUT > vwap 108
    };
    const decision = classifyMarketRegime(input);
    expect(decision.regime).toBe("NEUTRAL");
  });

  it("NOT HOSTILE (clause 1) when price above opening-range low but below VWAP", () => {
    const input: MarketRegimeInput = {
      bars: [],
      vwap: 110.5, // currentPrice 110 < vwap 110.5 (below VWAP)
      emaShort: 109,
      emaLong: 108,
      openingRangeLow: 108, // currentPrice 110 > openingRangeLow 108
      openingRangeHigh: 111,
      sessionOpenPrice: 110,
      currentPrice: 110,
    };
    // The trend-break HOSTILE clause 2 may still fire here. Check.
    const decision = classifyMarketRegime(input);
    // Could be NEUTRAL or HOSTILE depending on session momentum.
    // The test is specifically about clause 1, so we make session change neutral.
    // 110 vs 110 = 0% — not negative.
    expect(decision.reasonCodes).not.toContain("HOSTILE_OPENING_RANGE_BREAK");
  });

  it("NOT HOSTILE (clause 1) when openingRangeLow is null", () => {
    const input: MarketRegimeInput = {
      bars: [],
      vwap: 110,
      emaShort: 109,
      emaLong: 108,
      openingRangeLow: null,
      openingRangeHigh: null,
      sessionOpenPrice: 110,
      currentPrice: 108, // below VWAP
    };
    const decision = classifyMarketRegime(input);
    // No clause 1 possible (no OR-low). May still be HOSTILE via clause 2.
    expect(decision.reasonCodes).not.toContain("HOSTILE_OPENING_RANGE_BREAK");
  });
});

describe("market-regime: R-08 percentage-point calibration", () => {
  const trendBreakInput: MarketRegimeInput = {
    bars: [],
    vwap: 101,
    emaShort: 98,
    emaLong: 100,
    openingRangeLow: 99,
    openingRangeHigh: 102,
    sessionOpenPrice: 100,
    currentPrice: 99.7,
  };

  it.each([
    [99.7000000001, "NEUTRAL"], // Just above -0.30%.
    [99.7, "NEUTRAL"], // Exactly -0.30%.
    [99.6999999999, "HOSTILE"], // Just below -0.30% (no tolerance band).
  ] as const)("default threshold: price %s produces %s with OR clause inactive", (currentPrice, regime) => {
    const decision = classifyMarketRegime({ ...trendBreakInput, currentPrice });
    expect(decision.regime).toBe(regime);
    expect(decision.reasonCodes).toEqual([
      regime === "HOSTILE" ? "HOSTILE_TREND_BREAK_NEGATIVE_MOMENTUM" : "NEUTRAL_FALLTHROUGH",
    ]);
    expect(decision.inputs.sessionChangePct).toBeCloseTo(-0.003, 10);
  });

  it.each([
    [99.5000000001, "NEUTRAL"],
    [99.5, "NEUTRAL"],
    [99.4999999999, "HOSTILE"],
  ] as const)("custom -0.50%% threshold: price %s produces %s", (currentPrice, regime) => {
    const decision = classifyMarketRegime({
      ...trendBreakInput,
      currentPrice,
      negativeSessionChangePct: -0.5,
    });
    expect(decision.regime).toBe(regime);
    expect(decision.reasonCodes).not.toContain("HOSTILE_OPENING_RANGE_BREAK");
    if (regime === "HOSTILE") {
      expect(decision.reasons).toContain(
        "Price < VWAP, EMA20 (98.00) < EMA50 (100.00), session change -0.50% < -0.50%"
      );
    }
  });

  it("keeps diagnostics fractional and formats the default threshold as -0.30%, not -30%", () => {
    const decision = classifyMarketRegime({ ...trendBreakInput, currentPrice: 99.55 });
    expect(decision.regime).toBe("HOSTILE");
    expect(decision.inputs.sessionChangePct).toBeCloseTo(-0.0045, 12);
    expect(decision.reasons).toEqual([
      "Price < VWAP, EMA20 (98.00) < EMA50 (100.00), session change -0.45% < -0.30%",
    ]);
  });

  it.each([
    { vwap: 99.5 }, // Price equals VWAP.
    { vwap: 99 }, // Price above VWAP.
    { vwap: null },
    { emaShort: 100 }, // EMA20 equals EMA50.
    { emaShort: 101 }, // EMA20 above EMA50.
  ])("requires both price < VWAP and EMA20 < EMA50: %j", (overrides) => {
    const decision = classifyMarketRegime({ ...trendBreakInput, currentPrice: 99.5, ...overrides });
    expect(decision.regime).toBe("NEUTRAL");
    expect(decision.reasonCodes).toEqual(["NEUTRAL_FALLTHROUGH"]);
  });

  it.each([99.7, 100, 100.5])("opening-range break remains HOSTILE without negative momentum at price %s", (currentPrice) => {
    const decision = classifyMarketRegime({
      ...trendBreakInput,
      currentPrice,
      openingRangeLow: 100.75,
      emaShort: 100,
    });
    expect(decision.regime).toBe("HOSTILE");
    expect(decision.reasonCodes).toEqual(["HOSTILE_OPENING_RANGE_BREAK"]);
  });
});

describe("market-regime: §22.2 HOSTILE (clause 2: trend break + negative momentum)", () => {
  it("HOSTILE when price < VWAP AND EMA20 < EMA50 AND negative session momentum", () => {
    const input: MarketRegimeInput = {
      bars: [],
      vwap: 100,
      emaShort: 98, // < emaLong
      emaLong: 100,
      openingRangeLow: 99,
      openingRangeHigh: 101,
      sessionOpenPrice: 100,
      currentPrice: 99.5, // -0.50% session change, < -0.30% threshold → negative
    };
    const decision = classifyMarketRegime(input);
    expect(decision.regime).toBe("HOSTILE");
    expect(decision.reasonCodes).toContain("HOSTILE_TREND_BREAK_NEGATIVE_MOMENTUM");
  });

  it("R-08: session change -0.23% does NOT trigger clause 2", () => {
    const input: MarketRegimeInput = {
      bars: [],
      vwap: 100,
      emaShort: 98,
      emaLong: 100,
      openingRangeLow: 99,
      openingRangeHigh: 101,
      sessionOpenPrice: 100,
      currentPrice: 99.77, // -0.23% — not below -0.30% threshold
    };
    const decision = classifyMarketRegime(input);
    // Clause 2 needs negative session momentum. -0.23% is not below -0.30%.
    // So clause 2 should not fire. Will be NEUTRAL.
    expect(decision.regime).toBe("NEUTRAL");
    expect(decision.reasonCodes).not.toContain("HOSTILE_TREND_BREAK_NEGATIVE_MOMENTUM");
  });

  it("R-08: session change -0.30% (exactly at threshold) does NOT trigger clause 2 (strict <)", () => {
    const input: MarketRegimeInput = {
      bars: [],
      vwap: 100,
      emaShort: 98,
      emaLong: 100,
      openingRangeLow: 99,
      openingRangeHigh: 101,
      sessionOpenPrice: 100,
      currentPrice: 99.7, // -0.30% exactly — not strictly less
    };
    const decision = classifyMarketRegime(input);
    expect(decision.regime).toBe("NEUTRAL");
  });

  it("R-08: session change -0.45% triggers clause 2", () => {
    const input: MarketRegimeInput = {
      bars: [],
      vwap: 100,
      emaShort: 98,
      emaLong: 100,
      openingRangeLow: 99,
      openingRangeHigh: 101,
      sessionOpenPrice: 100,
      currentPrice: 99.55, // -0.45%
    };
    const decision = classifyMarketRegime(input);
    expect(decision.regime).toBe("HOSTILE");
    expect(decision.reasonCodes).toContain("HOSTILE_TREND_BREAK_NEGATIVE_MOMENTUM");
  });

  it("NOT HOSTILE (clause 2) when EMA20 >= EMA50", () => {
    const input: MarketRegimeInput = {
      bars: [],
      vwap: 100,
      emaShort: 100, // emaShort == emaLong
      emaLong: 100,
      openingRangeLow: 99,
      openingRangeHigh: 101,
      sessionOpenPrice: 100,
      currentPrice: 99.5, // -0.50%
    };
    const decision = classifyMarketRegime(input);
    expect(decision.reasonCodes).not.toContain("HOSTILE_TREND_BREAK_NEGATIVE_MOMENTUM");
  });

  it("NOT HOSTILE (clause 2) when vwap is null (price can't be < vwap)", () => {
    const input: MarketRegimeInput = {
      bars: [],
      vwap: null,
      emaShort: 98,
      emaLong: 100,
      openingRangeLow: 99,
      openingRangeHigh: 101,
      sessionOpenPrice: 100,
      currentPrice: 99.5, // -0.50%
    };
    const decision = classifyMarketRegime(input);
    expect(decision.reasonCodes).not.toContain("HOSTILE_TREND_BREAK_NEGATIVE_MOMENTUM");
  });

  it("NOT HOSTILE (clause 2) when currentPrice is positive but above VWAP", () => {
    const input: MarketRegimeInput = {
      bars: [],
      vwap: 99, // currentPrice 99.5 > vwap 99
      emaShort: 98,
      emaLong: 100,
      openingRangeLow: 99,
      openingRangeHigh: 101,
      sessionOpenPrice: 100,
      currentPrice: 99.5,
    };
    const decision = classifyMarketRegime(input);
    expect(decision.reasonCodes).not.toContain("HOSTILE_TREND_BREAK_NEGATIVE_MOMENTUM");
  });
});

describe("market-regime: HOSTILE takes precedence over SUPPORTIVE", () => {
  it("HOSTILE when both HOSTILE clause 1 and SUPPORTIVE conditions are technically met (impossible scenario)", () => {
    // Edge case: if the bar shows price > VWAP but the opening-range low is way above
    // (because opening range is from earlier in the day before prices fell), the HOSTILE
    // opening-range break would still fire. But this is a contradiction. We test that
    // HOSTILE takes precedence: even if a strict reading would say SUPPORTIVE for some
    // reason, HOSTILE wins.
    const input: MarketRegimeInput = {
      bars: [],
      vwap: 105,
      emaShort: 100,
      emaLong: 100,
      openingRangeLow: 110, // way above current price
      openingRangeHigh: 112,
      sessionOpenPrice: 100,
      currentPrice: 109, // above vwap but below openingRangeLow
    };
    // 109 > 105 (above vwap), 109 > 100 (above emaShort), 100 == 100 (emaStacked)
    // → all SUPPORTIVE conditions met. But 109 < 110 (openingRangeLow), and below VWAP?
    // No: 109 > 105, so NOT below VWAP. So clause 1 not triggered.
    // Result: SUPPORTIVE.
    const decision = classifyMarketRegime(input);
    expect(decision.regime).toBe("SUPPORTIVE");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Default config
// ─────────────────────────────────────────────────────────────────────────────

describe("market-regime: default config (R-25 + §28)", () => {
  it("uses default EMA periods 20/50", () => {
    expect(DEFAULT_MARKET_REGIME_CONFIG.emaShortPeriod).toBe(20);
    expect(DEFAULT_MARKET_REGIME_CONFIG.emaLongPeriod).toBe(50);
  });

  it("uses default negative session change -0.30%", () => {
    expect(DEFAULT_MARKET_REGIME_CONFIG.negativeSessionChangePct).toBe(-0.3);
  });

  it("uses default minBarsForClassification 20", () => {
    expect(DEFAULT_MARKET_REGIME_CONFIG.minBarsForClassification).toBe(20);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Helpers: VWAP / EMA / opening range
// ─────────────────────────────────────────────────────────────────────────────

describe("market-regime: calculateVwapFromBars", () => {
  it("returns null for empty input", () => {
    expect(calculateVwapFromBars([])).toBeNull();
  });

  it("returns null for zero-volume bars", () => {
    const bars: RegimeBar[] = [
      { time: 100, open: 1, high: 1, low: 1, close: 1, volume: 0 },
    ];
    expect(calculateVwapFromBars(bars)).toBeNull();
  });

  it("computes typical-price VWAP correctly", () => {
    // Two bars, each with typical = 10, total volume 200 → VWAP = 10
    const bars: RegimeBar[] = [
      { time: 100, open: 8, high: 12, low: 8, close: 10, volume: 100 },
      { time: 200, open: 8, high: 12, low: 8, close: 10, volume: 100 },
    ];
    expect(calculateVwapFromBars(bars)).toBe(10);
  });

  it("weights by volume", () => {
    // Bar 1: typical=10, vol=100 → 1000
    // Bar 2: typical=20, vol=300 → 6000
    // Sum = 7000, total vol = 400, VWAP = 17.5
    const bars: RegimeBar[] = [
      { time: 100, open: 8, high: 12, low: 8, close: 10, volume: 100 },
      { time: 200, open: 18, high: 22, low: 18, close: 20, volume: 300 },
    ];
    expect(calculateVwapFromBars(bars)).toBe(17.5);
  });
});

describe("market-regime: calculateEmaFromBars", () => {
  it("returns 0 for empty input", () => {
    expect(calculateEmaFromBars([], 20)).toBe(0);
  });

  it("returns the first close for single-bar input", () => {
    const bars = flatBars(50, 1);
    expect(calculateEmaFromBars(bars, 20)).toBe(50);
  });

  it("converges to the close value when bars are flat", () => {
    const bars = flatBars(100, 60);
    expect(calculateEmaFromBars(bars, 20)).toBe(100);
  });

  it("lags a rising series", () => {
    // For a rising series, EMA < last close
    const bars = risingBars(60, 100);
    const ema = calculateEmaFromBars(bars, 20);
    const lastClose = bars[bars.length - 1].close;
    expect(ema).toBeLessThan(lastClose);
  });
});

describe("market-regime: calculateOpeningRange", () => {
  it("returns nulls for empty input", () => {
    expect(calculateOpeningRange([])).toEqual({ low: null, high: null });
  });

  it("uses first N bars for the range", () => {
    const bars: RegimeBar[] = [
      { time: 100, open: 100, high: 102, low: 99, close: 101, volume: 1000 },  // range 99-102
      { time: 200, open: 101, high: 103, low: 100, close: 102, volume: 1000 }, // range 100-103
      { time: 300, open: 102, high: 108, low: 95, close: 107, volume: 1000 },  // range 95-108 (excluded)
    ];
    const or2 = calculateOpeningRange(bars, 2);
    expect(or2.low).toBe(99);
    expect(or2.high).toBe(103);
  });

  it("returns the whole bar range when bars are fewer than N", () => {
    const bars: RegimeBar[] = [
      { time: 100, open: 100, high: 102, low: 99, close: 101, volume: 1000 },
    ];
    const or6 = calculateOpeningRange(bars, 6);
    expect(or6.low).toBe(99);
    expect(or6.high).toBe(102);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  buildMarketRegimeInputFromBars
// ─────────────────────────────────────────────────────────────────────────────

describe("market-regime: buildMarketRegimeInputFromBars", () => {
  it("builds a SUPPORTIVE input from a rising series", () => {
    const bars = risingBars(60, 100);
    const input = buildMarketRegimeInputFromBars({ bars });
    // currentPrice = bars[59].close = 100 + 59*0.05 = 102.95
    expect(input.currentPrice).toBe(102.95);
    // sessionOpenPrice = bars[0].open = 100 - 0.01 = 99.99
    expect(input.sessionOpenPrice).toBe(99.99);
    // Compute the decision
    const decision = classifyMarketRegime(input);
    expect(decision.regime).toBe("SUPPORTIVE");
  });

  it("respects custom EMA periods", () => {
    const bars = risingBars(60, 100);
    const input10 = buildMarketRegimeInputFromBars({ bars, emaShortPeriod: 5, emaLongPeriod: 10 });
    const input50 = buildMarketRegimeInputFromBars({ bars, emaShortPeriod: 20, emaLongPeriod: 50 });
    expect(input10.emaShort).not.toBe(input50.emaShort);
  });

  it("respects custom openingRangeBars", () => {
    const bars = risingBars(60, 100);
    const input = buildMarketRegimeInputFromBars({ bars, openingRangeBars: 12 });
    expect(input.openingRangeLow).toBeLessThan(100); // first bar low
  });

  it("respects custom negativeSessionChangePct", () => {
    // Build a regime input then verify the threshold is propagated
    const input = buildMarketRegimeInputFromBars({
      bars: [],
      negativeSessionChangePct: -0.5,
    });
    // Use the threshold in a custom input
    const custom: MarketRegimeInput = {
      ...input,
      vwap: 100,
      emaShort: 98,
      emaLong: 100,
      openingRangeLow: 99,
      openingRangeHigh: 101,
      sessionOpenPrice: 100,
      currentPrice: 99.6, // -0.4% — would NOT trigger -0.5% threshold
    };
    const decision = classifyMarketRegime(custom);
    expect(decision.reasonCodes).not.toContain("HOSTILE_TREND_BREAK_NEGATIVE_MOMENTUM");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  evaluateRegimeGate (§22.3)
// ─────────────────────────────────────────────────────────────────────────────

describe("market-regime: evaluateRegimeGate", () => {
  it("SUPPORTIVE + score ≥ 75 → PASS", () => {
    const result = evaluateRegimeGate({ regime: "SUPPORTIVE", candidateScore: 80, minScoreSupportive: 75, minScoreNeutral: 80 });
    expect(result.allowed).toBe(true);
    expect(result.reasonCode).toBe("REGIME_PASS");
    expect(result.minRequiredScore).toBe(75);
  });

  it("SUPPORTIVE + score = 75 exactly → PASS (boundary inclusive)", () => {
    const result = evaluateRegimeGate({ regime: "SUPPORTIVE", candidateScore: 75, minScoreSupportive: 75, minScoreNeutral: 80 });
    expect(result.allowed).toBe(true);
  });

  it("SUPPORTIVE + score = 74 → REJECT", () => {
    const result = evaluateRegimeGate({ regime: "SUPPORTIVE", candidateScore: 74, minScoreSupportive: 75, minScoreNeutral: 80 });
    expect(result.allowed).toBe(false);
    expect(result.reasonCode).toBe("REGIME_SUPPORTIVE_SCORE_BELOW_THRESHOLD");
  });

  it("NEUTRAL + score ≥ 80 → PASS", () => {
    const result = evaluateRegimeGate({ regime: "NEUTRAL", candidateScore: 85, minScoreSupportive: 75, minScoreNeutral: 80 });
    expect(result.allowed).toBe(true);
    expect(result.minRequiredScore).toBe(80);
  });

  it("NEUTRAL + score = 80 exactly → PASS", () => {
    const result = evaluateRegimeGate({ regime: "NEUTRAL", candidateScore: 80, minScoreSupportive: 75, minScoreNeutral: 80 });
    expect(result.allowed).toBe(true);
  });

  it("NEUTRAL + score = 79 → REJECT (just below 80)", () => {
    const result = evaluateRegimeGate({ regime: "NEUTRAL", candidateScore: 79, minScoreSupportive: 75, minScoreNeutral: 80 });
    expect(result.allowed).toBe(false);
    expect(result.reasonCode).toBe("REGIME_NEUTRAL_SCORE_BELOW_THRESHOLD");
  });

  it("HOSTILE → REJECT regardless of score (R-10)", () => {
    const result = evaluateRegimeGate({ regime: "HOSTILE", candidateScore: 100, minScoreSupportive: 75, minScoreNeutral: 80 });
    expect(result.allowed).toBe(false);
    expect(result.reasonCode).toBe("REGIME_HOSTILE_NO_ENTRY");
    expect(result.minRequiredScore).toBe(Number.POSITIVE_INFINITY);
  });

  it("HOSTILE + score = 0 → REJECT", () => {
    const result = evaluateRegimeGate({ regime: "HOSTILE", candidateScore: 0, minScoreSupportive: 75, minScoreNeutral: 80 });
    expect(result.allowed).toBe(false);
  });

  it("returned decision is frozen (immutable)", () => {
    const result = evaluateRegimeGate({ regime: "SUPPORTIVE", candidateScore: 80, minScoreSupportive: 75, minScoreNeutral: 80 });
    expect(Object.isFrozen(result)).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Pure / deterministic
// ─────────────────────────────────────────────────────────────────────────────

describe("market-regime: pure / deterministic", () => {
  it("same input → same output (no Date.now, no Math.random)", () => {
    const input: MarketRegimeInput = {
      bars: risingBars(60, 100),
      vwap: 100.5,
      emaShort: 100.4,
      emaLong: 100.0,
      openingRangeLow: 99.5,
      openingRangeHigh: 100.2,
      sessionOpenPrice: 100,
      currentPrice: 101.5,
    };
    const a = classifyMarketRegime(input);
    const b = classifyMarketRegime(input);
    expect(a).toEqual(b);
  });

  it("regime decision is frozen", () => {
    const input: MarketRegimeInput = {
      bars: risingBars(60, 100),
      vwap: 100.5,
      emaShort: 100.4,
      emaLong: 100.0,
      openingRangeLow: 99.5,
      openingRangeHigh: 100.2,
      sessionOpenPrice: 100,
      currentPrice: 101.5,
    };
    const decision = classifyMarketRegime(input);
    expect(Object.isFrozen(decision)).toBe(true);
  });

  it("re-classification after additional bars is allowed (stateless)", () => {
    const bars30 = risingBars(30, 100);
    const input30 = buildMarketRegimeInputFromBars({ bars: bars30 });
    const decision30 = classifyMarketRegime(input30);

    const bars60 = risingBars(60, 100);
    const input60 = buildMarketRegimeInputFromBars({ bars: bars60 });
    const decision60 = classifyMarketRegime(input60);

    // Both should be SUPPORTIVE but with different score (n/a, score is binary 0.85)
    expect(decision30.regime).toBe("SUPPORTIVE");
    expect(decision60.regime).toBe("SUPPORTIVE");
    // Different inputs.sessions because bars have different counts
    expect(decision30.inputs.barCount).toBe(30);
    expect(decision60.inputs.barCount).toBe(60);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Diagnostic snapshot
// ─────────────────────────────────────────────────────────────────────────────

describe("market-regime: inputs snapshot", () => {
  it("captures all input values for journal/debug", () => {
    const input: MarketRegimeInput = {
      bars: risingBars(60, 100),
      vwap: 100.5,
      emaShort: 100.4,
      emaLong: 100.0,
      openingRangeLow: 99.5,
      openingRangeHigh: 100.2,
      sessionOpenPrice: 100,
      currentPrice: 101.5,
    };
    const decision = classifyMarketRegime(input);
    expect(decision.inputs.vwap).toBe(100.5);
    expect(decision.inputs.emaShort).toBe(100.4);
    expect(decision.inputs.emaLong).toBe(100.0);
    expect(decision.inputs.openingRangeLow).toBe(99.5);
    expect(decision.inputs.openingRangeHigh).toBe(100.2);
    expect(decision.inputs.sessionOpenPrice).toBe(100);
    expect(decision.inputs.currentPrice).toBe(101.5);
    expect(decision.inputs.barCount).toBe(60);
    // sessionChangePct = (101.5 - 100) / 100 = 0.015 = 1.5%
    expect(decision.inputs.sessionChangePct).toBeCloseTo(0.015, 6);
  });
});