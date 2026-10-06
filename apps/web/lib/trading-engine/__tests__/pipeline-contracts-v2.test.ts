import { describe, expect, it } from "vitest";
import {
  BarStateMachineConfigSchema,
  EXECUTION_CONTRACT_VERSION,
  ExecutionIntentContractSchema,
  MarketRegimeContractSchema,
  PLAN_CONTRACT_VERSION,
  PROFILE_V2_ID,
  QUALITY_CONTRACT_VERSION,
  RISK_POLICY_V2_ID,
  SetupSignalContractSchema,
  STRATEGY_CONTRACT_VERSION,
  STRATEGY_V2_ID,
  TradePlanContractSchema,
  TRADING_ENGINE_CONTRACT_VERSION,
  V2_EXIT_MODELS,
  V2_GAP_BANDS,
  V2_MARKET_REGIMES,
} from "@/lib/trading-engine/pipeline-contracts";
import { DEFAULT_TRADING_PROFILE_V2 } from "@/lib/trading-engine/trading-profile";

const asOf = "2026-09-19T15:30:00.000Z";
const barTime = "2026-09-19T15:25:00.000Z";

const riskDecision = {
  outcome: "APPROVE",
  approvedQty: "125.00000000",
  riskAmount: "15.0000",
  buyingPowerRequired: "1058.7500",
  reasonCodes: [],
  profileVersionId: DEFAULT_TRADING_PROFILE_V2.profileVersionId,
  policyVersionId: RISK_POLICY_V2_ID,
  expiresAt: "2026-09-19T15:35:00.000Z",
};

const plannedEntry = {
  role: "ENTRY",
  side: "BUY",
  orderType: "LIMIT",
  timeInForce: "DAY",
  quantity: "125.00000000",
  limitPrice: "8.4700",
  idempotencyKey: "plan-1:entry",
};

const barStateMachine = {
  baseWindowBars: 3,
  maxExtensions: 2,
  bar1FailureRiskMultiple: 0.5,
  bar2NoProgressMfeRMultiple: 0.25,
};

const regime = {
  contractVersion: STRATEGY_CONTRACT_VERSION,
  regime: "SUPPORTIVE",
  proxySymbol: "XIU.TO",
  asOf,
  score: 0.85,
};

const basePlan = {
  contractVersion: PLAN_CONTRACT_VERSION,
  planId: "plan-1",
  signalId: "signal-1",
  qualityDecisionId: "quality-1",
  riskDecision,
  profileVersionId: DEFAULT_TRADING_PROFILE_V2.profileVersionId,
  policyVersionId: RISK_POLICY_V2_ID,
  strategyVersionId: STRATEGY_V2_ID,
  symbol: "BTE.TO",
  direction: "LONG",
  entry: plannedEntry,
  protectiveStop: {
    role: "PROTECTIVE_STOP",
    side: "SELL",
    orderType: "STOP",
    timeInForce: "DAY",
    quantity: "125.00000000",
    stopPrice: "8.3500",
    idempotencyKey: "plan-1:stop",
  },
  target: {
    role: "TARGET",
    side: "SELL",
    orderType: "LIMIT",
    timeInForce: "DAY",
    quantity: "125.00000000",
    limitPrice: "8.7100",
    idempotencyKey: "plan-1:target",
  },
  exitModel: "FIXED_2R",
  invalidationLevel: "8.3500",
  triggerLevel: "8.4000",
  barStateMachine,
  regime,
  gapBand: "NORMAL",
  entryExpiryAt: "2026-09-19T15:35:00.000Z",
  timeExitAt: "2026-09-19T19:50:00.000Z",
  observationDeadline: "2026-09-19T15:45:00.000Z",
  idempotencyKey: "plan-1",
  createdAt: asOf,
};

describe("v2 contract identifiers", () => {
  it("exposes immutable v2 identifiers", () => {
    expect(STRATEGY_V2_ID).toBe("TSX_SHORT_DURATION_MOMENTUM.v2");
    expect(PROFILE_V2_ID).toBe("DEFAULT_TSX_INTRADAY.v2");
    expect(RISK_POLICY_V2_ID).toBe("risk-policy.v2");
  });

  it("bumps plan contract version to v3", () => {
    expect(PLAN_CONTRACT_VERSION).toBe("plan-boundary.v3");
  });

  it("bumps strategy and quality contract versions to v2", () => {
    expect(STRATEGY_CONTRACT_VERSION).toBe("strategy-boundary.v2");
    expect(QUALITY_CONTRACT_VERSION).toBe("quality-boundary.v2");
  });

  it("exits the legacy contract versions constant", () => {
    expect(TRADING_ENGINE_CONTRACT_VERSION).toBe("trading-engine-contracts.v2");
  });

  it("exposes v2 enum-like arrays", () => {
    expect(V2_EXIT_MODELS).toEqual(["FIXED_2R", "PARTIAL_RUNNER"]);
    expect(V2_GAP_BANDS).toEqual(["NORMAL", "ELEVATED", "EXCLUDED"]);
    expect(V2_MARKET_REGIMES).toEqual(["SUPPORTIVE", "NEUTRAL", "HOSTILE"]);
  });
});

describe("BarStateMachineConfigSchema", () => {
  it("accepts a valid configuration", () => {
    expect(BarStateMachineConfigSchema.safeParse(barStateMachine).success).toBe(true);
  });

  it("rejects out-of-range values", () => {
    expect(BarStateMachineConfigSchema.safeParse({ ...barStateMachine, baseWindowBars: 0 }).success).toBe(false);
    expect(BarStateMachineConfigSchema.safeParse({ ...barStateMachine, maxExtensions: 6 }).success).toBe(false);
    expect(BarStateMachineConfigSchema.safeParse({ ...barStateMachine, bar1FailureRiskMultiple: 3 }).success).toBe(false);
    expect(BarStateMachineConfigSchema.safeParse({ ...barStateMachine, bar2NoProgressMfeRMultiple: -0.1 }).success).toBe(false);
  });
});

describe("MarketRegimeContractSchema", () => {
  it("accepts a SUPPORTIVE regime record", () => {
    expect(MarketRegimeContractSchema.safeParse(regime).success).toBe(true);
  });

  it("accepts NEUTRAL and HOSTILE regimes", () => {
    expect(MarketRegimeContractSchema.safeParse({ ...regime, regime: "NEUTRAL" }).success).toBe(true);
    expect(MarketRegimeContractSchema.safeParse({ ...regime, regime: "HOSTILE" }).success).toBe(true);
  });

  it("rejects invalid regimes", () => {
    expect(MarketRegimeContractSchema.safeParse({ ...regime, regime: "BULLISH" }).success).toBe(false);
  });
});

describe("TradePlanContractSchema v3 (v2 plans)", () => {
  it("validates a complete v2 trade plan", () => {
    expect(TradePlanContractSchema.safeParse(basePlan).success).toBe(true);
  });

  it("requires exitModel, invalidationLevel, triggerLevel, barStateMachine, regime, gapBand, entryExpiryAt", () => {
    const missing = (field: string) => {
      const { [field]: _, ...rest } = basePlan;
      return rest;
    };
    expect(TradePlanContractSchema.safeParse(missing("exitModel")).success).toBe(false);
    expect(TradePlanContractSchema.safeParse(missing("invalidationLevel")).success).toBe(false);
    expect(TradePlanContractSchema.safeParse(missing("triggerLevel")).success).toBe(false);
    expect(TradePlanContractSchema.safeParse(missing("barStateMachine")).success).toBe(false);
    expect(TradePlanContractSchema.safeParse(missing("regime")).success).toBe(false);
    expect(TradePlanContractSchema.safeParse(missing("gapBand")).success).toBe(false);
    expect(TradePlanContractSchema.safeParse(missing("entryExpiryAt")).success).toBe(false);
  });

  it("requires strategyVersionId", () => {
    const { strategyVersionId: _, ...rest } = basePlan;
    expect(TradePlanContractSchema.safeParse(rest).success).toBe(false);
  });

  it("requires the v2 plan contract version", () => {
    expect(TradePlanContractSchema.safeParse({ ...basePlan, contractVersion: "plan-boundary.v2" }).success).toBe(false);
  });

  it("only accepts the two allowed exit models", () => {
    expect(TradePlanContractSchema.safeParse({ ...basePlan, exitModel: "PARTIAL_RUNNER" }).success).toBe(true);
    expect(TradePlanContractSchema.safeParse({ ...basePlan, exitModel: "SCALP_1R" }).success).toBe(false);
  });

  it("only accepts the three gap bands", () => {
    expect(TradePlanContractSchema.safeParse({ ...basePlan, gapBand: "ELEVATED" }).success).toBe(true);
    expect(TradePlanContractSchema.safeParse({ ...basePlan, gapBand: "EXCLUDED" }).success).toBe(true);
    expect(TradePlanContractSchema.safeParse({ ...basePlan, gapBand: "NORMAL" }).success).toBe(true);
    expect(TradePlanContractSchema.safeParse({ ...basePlan, gapBand: "SUPER" }).success).toBe(false);
  });
});

describe("SetupSignalContractSchema v2 (gap band)", () => {
  const signal = {
    contractVersion: STRATEGY_CONTRACT_VERSION,
    signalId: "signal-1",
    profileVersionId: DEFAULT_TRADING_PROFILE_V2.profileVersionId,
    strategyVersionId: STRATEGY_V2_ID,
    setup: "BREAKOUT_RETEST",
    direction: "LONG",
    symbol: "BTE.TO",
    barTime,
    state: "TRIGGERED",
    triggerPrice: "7.1900",
    invalidationPrice: "7.1000",
    targetPrice: "7.4000",
    expiresAt: "2026-09-19T15:35:00.000Z",
    gapBand: "NORMAL" as const,
    evidence: [
      {
        code: "RETEST_HOLD_ABOVE_LEVEL",
        passed: true,
        message: "Retest held above breakout",
        measured: { breakoutLevel: 7.18 },
      },
    ],
  };

  it("accepts a setup signal with gapBand", () => {
    expect(SetupSignalContractSchema.safeParse(signal).success).toBe(true);
  });

  it("accepts a setup signal without gapBand (back-compat with v1 callers)", () => {
    const { gapBand: _, ...rest } = signal;
    expect(SetupSignalContractSchema.safeParse(rest).success).toBe(true);
  });
});

// Existing v1 contract compatibility tests still expected to pass.
// (See pipeline-contracts.test.ts — those tests use the old fixtures and
// are expected to break as the plan-version bumped. They will be updated
// in Phase 9 to include the new required fields.)
describe("v1 fixtures break with v3 plan contract (expected — Phase 9 update)", () => {
  it("confirms a legacy v1 trade plan no longer parses with v3 schema", () => {
    const legacyPlan = {
      contractVersion: "plan-boundary.v2",
      planId: "plan-1",
      signalId: "signal-1",
      qualityDecisionId: "quality-1",
      riskDecision: {
        outcome: "APPROVE",
        approvedQty: "833.00000000",
        riskAmount: "249.9000",
        buyingPowerRequired: "10495.8000",
        reasonCodes: [],
        profileVersionId: DEFAULT_TRADING_PROFILE_V2.profileVersionId,
        policyVersionId: "risk-policy.v1",
        expiresAt: "2026-09-19T14:05:00.000Z",
      },
      profileVersionId: DEFAULT_TRADING_PROFILE_V2.profileVersionId,
      policyVersionId: "risk-policy.v1",
      symbol: "SHOP.TO",
      direction: "LONG",
      entry: { role: "ENTRY", side: "BUY", orderType: "LIMIT", timeInForce: "DAY", quantity: "833.00000000", limitPrice: "12.6000", idempotencyKey: "plan-1:entry" },
      protectiveStop: { role: "PROTECTIVE_STOP", side: "SELL", orderType: "STOP", timeInForce: "DAY", quantity: "833.00000000", stopPrice: "12.3000", idempotencyKey: "plan-1:stop" },
      target: { role: "TARGET", side: "SELL", orderType: "LIMIT", timeInForce: "DAY", quantity: "833.00000000", limitPrice: "13.2000", idempotencyKey: "plan-1:target" },
      timeExitAt: "2026-09-19T19:50:00.000Z",
      observationDeadline: "2026-09-19T14:15:00.000Z",
      idempotencyKey: "plan-1",
      createdAt: asOf,
    };
    expect(TradePlanContractSchema.safeParse(legacyPlan).success).toBe(false);
  });
});