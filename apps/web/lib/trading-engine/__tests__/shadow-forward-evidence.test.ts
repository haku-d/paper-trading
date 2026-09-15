import { describe, expect, it } from "vitest";
import {
  evaluateShadowForwardEvidence,
  type ShadowForwardDecision,
} from "@/lib/trading-engine/shadow-forward-evidence";
import type { ForwardPerformanceBar } from "@/lib/trading-engine/forward-performance";

function makeBars(startSeconds: number, closes: number[]): ForwardPerformanceBar[] {
  return closes.map((close, index) => ({
    time: startSeconds + index * 300,
    open: close,
    high: close + 0.1,
    low: close - 0.1,
    close,
    volume: 10_000,
  }));
}

function decision(overrides: Partial<ShadowForwardDecision> = {}): ShadowForwardDecision {
  return {
    id: "decision-1",
    symbol: "SHOP.TO",
    barTime: new Date(1_700_000_000 * 1000).toISOString(),
    generatedAt: new Date((1_700_000_000 + 10) * 1000).toISOString(),
    profileVersionId: "profile-v18",
    strategyVersion: "rules-mvp-1",
    qualityPassed: true,
    recommendation: "bullish",
    score: 72,
    ...overrides,
  };
}

describe("evaluateShadowForwardEvidence", () => {
  it("uses the first bar after the decision bar as the hypothetical entry", () => {
    const bars = makeBars(1_700_000_000, [10.0, 10.5, 10.71]);

    const result = evaluateShadowForwardEvidence({
      decisions: [decision()],
      barsBySymbol: { "SHOP.TO": bars },
      horizons: [1],
    });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      status: "READY",
      entryPrice: "10.5000",
      horizonClose: "10.7100",
      returnPct: "2.0000",
      entryBarTime: new Date(bars[1].time * 1000).toISOString(),
      horizonBarTime: new Date(bars[2].time * 1000).toISOString(),
    });
  });

  it("marks horizons without enough future bars as insufficient instead of fabricating an exit", () => {
    const bars = makeBars(1_700_000_000, [10.0, 10.5]);

    const result = evaluateShadowForwardEvidence({
      decisions: [decision()],
      barsBySymbol: { "SHOP.TO": bars },
      horizons: [1, 3],
    });

    expect(result.rows.map((row) => [row.horizonBars, row.status])).toEqual([
      [1, "INSUFFICIENT_BARS"],
      [3, "INSUFFICIENT_BARS"],
    ]);
    expect(result.readyRowsCount).toBe(0);
  });

  it("summarizes ready rows per horizon across winning and losing decisions", () => {
    const startA = 1_700_000_000;
    const startB = 1_700_010_000;

    const result = evaluateShadowForwardEvidence({
      decisions: [
        decision({ id: "winner", symbol: "A.TO", barTime: new Date(startA * 1000).toISOString() }),
        decision({ id: "loser", symbol: "B.TO", barTime: new Date(startB * 1000).toISOString() }),
      ],
      barsBySymbol: {
        "A.TO": makeBars(startA, [10.0, 10.0, 10.20]),
        "B.TO": makeBars(startB, [10.0, 10.0, 9.80]),
      },
      horizons: [1],
    });

    expect(result.readyRowsCount).toBe(2);
    expect(result.summary).toEqual([
      {
        horizonBars: 1,
        evaluatedDecisions: 2,
        avgReturnPct: "0.0000",
        winRate: "0.5000",
        avgMae: "-0.2000",
        avgMfe: "0.2000",
      },
    ]);
  });

  it("fails closed when no entry bar exists after the decision", () => {
    const result = evaluateShadowForwardEvidence({
      decisions: [decision()],
      barsBySymbol: { "SHOP.TO": [makeBars(1_700_000_000, [10.0])[0]] },
      horizons: [1],
    });

    expect(result.rows[0]).toMatchObject({
      status: "NO_ENTRY_BAR",
      entryBarTime: null,
      returnPct: null,
    });
  });

  it("fails closed when the hypothetical entry price is invalid", () => {
    const bars = makeBars(1_700_000_000, [10.0, 0, 10.2]);

    const result = evaluateShadowForwardEvidence({
      decisions: [decision()],
      barsBySymbol: { "SHOP.TO": bars },
      horizons: [1],
    });

    expect(result.rows[0]).toMatchObject({
      status: "INVALID_ENTRY_PRICE",
      entryPrice: "0.0000",
      returnPct: null,
    });
  });
});
