import { describe, expect, it } from "vitest";
import { createTradeCandidateChartMarkers } from "../trade-candidate-markers";
import { type TradeCandidateSignal } from "@/lib/trading-engine/trade-candidate-markers";

function makeSignal(overrides: Partial<TradeCandidateSignal>): TradeCandidateSignal {
  return {
    id: "liquidity_sweep_fvg_bullish",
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
      makeSignal({ id: "liquidity_sweep_fvg_bearish", direction: "out", time: 1 }),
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

  it("at the same bar timestamp, the higher-priority signal wins (OUT > IN)", () => {
    const markers = createTradeCandidateChartMarkers([
      makeSignal({ id: "liquidity_sweep_displacement_bullish", direction: "in", strength: "confirmed", confidence: 70, time: 1, barIndex: 5 }),
      makeSignal({ id: "liquidity_sweep_fvg_bearish", direction: "out", strength: "confirmed", confidence: 70, time: 1, barIndex: 5 }),
    ]);

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ text: "OUT" });
  });

  it("collapses same-direction same-bar collisions by confidence, keeping the strongest", () => {
    const markers = createTradeCandidateChartMarkers([
      makeSignal({ id: "liquidity_sweep_displacement_bullish", direction: "in", strength: "confirmed", confidence: 60, time: 1, barIndex: 5 }),
      makeSignal({ id: "liquidity_sweep_fvg_bullish", direction: "in", strength: "strong", confidence: 90, time: 1, barIndex: 5 }),
    ]);

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ size: 1.25 });
  });

  it("keeps the last 3 per direction: most recent gets the label, older 2 are demoted dots", () => {
    const markers = createTradeCandidateChartMarkers([
      // IN history (oldest -> newest). 4 INs total; oldest should be dropped.
      makeSignal({ id: "liquidity_sweep_fvg_bullish", direction: "in", strength: "strong", time: 100, barIndex: 1 }),
      makeSignal({ id: "liquidity_sweep_fvg_bullish", direction: "in", strength: "strong", time: 200, barIndex: 2 }),
      makeSignal({ id: "liquidity_sweep_fvg_bullish", direction: "in", strength: "strong", time: 300, barIndex: 3 }),
      makeSignal({ id: "liquidity_sweep_fvg_bullish", direction: "in", strength: "strong", time: 400, barIndex: 4 }),
      // OUT history (3 total; all kept).
      makeSignal({ id: "liquidity_sweep_fvg_bearish", direction: "out", strength: "strong", time: 500, barIndex: 5 }),
      makeSignal({ id: "liquidity_sweep_fvg_bearish", direction: "out", strength: "strong", time: 600, barIndex: 6 }),
      makeSignal({ id: "liquidity_sweep_fvg_bearish", direction: "out", strength: "strong", time: 700, barIndex: 7 }),
    ]);

    // 3 IN + 3 OUT = 6 total markers
    expect(markers).toHaveLength(6);

    // The oldest IN (barIndex 1) should have been dropped
    expect(markers.find((m) => m.id?.endsWith(":100"))).toBeUndefined();

    // Most recent IN (barIndex 4) is the prominent one
    const recentIn = markers.find((m) => m.id?.endsWith(":400"));
    expect(recentIn).toMatchObject({ text: "IN", size: 1.25, color: "#22c55e" });

    // Older INs (barIndex 2 and 3) are demoted dots
    const oldIn2 = markers.find((m) => m.id?.endsWith(":200"));
    expect(oldIn2).toMatchObject({ text: "", size: 0.6, color: "#22c55e80" });
    const oldIn3 = markers.find((m) => m.id?.endsWith(":300"));
    expect(oldIn3).toMatchObject({ text: "", size: 0.6, color: "#22c55e80" });

    // Most recent OUT is prominent
    const recentOut = markers.find((m) => m.id?.endsWith(":700"));
    expect(recentOut).toMatchObject({ text: "OUT", size: 1.25, color: "#ef4444" });

    // Older OUTs are demoted
    expect(markers.find((m) => m.id?.endsWith(":500"))).toMatchObject({ text: "", size: 0.6, color: "#ef444480" });
    expect(markers.find((m) => m.id?.endsWith(":600"))).toMatchObject({ text: "", size: 0.6, color: "#ef444480" });
  });
});
