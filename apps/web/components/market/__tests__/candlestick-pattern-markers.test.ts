import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONTINUATION_CANDLE_PATTERN_MARKER_IDS,
  DEFAULT_REVERSAL_CANDLE_PATTERN_MARKER_IDS,
  createCandlestickPatternMarkers,
  normalizeCandlePatternMarkerIds,
} from "../candlestick-pattern-markers";
import { type CandlePatternSignal } from "@/lib/trading-engine/candlestick-patterns";

function makeSignal(overrides: Partial<CandlePatternSignal>): CandlePatternSignal {
  return {
    id: "hammer",
    label: "Hammer",
    family: "reversal",
    direction: "bullish",
    strength: "confirmed",
    role: "entry",
    time: 1_700_000_000,
    barIndex: 10,
    confidence: 72,
    reasons: [],
    evidence: {},
    ...overrides,
  };
}

describe("createCandlestickPatternMarkers", () => {
  it("maps bullish entry candidates as IN markers below bars", () => {
    const [marker] = createCandlestickPatternMarkers([
      makeSignal({ id: "bullish_engulfing", label: "Bullish Engulfing", direction: "bullish", role: "entry" }),
    ]);

    expect(marker).toMatchObject({
      position: "belowBar",
      shape: "arrowUp",
      color: "#22c55e",
      text: "IN",
    });
  });

  it("maps bearish exit candidates as OUT markers above bars and hides watch-only warnings", () => {
    const markers = createCandlestickPatternMarkers([
      makeSignal({ id: "bearish_engulfing", label: "Bearish Engulfing", direction: "bearish", role: "exit", time: 1 }),
      makeSignal({ id: "shooting_star", label: "Shooting Star", direction: "bearish", role: "warning", strength: "watch", time: 2 }),
    ]);

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      position: "aboveBar",
      shape: "arrowDown",
      color: "#ef4444",
      text: "OUT",
    });
  });

  it("maps continuation candidates to the same IN/OUT user-facing markers", () => {
    const markers = createCandlestickPatternMarkers([
      makeSignal({ id: "rising_three_methods", label: "Rising Three Methods", family: "continuation", direction: "bullish", role: "entry", strength: "strong", time: 1 }),
      makeSignal({ id: "thrusting_line", label: "Thrusting Line", family: "continuation", direction: "bearish", role: "exit", time: 2 }),
    ]);

    expect(markers[0]).toMatchObject({
      position: "belowBar",
      shape: "arrowUp",
      color: "#22c55e",
      text: "IN",
      size: 1.25,
    });
    expect(markers[1]).toMatchObject({
      position: "aboveBar",
      shape: "arrowDown",
      color: "#ef4444",
      text: "OUT",
    });
  });

  it("hides neutral doji warnings from simplified chart markers", () => {
    const markers = createCandlestickPatternMarkers([
      makeSignal({ id: "doji_star", label: "Doji Star", direction: "neutral", role: "warning", strength: "watch" }),
    ]);

    expect(markers).toEqual([]);
  });

  it("filters markers by enabled pattern ids before collision priority", () => {
    const markers = createCandlestickPatternMarkers(
      [
        makeSignal({ id: "morning_star", label: "Morning Star", direction: "bullish", strength: "strong", role: "entry", confidence: 80 }),
        makeSignal({ id: "doji_star", label: "Doji Star", direction: "neutral", strength: "watch", role: "warning", confidence: 90 }),
      ],
      ["doji_star"],
    );

    expect(markers).toEqual([]);
  });

  it("normalizes duplicate and unsupported marker ids across reversal and continuation families", () => {
    expect(normalizeCandlePatternMarkerIds(["hammer", "hammer", "rising_three_methods", "unsupported" as never])).toEqual([
      "hammer",
      "rising_three_methods",
    ]);
    expect(DEFAULT_REVERSAL_CANDLE_PATTERN_MARKER_IDS).toContain("hammer");
    expect(DEFAULT_REVERSAL_CANDLE_PATTERN_MARKER_IDS).not.toContain("rising_three_methods");
    expect(DEFAULT_CONTINUATION_CANDLE_PATTERN_MARKER_IDS).toContain("rising_three_methods");
    expect(DEFAULT_CONTINUATION_CANDLE_PATTERN_MARKER_IDS).not.toContain("hammer");
  });

  it("collapses same-bar collisions to one visible marker by priority", () => {
    const markers = createCandlestickPatternMarkers([
      makeSignal({ id: "doji_star", label: "Doji Star", direction: "neutral", strength: "watch", role: "warning", confidence: 90 }),
      makeSignal({ id: "morning_star", label: "Morning Star", direction: "bullish", strength: "strong", role: "entry", confidence: 80 }),
      makeSignal({ id: "hammer", label: "Hammer", direction: "bullish", strength: "confirmed", role: "entry", confidence: 95, time: 1_700_000_060 }),
    ]);

    expect(markers).toHaveLength(2);
    expect(markers[0]).toMatchObject({ id: "morning_star:1700000000", text: "IN" });
    expect(markers[1]).toMatchObject({ id: "hammer:1700000060", text: "IN" });
  });
});
