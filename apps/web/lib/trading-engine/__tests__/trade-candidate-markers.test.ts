import { describe, expect, it } from "vitest";
import { type Bar } from "@/lib/market-data/types";
import {
  DEFAULT_TRADE_CANDIDATE_OPTIONS,
  DEFAULT_TRADE_CANDIDATE_SETTINGS,
  calculateAtr,
  candleBody,
  candleRange,
  closeLocation,
  dedupeByDirectionTransition,
  detectTradeCandidateSignals,
  enrichMomentumSignalEvidence,
  findBearishFvgEndingAt,
  findBullishFvgEndingAt,
  getRecentSwingHigh,
  getRecentSwingLow,
  isBearishSweep,
  isBullishSweep,
  normalizeTradeCandidateBars,
  normalizeTradeCandidateSettings,
  tradeCandidateSettingsToDetectorOptions,
  trueRange,
  type DetectTradeCandidateSignalsOptions,
  type TradeCandidateMarkerId,
  type TradeCandidateSignal,
} from "@/lib/trading-engine/trade-candidate-markers";

function bar(index: number, open: number, high: number, low: number, close: number, volume = 100_000): Bar {
  return {
    time: 1_700_000_000 + index * 300,
    open,
    high,
    low,
    close,
    volume,
  };
}

/**
 * Compaction options so detector scenarios can be expressed with ~10 bars
 * instead of the 14+ bars required by the default ATR/lookback windows.
 * These thresholds keep the same shape as the defaults — the test only
 * shrinks the lookback windows, not the strategy rules themselves.
 */
const COMPACT_OPTIONS: DetectTradeCandidateSignalsOptions = {
  swingLookback: 6,
  swingOrder: 1,
  displacementWindow: 3,
  volumeSmaPeriod: 4,
  atrPeriod: 5,
  retracementWindow: 5,
  signalCooldownBars: 8,
  // The fixtures below were designed against the strategy doc's initial
  // thresholds (sweep depth 0.30 * ATR, displacement range 1.20 * ATR,
  // FVG min size 0.15 * ATR). Production uses the looser defaults
  // (0.55 / 0.85 / 0.30) — see audit scripts — so pin these to keep the
  // test bars deterministic.
  sweepMaxDepthAtr: 0.30,
  minRangeAtr: 1.20,
  fvgMinSizeAtr: 0.15,
};

/**
 * Bullish setup with bars designed to satisfy the strategy thresholds
 * with the COMPACT_OPTIONS lookbacks:
 *
 *  - bar 4 swings the low to 9.5
 *  - bar 6 sweeps that low (depth 0.1) and reclaims
 *  - bar 7 is a measurable bullish displacement (range 0.75, body 0.55,
 *    closeLoc 0.8) on expanded volume
 *  - bar 8 gaps above bar 6's high, completing a bullish FVG [9.95, 10.5]
 *  - bar 9 retraces into the FVG
 */
function bullishSetupBars(): Bar[] {
  const bars: Bar[] = [];
  bars.push(bar(0, 10.0, 10.4, 9.8, 10.1, 90_000));
  bars.push(bar(1, 10.1, 10.3, 9.95, 10.0, 90_000));
  bars.push(bar(2, 10.0, 10.2, 9.85, 9.95, 90_000));
  bars.push(bar(3, 9.95, 10.05, 9.7, 9.85, 90_000));
  bars.push(bar(4, 9.85, 9.95, 9.5, 9.7, 90_000)); // swing low pivot (9.5)
  bars.push(bar(5, 9.7, 9.85, 9.55, 9.75, 90_000));
  bars.push(bar(6, 9.65, 9.95, 9.4, 9.8, 110_000)); // bullish sweep (depth 0.1)
  bars.push(bar(7, 10.0, 10.7, 9.95, 10.55, 160_000)); // bullish displacement
  bars.push(bar(8, 10.5, 11.0, 10.5, 10.9, 130_000)); // continuation — bullish FVG completes
  bars.push(bar(9, 10.6, 10.65, 10.3, 10.4, 90_000)); // retrace into FVG
  return bars;
}

/**
 * Mirror of bullishSetupBars — swing high pivot at bar 3 (high 10.7),
 * bearish sweep at bar 6 (depth 0.1), bearish displacement at bar 7,
 * bearish FVG completes at bar 8 (C1.low > C3.high), retracement at bar 9.
 */
function bearishSetupBars(): Bar[] {
  const bars: Bar[] = [];
  bars.push(bar(0, 10.0, 10.2, 9.8, 10.0, 90_000));
  bars.push(bar(1, 10.0, 10.3, 9.95, 10.2, 90_000));
  bars.push(bar(2, 10.2, 10.5, 10.1, 10.4, 90_000));
  bars.push(bar(3, 10.4, 10.7, 10.3, 10.6, 90_000)); // swing high pivot (10.7)
  bars.push(bar(4, 10.6, 10.65, 10.4, 10.5, 90_000));
  bars.push(bar(5, 10.5, 10.6, 10.35, 10.45, 90_000));
  bars.push(bar(6, 10.7, 10.8, 10.4, 10.55, 110_000)); // bearish sweep (high 10.8, close 10.55)
  bars.push(bar(7, 10.55, 10.55, 9.95, 10.0, 160_000)); // bearish displacement
  bars.push(bar(8, 9.4, 9.4, 9.0, 9.05, 130_000)); // bearish FVG completes
  bars.push(bar(9, 9.55, 9.9, 9.5, 9.6, 90_000)); // retrace into bearish FVG
  return bars;
}

describe("trade candidate marker foundation", () => {
  it("exports conservative defaults and typed signal contracts", () => {
    const id: TradeCandidateMarkerId = "liquidity_sweep_fvg_bullish";
    const signal: TradeCandidateSignal = {
      id,
      direction: "in",
      time: 1_700_000_000,
      barIndex: 3,
      strength: "confirmed",
      confidence: 70,
      reasons: ["test"],
      evidence: { close: 10.5 },
    };

    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.swingLookback).toBeGreaterThanOrEqual(5);
    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.swingOrder).toBeGreaterThanOrEqual(1);
    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.sweepMaxDepthAtr).toBeGreaterThan(0.3);
    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.displacementWindow).toBeGreaterThanOrEqual(1);
    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.minRangeAtr).toBeGreaterThan(0.5);
    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.minBodyRatio).toBeGreaterThan(0.5);
    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.fvgMinSizeAtr).toBeGreaterThan(0.2);
    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.atrPeriod).toBeGreaterThanOrEqual(2);
    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.enabledSignalIds).toContain("liquidity_sweep_fvg_bullish");
    expect(signal).toMatchObject({ id: "liquidity_sweep_fvg_bullish", direction: "in" });
  });

  it("normalizes bars by filtering malformed data and sorting by time", () => {
    const malformed = bar(99, 10, 9, 11, 10);
    const negativeVolume = bar(98, 10, 10.2, 9.9, 10.1, -1);
    const zeroRange = bar(97, 10, 10, 10, 10);
    const normalized = normalizeTradeCandidateBars([
      bar(2, 10.2, 10.4, 10.1, 10.3),
      malformed,
      zeroRange,
      negativeVolume,
      bar(1, 10, 10.2, 9.9, 10.1),
    ]);

    expect(normalized.map((candidate) => candidate.time)).toEqual([
      bar(1, 10, 10.2, 9.9, 10.1).time,
      bar(2, 10.2, 10.4, 10.1, 10.3).time,
      zeroRange.time,
    ]);
  });

  it("computes candle range and close location safely", () => {
    expect(candleRange(bar(0, 10, 11, 9, 10.5))).toBe(2);
    expect(candleBody(bar(0, 10, 11, 9, 10.5))).toBeCloseTo(0.5);
    expect(closeLocation(bar(0, 10, 11, 9, 10.5))).toBe(0.75);
    expect(closeLocation(bar(0, 10, 10, 10, 10))).toBe(0);
  });

  it("computes true range with previous close and ATR over the trailing window", () => {
    const bars = [
      bar(0, 10, 10.2, 9.9, 10.1),
      bar(1, 10.1, 10.5, 10, 10.4),
      bar(2, 10.4, 10.6, 10.2, 10.3),
      bar(3, 10.3, 11, 10.25, 10.9),
    ];

    expect(trueRange(bars, 0)).toBeCloseTo(0.3);
    expect(trueRange(bars, 3)).toBeCloseTo(0.75);
    expect(calculateAtr(bars, 3, 4)).toBeCloseTo((0.3 + 0.5 + 0.4 + 0.75) / 4);
    expect(calculateAtr(bars, 3, 10)).toBeNull();
  });

  it("locates the most recent swing low and high with required neighbors", () => {
    // Bar 2 is the swing low pivot (low 10.0 — lower than bars 0 and 4).
    // Bar 6 is the swing high pivot (high 11.4 — higher than bars 4 and 8).
    const bars = [
      bar(0, 10.5, 10.6, 10.3, 10.5),
      bar(1, 10.3, 10.5, 10.1, 10.4),
      bar(2, 10.4, 10.6, 10.0, 10.5), // swing low pivot at index 2
      bar(3, 10.5, 11.0, 10.6, 10.9),
      bar(4, 10.9, 11.1, 10.7, 10.8),
      bar(5, 10.8, 11.3, 10.6, 10.7),
      bar(6, 10.7, 11.4, 10.7, 11.3), // swing high pivot at index 6
      bar(7, 11.3, 11.2, 11.1, 11.2),
      bar(8, 11.2, 11.1, 11.0, 11.1),
    ];

    expect(getRecentSwingLow(bars, 9, 10, 2)).toEqual({ level: 10.0, index: 2 });
    expect(getRecentSwingHigh(bars, 9, 100, 2)).toEqual({ level: 11.4, index: 6 });
  });

  it("returns null when no swing fits the lookback window", () => {
    const bars = [
      bar(0, 10, 10.2, 9.9, 10.1),
      bar(1, 10.1, 10.3, 9.95, 10.2),
      bar(2, 10.2, 10.4, 10.0, 10.3),
    ];

    expect(getRecentSwingLow(bars, 3, 10, 2)).toBeNull();
    expect(getRecentSwingHigh(bars, 3, 10, 2)).toBeNull();
  });

  it("detects bullish and bearish sweeps bounded by ATR-depth filter", () => {
    const atr = 1;

    // Bar (10, 10.1, 9.71, 10.05) — depth = 10 - 9.71 = 0.29.
    expect(isBullishSweep(bar(0, 10, 10.1, 9.71, 10.05), 10, atr, 0.30)).toMatchObject({
      referenceLevel: 10,
    });
    expect(isBullishSweep(bar(0, 10, 10.1, 9.71, 10.05), 10, atr, 0.30)?.sweepDepth).toBeCloseTo(0.29);
    expect(isBullishSweep(bar(0, 10, 10.1, 9.6, 10.05), 10, atr, 0.30)).toBeNull();
    expect(isBullishSweep(bar(0, 10, 10.1, 9.71, 9.95), 10, atr, 0.30)).toBeNull();
    expect(isBearishSweep(bar(0, 10, 10.1, 9.9, 9.95), 10, atr, 0.30)).toMatchObject({
      referenceLevel: 10,
    });
    expect(isBearishSweep(bar(0, 10, 10.1, 9.9, 9.95), 10, atr, 0.30)?.sweepDepth).toBeCloseTo(0.1);
    expect(isBearishSweep(bar(0, 10, 10.4, 9.9, 9.95), 10, atr, 0.30)).toBeNull();
    expect(isBearishSweep(bar(0, 10, 10.3, 9.9, 10.05), 10, atr, 0.30)).toBeNull();
  });

  it("locates the qualifying bullish and bearish FVG ending exactly at a bar", () => {
    const atr = 1;
    const bars = [
      bar(0, 10, 10.2, 9.8, 9.9),
      bar(1, 10.05, 10.4, 10.0, 10.35),
      bar(2, 11.0, 11.5, 10.9, 11.4),
    ];

    const bull = findBullishFvgEndingAt(bars, 2, atr, 0.15);
    expect(bull?.fvgLow).toBeCloseTo(10.2);
    expect(bull?.fvgHigh).toBeCloseTo(10.9);
    expect(bull?.fvgSize).toBeCloseTo(0.7);
    expect(bull?.startIndex).toBe(0);
    expect(bull?.endIndex).toBe(2);

    expect(findBullishFvgEndingAt(bars, 2, atr, 1.0)).toBeNull();
    expect(findBullishFvgEndingAt(bars, 0, atr, 0.1)).toBeNull();

    const bearBars = [
      bar(0, 10, 10.2, 9.8, 9.85),
      bar(1, 9.5, 9.7, 9.2, 9.3),
      bar(2, 8.6, 8.9, 8.5, 8.6),
    ];
    const bear = findBearishFvgEndingAt(bearBars, 2, atr, 0.15);
    expect(bear?.fvgLow).toBeCloseTo(8.9);
    expect(bear?.fvgHigh).toBeCloseTo(9.8);
    expect(bear?.fvgSize).toBeCloseTo(0.9);
  });

  it("attaches session VWAP, trigger price, breakout status, and structural low evidence", () => {
    const sessionBars = [
      { ...bar(0, 10, 10.2, 9.8, 10.1, 100), time: Date.parse("2026-01-15T14:30:00.000Z") / 1000 },
      { ...bar(1, 10.1, 10.4, 10, 10.3, 300), time: Date.parse("2026-01-15T14:35:00.000Z") / 1000 },
      { ...bar(2, 50, 100, 40, 90, 1_000_000), time: Date.parse("2026-01-15T14:40:00.000Z") / 1000 },
    ];
    const candidate = {
      id: "liquidity_sweep_displacement_bullish" as const,
      direction: "in" as const,
      time: sessionBars[1].time,
      barIndex: 1,
      strength: "strong" as const,
      confidence: 90,
      reasons: [],
      evidence: { sweepBarIndex: 0 },
    };

    const [enriched] = enrichMomentumSignalEvidence(sessionBars, [candidate]);

    expect(enriched.evidence).toMatchObject({
      vwap: expect.closeTo((10.033333333333333 * 100 + 10.233333333333333 * 300) / 400),
      failedBreakout: false,
      signalPrice: 10.3,
      patternLow: 9.8,
    });
  });

  it("returns no candidate signals until enough history is available for ATR", () => {
    expect(detectTradeCandidateSignals([bar(0, 10, 11, 9.9, 10.8)])).toEqual([]);
  });
});

describe("trade candidate settings", () => {
  it("exposes conservative serializable defaults", () => {
    expect(DEFAULT_TRADE_CANDIDATE_SETTINGS.enabledSignalIds.length).toBeGreaterThan(0);
    expect(DEFAULT_TRADE_CANDIDATE_SETTINGS.thresholds.minRangeAtr).toBeGreaterThan(0.5);
    expect(DEFAULT_TRADE_CANDIDATE_SETTINGS.thresholds.minBodyRatio).toBeGreaterThan(0.5);
    expect(DEFAULT_TRADE_CANDIDATE_SETTINGS.thresholds.atrPeriod).toBeGreaterThanOrEqual(2);
  });

  it("normalizes settings and clamps thresholds to safe ranges", () => {
    const normalized = normalizeTradeCandidateSettings({
      enabledSignalIds: ["liquidity_sweep_fvg_bullish", "unsupported" as never],
      thresholds: {
        swingLookback: 1,
        swingOrder: 0,
        sweepMaxDepthAtr: -3,
        displacementWindow: 0,
        minRangeAtr: 0.5,
        minBodyRatio: 2,
        minBullCloseLocation: 2,
        maxBearCloseLocation: -1,
        minVolumeVsSma: 0.5,
        volumeSmaPeriod: 1,
        atrPeriod: 1,
        fvgMinSizeAtr: -1,
        retracementWindow: 0,
        signalCooldownBars: -2,
      },
    });

    expect(normalized.enabledSignalIds).toEqual(["liquidity_sweep_fvg_bullish"]);
    expect(normalized.thresholds.swingLookback).toBe(2);
    expect(normalized.thresholds.swingOrder).toBe(1);
    expect(normalized.thresholds.sweepMaxDepthAtr).toBeGreaterThan(0);
    expect(normalized.thresholds.displacementWindow).toBe(1);
    expect(normalized.thresholds.minRangeAtr).toBe(0.5);
    expect(normalized.thresholds.minBodyRatio).toBe(1);
    expect(normalized.thresholds.atrPeriod).toBe(2);
    expect(normalized.thresholds.signalCooldownBars).toBe(0);
  });

  it("falls back to defaults when all signal ids are unsupported", () => {
    const normalized = normalizeTradeCandidateSettings({
      enabledSignalIds: ["unsupported" as never],
    });

    expect(normalized.enabledSignalIds).toEqual(DEFAULT_TRADE_CANDIDATE_SETTINGS.enabledSignalIds);
  });

  it("converts settings to detector options without losing defaults", () => {
    const options = tradeCandidateSettingsToDetectorOptions(DEFAULT_TRADE_CANDIDATE_SETTINGS);

    expect(options.enabledSignalIds).toEqual(DEFAULT_TRADE_CANDIDATE_SETTINGS.enabledSignalIds);
    expect(options.swingLookback).toBe(DEFAULT_TRADE_CANDIDATE_OPTIONS.swingLookback);
    expect(options.atrPeriod).toBe(DEFAULT_TRADE_CANDIDATE_SETTINGS.thresholds.atrPeriod);
  });
});

describe("trade candidate IN rules", () => {
  /**
   * Bullish setup with bars designed to satisfy the strategy thresholds
   * with the COMPACT_OPTIONS lookbacks:
   *
   *  - bar 4 swings the low to 9.5
   *  - bar 6 sweeps that low (depth 0.1) and reclaims
   *  - bar 7 is a measurable bullish displacement (range 0.75, body 0.55,
   *    closeLoc 0.8) on expanded volume
   *  - bar 8 gaps above bar 6's high, completing a bullish FVG [9.95, 10.5]
   *  - bar 9 retraces into the FVG
   */

  it("detects a bullish sweep + displacement + FVG signal as strong IN", () => {
    const signal = detectTradeCandidateSignals(bullishSetupBars(), COMPACT_OPTIONS)
      .find((candidate) => candidate.id === "liquidity_sweep_fvg_bullish");

    expect(signal).toBeDefined();
    expect(signal).toMatchObject({ direction: "in", strength: "strong" });
    expect(signal?.confidence).toBeGreaterThanOrEqual(80);
    expect(signal?.evidence.swingLow).toBeCloseTo(9.5);
    expect(signal?.evidence.fvgLow).toBeCloseTo(9.95);
    expect(signal?.evidence.fvgHigh).toBeCloseTo(10.5);
  });

  it("emits a confirmed (non-FVG) bullish setup when displacement has no qualifying FVG", () => {
    // Construct a bullish sweep + displacement where the 3-bar FVG window
    // fails the size filter (no gap large enough to qualify).
    const bars: Bar[] = [];
    bars.push(bar(0, 10.0, 10.2, 9.8, 10.0, 90_000));
    bars.push(bar(1, 10.0, 10.1, 9.85, 9.95, 90_000));
    bars.push(bar(2, 9.95, 10.05, 9.7, 9.8, 90_000));
    bars.push(bar(3, 9.8, 9.9, 9.5, 9.7, 90_000)); // swing low pivot
    bars.push(bar(4, 9.7, 9.85, 9.55, 9.75, 90_000));
    bars.push(bar(5, 9.75, 9.95, 9.6, 9.85, 90_000));
    bars.push(bar(6, 9.6, 9.9, 9.35, 9.85, 110_000)); // bullish sweep
    // Displacement: large range, strong close, but no gap-up that satisfies FVG size.
    bars.push(bar(7, 9.95, 10.55, 9.9, 10.45, 160_000));
    // Continuation with bar.low >= bar 6 high -> no bullish FVG
    bars.push(bar(8, 10.45, 10.55, 9.95, 10.4, 110_000));

    const confirmed = detectTradeCandidateSignals(bars, COMPACT_OPTIONS)
      .filter((signal) => signal.id === "liquidity_sweep_displacement_bullish");

    expect(confirmed.length).toBeGreaterThanOrEqual(1);
    expect(confirmed.at(-1)).toMatchObject({ direction: "in", strength: "confirmed" });
    expect((confirmed.at(-1)?.evidence as Record<string, unknown>).fvgLow).toBeUndefined();
  });

  it("does not detect a bullish setup when bars are too short for swing detection", () => {
    const bars = [
      bar(0, 10.0, 10.2, 9.9, 10.1),
      bar(1, 10.1, 10.3, 10.0, 10.2),
      bar(2, 10.2, 10.4, 10.1, 10.3),
    ];

    const inSignals = detectTradeCandidateSignals(bars, COMPACT_OPTIONS).filter((signal) => signal.direction === "in");
    expect(inSignals).toEqual([]);
  });

  it("does not detect a bullish setup when sweep depth exceeds the ATR threshold", () => {
    const bars: Bar[] = [];
    bars.push(bar(0, 10.0, 10.2, 9.8, 10.0, 90_000));
    bars.push(bar(1, 10.0, 10.1, 9.85, 9.95, 90_000));
    bars.push(bar(2, 9.95, 10.05, 9.7, 9.8, 90_000));
    bars.push(bar(3, 9.8, 9.9, 9.5, 9.7, 90_000)); // swing low pivot (9.5)
    bars.push(bar(4, 9.7, 9.85, 9.55, 9.75, 90_000));
    bars.push(bar(5, 9.75, 9.95, 9.6, 9.85, 90_000));
    // Bar 6: drop far below swing low (depth 0.5 > 0.30 * ATR)
    bars.push(bar(6, 9.6, 9.9, 9.0, 9.85, 110_000));
    bars.push(bar(7, 10.0, 10.7, 9.95, 10.55, 160_000));
    bars.push(bar(8, 10.5, 11.0, 10.5, 10.9, 110_000));

    const signals = detectTradeCandidateSignals(bars, COMPACT_OPTIONS);
    const bullishSetups = signals.filter(
      (signal) => signal.id === "liquidity_sweep_displacement_bullish" || signal.id === "liquidity_sweep_fvg_bullish",
    );
    expect(bullishSetups).toEqual([]);
  });

  it("marks the latest bar watch-only when activeLastBar is enabled", () => {
    const bars = bullishSetupBars();

    const all = detectTradeCandidateSignals(bars, { ...COMPACT_OPTIONS, activeLastBar: true });
    const lastBarSignals = all.filter((signal) => signal.barIndex === bars.length - 1);
    for (const signal of lastBarSignals) {
      expect(signal.strength).toBe("watch");
    }
  });

  it("honors enabledSignalIds and skips disabled sources", () => {
    const bars = bullishSetupBars();

    const signals = detectTradeCandidateSignals(bars, {
      ...COMPACT_OPTIONS,
      enabledSignalIds: ["liquidity_sweep_displacement_bullish"],
    });
    for (const signal of signals) {
      expect(signal.id).toBe("liquidity_sweep_displacement_bullish");
    }
  });
});

describe("trade candidate OUT rules", () => {
  /**
   * Mirror of bullishSetupBars — swing high pivot at bar 3 (high 10.7),
   * bearish sweep at bar 6 (depth 0.1), bearish displacement at bar 7,
   * bearish FVG completes at bar 8 (C1.low > C3.high), retracement at bar 9.
   */

  it("detects a bearish sweep + displacement + FVG signal as strong OUT", () => {
    const signal = detectTradeCandidateSignals(bearishSetupBars(), COMPACT_OPTIONS)
      .find((candidate) => candidate.id === "liquidity_sweep_fvg_bearish");

    expect(signal).toBeDefined();
    expect(signal).toMatchObject({ direction: "out", strength: "strong" });
    expect(signal?.evidence.swingHigh).toBeCloseTo(10.7);
    expect(signal?.evidence.fvgLow).toBeCloseTo(9.4);
    expect(signal?.evidence.fvgHigh).toBeCloseTo(10.4);
  });

  it("emits a confirmed (non-FVG) bearish setup when displacement has no qualifying FVG", () => {
    const bars: Bar[] = [];
    bars.push(bar(0, 10.0, 10.2, 9.8, 10.0, 90_000));
    bars.push(bar(1, 10.0, 10.3, 9.95, 10.2, 90_000));
    bars.push(bar(2, 10.2, 10.5, 10.1, 10.4, 90_000));
    bars.push(bar(3, 10.4, 10.7, 10.3, 10.6, 90_000)); // swing high pivot
    bars.push(bar(4, 10.6, 10.65, 10.4, 10.5, 90_000));
    bars.push(bar(5, 10.5, 10.6, 10.35, 10.45, 90_000));
    bars.push(bar(6, 10.7, 10.8, 10.4, 10.55, 110_000)); // bearish sweep
    bars.push(bar(7, 10.5, 10.5, 9.95, 10.0, 160_000)); // bearish displacement
    // Continuation but no gap down — C1.low (10.4) NOT > C3.high (10.4 = 10.4 -> not >).
    bars.push(bar(8, 10.35, 10.4, 9.9, 9.95, 110_000));

    const confirmed = detectTradeCandidateSignals(bars, COMPACT_OPTIONS)
      .filter((signal) => signal.id === "liquidity_sweep_displacement_bearish");

    expect(confirmed.length).toBeGreaterThanOrEqual(1);
    expect(confirmed.at(-1)).toMatchObject({ direction: "out", strength: "confirmed" });
  });

  it("does not spam OUT candidates during normal pullbacks", () => {
    const bars = [
      bar(0, 10, 10.1, 9.95, 10.05),
      bar(1, 10.05, 10.18, 10, 10.12),
      bar(2, 10.12, 10.25, 10.08, 10.15),
      bar(3, 10.18, 10.32, 10.14, 10.3),
      bar(4, 10.32, 10.45, 10.28, 10.4),
      bar(5, 10.4, 10.5, 10.35, 10.42),
      bar(6, 10.42, 10.55, 10.36, 10.45),
    ];

    expect(detectTradeCandidateSignals(bars, COMPACT_OPTIONS).filter((signal) => signal.direction === "out")).toEqual([]);
  });

  it("does not detect a bearish setup when bearish candle does not displace", () => {
    const bars: Bar[] = [];
    bars.push(bar(0, 10.0, 10.2, 9.8, 10.0, 90_000));
    bars.push(bar(1, 10.0, 10.3, 9.95, 10.2, 90_000));
    bars.push(bar(2, 10.2, 10.5, 10.1, 10.4, 90_000));
    bars.push(bar(3, 10.4, 10.7, 10.3, 10.6, 90_000)); // swing high
    bars.push(bar(4, 10.6, 10.65, 10.5, 10.55, 90_000));
    bars.push(bar(5, 10.55, 10.8, 10.5, 10.6, 90_000)); // sweep with close ABOVE -> no bearish sweep
    bars.push(bar(6, 10.6, 10.65, 10.55, 10.58, 90_000)); // tiny bearish bar (no displacement)

    const out = detectTradeCandidateSignals(bars, COMPACT_OPTIONS)
      .filter((signal) => signal.direction === "out" && signal.id !== "liquidity_sweep_bearish");
    expect(out).toEqual([]);
  });
});

describe("trade candidate FVG retrace", () => {
  it("emits fvg_retrace_bullish when price first enters an active bullish FVG zone", () => {
    const bars = bullishSetupBars();

    const retrace = detectTradeCandidateSignals(bars, COMPACT_OPTIONS)
      .find((signal) => signal.id === "fvg_retrace_bullish");

    expect(retrace).toBeDefined();
    expect(retrace).toMatchObject({ direction: "in", strength: "strong" });
    expect(retrace?.confidence).toBeGreaterThanOrEqual(85);
  });

  it("does not re-emit fvg_retrace once price has already entered the zone", () => {
    const bars: Bar[] = bullishSetupBars();
    // Add two more bars that stay inside the FVG zone.
    bars.push(bar(10, 10.5, 10.55, 10.3, 10.4, 90_000));
    bars.push(bar(11, 10.5, 10.55, 10.3, 10.4, 90_000));

    const retraceSignals = detectTradeCandidateSignals(bars, COMPACT_OPTIONS)
      .filter((signal) => signal.id === "fvg_retrace_bullish");

    expect(retraceSignals).toHaveLength(1);
  });

  it("invalidates bullish FVG when price closes below fvgLow and stops retracement signals", () => {
    // Use bullishSetupBars (which forms a FVG at bar 8 and a retrace at bar 9),
    // then insert an invalidation bar BEFORE the natural retrace, plus a bar that
    // would otherwise enter the zone.
    const setup = bullishSetupBars();
    const bars: Bar[] = [];
    for (let i = 0; i < setup.length - 1; i += 1) bars.push(setup[i]); // drop the natural retrace bar
    // bar 8 was the FVG completion bar. Insert an invalidation bar at bar 9
    // that closes below fvgLow of BOTH the bar-7 FVG [9.85, 9.95] and the
    // bar-8 FVG [9.95, 10.5].
    bars.push(bar(9, 9.95, 10.0, 9.7, 9.75, 90_000));
    // bar 10 dips into the original FVG zone but should NOT trigger a retrace.
    bars.push(bar(10, 10.45, 10.55, 10.3, 10.5, 90_000));

    const retraceSignals = detectTradeCandidateSignals(bars, COMPACT_OPTIONS)
      .filter((signal) => signal.id === "fvg_retrace_bullish");
    expect(retraceSignals).toEqual([]);
  });
});

describe("trade candidate signal deduplication", () => {
  function makeSignal(
    overrides: Partial<TradeCandidateSignal> & Pick<TradeCandidateSignal, "direction" | "barIndex">,
  ): TradeCandidateSignal {
    return {
      id: "liquidity_sweep_fvg_bullish",
      time: 1_700_000_000 + overrides.barIndex * 300,
      strength: "confirmed",
      confidence: 70,
      reasons: [],
      evidence: {},
      ...overrides,
    };
  }

  it("passes through a single signal unchanged", () => {
    const input = [makeSignal({ direction: "in", barIndex: 5 })];
    expect(dedupeByDirectionTransition(input, 5)).toEqual(input);
  });

  it("collapses same-priority same-direction signals to the latest within cooldown", () => {
    const input: TradeCandidateSignal[] = [
      makeSignal({ direction: "in", barIndex: 0 }),
      makeSignal({ direction: "in", barIndex: 1 }),
      makeSignal({ direction: "in", barIndex: 2 }),
      makeSignal({ direction: "in", barIndex: 5 }),
    ];

    expect(dedupeByDirectionTransition(input, 5)).toEqual([input[3]]);
  });

  it("keeps the strongest signal within a cooldown wave", () => {
    const input: TradeCandidateSignal[] = [
      makeSignal({ direction: "in", barIndex: 0, strength: "watch", confidence: 50 }),
      makeSignal({ direction: "in", barIndex: 3, strength: "strong", confidence: 90 }),
    ];

    expect(dedupeByDirectionTransition(input, 5)).toEqual([input[1]]);
  });

  it("always preserves direction transitions", () => {
    const input: TradeCandidateSignal[] = [
      makeSignal({ direction: "in", barIndex: 0 }),
      makeSignal({ direction: "in", barIndex: 1 }),
      makeSignal({ direction: "out", barIndex: 2 }),
      makeSignal({ direction: "in", barIndex: 3 }),
      makeSignal({ direction: "in", barIndex: 8 }),
    ];

    expect(dedupeByDirectionTransition(input, 5)).toEqual([
      input[1],
      input[2],
      input[3],
      input[4],
    ]);
  });

  it("lets same-bar signals pass through even when same direction", () => {
    const input: TradeCandidateSignal[] = [
      makeSignal({ direction: "in", barIndex: 5, id: "liquidity_sweep_fvg_bullish", strength: "strong", confidence: 86 }),
      makeSignal({ direction: "in", barIndex: 5, id: "fvg_retrace_bullish", strength: "strong", confidence: 90 }),
    ];

    expect(dedupeByDirectionTransition(input, 5)).toEqual([input[0], input[1]]);
  });

  it("disables deduplication when cooldown is zero", () => {
    const input: TradeCandidateSignal[] = [
      makeSignal({ direction: "in", barIndex: 0 }),
      makeSignal({ direction: "in", barIndex: 1 }),
      makeSignal({ direction: "out", barIndex: 2 }),
    ];

    expect(dedupeByDirectionTransition(input, 0)).toEqual(input);
  });

  it("does not affect detector output when only one signal would be emitted", () => {
    const bars = [bar(0, 10, 11, 9.9, 10.8)];
    expect(detectTradeCandidateSignals(bars)).toEqual([]);
  });

  it("threads signalCooldownBars through normalizeTradeCandidateSettings", () => {
    const normalized = normalizeTradeCandidateSettings({
      thresholds: { ...DEFAULT_TRADE_CANDIDATE_SETTINGS.thresholds, signalCooldownBars: 12.7 },
    });
    expect(normalized.thresholds.signalCooldownBars).toBe(12);

    const clamped = normalizeTradeCandidateSettings({
      thresholds: { ...DEFAULT_TRADE_CANDIDATE_SETTINGS.thresholds, signalCooldownBars: -3 },
    });
    expect(clamped.thresholds.signalCooldownBars).toBe(0);
  });

  it("forwards signalCooldownBars to detector options", () => {
    const normalized = normalizeTradeCandidateSettings({
      thresholds: { ...DEFAULT_TRADE_CANDIDATE_SETTINGS.thresholds, signalCooldownBars: 7 },
    });
    const detectorOptions = tradeCandidateSettingsToDetectorOptions(normalized);
    expect(detectorOptions.signalCooldownBars).toBe(7);
  });
});