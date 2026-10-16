import { describe, expect, it } from "vitest";
import { DEFAULT_TRADING_PROFILE, ROSS_CAMERON_TSX_MOMENTUM_PROFILE } from "../trading-profile";
import {
  calculateReplayCommission,
  calculateReplayFillPrice,
  calculateReplayTradeCosts,
  createReplayCostModel,
} from "../chart-signal-replay-costs";

describe("chart-signal replay cost model", () => {
  it("uses the profile spread cap, slippage cap, and commissions as explicit conservative assumptions", () => {
    const model = createReplayCostModel(ROSS_CAMERON_TSX_MOMENTUM_PROFILE);
    expect(model).toEqual({
      spreadCapBps: 100,
      slippageBpsPerSide: ROSS_CAMERON_TSX_MOMENTUM_PROFILE.risk.maxSlippageBps,
      commissionPerShare: ROSS_CAMERON_TSX_MOMENTUM_PROFILE.risk.commissionPerShare,
      commissionMinimum: ROSS_CAMERON_TSX_MOMENTUM_PROFILE.risk.commissionMin,
      assumption: "PROFILE_SPREAD_CAP_AND_MAX_SLIPPAGE_EACH_SIDE",
    });
  });

  it("applies half-spread and slippage adversely on each side", () => {
    const model = createReplayCostModel(ROSS_CAMERON_TSX_MOMENTUM_PROFILE);
    expect(calculateReplayFillPrice(10, "BUY", model)).toBeCloseTo(10.1, 8);
    expect(calculateReplayFillPrice(10, "SELL", model)).toBeCloseTo(9.9, 8);
  });

  it("charges the greater of per-share commission or minimum commission per fill", () => {
    const model = {
      ...createReplayCostModel(DEFAULT_TRADING_PROFILE),
      commissionPerShare: 0.01,
      commissionMinimum: 1,
    };
    expect(calculateReplayCommission(50, model)).toBe(1);
    expect(calculateReplayCommission(200, model)).toBe(2);
  });

  it("reports gross P&L, each cost component, and net P&L separately", () => {
    const model = {
      spreadCapBps: 100,
      slippageBpsPerSide: 50,
      commissionPerShare: 0.01,
      commissionMinimum: 1,
      assumption: "PROFILE_SPREAD_CAP_AND_MAX_SLIPPAGE_EACH_SIDE" as const,
    };
    const costs = calculateReplayTradeCosts({
      entryReferencePrice: 10,
      exitReferencePrice: 10.2,
      quantity: 100,
      model,
    });

    expect(costs.grossPnl).toBeCloseTo(20, 8);
    expect(costs.spreadCost).toBeCloseTo(10.1, 8);
    expect(costs.slippageCost).toBeCloseTo(10.1, 8);
    expect(costs.commissionCost).toBe(2);
    expect(costs.netPnl).toBeCloseTo(-2.2, 8);
  });
});
