import { describe, expect, it } from "vitest";
import { rankMomentumSignals, type MomentumSignalCandidate } from "../momentum-signal-ranking";

function candidate(overrides: Partial<MomentumSignalCandidate> = {}): MomentumSignalCandidate {
  return {
    symbol: "SHOP.TO",
    signalId: "liquidity_sweep_displacement_bullish",
    lane: "MAIN",
    volumeSurge: 5,
    sessionGainPercent: null,
    ...overrides,
  };
}

describe("rankMomentumSignals", () => {
  it("ranks main lane ahead of a test-lane signal regardless of its other metrics", () => {
    const ranked = rankMomentumSignals([
      candidate({ symbol: "BNS.TO", lane: "TEST", volumeSurge: 100 }),
      candidate({ symbol: "SHOP.TO", lane: "MAIN", volumeSurge: 4.5 }),
    ]);
    expect(ranked.map(({ symbol }) => symbol)).toEqual(["SHOP.TO", "BNS.TO"]);
  });

  it("uses fallback pattern priority until both candidates have sufficient expectancy samples", () => {
    const ranked = rankMomentumSignals([
      candidate({ signalId: "fvg_retrace_bullish", volumeSurge: 3 }),
      candidate({ signalId: "liquidity_sweep_fvg_bullish", volumeSurge: 3 }),
    ]);
    expect(ranked[0].signalId).toBe("liquidity_sweep_fvg_bullish");
  });

  it("uses expectancy only when each compared pattern meets the sample threshold", () => {
    const ranked = rankMomentumSignals([
      candidate({ signalId: "liquidity_sweep_fvg_bullish", expectancyR: 2, expectancySampleCount: 29 }),
      candidate({ signalId: "fvg_retrace_bullish", expectancyR: 1, expectancySampleCount: 30 }),
    ]);
    expect(ranked[0].signalId).toBe("liquidity_sweep_fvg_bullish");
  });

  it("uses established expectancy, then volume surge, then verified session gain", () => {
    const ranked = rankMomentumSignals([
      candidate({ symbol: "A.TO", expectancyR: 1, expectancySampleCount: 30, volumeSurge: 8, sessionGainPercent: 20 }),
      candidate({ symbol: "B.TO", expectancyR: 2, expectancySampleCount: 30, volumeSurge: 4.5, sessionGainPercent: 5 }),
      candidate({ symbol: "C.TO", expectancyR: 2, expectancySampleCount: 30, volumeSurge: 4.5, sessionGainPercent: 10 }),
    ]);
    expect(ranked.map(({ symbol }) => symbol)).toEqual(["C.TO", "B.TO", "A.TO"]);
  });

  it("uses stable symbol and signal ID tie-breaks and does not mutate input", () => {
    const input = [
      candidate({ symbol: "Z.TO", signalId: "fvg_retrace_bullish" }),
      candidate({ symbol: "A.TO", signalId: "liquidity_sweep_fvg_bullish" }),
    ];
    const ranked = rankMomentumSignals(input);
    expect(ranked.map(({ symbol }) => symbol)).toEqual(["A.TO", "Z.TO"]);
    expect(input[0].symbol).toBe("Z.TO");
  });

  it("does not infer session gain when its value is unavailable", () => {
    const ranked = rankMomentumSignals([
      candidate({ symbol: "Z.TO", volumeSurge: 4.5, sessionGainPercent: null }),
      candidate({ symbol: "A.TO", volumeSurge: 4.5, sessionGainPercent: null }),
    ]);
    expect(ranked.map(({ symbol }) => symbol)).toEqual(["A.TO", "Z.TO"]);
  });
});
