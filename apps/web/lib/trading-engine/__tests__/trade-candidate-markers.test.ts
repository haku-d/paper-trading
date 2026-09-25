import { describe, expect, it } from "vitest";
import { type Bar } from "@/lib/market-data/types";
import {
  DEFAULT_TRADE_CANDIDATE_OPTIONS,
  DEFAULT_TRADE_CANDIDATE_SETTINGS,
  averageRange,
  averageVolume,
  calculateBarSma,
  calculateCandidateVwap,
  calculateSmaSlope,
  candleRange,
  closeLocation,
  dedupeByDirectionTransition,
  detectTradeCandidateSignals,
  getCompressionEvidence,
  getLocalRange,
  normalizeTradeCandidateBars,
  normalizeTradeCandidateSettings,
  rangeExpansionRatio,
  tradeCandidateSettingsToDetectorOptions,
  volumeExpansionRatio,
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

describe("trade candidate marker foundation", () => {
  it("exports conservative defaults and typed signal contracts", () => {
    const id: TradeCandidateMarkerId = "momentum_breakout";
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

    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.lookback).toBeGreaterThanOrEqual(5);
    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.compressionLookback).toBeGreaterThanOrEqual(4);
    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.minCloseLocation).toBeGreaterThanOrEqual(0.6);
    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.minRangeExpansionRatio).toBeGreaterThan(1);
    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.minVolumeExpansionRatio).toBeGreaterThan(1);
    expect(DEFAULT_TRADE_CANDIDATE_OPTIONS.enabledSignalIds).toContain("breakout_candidate");
    expect(signal).toMatchObject({ id: "momentum_breakout", direction: "in" });
  });

  it("normalizes bars by filtering malformed data and sorting by time", () => {
    const malformed = bar(99, 10, 9, 11, 10);
    const negativeVolume = bar(98, 10, 10.2, 9.9, 10.1, -1);
    const zeroRange = bar(97, 10, 10, 10, 10);
    const normalized = normalizeTradeCandidateBars([bar(2, 10.2, 10.4, 10.1, 10.3), malformed, zeroRange, negativeVolume, bar(1, 10, 10.2, 9.9, 10.1)]);

    expect(normalized.map((candidate) => candidate.time)).toEqual([bar(1, 10, 10.2, 9.9, 10.1).time, bar(2, 10.2, 10.4, 10.1, 10.3).time, zeroRange.time]);
  });

  it("computes candle range and close location safely", () => {
    expect(candleRange(bar(0, 10, 11, 9, 10.5))).toBe(2);
    expect(closeLocation(bar(0, 10, 11, 9, 10.5))).toBe(0.75);
    expect(closeLocation(bar(0, 10, 10, 10, 10))).toBe(0);
  });

  it("computes local high/low windows without looking at the current bar", () => {
    const bars = [
      bar(0, 10, 10.2, 9.8, 10.1),
      bar(1, 10.1, 10.5, 10, 10.4),
      bar(2, 10.4, 10.6, 10.2, 10.3),
      bar(3, 10.3, 11, 10.25, 10.9),
    ];

    expect(getLocalRange(bars, 3, 3)).toMatchObject({ startIndex: 0, endIndex: 2, high: 10.6, low: 9.8 });
    expect(getLocalRange(bars, 0, 3)).toBeNull();
  });

  it("computes average range and range expansion ratio", () => {
    const bars = [
      bar(0, 10, 10.2, 10, 10.1),
      bar(1, 10.1, 10.35, 10.05, 10.2),
      bar(2, 10.2, 10.5, 10.1, 10.35),
      bar(3, 10.35, 11.15, 10.3, 11),
    ];

    expect(averageRange(bars, 3, 3)).toBeCloseTo(0.3);
    expect(rangeExpansionRatio(bars, 3, 3)).toBeCloseTo(0.85 / 0.3);
    expect(rangeExpansionRatio(bars, 99, 3)).toBeNull();
  });

  it("computes average volume and volume expansion ratio", () => {
    const bars = [
      bar(0, 10, 10.2, 10, 10.1, 100),
      bar(1, 10.1, 10.3, 10, 10.2, 120),
      bar(2, 10.2, 10.4, 10.1, 10.3, 80),
      bar(3, 10.3, 10.8, 10.2, 10.7, 300),
    ];

    expect(averageVolume(bars, 3, 3)).toBe(100);
    expect(volumeExpansionRatio(bars, 3, 3)).toBe(3);
    expect(volumeExpansionRatio(bars, 99, 3)).toBeNull();
  });

  it("computes VWAP from volume-weighted typical prices", () => {
    const bars = [
      bar(0, 10, 11, 9, 10, 100),
      bar(1, 20, 22, 18, 20, 300),
      bar(2, 30, 31, 29, 30, 0),
    ];

    expect(calculateCandidateVwap(bars)).toBeCloseTo(17.5);
    expect(calculateCandidateVwap([bar(0, 10, 11, 9, 10, 0)])).toBeNull();
  });

  it("computes SMA and simple SMA slope", () => {
    const bars = [
      bar(0, 10, 10.2, 9.9, 10),
      bar(1, 11, 11.2, 10.9, 11),
      bar(2, 12, 12.2, 11.9, 12),
      bar(3, 13, 13.2, 12.9, 13),
    ];

    expect(calculateBarSma(bars, 3, 3)).toBe(12);
    expect(calculateSmaSlope(bars, 3, 3)).toBe(1);
    expect(calculateBarSma(bars, 1, 3)).toBeNull();
  });

  it("computes compression evidence over the prior base", () => {
    const bars = [
      bar(0, 10, 10.1, 9.95, 10.02),
      bar(1, 10.02, 10.12, 9.98, 10.05),
      bar(2, 10.05, 10.15, 10, 10.08),
      bar(3, 10.08, 10.16, 10.01, 10.1),
      bar(4, 10.1, 10.8, 10.05, 10.7),
    ];

    expect(getCompressionEvidence(bars, 4, 4)).toMatchObject({
      startIndex: 0,
      endIndex: 3,
      high: 10.16,
      low: 9.95,
    });
    expect(getCompressionEvidence(bars, 0, 4)).toBeNull();
  });

  it("returns no candidate signals before rule phases are implemented", () => {
    expect(detectTradeCandidateSignals([bar(0, 10, 11, 9.9, 10.8)])).toEqual([]);
  });
});

describe("trade candidate settings", () => {
  it("exposes conservative serializable defaults", () => {
    expect(DEFAULT_TRADE_CANDIDATE_SETTINGS.enabledSignalIds.length).toBeGreaterThan(0);
    expect(DEFAULT_TRADE_CANDIDATE_SETTINGS.thresholds.minCloseLocation).toBeGreaterThan(0.6);
    expect(DEFAULT_TRADE_CANDIDATE_SETTINGS.thresholds.minRangeExpansionRatio).toBeGreaterThan(1);
  });

  it("normalizes settings and clamps thresholds to safe ranges", () => {
    const normalized = normalizeTradeCandidateSettings({
      enabledSignalIds: ["breakout_candidate", "unsupported" as never],
      thresholds: {
        lookback: 1,
        compressionLookback: 6,
        minCloseLocation: 2,
        minRangeExpansionRatio: 0.5,
        minVolumeExpansionRatio: 1.5,
        minRvol: 1.5,
        smaPeriod: -3,
        signalCooldownBars: -2,
      },
    });

    expect(normalized.enabledSignalIds).toEqual(["breakout_candidate"]);
    expect(normalized.thresholds.lookback).toBe(3);
    expect(normalized.thresholds.minCloseLocation).toBe(1);
    expect(normalized.thresholds.minRangeExpansionRatio).toBe(1);
    expect(normalized.thresholds.smaPeriod).toBe(2);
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
    expect(options.lookback).toBe(DEFAULT_TRADE_CANDIDATE_OPTIONS.lookback);
    expect(options.smaPeriod).toBe(DEFAULT_TRADE_CANDIDATE_SETTINGS.thresholds.smaPeriod);
  });
});

describe("trade candidate IN rules", () => {
  it("detects a breakout candidate when bullish close breaks above the prior local high", () => {
    const bars = [
      bar(0, 10.05, 10.2, 9.95, 10.1, 120_000),
      bar(1, 10.1, 10.3, 10, 10.18, 110_000),
      bar(2, 10.18, 10.35, 10.08, 10.22, 110_000),
      bar(3, 10.22, 10.45, 10.12, 10.25, 115_000),
      bar(4, 10.25, 10.55, 10.2, 10.4, 120_000),
      bar(5, 10.4, 11.2, 10.35, 11.05, 360_000),
    ];

    const signal = detectTradeCandidateSignals(bars).find((candidate) => candidate.id === "breakout_candidate");

    expect(signal).toMatchObject({ direction: "in", strength: "strong", barIndex: 5 });
    expect(signal?.evidence.priorHigh).toBeCloseTo(10.55);
    expect(signal?.confidence).toBeGreaterThanOrEqual(70);
  });

  it("does not detect a breakout candidate when the bullish candle does not break prior high", () => {
    const bars = [
      bar(0, 10.05, 10.2, 9.95, 10.1),
      bar(1, 10.1, 10.3, 10, 10.18),
      bar(2, 10.18, 10.35, 10.08, 10.22),
      bar(3, 10.22, 10.4, 10.12, 10.3),
    ];

    expect(detectTradeCandidateSignals(bars).map((signal) => signal.id)).not.toContain("breakout_candidate");
  });

  it("filters bullish candidates when a local bounce remains below session VWAP", () => {
    const bars = [
      bar(0, 15, 15.2, 14.8, 15, 1_000_000),
      bar(1, 11, 11.2, 10.5, 10.7, 100_000),
      bar(2, 10, 10.25, 9.8, 10.05, 100_000),
      bar(3, 10.05, 10.35, 9.95, 10.2, 100_000),
      bar(4, 10.2, 10.5, 10.1, 10.3, 100_000),
      bar(5, 10.3, 10.8, 10.25, 10.65, 300_000),
    ];

    const signals = detectTradeCandidateSignals(bars, {
      lookback: 3,
      enabledSignalIds: ["breakout_candidate", "momentum_breakout", "range_expansion", "volume_expansion"],
    });

    expect(calculateCandidateVwap(bars)).toBeGreaterThan(bars.at(-1)!.close);
    expect(signals).toEqual([]);
  });

  it("detects a momentum breakout for a KEEL.TO-like base → stair-step breakout", () => {
    const bars = [
      bar(0, 10.1, 10.15, 10.05, 10.08, 80_000),
      bar(1, 10.08, 10.12, 10.02, 10.05, 70_000),
      bar(2, 10.05, 10.1, 10, 10.06, 75_000),
      bar(3, 10.06, 10.12, 10.02, 10.1, 90_000),
      bar(4, 10.1, 10.18, 10.08, 10.16, 100_000),
      bar(5, 10.16, 10.28, 10.14, 10.26, 130_000),
      bar(6, 10.26, 10.45, 10.24, 10.42, 220_000),
      bar(7, 10.42, 10.85, 10.4, 10.78, 380_000),
    ];

    const signals = detectTradeCandidateSignals(bars, { lookback: 4 });
    const momentumSignals = signals.filter((candidate) => candidate.id === "momentum_breakout");

    expect(momentumSignals.length).toBeGreaterThanOrEqual(1);
    expect(momentumSignals.at(-1)).toMatchObject({ direction: "in", strength: "strong", barIndex: 7 });
    expect(momentumSignals.at(-1)?.evidence.higherCloses).toBe(true);
    expect(momentumSignals.at(-1)?.evidence.bullishCount).toBeGreaterThanOrEqual(2);
  });

  it("detects a range expansion out of a compressed base", () => {
    const bars = [
      bar(0, 10, 10.1, 9.95, 10.02, 80_000),
      bar(1, 10.02, 10.12, 9.98, 10.05, 70_000),
      bar(2, 10.05, 10.15, 10, 10.08, 75_000),
      bar(3, 10.08, 10.16, 10.01, 10.1, 70_000),
      bar(4, 10.1, 10.85, 10.05, 10.7, 320_000),
    ];

    const signal = detectTradeCandidateSignals(bars).find((candidate) => candidate.id === "range_expansion");

    expect(signal).toMatchObject({ direction: "in", strength: "strong", barIndex: 4 });
    expect(signal?.evidence.compressedHigh).toBeCloseTo(10.16);
  });

  it("detects a VWAP reclaim when previous close was below VWAP", () => {
    const bars = [
      bar(0, 10, 10.5, 9.8, 10.1, 100_000),
      bar(1, 10.1, 10.55, 9.9, 10.05, 100_000),
      bar(2, 10.05, 10.15, 9.7, 9.85, 100_000),
      bar(3, 9.85, 10.25, 9.8, 10.2, 100_000),
    ];

    const signal = detectTradeCandidateSignals(bars).find((candidate) => candidate.id === "vwap_reclaim");

    expect(signal).toMatchObject({ direction: "in", strength: "confirmed" });
    expect(signal?.evidence.previousClose).toBeCloseTo(9.85);
  });

  it("detects an SMA reclaim when previous close was below SMA and current close reclaims it", () => {
    const bars: Bar[] = [];
    for (let index = 0; index < 20; index += 1) {
      const close = 10 + index * 0.02;
      bars.push(bar(index, close, close + 0.05, close - 0.05, close));
    }
    bars.push(bar(20, 10.32, 10.36, 9.4, 9.45));
    bars.push(bar(21, 9.5, 10.7, 9.48, 10.6));

    const signal = detectTradeCandidateSignals(bars, { smaPeriod: 20 }).find((candidate) => candidate.id === "sma_reclaim");

    expect(signal).toMatchObject({ direction: "in" });
  });

  it("adds volume expansion evidence on bullish candles but does not promote it to a standalone IN marker", () => {
    const bars = [
      bar(0, 10, 10.05, 9.95, 10, 80_000),
      bar(1, 10, 10.05, 9.95, 10.01, 80_000),
      bar(2, 10.01, 10.05, 9.97, 10.04, 320_000),
    ];

    const signals = detectTradeCandidateSignals(bars, { enabledSignalIds: ["volume_expansion"] });
    const volumeSignal = signals.find((candidate) => candidate.id === "volume_expansion");

    expect(volumeSignal).toMatchObject({ direction: "in", strength: "confirmed" });
    expect(signals.map((signal) => signal.id)).toEqual(["volume_expansion"]);
  });

  it("marks the latest bar watch-only when activeLastBar is enabled", () => {
    const bars = [
      bar(0, 10.05, 10.2, 9.95, 10.1),
      bar(1, 10.1, 10.3, 10, 10.18),
      bar(2, 10.18, 10.35, 10.08, 10.22),
      bar(3, 10.22, 10.45, 10.12, 10.25),
      bar(4, 10.25, 10.55, 10.2, 10.4),
      bar(5, 10.4, 11.2, 10.35, 11.05, 360_000),
    ];

    const breakoutSignals = detectTradeCandidateSignals(bars, { activeLastBar: true })
      .filter((signal) => signal.id === "breakout_candidate");

    expect(breakoutSignals).toHaveLength(1);
    expect(breakoutSignals[0]).toMatchObject({ strength: "watch", barIndex: 5 });
    expect((breakoutSignals[0] as TradeCandidateSignal & { confirmationTime?: number }).confirmationTime).toBeUndefined();
  });

  it("honors enabledSignalIds and skips disabled sources", () => {
    const bars = [
      bar(0, 10, 10.2, 9.95, 10.1, 80_000),
      bar(1, 10.1, 10.3, 10.05, 10.2, 80_000),
      bar(2, 10.2, 10.45, 10.15, 10.4, 320_000),
    ];

    const signals = detectTradeCandidateSignals(bars, { enabledSignalIds: ["volume_expansion"] });

    expect(signals.map((signal) => signal.id)).toEqual(["volume_expansion"]);
  });
});

describe("trade candidate OUT rules", () => {
  it("detects a failed breakout close back below prior support as an OUT candidate", () => {
    const bars = [
      bar(0, 10, 10.2, 9.6, 9.65),
      bar(1, 9.65, 10.4, 9.6, 10.3),
      bar(2, 10.3, 11.2, 10.25, 11.1),
      bar(3, 11.05, 11.4, 10.6, 10.7),
      bar(4, 10.7, 10.85, 10.5, 10.55),
      bar(5, 10.5, 10.55, 9.45, 9.5, 220_000),
    ];

    const signals = detectTradeCandidateSignals(bars);
    const failed = signals.filter((signal) => signal.direction === "out" && signal.sourcePatternId === "failed_breakout");

    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ direction: "out", id: "candle_pattern_exit", strength: "confirmed", barIndex: 5 });
  });

  it("detects a local breakdown after an uptrend as a visible OUT candidate", () => {
    const bars = [
      bar(0, 10.02, 10.08, 10.0, 10.05),
      bar(1, 10.05, 10.16, 10.04, 10.14),
      bar(2, 10.14, 10.27, 10.12, 10.25),
      bar(3, 10.25, 10.35, 10.22, 10.33),
      bar(4, 10.33, 10.43, 10.3, 10.41),
      bar(5, 10.41, 10.44, 10.32, 10.34),
      bar(6, 10.34, 10.36, 10.24, 10.26),
      bar(7, 10.26, 10.27, 10.16, 10.17),
    ];

    const breakdown = detectTradeCandidateSignals(bars, { lookback: 4 })
      .find((signal) => signal.direction === "out" && signal.sourcePatternId === "failed_breakout");

    expect(breakdown).toMatchObject({ direction: "out", id: "candle_pattern_exit", strength: "confirmed", barIndex: 7 });
  });

  it("does not emit a failed breakout OUT when bearish close stays above prior support", () => {
    const bars = [
      bar(0, 10, 10.2, 9.9, 10.1),
      bar(1, 10.1, 10.3, 10.05, 10.18),
      bar(2, 10.18, 10.45, 10.1, 10.3),
      bar(3, 10.32, 10.6, 10.18, 10.22),
    ];

    const failedBreakouts = detectTradeCandidateSignals(bars).filter((signal) => signal.sourcePatternId === "failed_breakout");
    expect(failedBreakouts).toEqual([]);
  });

  it("detects a VWAP loss OUT when previous close was above VWAP", () => {
    const bars = [
      bar(0, 10, 10.2, 9.8, 10.1, 100_000),
      bar(1, 10.1, 10.6, 10, 10.5, 100_000),
      bar(2, 10.5, 10.7, 10.4, 10.6, 100_000),
      bar(3, 10.55, 10.65, 10.3, 10.32, 100_000),
    ];

    const vwapLoss = detectTradeCandidateSignals(bars).find((signal) => signal.direction === "out" && signal.sourcePatternId === "vwap_loss");

    expect(vwapLoss).toMatchObject({ direction: "out", id: "candle_pattern_exit", strength: "confirmed" });
  });

  it("detects an SMA loss OUT when previous close was above SMA", () => {
    const bars: Bar[] = [];
    for (let index = 0; index < 22; index += 1) {
      const close = 10 + index * 0.02;
      bars.push(bar(index, close, close + 0.05, close - 0.05, close));
    }
    bars.push(bar(22, bars[bars.length - 1].close + 0.1, bars[bars.length - 1].close + 0.15, bars[bars.length - 1].close - 0.7, bars[bars.length - 1].close - 0.6));
    bars.push(bar(23, bars[bars.length - 1].close, bars[bars.length - 1].close + 0.05, bars[bars.length - 1].close - 0.5, bars[bars.length - 1].close - 0.45));

    const smaLoss = detectTradeCandidateSignals(bars, { smaPeriod: 20 }).find((signal) => signal.direction === "out" && signal.sourcePatternId === "sma_loss");

    expect(smaLoss).toMatchObject({ direction: "out", id: "candle_pattern_exit", strength: "confirmed" });
  });

  it("bridges confirmed bullish engulfing into IN candidates and bearish patterns stay in OUT", () => {
    const bars = [
      bar(0, 10.6, 10.7, 10.35, 10.45),
      bar(1, 10.45, 10.5, 10.15, 10.25),
      bar(2, 10.25, 10.3, 9.95, 10.05),
      bar(3, 10.05, 10.1, 9.75, 9.85),
      bar(4, 9.85, 9.9, 9.55, 9.65),
      bar(5, 9.7, 9.78, 9.25, 9.35),
      bar(6, 9.3, 9.9, 9.2, 9.82, 200_000),
    ];

    const signals = detectTradeCandidateSignals(bars);
    const inFromBullishEngulfing = signals.filter((signal) => signal.direction === "in" && signal.id === "candle_pattern_entry" && signal.sourcePatternId === "bullish_engulfing");
    const outFromBullishEngulfing = signals.filter((signal) => signal.direction === "out" && signal.sourcePatternId === "bullish_engulfing");

    expect(inFromBullishEngulfing.length).toBeGreaterThanOrEqual(1);
    expect(outFromBullishEngulfing).toEqual([]);
  });

  it("bridges confirmed bearish engulfing into OUT candidates", () => {
    const bars = [
      bar(0, 9.4, 9.65, 9.35, 9.55),
      bar(1, 9.55, 9.85, 9.5, 9.75),
      bar(2, 9.75, 10.05, 9.7, 9.95),
      bar(3, 9.95, 10.25, 9.9, 10.15),
      bar(4, 10.15, 10.45, 10.1, 10.35),
      bar(5, 10.3, 10.75, 10.25, 10.65),
      bar(6, 10.7, 10.78, 10.1, 10.2),
    ];

    const bearishEngulfing = detectTradeCandidateSignals(bars).find((signal) => signal.id === "candle_pattern_exit" && signal.sourcePatternId === "bearish_engulfing");

    expect(bearishEngulfing).toMatchObject({ direction: "out", strength: "confirmed" });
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

    expect(detectTradeCandidateSignals(bars).filter((signal) => signal.direction === "out")).toEqual([]);
  });
});

describe("trade candidate signal deduplication", () => {
  function makeSignal(
    overrides: Partial<TradeCandidateSignal> & Pick<TradeCandidateSignal, "direction" | "barIndex">,
  ): TradeCandidateSignal {
    return {
      id: "breakout_candidate",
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

      // Same priority, no stronger signal: the latest within the wave wins.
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
        makeSignal({ direction: "in", barIndex: 5, id: "breakout_candidate", strength: "strong", confidence: 78 }),
        makeSignal({ direction: "in", barIndex: 5, id: "momentum_breakout", strength: "confirmed", confidence: 68 }),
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
