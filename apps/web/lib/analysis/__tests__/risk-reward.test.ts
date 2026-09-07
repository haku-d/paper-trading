import { describe, expect, it } from "vitest";
import {
  calculateAtrRiskReward,
  calculateRiskReward,
  roundTo,
  toRiskRewardDisplayValues,
} from "@/lib/analysis/risk-reward";

describe("calculateRiskReward", () => {
  it("calculates a long plan with stop below entry and target above entry", () => {
    const result = calculateRiskReward({
      direction: "long",
      entryPrice: 200,
      targetProfitPercent: 10,
      maxLossPercent: 5,
    });

    expect(result).toMatchObject({
      direction: "long",
      entryPrice: 200,
      targetPrice: 220,
      stopLossPrice: 190,
      riskPerShare: 10,
      rewardPerShare: 20,
      riskRewardRatio: 2,
    });
  });

  it("calculates a short plan with stop above entry and target below entry", () => {
    const result = calculateRiskReward({
      direction: "short",
      entryPrice: 100,
      targetProfitPercent: 8,
      maxLossPercent: 4,
    });

    expect(result).toMatchObject({
      direction: "short",
      entryPrice: 100,
      targetPrice: 92,
      stopLossPrice: 104,
      riskPerShare: 4,
      rewardPerShare: 8,
      riskRewardRatio: 2,
    });
  });

  it("returns null for invalid inputs instead of NaN values", () => {
    expect(calculateRiskReward({
      direction: "long",
      entryPrice: -100,
      targetProfitPercent: 10,
      maxLossPercent: 5,
    })).toBeNull();

    expect(calculateRiskReward({
      direction: "long",
      entryPrice: 100,
      targetProfitPercent: 10,
      maxLossPercent: 0,
    })).toBeNull();
  });

  it("returns null when a short target would be non-positive", () => {
    expect(calculateRiskReward({
      direction: "short",
      entryPrice: 100,
      targetProfitPercent: 100,
      maxLossPercent: 5,
    })).toBeNull();
  });

  it("rounds display values without mutating calculation precision", () => {
    const result = calculateRiskReward({
      direction: "long",
      entryPrice: 123.456,
      targetProfitPercent: 7.5,
      maxLossPercent: 2.5,
    });

    expect(result).not.toBeNull();
    if (!result) return;

    const display = toRiskRewardDisplayValues(result);

    expect(result.entryPrice).toBe(123.456);
    expect(display).toEqual({
      entryPrice: 123.46,
      targetPrice: 132.72,
      stopLossPrice: 120.37,
      riskPerShare: 3.09,
      rewardPerShare: 9.26,
      riskRewardRatio: 3,
    });
  });
});

describe("calculateAtrRiskReward", () => {
  it("derives an intraday stop from ATR instead of a fixed percent loss", () => {
    const result = calculateAtrRiskReward({
      direction: "long",
      entryPrice: 4.72,
      atr14: 0.01,
      riskAtrMultiple: 1,
      rewardRiskRatio: 2,
    });

    expect(result).not.toBeNull();
    if (!result) return;

    expect(result.riskPerShare).toBeCloseTo(0.01);
    expect(result.rewardPerShare).toBeCloseTo(0.02);
    expect(result.stopLossPrice).toBeCloseTo(4.71);
    expect(result.targetPrice).toBeCloseTo(4.74);
    expect(result.riskRewardRatio).toBeCloseTo(2);
  });

  it("returns null when ATR is unavailable", () => {
    expect(calculateAtrRiskReward({
      direction: "long",
      entryPrice: 4.72,
      atr14: null,
    })).toBeNull();
  });
});

describe("roundTo", () => {
  it("rounds to the requested decimal places", () => {
    expect(roundTo(1.005, 2)).toBe(1.01);
    expect(roundTo(2.3456, 3)).toBe(2.346);
  });
});
