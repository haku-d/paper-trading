import { describe, expect, it } from "vitest";
import {
  PLANNING_REJECTION_REASON_CODES,
  STRATEGY_CONTRACT_VERSION,
} from "@/lib/trading-engine/pipeline-contracts";
import { buildDeterministicTradePlan, TradePlanningInput } from "@/lib/trading-engine/trade-planning";
import { RiskDecision } from "@/lib/trading-engine/risk-policy";
import { DEFAULT_TRADING_PROFILE } from "@/lib/trading-engine/trading-profile";

const asOf = "2026-09-08T14:00:00.000Z";

const riskDecision: RiskDecision = {
  outcome: "APPROVE",
  approvedQty: "833",
  riskAmount: "249.9000",
  buyingPowerRequired: "10495.8000",
  reasonCodes: [],
  profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
  policyVersionId: "risk-policy.v1",
  expiresAt: "2026-09-08T14:05:00.000Z",
};

const baseInput: TradePlanningInput = {
  signal: {
    contractVersion: STRATEGY_CONTRACT_VERSION,
    signalId: "signal-1",
    profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
    strategyVersionId: "rules-mvp-1",
    setup: "BREAKOUT",
    direction: "LONG",
    symbol: "SHOP.TO",
    barTime: "2026-09-08T13:55:00.000Z",
    state: "TRIGGERED",
    triggerPrice: "12.6030",
    invalidationPrice: "12.3040",
    targetPrice: "13.2030",
    expiresAt: "2026-09-08T14:05:00.000Z",
    evidence: [{
      code: "SETUP_BREAKOUT_TRIGGERED",
      passed: true,
      message: "Breakout triggered",
      measured: { trigger: "12.6030" },
    }],
  },
  qualityDecisionId: "quality-1",
  riskDecision,
  profile: DEFAULT_TRADING_PROFILE,
  asOf,
  market: { currentPrice: "12.5900" },
  execution: { tickSize: "0.01", lotSize: 1 },
};

type PlanningInputOverrides = Omit<Partial<TradePlanningInput>, "signal" | "market" | "execution" | "profile"> & {
  signal?: Partial<TradePlanningInput["signal"]>;
  market?: Partial<TradePlanningInput["market"]>;
  execution?: Partial<TradePlanningInput["execution"]>;
  profile?: Partial<TradePlanningInput["profile"]>;
};

function plan(overrides: PlanningInputOverrides = {}) {
  return buildDeterministicTradePlan({
    ...baseInput,
    ...overrides,
    signal: { ...baseInput.signal, ...overrides.signal },
    riskDecision: overrides.riskDecision ?? baseInput.riskDecision,
    profile: { ...baseInput.profile, ...overrides.profile },
    market: { ...baseInput.market, ...overrides.market },
    execution: { ...baseInput.execution, ...overrides.execution },
    existingPlan: overrides.existingPlan,
  });
}

describe("buildDeterministicTradePlan", () => {
  it("creates a deterministic long-only bracket-style paper trade plan", () => {
    const result = plan();

    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;

    expect(result.plan).toMatchObject({
      contractVersion: "plan-boundary.v2",
      planId: "plan:signal-1:quality-1:risk-policy.v1:833:12.6000:12.3100:13.2000",
      signalId: "signal-1",
      qualityDecisionId: "quality-1",
      profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
      policyVersionId: "risk-policy.v1",
      symbol: "SHOP.TO",
      direction: "LONG",
      timeExitAt: "2026-09-08T19:50:00.000Z",
      observationDeadline: "2026-09-08T14:15:00.000Z",
      createdAt: asOf,
    });
    expect(result.plan.entry).toEqual({
      role: "ENTRY",
      side: "BUY",
      orderType: "LIMIT",
      timeInForce: "DAY",
      quantity: "833",
      limitPrice: "12.6000",
      idempotencyKey: `${result.plan.planId}:entry`,
    });
    expect(result.plan.protectiveStop).toEqual({
      role: "PROTECTIVE_STOP",
      side: "SELL",
      orderType: "STOP",
      timeInForce: "DAY",
      quantity: "833",
      stopPrice: "12.3100",
      idempotencyKey: `${result.plan.planId}:protective-stop`,
    });
    expect(result.plan.target).toEqual({
      role: "TARGET",
      side: "SELL",
      orderType: "LIMIT",
      timeInForce: "DAY",
      quantity: "833",
      limitPrice: "13.2000",
      idempotencyKey: `${result.plan.planId}:target`,
    });
  });

  it("is deterministic for equivalent inputs", () => {
    expect(plan()).toEqual(plan());
  });

  it("uses the XTSE early-close forced-exit time for day plans", () => {
    const result = plan({
      asOf: "2026-12-24T15:00:00.000Z",
      riskDecision: { ...riskDecision, expiresAt: "2026-12-24T15:05:00.000Z" },
    });

    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.timeExitAt).toBe("2026-12-24T17:50:00.000Z");
  });

  it("rounds quantity down to the lot size and keeps every leg full-position sized", () => {
    const result = plan({ execution: { tickSize: "0.01", lotSize: 100 } });

    expect(result.outcome).toBe("PLANNED");
    if (result.outcome !== "PLANNED") return;
    expect(result.plan.entry.quantity).toBe("800");
    expect(result.plan.protectiveStop.quantity).toBe("800");
    expect(result.plan.target.quantity).toBe("800");
  });

  it("rejects non-approved and expired risk decisions", () => {
    const rejectedRisk = plan({
      riskDecision: {
        outcome: "REJECT",
        reasonCodes: ["RISK_OPEN_RISK_LIMIT_EXCEEDED"],
        profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
        policyVersionId: "risk-policy.v1",
      },
    });
    const expiredRisk = plan({ riskDecision: { ...riskDecision, expiresAt: asOf } });

    expect(rejectedRisk).toEqual({
      outcome: "REJECTED",
      reasonCodes: [PLANNING_REJECTION_REASON_CODES.riskDecisionNotApproved],
    });
    expect(expiredRisk).toEqual({
      outcome: "REJECTED",
      reasonCodes: [PLANNING_REJECTION_REASON_CODES.riskDecisionExpired],
    });
  });

  it("rejects gap-through-limit entries", () => {
    const result = plan({ market: { currentPrice: "12.6100" } });

    expect(result).toEqual({
      outcome: "REJECTED",
      reasonCodes: [PLANNING_REJECTION_REASON_CODES.gapThroughLimitEntry],
    });
  });

  it("rejects invalid entry/stop/target and reward-risk below the profile minimum", () => {
    const invalid = plan({ signal: { invalidationPrice: "12.7000" } });
    const poorRewardRisk = plan({ signal: { targetPrice: "12.9000" } });

    expect(invalid.outcome).toBe("REJECTED");
    if (invalid.outcome !== "REJECTED") return;
    expect(invalid.reasonCodes).toContain(PLANNING_REJECTION_REASON_CODES.invalidEntryStopTarget);
    expect(poorRewardRisk.outcome).toBe("REJECTED");
    if (poorRewardRisk.outcome !== "REJECTED") return;
    expect(poorRewardRisk.reasonCodes).toContain(PLANNING_REJECTION_REASON_CODES.rewardRiskBelowMinimum);
  });

  it("rejects tick or lot normalization that would produce no shares", () => {
    const result = plan({ execution: { tickSize: "0.01", lotSize: 1000 } });

    expect(result).toEqual({
      outcome: "REJECTED",
      reasonCodes: [PLANNING_REJECTION_REASON_CODES.tickOrLotInvalid],
    });
  });

  it("never increases approved quantity or widens an existing structural stop", () => {
    const quantityIncrease = plan({
      riskDecision: { ...riskDecision, approvedQty: "900" },
      existingPlan: { quantity: "800", structuralStopPrice: "12.0000" },
    });
    const stopWiden = plan({ existingPlan: { quantity: "900", structuralStopPrice: "12.5000" } });

    expect(quantityIncrease.outcome).toBe("REJECTED");
    if (quantityIncrease.outcome !== "REJECTED") return;
    expect(quantityIncrease.reasonCodes).toContain(PLANNING_REJECTION_REASON_CODES.quantityWouldIncrease);
    expect(stopWiden.outcome).toBe("REJECTED");
    if (stopWiden.outcome !== "REJECTED") return;
    expect(stopWiden.reasonCodes).toContain(PLANNING_REJECTION_REASON_CODES.stopWouldWiden);
  });

  it("rejects brackets where stop or reward are below the configured cent minimum", () => {
    const tightStop = plan({
      signal: { triggerPrice: "6.9200", invalidationPrice: "6.9100", targetPrice: "6.9400" },
      market: { currentPrice: "6.9200" },
    });
    const tightReward = plan({
      signal: { triggerPrice: "6.9200", invalidationPrice: "6.8700", targetPrice: "6.9300" },
      market: { currentPrice: "6.9200" },
    });

    expect(tightStop.outcome).toBe("REJECTED");
    if (tightStop.outcome !== "REJECTED") return;
    expect(tightStop.reasonCodes).toContain(PLANNING_REJECTION_REASON_CODES.stopCentsBelowMinimum);

    expect(tightReward.outcome).toBe("REJECTED");
    if (tightReward.outcome !== "REJECTED") return;
    expect(tightReward.reasonCodes).toContain(PLANNING_REJECTION_REASON_CODES.rewardCentsBelowMinimum);
  });

  it("rejects the 1-tick-risk / 2-tick-reward minimum-tick bracket pattern (BTE.TO case)", () => {
    // Reproduces the real BTE.TO paper-engine bracket at 19:10:
    // entry 6.92, stop 6.91 (-1 tick), target 6.94 (+2 ticks). R:R = 2.0 passes the ratio gate,
    // but both legs fall below the configured 5-cent minimum.
    const bte = plan({
      signal: { triggerPrice: "6.9200", invalidationPrice: "6.9100", targetPrice: "6.9400" },
      market: { currentPrice: "6.9200" },
    });

    expect(bte.outcome).toBe("REJECTED");
    if (bte.outcome !== "REJECTED") return;
    expect(bte.reasonCodes).toEqual(
      expect.arrayContaining([
        PLANNING_REJECTION_REASON_CODES.stopCentsBelowMinimum,
        PLANNING_REJECTION_REASON_CODES.rewardCentsBelowMinimum,
      ]),
    );
  });

  it("fails closed for malformed planning input", () => {
    const result = buildDeterministicTradePlan({ ...baseInput, signal: { ...baseInput.signal, state: "ARMED" } });

    expect(result).toEqual({
      outcome: "REJECTED",
      reasonCodes: [PLANNING_REJECTION_REASON_CODES.invalidEntryStopTarget],
    });
  });
});
