import { describe, expect, it } from "vitest";
import { createTradeCandidateChartMarkers } from "../trade-candidate-markers";
import { type TradeCandidateSignal } from "@/lib/trading-engine/trade-candidate-markers";

function makeSignal(overrides: Partial<TradeCandidateSignal>): TradeCandidateSignal {
  return {
    id: "breakout_candidate",
    direction: "in",
    time: 1_700_000_000,
    barIndex: 5,
    strength: "confirmed",
    confidence: 70,
    reasons: [],
    evidence: {},
    ...overrides,
  };
}

describe("createTradeCandidateChartMarkers", () => {
  it("maps IN candidates below bars with IN label", () => {
    const [marker] = createTradeCandidateChartMarkers([
      makeSignal({ direction: "in", strength: "strong" }),
    ]);

    expect(marker).toMatchObject({
      position: "belowBar",
      shape: "arrowUp",
      color: "#22c55e",
      text: "IN",
      size: 1.25,
    });
  });

  it("maps OUT candidates above bars with OUT label", () => {
    const [marker] = createTradeCandidateChartMarkers([
      makeSignal({ id: "candle_pattern_exit", direction: "out", sourcePatternId: "failed_breakout", time: 1 }),
    ]);

    expect(marker).toMatchObject({
      position: "aboveBar",
      shape: "arrowDown",
      color: "#ef4444",
      text: "OUT",
    });
  });

  it("hides watch-only signals from chart markers", () => {
    const markers = createTradeCandidateChartMarkers([
      makeSignal({ direction: "in", strength: "watch" }),
    ]);

    expect(markers).toEqual([]);
  });

  it("collapses same-bar collisions by priority so OUT > IN", () => {
    const markers = createTradeCandidateChartMarkers([
      makeSignal({ id: "breakout_candidate", direction: "in", strength: "confirmed", confidence: 70 }),
      makeSignal({ id: "candle_pattern_exit", direction: "out", strength: "confirmed", confidence: 70, sourcePatternId: "failed_breakout" }),
    ]);

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ text: "OUT" });
  });

  it("collapses same-direction same-bar collisions by confidence", () => {
    const markers = createTradeCandidateChartMarkers([
      makeSignal({ id: "volume_expansion", direction: "in", strength: "confirmed", confidence: 60, time: 1 }),
      makeSignal({ id: "breakout_candidate", direction: "in", strength: "strong", confidence: 90, time: 1 }),
    ]);

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ size: 1.25 });
  });

  it("demotes older markers so only the most recent per direction keeps the label", () => {
    const markers = createTradeCandidateChartMarkers([
      makeSignal({ id: "breakout_candidate", direction: "in", strength: "strong", time: 100 }),
      makeSignal({ id: "momentum_breakout", direction: "in", strength: "confirmed", time: 200 }),
      makeSignal({ id: "candle_pattern_exit", direction: "out", sourcePatternId: "failed_breakout", strength: "confirmed", time: 300 }),
    ]);

    const findByIdPrefix = (prefix: string) => markers.find((m) => m.id?.startsWith(prefix));

    const olderIn = findByIdPrefix("breakout_candidate");
    const recentIn = findByIdPrefix("momentum_breakout");
    const out = findByIdPrefix("candle_pattern_exit");

    expect(olderIn).toMatchObject({ text: "", size: 0.6, color: "#22c55e80" });
    expect(recentIn).toMatchObject({ text: "IN", size: 1 });
    expect(out).toMatchObject({ text: "OUT", color: "#ef4444" });
  });
});
