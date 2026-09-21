import { describe, expect, it } from "vitest";
import { type Bar } from "@/lib/market-data/types";
import {
  DEFAULT_CANDLESTICK_PATTERN_OPTIONS,
  detectCandlestickPatterns,
  getContinuationConfirmation,
  getPatternWindow,
  hasGapDown,
  hasGapUp,
  hasPrimaryContinuationTrend,
  isGapPreserved,
  isInNeckClose,
  isOnNeckClose,
  isPiercingLineClose,
  isThrustingLineClose,
  type CandlePatternId,
} from "@/lib/trading-engine/candlestick-patterns";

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

function downtrend(startIndex = 0): Bar[] {
  return [
    bar(startIndex, 10.6, 10.7, 10.35, 10.45),
    bar(startIndex + 1, 10.45, 10.5, 10.15, 10.25),
    bar(startIndex + 2, 10.25, 10.3, 9.95, 10.05),
    bar(startIndex + 3, 10.05, 10.1, 9.75, 9.85),
    bar(startIndex + 4, 9.85, 9.9, 9.55, 9.65),
  ];
}

function uptrend(startIndex = 0): Bar[] {
  return [
    bar(startIndex, 9.4, 9.65, 9.35, 9.55),
    bar(startIndex + 1, 9.55, 9.85, 9.5, 9.75),
    bar(startIndex + 2, 9.75, 10.05, 9.7, 9.95),
    bar(startIndex + 3, 9.95, 10.25, 9.9, 10.15),
    bar(startIndex + 4, 10.15, 10.45, 10.1, 10.35),
  ];
}

function ids(signals: ReturnType<typeof detectCandlestickPatterns>): CandlePatternId[] {
  return signals.map((signal) => signal.id);
}

describe("continuation candlestick helpers", () => {
  it("detects primary continuation trend context separately from local reversal pullbacks", () => {
    const bars = uptrend();

    expect(hasPrimaryContinuationTrend(bars, 5, 5, "up")).toBe(true);
    expect(hasPrimaryContinuationTrend(bars, 5, 5, "down")).toBe(false);
    expect(hasPrimaryContinuationTrend([bars[0], bars[1]], 2, 5, "up")).toBe(false);
  });

  it("computes pattern-window high and low safely", () => {
    const bars = [bar(0, 10, 11, 9.8, 10.8), bar(1, 10.8, 11.3, 10.5, 10.7), bar(2, 10.7, 10.9, 10.2, 10.4)];
    const malformed = bar(3, 10, 9, 11, 10);
    const zeroRange = bar(4, 10, 10, 10, 10);

    expect(getPatternWindow(bars, 0, 2)).toMatchObject({ startIndex: 0, endIndex: 2, high: 11.3, low: 9.8 });
    expect(getPatternWindow([...bars, malformed], 0, 2)).toMatchObject({ high: 11.3, low: 9.8 });
    expect(getPatternWindow([zeroRange], 0, 0)).toBeNull();
    expect(getPatternWindow(bars, 2, 1)).toBeNull();
  });

  it("confirms bullish and bearish continuations only after pattern-boundary breaks", () => {
    const bullishPattern = [bar(0, 10, 10.5, 9.8, 10.4), bar(1, 10.35, 10.45, 10.1, 10.2)];
    const bullishIntrabarBreak = bar(2, 10.3, 10.55, 10.2, 10.45);
    const bullishCloseBreak = bar(2, 10.3, 10.6, 10.2, 10.56);
    const bearishPattern = [bar(0, 10, 10.2, 9.5, 9.6), bar(1, 9.65, 9.9, 9.55, 9.75)];
    const bearishBreak = bar(2, 9.7, 9.8, 9.45, 9.52);

    expect(getContinuationConfirmation([...bullishPattern, bullishIntrabarBreak], 0, 1, "bullish")).toMatchObject({
      confirmed: true,
      strength: "confirmed",
      confirmationLevel: 10.5,
      confirmationMode: "intrabar_break",
      confirmationTime: bullishIntrabarBreak.time,
    });
    expect(getContinuationConfirmation([...bullishPattern, bullishCloseBreak], 0, 1, "bullish")?.confirmationMode).toBe("close_break");
    expect(getContinuationConfirmation([...bearishPattern, bearishBreak], 0, 1, "bearish")).toMatchObject({
      confirmed: true,
      confirmationLevel: 9.5,
      confirmationMode: "intrabar_break",
    });
    expect(getContinuationConfirmation(bullishPattern, 0, 1, "bullish")).toMatchObject({ confirmed: false, strength: "watch", confirmationMode: "unconfirmed" });
    expect(getContinuationConfirmation([...bullishPattern, bullishCloseBreak], 0, 1, "bullish", { activeLastBar: true })).toMatchObject({ confirmed: false, strength: "watch" });
  });

  it("detects gap direction and whether the gap remains preserved", () => {
    const previous = bar(0, 10, 10.2, 9.8, 10.1);
    const gapUp = bar(1, 10.5, 10.8, 10.35, 10.7);
    const gapDown = bar(1, 9.3, 9.45, 9.1, 9.2);
    const holdsUpGap = bar(2, 10.55, 10.7, 10.25, 10.4);
    const fillsUpGap = bar(2, 10.3, 10.4, 10.15, 10.2);
    const malformed = bar(9, 10, 9, 11, 10);

    expect(hasGapUp(previous, gapUp)).toBe(true);
    expect(hasGapDown(previous, gapDown)).toBe(true);
    expect(isGapPreserved(previous, gapUp, holdsUpGap, "up")).toBe(true);
    expect(isGapPreserved(previous, gapUp, fillsUpGap, "up")).toBe(false);
    expect(hasGapUp(malformed, gapUp)).toBe(false);
  });

  it("separates Piercing Line, Thrusting Line, On Neck, and In Neck close boundaries", () => {
    const bearish = bar(0, 10, 10.2, 8.8, 9);
    const piercing = bar(1, 8.9, 9.8, 8.85, 9.6);
    const thrusting = bar(1, 8.9, 9.45, 8.85, 9.4);
    const onNeck = bar(1, 8.85, 9.05, 8.8, 8.9);
    const inNeck = bar(1, 8.9, 9.25, 8.85, 9.2);
    const zeroRange = bar(2, 10, 10, 10, 10);

    expect(isPiercingLineClose(bearish, piercing)).toBe(true);
    expect(isThrustingLineClose(bearish, piercing)).toBe(false);
    expect(isThrustingLineClose(bearish, thrusting)).toBe(true);
    expect(isPiercingLineClose(bearish, thrusting)).toBe(false);
    expect(isOnNeckClose(bearish, onNeck)).toBe(true);
    expect(isInNeckClose(bearish, inNeck)).toBe(true);
    expect(isOnNeckClose(zeroRange, onNeck)).toBe(false);
  });
});

describe("detectCandlestickPatterns", () => {
  it("exports conservative default thresholds", () => {
    expect(DEFAULT_CANDLESTICK_PATTERN_OPTIONS.trendLookback).toBeGreaterThanOrEqual(3);
    expect(DEFAULT_CANDLESTICK_PATTERN_OPTIONS.dojiBodyToRangeMax).toBeLessThanOrEqual(0.1);
    expect(DEFAULT_CANDLESTICK_PATTERN_OPTIONS.minConfidenceToDisplay).toBeGreaterThanOrEqual(50);
  });

  it("sorts input bars, ignores malformed bars, and avoids throwing on zero-range candles", () => {
    const validHammer = bar(5, 9.6, 9.72, 9, 9.68);
    const malformed = bar(99, 10, 9, 11, 10);
    const zeroRange = bar(98, 10, 10, 10, 10);
    const unsorted = [validHammer, malformed, zeroRange, ...downtrend()].reverse();

    const signals = detectCandlestickPatterns(unsorted);

    expect(ids(signals)).toContain("hammer");
    expect(signals.every((signal) => Number.isFinite(signal.time))).toBe(true);
  });

  it("detects a hammer after a decline and confirms it with the next bullish bar", () => {
    const hammer = bar(5, 9.6, 9.72, 9, 9.68);
    const confirmation = bar(6, 9.7, 9.95, 9.65, 9.9);

    const signal = detectCandlestickPatterns([...downtrend(), hammer, confirmation])
      .find((candidate) => candidate.id === "hammer");

    expect(signal).toMatchObject({
      id: "hammer",
      family: "reversal",
      direction: "bullish",
      strength: "confirmed",
      role: "entry",
      time: hammer.time,
      confirmationTime: confirmation.time,
    });
    expect(signal?.evidence.priorDecline).toBe(true);
  });

  it("keeps a latest-bar hammer provisional when the last bar is still active", () => {
    const hammer = bar(5, 9.6, 9.72, 9, 9.68);

    const signal = detectCandlestickPatterns([...downtrend(), hammer], { activeLastBar: true })
      .find((candidate) => candidate.id === "hammer");

    expect(signal).toMatchObject({
      id: "hammer",
      family: "reversal",
      strength: "watch",
      role: "warning",
    });
    expect(signal?.confirmationTime).toBeUndefined();
  });

  it("does not detect a bullish reversal pattern without prior decline context", () => {
    const hammer = bar(5, 10.45, 10.55, 9.8, 10.5);

    const signals = detectCandlestickPatterns([...uptrend(), hammer]);

    expect(ids(signals)).not.toContain("hammer");
  });

  it("detects inverted hammer and shooting star from the same wick shape in opposite trend contexts", () => {
    const invertedHammer = bar(5, 9.62, 10.3, 9.55, 9.7);
    const bullishConfirmation = bar(6, 9.72, 10.4, 9.7, 10.25);
    const shootingStar = bar(5, 10.38, 11.05, 10.3, 10.45);
    const bearishConfirmation = bar(6, 10.42, 10.5, 10, 10.05);

    const bullishSignals = detectCandlestickPatterns([...downtrend(), invertedHammer, bullishConfirmation]);
    const bearishSignals = detectCandlestickPatterns([...uptrend(), shootingStar, bearishConfirmation]);

    expect(ids(bullishSignals)).toContain("inverted_hammer");
    expect(ids(bearishSignals)).toContain("shooting_star");
  });

  it("detects hanging man after an advance", () => {
    const hangingMan = bar(5, 10.35, 10.45, 9.7, 10.42);
    const confirmation = bar(6, 10.4, 10.42, 10.05, 10.1);

    const signal = detectCandlestickPatterns([...uptrend(), hangingMan, confirmation])
      .find((candidate) => candidate.id === "hanging_man");

    expect(signal).toMatchObject({
      direction: "bearish",
      strength: "confirmed",
      role: "exit",
    });
  });

  it("detects bullish and bearish engulfing patterns", () => {
    const bearish = bar(5, 9.7, 9.78, 9.25, 9.35);
    const bullishEngulf = bar(6, 9.3, 9.9, 9.2, 9.82);
    const bullish = bar(5, 10.3, 10.75, 10.25, 10.65);
    const bearishEngulf = bar(6, 10.7, 10.78, 10.1, 10.2);

    expect(ids(detectCandlestickPatterns([...downtrend(), bearish, bullishEngulf]))).toContain("bullish_engulfing");
    expect(ids(detectCandlestickPatterns([...uptrend(), bullish, bearishEngulf]))).toContain("bearish_engulfing");
  });

  it("detects piercing line and dark cloud cover", () => {
    const bearish = bar(5, 9.9, 9.95, 9.25, 9.3);
    const piercing = bar(6, 9.25, 9.7, 9.15, 9.65);
    const bullish = bar(5, 10.1, 10.75, 10.05, 10.7);
    const darkCloud = bar(6, 10.75, 10.85, 10.25, 10.35);

    expect(ids(detectCandlestickPatterns([...downtrend(), bearish, piercing]))).toContain("piercing_line");
    expect(ids(detectCandlestickPatterns([...uptrend(), bullish, darkCloud]))).toContain("dark_cloud_cover");
  });

  it("detects doji star as a neutral warning after a trend", () => {
    const doji = bar(5, 9.62, 9.9, 9.4, 9.64);

    const signal = detectCandlestickPatterns([...downtrend(), doji])
      .find((candidate) => candidate.id === "doji_star");

    expect(signal).toMatchObject({
      direction: "neutral",
      strength: "watch",
      role: "warning",
    });
  });

  it("detects morning and evening star patterns, including doji variants through the label", () => {
    const morningFirst = bar(5, 9.75, 9.8, 9.05, 9.15);
    const morningDoji = bar(6, 9.08, 9.22, 9, 9.1);
    const morningThird = bar(7, 9.15, 9.65, 9.1, 9.58);
    const eveningFirst = bar(5, 10.25, 10.9, 10.2, 10.8);
    const eveningDoji = bar(6, 10.86, 10.95, 10.74, 10.84);
    const eveningThird = bar(7, 10.78, 10.82, 10.25, 10.4);

    const morning = detectCandlestickPatterns([...downtrend(), morningFirst, morningDoji, morningThird])
      .find((candidate) => candidate.id === "morning_star");
    const evening = detectCandlestickPatterns([...uptrend(), eveningFirst, eveningDoji, eveningThird])
      .find((candidate) => candidate.id === "evening_star");

    expect(morning).toMatchObject({ label: "Morning Doji Star", strength: "strong", role: "entry" });
    expect(evening).toMatchObject({ label: "Evening Doji Star", strength: "strong", role: "exit" });
  });

  it("detects three white soldiers and three black crows", () => {
    const soldiers = [
      bar(5, 9.55, 9.95, 9.5, 9.9),
      bar(6, 9.75, 10.2, 9.7, 10.15),
      bar(7, 10, 10.45, 9.95, 10.4),
    ];
    const crows = [
      bar(5, 10.45, 10.5, 10.05, 10.1),
      bar(6, 10.25, 10.3, 9.8, 9.85),
      bar(7, 10, 10.05, 9.55, 9.6),
    ];

    expect(ids(detectCandlestickPatterns([...downtrend(), ...soldiers]))).toContain("three_white_soldiers");
    expect(ids(detectCandlestickPatterns([...uptrend(), ...crows]))).toContain("three_black_crows");
  });

  it("detects three inside up/down and three outside up/down", () => {
    const insideUp = [
      bar(5, 9.8, 9.85, 9.25, 9.3),
      bar(6, 9.38, 9.65, 9.35, 9.6),
      bar(7, 9.58, 9.95, 9.55, 9.9),
    ];
    const insideDown = [
      bar(5, 10.2, 10.75, 10.15, 10.7),
      bar(6, 10.62, 10.65, 10.38, 10.45),
      bar(7, 10.48, 10.5, 10.05, 10.1),
    ];
    const outsideUp = [
      bar(5, 9.75, 9.8, 9.25, 9.35),
      bar(6, 9.3, 9.9, 9.2, 9.85),
      bar(7, 9.82, 10.15, 9.8, 10.1),
    ];
    const outsideDown = [
      bar(5, 10.25, 10.75, 10.2, 10.65),
      bar(6, 10.7, 10.8, 10.1, 10.15),
      bar(7, 10.18, 10.2, 9.85, 9.9),
    ];

    expect(ids(detectCandlestickPatterns([...downtrend(), ...insideUp]))).toContain("three_inside_up");
    expect(ids(detectCandlestickPatterns([...uptrend(), ...insideDown]))).toContain("three_inside_down");
    expect(ids(detectCandlestickPatterns([...downtrend(), ...outsideUp]))).toContain("three_outside_up");
    expect(ids(detectCandlestickPatterns([...uptrend(), ...outsideDown]))).toContain("three_outside_down");
  });

  it("detects rising/falling three methods and mat hold as continuation-family signals", () => {
    const rising = [
      bar(5, 10.35, 11.1, 10.3, 11),
      bar(6, 10.9, 10.98, 10.72, 10.82),
      bar(7, 10.82, 10.9, 10.62, 10.76),
      bar(8, 10.74, 10.88, 10.65, 10.78),
      bar(9, 10.8, 11.12, 10.75, 11.05),
      bar(10, 11.08, 11.3, 11.02, 11.24),
    ];
    const falling = [
      bar(5, 9.65, 9.7, 8.9, 9),
      bar(6, 9.08, 9.28, 9.02, 9.14),
      bar(7, 9.18, 9.32, 9.1, 9.22),
      bar(8, 9.22, 9.3, 9.05, 9.16),
      bar(9, 9.1, 9.18, 8.88, 8.95),
      bar(10, 8.96, 9.02, 8.75, 8.82),
    ];
    const matHold = [
      bar(5, 10.35, 11, 10.3, 10.95),
      bar(6, 11.1, 11.3, 11.05, 11.22),
      bar(7, 11.18, 11.25, 11.02, 11.12),
      bar(8, 11.06, 11.18, 11.01, 11.1),
      bar(9, 11.12, 11.42, 11.08, 11.36),
      bar(10, 11.38, 11.55, 11.3, 11.5),
    ];

    const risingSignal = detectCandlestickPatterns([...uptrend(), ...rising]).find((signal) => signal.id === "rising_three_methods");
    const fallingSignal = detectCandlestickPatterns([...downtrend(), ...falling]).find((signal) => signal.id === "falling_three_methods");
    const matHoldSignal = detectCandlestickPatterns([...uptrend(), ...matHold]).find((signal) => signal.id === "mat_hold");

    expect(risingSignal).toMatchObject({ family: "continuation", direction: "bullish", strength: "strong", role: "entry", confirmationTime: rising[5].time });
    expect(fallingSignal).toMatchObject({ family: "continuation", direction: "bearish", strength: "strong", role: "exit", confirmationTime: falling[5].time });
    expect(matHoldSignal).toMatchObject({ family: "continuation", direction: "bullish", strength: "strong", role: "entry", confirmationTime: matHold[5].time });
  });

  it("detects upside/downside gap continuation patterns with preserved gaps", () => {
    const upsideTasuki = [
      bar(5, 10.35, 10.9, 10.3, 10.85),
      bar(6, 11.1, 11.35, 11.05, 11.3),
      bar(7, 11.25, 11.3, 11.02, 11.12),
      bar(8, 11.14, 11.5, 11.1, 11.45),
    ];
    const upsideGapThree = [
      bar(5, 10.35, 10.9, 10.3, 10.85),
      bar(6, 11.1, 11.35, 11.05, 11.3),
      bar(7, 11.22, 11.26, 10.95, 11),
      bar(8, 11.02, 11.5, 10.98, 11.42),
    ];
    const downsideTasuki = [
      bar(5, 9.65, 9.7, 9.1, 9.15),
      bar(6, 8.85, 8.9, 8.55, 8.6),
      bar(7, 8.66, 8.88, 8.62, 8.8),
      bar(8, 8.78, 8.82, 8.4, 8.46),
    ];
    const downsideGapThree = [
      bar(5, 9.65, 9.7, 9.1, 9.15),
      bar(6, 8.85, 8.9, 8.55, 8.6),
      bar(7, 8.68, 9, 8.62, 8.86),
      bar(8, 8.84, 8.88, 8.4, 8.48),
    ];

    const upsideTasukiSignal = detectCandlestickPatterns([...uptrend(), ...upsideTasuki]).find((signal) => signal.id === "upside_tasuki_gap");
    const upsideGapThreeSignal = detectCandlestickPatterns([...uptrend(), ...upsideGapThree]).find((signal) => signal.id === "upside_gap_three_methods");
    const downsideTasukiSignal = detectCandlestickPatterns([...downtrend(), ...downsideTasuki]).find((signal) => signal.id === "downside_tasuki_gap");
    const downsideGapThreeSignal = detectCandlestickPatterns([...downtrend(), ...downsideGapThree]).find((signal) => signal.id === "downside_gap_three_methods");

    expect(upsideTasukiSignal).toMatchObject({ family: "continuation", direction: "bullish", strength: "confirmed" });
    expect(upsideTasukiSignal?.evidence.gapPreserved).toBe(true);
    expect(upsideGapThreeSignal).toMatchObject({ family: "continuation", direction: "bullish", strength: "confirmed" });
    expect(downsideTasukiSignal).toMatchObject({ family: "continuation", direction: "bearish", strength: "confirmed" });
    expect(downsideTasukiSignal?.evidence.gapPreserved).toBe(true);
    expect(downsideGapThreeSignal).toMatchObject({ family: "continuation", direction: "bearish", strength: "confirmed" });
  });

  it("detects bearish weak-response continuation patterns without treating them as bullish entries", () => {
    const previous = bar(5, 9.7, 9.8, 8.8, 9);
    const confirmation = bar(7, 8.9, 8.95, 8.7, 8.76);
    const onNeck = detectCandlestickPatterns([...downtrend(), previous, bar(6, 8.85, 9, 8.8, 8.9), confirmation])
      .find((signal) => signal.id === "on_neck_line");
    const inNeck = detectCandlestickPatterns([...downtrend(), previous, bar(6, 8.9, 9.2, 8.85, 9.15), confirmation])
      .find((signal) => signal.id === "in_neck_line");
    const thrusting = detectCandlestickPatterns([...downtrend(), previous, bar(6, 8.95, 9.35, 8.9, 9.3), confirmation])
      .find((signal) => signal.id === "thrusting_line");

    expect(onNeck).toMatchObject({ family: "continuation", direction: "bearish", role: "exit", strength: "confirmed" });
    expect(inNeck).toMatchObject({ family: "continuation", direction: "bearish", role: "exit", strength: "confirmed" });
    expect(thrusting).toMatchObject({ family: "continuation", direction: "bearish", role: "exit", strength: "confirmed" });
  });

  it("requires continuation trend context and keeps unconfirmed/latest continuation signals watch-only", () => {
    const risingWithoutPrimaryUptrend = [
      bar(5, 9.65, 10.4, 9.6, 10.3),
      bar(6, 10.2, 10.28, 10.05, 10.12),
      bar(7, 10.12, 10.2, 9.98, 10.06),
      bar(8, 10.08, 10.18, 10, 10.1),
      bar(9, 10.12, 10.42, 10.08, 10.36),
      bar(10, 10.38, 10.6, 10.35, 10.55),
    ];
    const unconfirmedRising = [
      bar(5, 10.35, 11.1, 10.3, 11),
      bar(6, 10.9, 10.98, 10.72, 10.82),
      bar(7, 10.82, 10.9, 10.62, 10.76),
      bar(8, 10.74, 10.88, 10.65, 10.78),
      bar(9, 10.8, 11.12, 10.75, 11.05),
    ];
    const activeConfirmation = bar(10, 11.08, 11.3, 11.02, 11.24);

    expect(ids(detectCandlestickPatterns([...downtrend(), ...risingWithoutPrimaryUptrend]))).not.toContain("rising_three_methods");
    expect(detectCandlestickPatterns([...uptrend(), ...unconfirmedRising]).find((signal) => signal.id === "rising_three_methods"))
      .toMatchObject({ family: "continuation", strength: "watch", role: "warning" });
    expect(detectCandlestickPatterns([...uptrend(), ...unconfirmedRising, activeConfirmation], { activeLastBar: true }).find((signal) => signal.id === "rising_three_methods"))
      .toMatchObject({ family: "continuation", strength: "watch", role: "warning", confirmationTime: undefined });
  });

  it("keeps Thrusting Line and Piercing Line mutually exclusive", () => {
    const bearish = bar(5, 9.9, 10, 8.9, 9);
    const thrusting = bar(6, 8.95, 9.45, 8.9, 9.35);
    const thrustingConfirmation = bar(7, 9.3, 9.35, 8.75, 8.82);
    const piercing = bar(6, 8.95, 9.7, 8.9, 9.65);

    const thrustingIds = ids(detectCandlestickPatterns([...downtrend(), bearish, thrusting, thrustingConfirmation]));
    const piercingIds = ids(detectCandlestickPatterns([...downtrend(), bearish, piercing]));

    expect(thrustingIds).toContain("thrusting_line");
    expect(thrustingIds).not.toContain("piercing_line");
    expect(piercingIds).toContain("piercing_line");
    expect(piercingIds).not.toContain("thrusting_line");
  });

  it("does not promote On Neck or In Neck weak responses into bullish reversal entries", () => {
    const bearish = bar(5, 9.8, 9.85, 8.8, 9);
    const bearishBreak = bar(7, 8.92, 8.95, 8.7, 8.78);
    const onNeckSignals = detectCandlestickPatterns([...downtrend(), bearish, bar(6, 8.85, 9, 8.8, 8.9), bearishBreak]);
    const inNeckSignals = detectCandlestickPatterns([...downtrend(), bearish, bar(6, 8.9, 9.2, 8.85, 9.15), bearishBreak]);

    expect(ids(onNeckSignals)).toContain("on_neck_line");
    expect(ids(inNeckSignals)).toContain("in_neck_line");
    expect(onNeckSignals.some((signal) => signal.direction === "bullish" && signal.role === "entry")).toBe(false);
    expect(inNeckSignals.some((signal) => signal.direction === "bullish" && signal.role === "entry")).toBe(false);
  });

  it("does not detect deferred Three-Line Strike in v1", () => {
    const bullishStrikeLike = [
      bar(5, 10.35, 10.75, 10.3, 10.7),
      bar(6, 10.68, 11.05, 10.65, 11),
      bar(7, 10.98, 11.35, 10.95, 11.3),
      bar(8, 11.32, 11.38, 10.2, 10.25),
      bar(9, 10.26, 10.5, 10.1, 10.4),
    ];
    const bearishStrikeLike = [
      bar(5, 9.65, 9.7, 9.25, 9.3),
      bar(6, 9.32, 9.35, 8.95, 9),
      bar(7, 9.02, 9.05, 8.65, 8.7),
      bar(8, 8.68, 9.8, 8.62, 9.75),
      bar(9, 9.72, 9.85, 9.55, 9.65),
    ];

    expect(ids(detectCandlestickPatterns([...uptrend(), ...bullishStrikeLike]))).not.toContain("three_line_strike" as CandlePatternId);
    expect(ids(detectCandlestickPatterns([...downtrend(), ...bearishStrikeLike]))).not.toContain("three_line_strike" as CandlePatternId);
  });

  it("keeps three soldiers and three crows as reversal-family signals only", () => {
    const soldiers = [
      bar(5, 9.55, 9.95, 9.5, 9.9),
      bar(6, 9.75, 10.2, 9.7, 10.15),
      bar(7, 10, 10.45, 9.95, 10.4),
    ];
    const crows = [
      bar(5, 10.45, 10.5, 10.05, 10.1),
      bar(6, 10.25, 10.3, 9.8, 9.85),
      bar(7, 10, 10.05, 9.55, 9.6),
    ];

    const soldiersSignal = detectCandlestickPatterns([...downtrend(), ...soldiers]).find((signal) => signal.id === "three_white_soldiers");
    const crowsSignal = detectCandlestickPatterns([...uptrend(), ...crows]).find((signal) => signal.id === "three_black_crows");

    expect(soldiersSignal).toMatchObject({ family: "reversal", direction: "bullish" });
    expect(crowsSignal).toMatchObject({ family: "reversal", direction: "bearish" });
  });

  it("sorts mixed reversal and continuation same-bar collisions deterministically", () => {
    const overlapping = [
      bar(5, 9.8, 9.85, 9.05, 9.2),
      bar(6, 9.42, 9.55, 9.25, 9.44),
      bar(7, 9.48, 9.9, 9.45, 9.86),
    ];
    const continuation = [
      bar(8, 9.88, 10.3, 9.82, 10.22),
      bar(9, 10.18, 10.25, 10.05, 10.1),
      bar(10, 10.08, 10.18, 10, 10.12),
      bar(11, 10.14, 10.22, 10.02, 10.16),
      bar(12, 10.18, 10.35, 10.15, 10.3),
    ];

    const signals = detectCandlestickPatterns([...downtrend(), ...overlapping, ...continuation]);
    const duplicateTimeGroups = new Map<number, string[]>();
    for (const signal of signals) {
      duplicateTimeGroups.set(signal.time, [...duplicateTimeGroups.get(signal.time) ?? [], signal.id]);
    }

    expect(signals.map((signal) => `${signal.time}:${signal.id}`)).toEqual([...signals].sort((left, right) =>
      left.time - right.time || right.confidence - left.confidence || left.id.localeCompare(right.id)
    ).map((signal) => `${signal.time}:${signal.id}`));
    expect([...duplicateTimeGroups.values()].some((group) => group.length > 1)).toBe(true);
  });

  it("sorts overlapping same-time signals by strongest/highest-confidence priority", () => {
    const overlapping = [
      bar(5, 9.8, 9.85, 9.05, 9.2),
      bar(6, 9.42, 9.55, 9.25, 9.44),
      bar(7, 9.48, 9.9, 9.45, 9.86),
    ];

    const sameTimeSignals = detectCandlestickPatterns([...downtrend(), ...overlapping])
      .filter((signal) => signal.time === overlapping[2].time);

    expect(sameTimeSignals[0].id).toBe("morning_star");
    expect(sameTimeSignals.map((signal) => signal.id)).toContain("three_inside_up");
  });
});
