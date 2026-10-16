import { describe, expect, it } from "vitest";
import { resolveMomentumRiskPerTradePct } from "../momentum-risk-sizing";

describe("resolveMomentumRiskPerTradePct", () => {
  it("starts main-lane trades at 25% until realized P&L is positive", () => {
    expect(resolveMomentumRiskPerTradePct({ baseRiskPct: 1, realizedPnl: 0, lane: "MAIN" })).toBe(0.25);
    expect(resolveMomentumRiskPerTradePct({ baseRiskPct: 1, realizedPnl: -0.01, lane: "MAIN" })).toBe(0.25);
  });

  it("moves to full main-lane size only while realized P&L remains positive", () => {
    expect(resolveMomentumRiskPerTradePct({ baseRiskPct: 1, realizedPnl: 0.01, lane: "MAIN" })).toBe(1);
    expect(resolveMomentumRiskPerTradePct({ baseRiskPct: 1, realizedPnl: 0, lane: "MAIN" })).toBe(0.25);
  });

  it("halves whichever cushion tier applies to the no-news test lane", () => {
    expect(resolveMomentumRiskPerTradePct({ baseRiskPct: 1, realizedPnl: 0, lane: "TEST" })).toBe(0.125);
    expect(resolveMomentumRiskPerTradePct({ baseRiskPct: 1, realizedPnl: 1, lane: "TEST" })).toBe(0.5);
  });

  it("rejects invalid inputs and risk above the hard 2% cap", () => {
    expect(resolveMomentumRiskPerTradePct({ baseRiskPct: 2.01, realizedPnl: 0, lane: "MAIN" })).toBeNull();
    expect(resolveMomentumRiskPerTradePct({ baseRiskPct: 1, realizedPnl: Number.NaN, lane: "MAIN" })).toBeNull();
    expect(resolveMomentumRiskPerTradePct({ baseRiskPct: -1, realizedPnl: 0, lane: "MAIN" })).toBeNull();
  });
});
