import { describe, expect, it } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";
import { buildV2ReplayBracket } from "../v2-replay-bracket";

describe("research replay bracket precision", () => {
  it.each([0.123456789, 1.234567891, 10.000000007, 500.123456789])("preserves the minimum distance and target R at entry %s", (entryPrice) => {
    const bracket = buildV2ReplayBracket({ entryPrice, atrPrice: entryPrice * 0.002, minStopBps: 50, targetR: 2 });
    expect(bracket).not.toBeNull();
    const risk = new Decimal(String(entryPrice)).minus(String(bracket!.stopPrice));
    const minimum = new Decimal(String(entryPrice)).mul(50).div(10_000);
    expect(risk.gte(minimum)).toBe(true);
    const reward = new Decimal(String(bracket!.targetPrice)).minus(String(entryPrice));
    expect(reward.gte(risk.mul(2))).toBe(true);
    expect(bracket!.roundingDelta).toBeGreaterThanOrEqual(0);
    expect(bracket!.roundingDelta).toBeLessThan(1e-8);
  });

  it("uses the rounded stop distance for the explicit 2.25R research target", () => {
    const b = buildV2ReplayBracket({ entryPrice: 10.000000007, atrPrice: 0.02, minStopBps: 50, targetR: 2.25 })!;
    const risk = new Decimal("10.000000007").minus(String(b.stopPrice));
    const reward = new Decimal(String(b.targetPrice)).minus("10.000000007");
    expect(reward.gte(risk.mul("2.25"))).toBe(true);
    expect(b.stopAtrMultiple).toBeGreaterThan(2.5);
    expect(b.rewardRisk).toBeGreaterThanOrEqual(2.25);
  });

  it("does not clamp away an infeasible upper ATR bound", () => {
    const b = buildV2ReplayBracket({ entryPrice: 10, atrPrice: 0.01, minStopBps: 50, targetR: 2 })!;
    expect(b.stopAtrMultiple).toBe(5);
    expect(b.stopPrice).toBe(9.95);
  });

  it.each([null, 0, -1, NaN, Infinity])("does not fabricate a bracket for unavailable or invalid ATR %s", (atrPrice) => {
    expect(buildV2ReplayBracket({ entryPrice: 10, atrPrice, minStopBps: 50, targetR: 2 })).toBeNull();
  });

  it.each([0, -1, NaN, Infinity])("rejects invalid reference price %s", (entryPrice) => {
    expect(buildV2ReplayBracket({ entryPrice, atrPrice: 0.1, minStopBps: 50, targetR: 2 })).toBeNull();
  });
});
