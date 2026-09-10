import { describe, expect, it } from "vitest";
import {
  ENGINE_FAULT_REASON_CODES,
  EngineReasonCodeSchema,
  EXECUTION_CONTRACT_VERSION,
  ExecutionIntentContractSchema,
  PLAN_CONTRACT_VERSION,
  PLANNING_REJECTION_REASON_CODES,
  PipelineBoundarySnapshotSchema,
  QUALITY_CONTRACT_VERSION,
  QUALITY_REJECTION_REASON_CODES,
  QualityDecisionContractSchema,
  STRATEGY_CONTRACT_VERSION,
  SetupSignalContractSchema,
  TradePlanContractSchema,
  TRADING_ENGINE_CONTRACT_VERSION,
  MarketSnapshotSchema,
} from "@/lib/trading-engine/pipeline-contracts";
import { RISK_REJECTION_REASON_CODES } from "@/lib/trading-engine/risk-policy";
import { DEFAULT_TRADING_PROFILE } from "@/lib/trading-engine/trading-profile";

const asOf = "2026-09-06T14:00:00.000Z";
const barTime = "2026-09-06T13:55:00.000Z";

const market = {
  contractVersion: TRADING_ENGINE_CONTRACT_VERSION,
  symbol: "SHOP.TO",
  venue: "XTSE",
  currency: "CAD",
  asOf,
  quote: {
    bid: 12.59,
    ask: 12.61,
    last: 12.6,
    providerTs: asOf,
    receivedAt: asOf,
  },
  tradingState: "OPEN",
  source: "test-provider",
  dataVersion: "data-v1",
};

const ruleResult = {
  code: "SCANNER_MOMENTUM_RVOL",
  passed: true,
  message: "RVOL passed",
  measured: { rvol: 1.8 },
};

const setupSignal = {
  contractVersion: STRATEGY_CONTRACT_VERSION,
  signalId: "signal-1",
  profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
  strategyVersionId: "rules-mvp-1",
  setup: "BREAKOUT",
  direction: "LONG",
  symbol: "SHOP.TO",
  barTime,
  state: "TRIGGERED",
  triggerPrice: "12.6000",
  invalidationPrice: "12.3000",
  targetPrice: "13.2000",
  expiresAt: "2026-09-06T14:05:00.000Z",
  evidence: [ruleResult],
};

const riskDecision = {
  outcome: "APPROVE",
  approvedQty: "833.00000000",
  riskAmount: "249.9000",
  buyingPowerRequired: "10495.8000",
  reasonCodes: [],
  profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
  policyVersionId: "risk-policy.v1",
  expiresAt: "2026-09-06T14:05:00.000Z",
};

const plannedOrder = {
  role: "ENTRY",
  side: "BUY",
  orderType: "LIMIT",
  timeInForce: "DAY",
  quantity: "833.00000000",
  limitPrice: "12.6000",
  idempotencyKey: "plan-1:entry",
};

const tradePlan = {
  contractVersion: PLAN_CONTRACT_VERSION,
  planId: "plan-1",
  signalId: "signal-1",
  qualityDecisionId: "quality-1",
  riskDecision,
  profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
  policyVersionId: "risk-policy.v1",
  symbol: "SHOP.TO",
  direction: "LONG",
  entry: plannedOrder,
  protectiveStop: {
    role: "PROTECTIVE_STOP",
    side: "SELL",
    orderType: "STOP",
    timeInForce: "DAY",
    quantity: "833.00000000",
    stopPrice: "12.3000",
    idempotencyKey: "plan-1:stop",
  },
  target: {
    ...plannedOrder,
    role: "TARGET",
    side: "SELL",
    orderType: "LIMIT",
    limitPrice: "13.2000",
    idempotencyKey: "plan-1:target",
  },
  timeExitAt: "2026-09-06T19:50:00.000Z",
  observationDeadline: "2026-09-06T14:15:00.000Z",
  idempotencyKey: "plan:signal-1:risk-1",
  createdAt: asOf,
};

describe("trading engine pipeline contracts", () => {
  it("validates market snapshots with explicit version and fail-closed quote shape", () => {
    expect(MarketSnapshotSchema.safeParse(market).success).toBe(true);
    expect(MarketSnapshotSchema.safeParse({ ...market, contractVersion: "old" }).success).toBe(false);
    expect(MarketSnapshotSchema.safeParse({
      ...market,
      quote: { ...market.quote, bid: 12.7, ask: 12.6 },
    }).success).toBe(false);
  });

  it("catalogs exclusion, quality, risk, planning, execution, and fault reason codes", () => {
    expect(EngineReasonCodeSchema.safeParse(QUALITY_REJECTION_REASON_CODES.noTriggeredSetup).success).toBe(true);
    expect(EngineReasonCodeSchema.safeParse(RISK_REJECTION_REASON_CODES.openRiskLimitExceeded).success).toBe(true);
    expect(EngineReasonCodeSchema.safeParse(PLANNING_REJECTION_REASON_CODES.riskDecisionExpired).success).toBe(true);
    expect(EngineReasonCodeSchema.safeParse(ENGINE_FAULT_REASON_CODES.reconciliationRequired).success).toBe(true);
    expect(EngineReasonCodeSchema.safeParse("UNKNOWN_REASON").success).toBe(false);
  });

  it("requires setup signals to be strategy-only and long-only", () => {
    expect(SetupSignalContractSchema.safeParse(setupSignal).success).toBe(true);
    expect(SetupSignalContractSchema.safeParse({ ...setupSignal, direction: "SHORT" }).success).toBe(false);
    expect(SetupSignalContractSchema.safeParse({ ...setupSignal, approvedQty: "100" }).success).toBe(false);
  });

  it("allows quality passes only with no rejection reasons and rejects with stable quality codes", () => {
    expect(QualityDecisionContractSchema.safeParse({
      contractVersion: QUALITY_CONTRACT_VERSION,
      outcome: "PASS",
      qualityDecisionId: "quality-1",
      signalId: "signal-1",
      scoreCardId: "score-1",
      profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
      strategyVersionId: "rules-mvp-1",
      symbol: "SHOP.TO",
      barTime,
      decidedAt: asOf,
      reasonCodes: [],
    }).success).toBe(true);

    expect(QualityDecisionContractSchema.safeParse({
      contractVersion: QUALITY_CONTRACT_VERSION,
      outcome: "REJECT",
      qualityDecisionId: "quality-2",
      profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
      strategyVersionId: "rules-mvp-1",
      symbol: "SHOP.TO",
      barTime,
      decidedAt: asOf,
      reasonCodes: [QUALITY_REJECTION_REASON_CODES.noScannerPassed],
    }).success).toBe(true);

    expect(QualityDecisionContractSchema.safeParse({
      contractVersion: QUALITY_CONTRACT_VERSION,
      outcome: "PASS",
      qualityDecisionId: "quality-3",
      signalId: "signal-1",
      scoreCardId: "score-1",
      profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
      strategyVersionId: "rules-mvp-1",
      symbol: "SHOP.TO",
      barTime,
      decidedAt: asOf,
      reasonCodes: [QUALITY_REJECTION_REASON_CODES.noScannerPassed],
    }).success).toBe(false);
  });

  it("requires trade plans to reference approved risk decisions without execution leakage", () => {
    expect(TradePlanContractSchema.safeParse(tradePlan).success).toBe(true);
    expect(TradePlanContractSchema.safeParse({
      ...tradePlan,
      riskDecision: {
        outcome: "REJECT",
        reasonCodes: [RISK_REJECTION_REASON_CODES.openRiskLimitExceeded],
        profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
        policyVersionId: "risk-policy.v1",
      },
    }).success).toBe(false);
    expect(TradePlanContractSchema.safeParse({
      ...tradePlan,
      riskDecision: { ...riskDecision, orderId: "order-1" },
    }).success).toBe(false);
  });

  it("execution accepts a trade-plan order leg, not a raw setup signal", () => {
    expect(ExecutionIntentContractSchema.safeParse({
      contractVersion: EXECUTION_CONTRACT_VERSION,
      executionIntentId: "intent-1",
      planId: "plan-1",
      accountId: "acct-1",
      orderLeg: tradePlan.entry,
      idempotencyKey: "intent:plan-1:entry",
      createdAt: asOf,
      expiresAt: "2026-09-06T14:05:00.000Z",
    }).success).toBe(true);

    expect(ExecutionIntentContractSchema.safeParse({
      contractVersion: EXECUTION_CONTRACT_VERSION,
      executionIntentId: "intent-2",
      signal: setupSignal,
      accountId: "acct-1",
      idempotencyKey: "intent:raw-signal",
      createdAt: asOf,
      expiresAt: "2026-09-06T14:05:00.000Z",
    }).success).toBe(false);

    expect(ExecutionIntentContractSchema.safeParse({
      contractVersion: EXECUTION_CONTRACT_VERSION,
      executionIntentId: "intent-3",
      planId: "plan-1",
      accountId: "acct-1",
      orderLeg: { ...tradePlan.entry, rawSignalId: setupSignal.signalId },
      idempotencyKey: "intent:plan-1:entry:leaky",
      createdAt: asOf,
      expiresAt: "2026-09-06T14:05:00.000Z",
    }).success).toBe(false);
  });

  it("validates one full boundary snapshot across strategy, quality, risk, plan, and execution", () => {
    const result = PipelineBoundarySnapshotSchema.safeParse({
      contractVersion: TRADING_ENGINE_CONTRACT_VERSION,
      profile: DEFAULT_TRADING_PROFILE,
      market,
      scannerHits: [],
      setupSignals: [setupSignal],
      scoreCards: [],
      qualityDecisions: [],
      riskDecisions: [riskDecision],
      tradePlans: [tradePlan],
      executionIntents: [{
        contractVersion: EXECUTION_CONTRACT_VERSION,
        executionIntentId: "intent-1",
        planId: "plan-1",
        accountId: "acct-1",
        orderLeg: tradePlan.entry,
        idempotencyKey: "intent:plan-1:entry",
        createdAt: asOf,
        expiresAt: "2026-09-06T14:05:00.000Z",
      }],
    });

    expect(result.success).toBe(true);
  });
});
