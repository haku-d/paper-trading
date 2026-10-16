import { Decimal } from "@prisma/client/runtime/library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { STRATEGY_CONTRACT_VERSION } from "@/lib/trading-engine/pipeline-contracts";
import { RiskEvaluationInput } from "@/lib/trading-engine/risk-policy";
import { DEFAULT_TRADING_PROFILE, ROSS_CAMERON_TSX_MOMENTUM_PROFILE } from "@/lib/trading-engine/trading-profile";
import { TradePlanningInput } from "@/lib/trading-engine/trade-planning";
import { type Bar } from "@/lib/market-data/types";
import * as riskEvaluation from "@/lib/trading-engine/risk-evaluation";

const mocks = vi.hoisted(() => ({
  riskDecisionRecordUpsert: vi.fn(),
  tradePlanRecordUpsert: vi.fn(),
  orderUpsert: vi.fn(),
  accountFindUnique: vi.fn(),
  positionFindMany: vi.fn(),
  riskReservationAggregate: vi.fn(),
  dailyRiskStateFindFirst: vi.fn(),
  strategyVersionUpsert: vi.fn(),
  riskPolicyVersionUpsert: vi.fn(),
  tradingProfileVersionFindUnique: vi.fn(),
  getOrCreateActiveTradingProfile: vi.fn(),
  setupSignalRecordUpsert: vi.fn(),
  scoreCardRecordUpsert: vi.fn(),
  qualityDecisionRecordUpsert: vi.fn(),
  marketSessionUpsert: vi.fn(),
  tradeOrderLegFindFirst: vi.fn(),
  getEngineExecutionPermissions: vi.fn(),
  reserveRiskForApprovedDecision: vi.fn(),
  releaseRiskReservation: vi.fn(),
  expireRiskReservations: vi.fn(),
  createOrLinkTradeEpisodeForPlan: vi.fn(),
  applyOcoExitFill: vi.fn(),
  journalSignalTriggered: vi.fn(),
  journalTradeRejected: vi.fn(),
  journalTradePlanned: vi.fn(),
  journalOrderEvent: vi.fn(),
  journalTradeCompleted: vi.fn(),
  journalRiskReleased: vi.fn(),
  journalProtectionInterrupted: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    riskDecisionRecord: { upsert: mocks.riskDecisionRecordUpsert },
    tradePlanRecord: { upsert: mocks.tradePlanRecordUpsert },
    order: { upsert: mocks.orderUpsert },
    account: { findUnique: mocks.accountFindUnique },
    position: { findMany: mocks.positionFindMany },
    riskReservation: { aggregate: mocks.riskReservationAggregate },
    dailyRiskState: { findFirst: mocks.dailyRiskStateFindFirst },
    strategyVersion: { upsert: mocks.strategyVersionUpsert },
    riskPolicyVersion: { upsert: mocks.riskPolicyVersionUpsert },
    tradingProfileVersion: { findUnique: mocks.tradingProfileVersionFindUnique },
    setupSignalRecord: { upsert: mocks.setupSignalRecordUpsert },
    scoreCardRecord: { upsert: mocks.scoreCardRecordUpsert },
    qualityDecisionRecord: { upsert: mocks.qualityDecisionRecordUpsert },
    marketSession: { upsert: mocks.marketSessionUpsert },
    tradeOrderLeg: { findFirst: mocks.tradeOrderLegFindFirst },
  },
}));

vi.mock("@/lib/trading-engine/trading-profile-repository", () => ({
  getOrCreateActiveTradingProfile: mocks.getOrCreateActiveTradingProfile,
}));

vi.mock("@/lib/trading-engine/risk-reservations", () => ({
  getEngineExecutionPermissions: mocks.getEngineExecutionPermissions,
  reserveRiskForApprovedDecision: mocks.reserveRiskForApprovedDecision,
  releaseRiskReservation: mocks.releaseRiskReservation,
  expireRiskReservations: mocks.expireRiskReservations,
}));

vi.mock("@/lib/trading-engine/journal", () => ({
  journalSignalTriggered: mocks.journalSignalTriggered,
  journalTradeRejected: mocks.journalTradeRejected,
  journalTradePlanned: mocks.journalTradePlanned,
  journalOrderEvent: mocks.journalOrderEvent,
  journalTradeCompleted: mocks.journalTradeCompleted,
  journalRiskReleased: mocks.journalRiskReleased,
  journalProtectionInterrupted: mocks.journalProtectionInterrupted,
}));

vi.mock("@/lib/trading-engine/trade-lifecycle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/trading-engine/trade-lifecycle")>();
  return {
    ...actual,
    createOrLinkTradeEpisodeForPlan: mocks.createOrLinkTradeEpisodeForPlan,
    applyOcoExitFill: mocks.applyOcoExitFill,
  };
});

import {
  attachProtectionForEntryFill,
  closeAutonomousPaperTrade,
  createAutonomousPaperEntry,
  executeAutonomousPaperEntryFromAnalysis,
  executeAutonomousPaperEntryFromChartSignal,
} from "@/lib/trading-engine/autonomous-paper-engine";

const asOf = new Date("2026-09-08T14:00:00.000Z");

function chartDailyBars(count = 20): Bar[] {
  return Array.from({ length: count }, (_, index) => ({
    time: asOf.getTime() / 1000 - (count - index) * 86_400,
    open: 10,
    high: 11,
    low: 9,
    close: 10,
    volume: 1_000_000,
  }));
}

function chartEntryInput(): Parameters<typeof executeAutonomousPaperEntryFromChartSignal>[0] {
  return {
    userId: "user-1",
    accountId: "account-1",
    symbol: "SHOP.TO",
    analysisId: "chart-analysis-1",
    signal: {
      id: "liquidity_sweep_displacement_bullish", direction: "in", time: asOf.getTime() / 1000 - 120,
      barIndex: 10, strength: "strong", confidence: 85, reasons: ["2m momentum breakout"],
      evidence: { close: 12.6, compressedLow: 12.3 },
    },
    quality: { passed: true, rejectedReasons: [], score: 88, factors: [] },
    quote: {
      symbol: "SHOP.TO", shortName: "Shopify", longName: "Shopify Inc.",
      price: 12.6, previousClose: 12, change: 0.6, changePercent: 5,
      open: 12, high: 12.8, low: 11.9, volume: 1_000_000, currency: "CAD",
      exchange: "TOR", exchangeName: "Toronto", marketState: "REGULAR", updatedAt: asOf.toISOString(),
    },
    bars: [{ time: asOf.getTime() / 1000 - 120, open: 12, high: 12.8, low: 12.2, close: 12.6, volume: 250_000 }],
    dailyBars: chartDailyBars(),
    tradingProfile: DEFAULT_TRADING_PROFILE,
    asOf,
    enabled: true,
  };
}

function baseRiskInput(overrides: Partial<RiskEvaluationInput> = {}): RiskEvaluationInput {
  return {
    candidate: {
      analysisId: "analysis-1",
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      strategyVersion: "rules-mvp-1",
      profileVersionId: DEFAULT_TRADING_PROFILE.profileVersionId,
      barTime: "2026-09-08T13:55:00.000Z",
      qualityPassed: true,
      score: 82,
    },
    account: {
      id: "account-1",
      currency: "CAD",
      equity: "100000.0000",
      cashAvailable: "100000.0000",
    },
    proposedTrade: {
      symbol: "SHOP.TO",
      direction: "long",
      entryPrice: "12.6000",
      stopPrice: "12.3100",
      targetPrice: "13.2000",
      latestPrice: "12.5900",
      estimatedSlippageBps: 10,
    },
    portfolio: {
      openPositionCount: 0,
      openRiskAmount: "0.0000",
      grossExposureAmount: "0.0000",
      symbolExposureAmount: "0.0000",
      sectorExposureAmount: "0.0000",
      dayRealizedPnl: "0.0000",
      currentDrawdownPct: 0,
      consecutiveLosses: 0,
    },
    liquidity: { averageDailyVolumeShares: 1_000_000 },
    controls: { killSwitchActive: false, inputsStale: false },
    profile: DEFAULT_TRADING_PROFILE,
    asOf: asOf.toISOString(),
    ...overrides,
  };
}

const planningInput: Omit<TradePlanningInput, "riskDecision" | "profile" | "asOf"> = {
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
    evidence: [{ code: "SETUP_BREAKOUT_TRIGGERED", passed: true, message: "Breakout triggered", measured: {} }],
  },
  qualityDecisionId: "quality-1",
  market: { currentPrice: "12.5900" },
  execution: { tickSize: "0.01", lotSize: 1 },
};

function seedHappyPathMocks() {
  mocks.getEngineExecutionPermissions.mockResolvedValue({
    entriesAllowed: true,
    entryCancellationAllowed: true,
    exitProtectionAllowed: true,
    reasonCodes: [],
  });
  mocks.riskDecisionRecordUpsert.mockResolvedValue({ id: "risk-decision-record-1" });
  mocks.reserveRiskForApprovedDecision.mockResolvedValue({
    outcome: "RESERVED",
    reservation: { id: "reservation-1" },
    created: true,
  });
  mocks.tradePlanRecordUpsert.mockResolvedValue({ id: "plan-record-1" });
  mocks.orderUpsert.mockResolvedValue({ id: "entry-order-1" });
  mocks.createOrLinkTradeEpisodeForPlan.mockResolvedValue({ id: "trade-1" });
  mocks.accountFindUnique.mockResolvedValue({
    id: "account-1",
    currency: "CAD",
    cashBalance: new Decimal("100000.0000"),
    initialBalance: new Decimal("100000.0000"),
  });
  mocks.positionFindMany.mockResolvedValue([]);
  mocks.riskReservationAggregate.mockResolvedValue({ _sum: { riskAmount: null } });
  mocks.expireRiskReservations.mockResolvedValue(0);
  mocks.dailyRiskStateFindFirst.mockResolvedValue(null);
  mocks.strategyVersionUpsert.mockImplementation(async (args: { create: { id: string } }) => ({ id: args.create.id }));
  mocks.riskPolicyVersionUpsert.mockImplementation(async (args: { create: { id: string } }) => ({ id: args.create.id }));
  mocks.tradingProfileVersionFindUnique.mockResolvedValue({ id: DEFAULT_TRADING_PROFILE.profileVersionId });
  mocks.getOrCreateActiveTradingProfile.mockResolvedValue({
    snapshot: {
      ...DEFAULT_TRADING_PROFILE,
      profileId: "profile-1",
      profileVersionId: "profile-version-1",
    },
  });
  mocks.setupSignalRecordUpsert.mockResolvedValue({ id: "signal-record-1" });
  mocks.scoreCardRecordUpsert.mockResolvedValue({ id: "score-card-record-1" });
  mocks.qualityDecisionRecordUpsert.mockResolvedValue({ id: "quality-record-1" });
  mocks.marketSessionUpsert.mockResolvedValue({ id: "market-session-1" });
  mocks.tradeOrderLegFindFirst.mockResolvedValue(null);
  mocks.journalProtectionInterrupted.mockResolvedValue({ id: "journal-protection-interrupted-1" });
}

describe("autonomous paper engine checkpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedHappyPathMocks();
  });

  it("stays disabled unless explicitly enabled", async () => {
    const result = await createAutonomousPaperEntry({
      enabled: false,
      accountId: "account-1",
      sessionId: "session-1",
      strategyVersionId: "rules-mvp-1",
      risk: baseRiskInput(),
      planning: planningInput,
      asOf,
    });

    expect(result).toEqual({ outcome: "DISABLED" });
    expect(mocks.riskDecisionRecordUpsert).not.toHaveBeenCalled();
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });

  it("creates one approved risk decision, reservation, plan, and paper entry from a finalized triggered setup", async () => {
    const result = await createAutonomousPaperEntry({
      enabled: true,
      accountId: "account-1",
      sessionId: "session-1",
      strategyVersionId: "rules-mvp-1",
      risk: baseRiskInput(),
      planning: planningInput,
      asOf,
    });

    expect(result).toMatchObject({
      outcome: "ENTRY_CREATED",
      riskDecisionRecordId: "risk-decision-record-1",
      reservationId: "reservation-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
      entryOrderId: "entry-order-1",
    });
    expect(mocks.reserveRiskForApprovedDecision).toHaveBeenCalledTimes(1);
    expect(mocks.tradePlanRecordUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.orderUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.orderUpsert.mock.calls[0][0]).toMatchObject({
      where: { clientOrderId: "plan:signal-1:quality-1:risk-policy.v1:862:12.6000:12.3100:13.2000:entry" },
      create: {
        accountId: "account-1",
        symbol: "SHOP.TO",
        side: "BUY",
        orderType: "LIMIT",
        timeInForce: "DAY",
        limitPrice: "12.6000",
        status: "PENDING_NEW",
      },
    });
    expect(mocks.createOrLinkTradeEpisodeForPlan).toHaveBeenCalledWith({
      planId: "plan-record-1",
      entryOrderId: "entry-order-1",
      // Bar-aligned deadline: end of entry bar (14:05) + 3 observation bars
      // = 14:20 (DEFAULT profile has windowBars=3, barIntervalMinutes=5).
      observationDeadline: new Date("2026-09-08T14:20:00.000Z"),
      now: asOf,
    });
    expect(mocks.journalSignalTriggered).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      accountId: "account-1",
      signalId: "signal-1",
      symbol: "SHOP.TO",
      score: { total: 82 },
    }));
    expect(mocks.journalTradePlanned).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      accountId: "account-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
      riskDecisionId: "risk-decision-record-1",
    }));
    expect(mocks.journalOrderEvent).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      eventType: "ORDER_SUBMITTED",
      orderId: "entry-order-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
    }));
  });

  it("uses stable idempotency keys across duplicate entry attempts", async () => {
    await createAutonomousPaperEntry({
      enabled: true,
      accountId: "account-1",
      sessionId: "session-1",
      strategyVersionId: "rules-mvp-1",
      risk: baseRiskInput(),
      planning: planningInput,
      asOf,
    });
    mocks.reserveRiskForApprovedDecision.mockResolvedValueOnce({
      outcome: "RESERVED",
      reservation: { id: "reservation-1" },
      created: false,
    });
    await createAutonomousPaperEntry({
      enabled: true,
      accountId: "account-1",
      sessionId: "session-1",
      strategyVersionId: "rules-mvp-1",
      risk: baseRiskInput(),
      planning: planningInput,
      asOf,
    });

    const clientOrderIds = mocks.orderUpsert.mock.calls.map((call) => call[0].where.clientOrderId);
    expect(new Set(clientOrderIds).size).toBe(1);
    expect(mocks.reserveRiskForApprovedDecision).toHaveBeenCalledWith(expect.objectContaining({
      idempotencyKey: "risk-reservation:risk-decision-record-1",
    }));
  });

  it("attaches only the protective stop after an entry fill and records the observation deadline", async () => {
    mocks.orderUpsert.mockResolvedValueOnce({ id: "stop-order-1" });

    const result = await attachProtectionForEntryFill({
      accountId: "account-1",
      userId: "user-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
      symbol: "SHOP.TO",
      entryFilledQty: "40",
      currentProtectiveQty: "0",
      currentTargetQty: "0",
      protectiveStop: {
        role: "PROTECTIVE_STOP",
        side: "SELL",
        orderType: "STOP",
        timeInForce: "DAY",
        quantity: "862",
        stopPrice: "12.3100",
        idempotencyKey: "plan-1:protective-stop",
      },
      target: {
        role: "TARGET",
        side: "SELL",
        orderType: "LIMIT",
        timeInForce: "DAY",
        quantity: "862",
        limitPrice: "13.2000",
        idempotencyKey: "plan-1:target",
      },
      observationDeadline: new Date("2026-09-08T14:15:00.000Z"),
    });

    expect(result).toEqual({
      protectiveStopOrderId: "stop-order-1",
      targetOrderId: null,
      unprotectedQty: "40.00000000",
    });
    expect(mocks.orderUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.orderUpsert.mock.calls[0][0]).toMatchObject({
      where: { clientOrderId: "plan-1:protective-stop" },
      create: { side: "SELL", orderType: "STOP", qty: "40.00000000", reservedQty: new Decimal("40") },
    });
    expect(mocks.createOrLinkTradeEpisodeForPlan).toHaveBeenCalledWith({
      planId: "plan-record-1",
      protectiveStopOrderId: "stop-order-1",
      targetOrderId: undefined,
      observationDeadline: new Date("2026-09-08T14:15:00.000Z"),
    });
    expect(mocks.journalOrderEvent).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      eventType: "ORDER_SUBMITTED",
      orderId: "stop-order-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
      symbol: "SHOP.TO",
    }));
    expect(mocks.journalOrderEvent).toHaveBeenCalledTimes(1);
  });

  it("resizes the protective stop cumulatively using a stable client ID", async () => {
    mocks.orderUpsert.mockResolvedValueOnce({ id: "stop-order-1" });

    await attachProtectionForEntryFill({
      accountId: "account-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
      symbol: "SHOP.TO",
      entryFilledQty: "10",
      currentProtectiveQty: "5",
      currentTargetQty: "5",
      protectiveStop: {
        role: "PROTECTIVE_STOP",
        side: "SELL",
        orderType: "STOP",
        timeInForce: "DAY",
        quantity: "10",
        stopPrice: "12.3100",
        idempotencyKey: "plan-1:protective-stop",
      },
      target: {
        role: "TARGET",
        side: "SELL",
        orderType: "LIMIT",
        timeInForce: "DAY",
        quantity: "10",
        limitPrice: "13.2000",
        idempotencyKey: "plan-1:target",
      },
    });

    expect(mocks.orderUpsert.mock.calls[0][0]).toMatchObject({
      where: { clientOrderId: "plan-1:protective-stop" },
      create: { qty: "10.00000000", reservedQty: new Decimal("10") },
      update: { qty: "10.00000000", reservedQty: new Decimal("10") },
    });
    expect(mocks.orderUpsert).toHaveBeenCalledTimes(1);
  });

  it("logs STOP_PROTECTION_INTERRUPTED when a previously-canceled protective stop is detected", async () => {
    mocks.orderUpsert.mockResolvedValueOnce({ id: "stop-order-replacement" });
    mocks.tradeOrderLegFindFirst.mockResolvedValueOnce({
      id: "leg-stop",
      order: { id: "stop-order-stale", status: "CANCELED" },
      intendedQty: new Decimal("40"),
    });

    const result = await attachProtectionForEntryFill({
      accountId: "account-1",
      userId: "user-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
      symbol: "SHOP.TO",
      entryFilledQty: "40",
      currentProtectiveQty: "0",
      currentTargetQty: "0",
      protectiveStop: {
        role: "PROTECTIVE_STOP",
        side: "SELL",
        orderType: "STOP",
        timeInForce: "DAY",
        quantity: "40",
        stopPrice: "12.3100",
        idempotencyKey: "plan-1:protective-stop",
      },
      target: {
        role: "TARGET",
        side: "SELL",
        orderType: "LIMIT",
        timeInForce: "DAY",
        quantity: "40",
        limitPrice: "13.2000",
        idempotencyKey: "plan-1:target",
      },
    });

    expect(mocks.journalProtectionInterrupted).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      accountId: "account-1",
      planId: "plan-record-1",
      tradeId: "trade-1",
      symbol: "SHOP.TO",
      interruptedStopOrderId: "stop-order-stale",
      detectedStopQty: "40",
      entryFilledQty: "40",
    }));
    expect(result.protectiveStopOrderId).toBe("stop-order-replacement");
  });

  it("closes a trade through OCO and releases risk exactly once across duplicate exit events", async () => {
    mocks.applyOcoExitFill
      .mockResolvedValueOnce({ closed: true, canceledSiblingOrderIds: ["target-order-1"] })
      .mockResolvedValueOnce({ closed: false, canceledSiblingOrderIds: [] });
    mocks.releaseRiskReservation.mockResolvedValueOnce(true);

    const first = await closeAutonomousPaperTrade({
      tradeId: "trade-1",
      filledExitOrderId: "stop-order-1",
      exitReason: "stop",
      reservationId: "reservation-1",
      accountId: "account-1",
      userId: "user-1",
      sessionId: "session-1",
      planId: "plan-record-1",
      symbol: "SHOP.TO",
      riskAmount: "249.9800",
      cashAmount: "10861.2000",
      positionQty: "40",
      exitQty: "40",
      completedJournal: {
        fills: [{ id: "entry-fill-1" }, { id: "exit-fill-1" }],
        metrics: {
          plannedRiskAmount: "249.9800",
          actualPnl: "80.0000",
          rMultiple: "0.3200",
          plannedVsActualEntrySlippage: "0.0000",
          plannedVsActualExitDelta: "0.0000",
          mae: null,
          mfe: "90.0000",
          holdTimeSeconds: 1200,
        },
      },
      now: asOf,
    });
    const second = await closeAutonomousPaperTrade({
      tradeId: "trade-1",
      filledExitOrderId: "stop-order-1",
      exitReason: "stop",
      reservationId: "reservation-1",
      accountId: "account-1",
      sessionId: "session-1",
      riskAmount: "249.9800",
      cashAmount: "10861.2000",
      positionQty: "40",
      exitQty: "40",
      now: asOf,
    });

    expect(first).toEqual({ closed: true, riskReleased: true, cappedExitQty: "40.00000000", canceledSiblingOrderIds: ["target-order-1"] });
    expect(second).toEqual({ closed: false, riskReleased: false, cappedExitQty: "40.00000000", canceledSiblingOrderIds: [] });
    expect(mocks.releaseRiskReservation).toHaveBeenCalledTimes(1);
    expect(mocks.journalTradeCompleted).toHaveBeenCalledTimes(1);
    expect(mocks.journalTradeCompleted).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      accountId: "account-1",
      tradeId: "trade-1",
      planId: "plan-record-1",
      symbol: "SHOP.TO",
      exitReason: "stop",
    }));
    expect(mocks.journalRiskReleased).toHaveBeenCalledTimes(1);
    expect(mocks.journalRiskReleased).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      reservationId: "reservation-1",
      reason: "trade-stop",
    }));
  });

  it("blocks new entries on daily loss risk rejection", async () => {
    const result = await createAutonomousPaperEntry({
      enabled: true,
      accountId: "account-1",
      sessionId: "session-1",
      strategyVersionId: "rules-mvp-1",
      risk: baseRiskInput({ portfolio: { ...baseRiskInput().portfolio, dayRealizedPnl: "-2500.0000" } }),
      planning: planningInput,
      asOf,
    });

    expect(result.outcome).toBe("RISK_REJECTED");
    if (result.outcome !== "RISK_REJECTED") return;
    expect(result.decision.reasonCodes).toContain("RISK_DAILY_LOSS_LIMIT_EXCEEDED");
    expect(mocks.reserveRiskForApprovedDecision).not.toHaveBeenCalled();
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });

  it("kill switches block entries while exit close/release remains available", async () => {
    mocks.getEngineExecutionPermissions.mockResolvedValueOnce({
      entriesAllowed: false,
      entryCancellationAllowed: true,
      exitProtectionAllowed: true,
      reasonCodes: ["ENGINE_PAUSED"],
    });

    const blocked = await createAutonomousPaperEntry({
      enabled: true,
      accountId: "account-1",
      sessionId: "session-1",
      strategyVersionId: "rules-mvp-1",
      risk: baseRiskInput(),
      planning: planningInput,
      asOf,
    });

    expect(blocked).toEqual({ outcome: "BLOCKED", reasonCodes: ["ENGINE_PAUSED"] });
    expect(mocks.orderUpsert).not.toHaveBeenCalled();

    mocks.applyOcoExitFill.mockResolvedValueOnce({ closed: true, canceledSiblingOrderIds: [] });
    mocks.releaseRiskReservation.mockResolvedValueOnce(true);
    const closed = await closeAutonomousPaperTrade({
      tradeId: "trade-1",
      filledExitOrderId: "target-order-1",
      exitReason: "target",
      reservationId: "reservation-1",
      accountId: "account-1",
      sessionId: "session-1",
      riskAmount: "249.9800",
      cashAmount: "10861.2000",
      positionQty: "40",
      exitQty: "40",
      now: asOf,
    });

    expect(closed.closed).toBe(true);
    expect(closed.riskReleased).toBe(true);
    expect(mocks.applyOcoExitFill).toHaveBeenCalledTimes(1);
    expect(mocks.releaseRiskReservation).toHaveBeenCalledTimes(1);
  });

  it("executes autonomous paper entry from a valid chart signal", async () => {
    mocks.strategyVersionUpsert.mockResolvedValueOnce({ id: "strategy-row-1" });
    mocks.riskPolicyVersionUpsert.mockResolvedValueOnce({ id: "risk-policy-row-1" });

    const result = await executeAutonomousPaperEntryFromChartSignal({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      analysisId: "chart-analysis-1",
      signal: {
        id: "liquidity_sweep_displacement_bullish",
        direction: "in",
        time: Math.floor(asOf.getTime() / 1000) - 120,
        barIndex: 10,
        strength: "strong",
        confidence: 85,
        reasons: ["2m momentum breakout"],
        evidence: { close: 12.6, compressedLow: 12.3 },
      },
      quality: {
        passed: true,
        rejectedReasons: [],
        score: 88,
        factors: [{ name: "signal", score: 25, max: 25, reasons: [] }],
      },
      quote: {
        symbol: "SHOP.TO",
        shortName: "Shopify",
        longName: "Shopify Inc.",
        price: 12.6,
        previousClose: 12,
        change: 0.6,
        changePercent: 5,
        open: 12,
        high: 12.8,
        low: 11.9,
        volume: 1_000_000,
        currency: "CAD",
        exchange: "TOR",
        exchangeName: "Toronto",
        marketState: "REGULAR",
        updatedAt: asOf.toISOString(),
      },
      bars: [{ time: Math.floor(asOf.getTime() / 1000) - 120, open: 12, high: 12.8, low: 12.2, close: 12.6, volume: 250_000 }],
      dailyBars: chartDailyBars(),
      tradingProfile: DEFAULT_TRADING_PROFILE,
      asOf,
      sessionId: "session-1",
    });

    expect(result).not.toBeNull();
    if (!result) return;
    expect(result).toEqual(expect.objectContaining({ outcome: "ENTRY_CREATED", tradeId: "trade-1", entryOrderId: "entry-order-1" }));
    expect(mocks.expireRiskReservations).toHaveBeenCalledWith({ accountId: "account-1", now: asOf });
    expect(mocks.expireRiskReservations.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.riskReservationAggregate.mock.invocationCallOrder[0],
    );
    expect(mocks.setupSignalRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        strategyVersionId: "strategy-row-1",
        setup: "BREAKOUT",
        symbol: "SHOP.TO",
        evidence: expect.objectContaining({ markerId: "liquidity_sweep_displacement_bullish", markerConfidence: 85 }),
      }),
    }));
    expect(mocks.riskDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        inputSnapshot: expect.objectContaining({
          candidate: expect.objectContaining({ strategyVersion: "strategy-row-1", score: 88 }),
          riskSizingAudit: expect.objectContaining({
            riskBudgetPct: expect.any(Number),
            riskBudgetAmount: expect.any(String),
            effectiveRiskPct: expect.any(Number),
            capBinding: expect.any(Boolean),
            maxAllowedRiskPct: 2,
          }),
        }),
      }),
    }));
    expect(mocks.riskDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ policyVersionId: "risk-policy-row-1" }),
    }));
    expect(mocks.journalSignalTriggered).toHaveBeenCalledWith(expect.objectContaining({
      strategyVersionId: "strategy-row-1",
    }));
    expect(result.outcome).toBe("ENTRY_CREATED");
    if (result.outcome !== "ENTRY_CREATED") return;
    expect(result.allocationPreview).toMatchObject({
      outcome: "APPROVED",
      buyingPowerRequired: result.riskDecision.buyingPowerRequired,
    });
    expect(mocks.orderUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ reservedCash: new Decimal(result.allocationPreview.buyingPowerRequired ?? "0") }),
    }));
  });

  it.each([
    ["missing", undefined],
    ["insufficient", chartDailyBars(19)],
    ["low dollar volume", chartDailyBars().map((bar) => ({ ...bar, volume: 400_000 }))],
    ["invalid", chartDailyBars().map((bar, index) => index === 0 ? { ...bar, high: 1 } : bar)],
  ])("rejects %s chart daily history despite passed quality before side effects", async (_label, dailyBars) => {
    const result = await executeAutonomousPaperEntryFromChartSignal({ ...chartEntryInput(), dailyBars });

    expect(result).toBeNull();
    for (const mock of Object.values(mocks)) expect(mock).not.toHaveBeenCalled();
  });

  it.each([
    ["MAIN", 0, 0.25],
    ["MAIN", 1, 1],
    ["TEST", 0, 0.125],
    ["TEST", 1, 0.5],
  ] as const)("applies %s lane cushion tier from realized session P&L", async (lane, realizedPnl, expectedRiskPct) => {
    const riskSpy = vi.spyOn(riskEvaluation, "evaluateRiskDecision");
    try {
      mocks.dailyRiskStateFindFirst.mockResolvedValue({ realizedPnl: new Decimal(realizedPnl), consecutiveLosses: 0, currentDrawdownPct: 0 });
      const input = chartEntryInput();
      const result = await executeAutonomousPaperEntryFromChartSignal({
        ...input,
        tradingProfile: ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
        signal: { ...input.signal, evidence: { ...input.signal.evidence, momentumLane: lane } },
      });
      expect(result).toBeDefined();
      expect(riskSpy).toHaveBeenCalledWith(expect.objectContaining({
        profile: expect.objectContaining({ risk: expect.objectContaining({ riskPerTradePct: expectedRiskPct }) }),
      }));
    } finally {
      riskSpy.mockRestore();
    }
  });

  it("uses the chart profile's latest five completed daily bars for risk ADV", async () => {
    const riskSpy = vi.spyOn(riskEvaluation, "evaluateRiskDecision");
    try {
      const input = chartEntryInput();
      const history = chartDailyBars().map((bar, index) => ({ ...bar, volume: index < 15 ? 2_000_000 : 1_000_000 }));
      history.push({ ...history[0], time: asOf.getTime() / 1000, volume: 10_000_000 });
      const result = await executeAutonomousPaperEntryFromChartSignal({
        ...input,
        dailyBars: history,
        tradingProfile: { ...DEFAULT_TRADING_PROFILE, mandate: { ...DEFAULT_TRADING_PROFILE.mandate, requiredDailyBars: 5 } },
      });

      expect(result).toMatchObject({ outcome: "ENTRY_CREATED" });
      expect(riskSpy).toHaveBeenCalledWith(expect.objectContaining({ liquidity: { averageDailyVolumeShares: 1_000_000 } }));
    } finally {
      riskSpy.mockRestore();
    }
  });

  it("keeps analysis ADV based on the latest twenty bars despite malformed older history", async () => {
    const riskSpy = vi.spyOn(riskEvaluation, "evaluateRiskDecision");
    try {
      const input = chartEntryInput();
      const history = chartDailyBars().map((bar) => ({ ...bar, volume: 500_000 }));
      const result = await executeAutonomousPaperEntryFromAnalysis({
        userId: input.userId, accountId: input.accountId, symbol: input.symbol, analysisId: "analysis-legacy-adv",
        quote: { ...input.quote, volume: 10_000_000 }, bars: input.bars,
        dailyBars: [{ ...history[0], time: history[0].time - 86_400, high: 1, volume: NaN }, ...history],
        tradingProfile: DEFAULT_TRADING_PROFILE, asOf, enabled: true,
        decisionEvidence: {
          mandate: { passed: true, reasons: [], evidence: {} },
          dataQuality: { passed: true, reasons: [], evidence: {} },
          scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
          setupSignals: [{ setup: "breakout", state: "triggered", reasons: ["Breakout above range"], evidence: { atr14: 0.3, close: 12.6 } }],
          quality: { passed: true, rejectedReasons: [], scoreCard: { total: 85, max: 100, factors: [] } },
        },
      });

      expect(result).toMatchObject({ outcome: "ENTRY_CREATED" });
      expect(riskSpy).toHaveBeenCalledWith(expect.objectContaining({ liquidity: { averageDailyVolumeShares: 500_000 } }));
    } finally {
      riskSpy.mockRestore();
    }
  });

  it("replaces a stale chart-signal profile snapshot before persisting decision records", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.tradingProfileVersionFindUnique.mockResolvedValueOnce(null);
    mocks.strategyVersionUpsert.mockResolvedValueOnce({ id: "strategy-row-1" });
    mocks.riskPolicyVersionUpsert.mockResolvedValueOnce({ id: "risk-policy-row-1" });

    const result = await executeAutonomousPaperEntryFromChartSignal({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      analysisId: "chart-analysis-stale-profile",
      signal: {
        id: "liquidity_sweep_displacement_bullish",
        direction: "in",
        time: Math.floor(asOf.getTime() / 1000) - 120,
        barIndex: 10,
        strength: "strong",
        confidence: 85,
        reasons: ["2m momentum breakout"],
        evidence: { close: 12.6, compressedLow: 12.3 },
      },
      quality: {
        passed: true,
        rejectedReasons: [],
        score: 88,
        factors: [{ name: "signal", score: 25, max: 25, reasons: [] }],
      },
      quote: {
        symbol: "SHOP.TO",
        shortName: "Shopify",
        longName: "Shopify Inc.",
        price: 12.6,
        previousClose: 12,
        change: 0.6,
        changePercent: 5,
        open: 12,
        high: 12.8,
        low: 11.9,
        volume: 1_000_000,
        currency: "CAD",
        exchange: "TOR",
        exchangeName: "Toronto",
        marketState: "REGULAR",
        updatedAt: asOf.toISOString(),
      },
      bars: [{ time: Math.floor(asOf.getTime() / 1000) - 120, open: 12, high: 12.8, low: 12.2, close: 12.6, volume: 250_000 }],
      dailyBars: chartDailyBars(),
      tradingProfile: {
        ...DEFAULT_TRADING_PROFILE,
        profileId: "stale-profile",
        profileVersionId: "missing-version",
      },
      asOf,
      sessionId: "session-1",
    });

    expect(result).toMatchObject({ outcome: "ENTRY_CREATED" });
    expect(mocks.getOrCreateActiveTradingProfile).toHaveBeenCalledWith({
      userId: "user-1",
      accountId: "account-1",
      actorId: "user-1",
    });
    expect(mocks.riskPolicyVersionUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ profileVersionId: "profile-version-1" }),
      update: expect.objectContaining({ profileVersionId: "profile-version-1" }),
    }));
    expect(mocks.riskDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ profileVersionId: "profile-version-1" }),
    }));
    expect(warnSpy).toHaveBeenCalledWith("[AutonomousPaperEngine] Replaced stale trading profile snapshot with active persisted profile", expect.objectContaining({
      staleProfileVersionId: "missing-version",
      activeProfileVersionId: "profile-version-1",
    }));
  });

  it("does not execute chart signal entries when quality fails, direction is out, or strength is watch", async () => {
    const base = {
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      analysisId: "chart-analysis-1",
      quote: {
        symbol: "SHOP.TO",
        shortName: "Shopify",
        longName: "Shopify Inc.",
        price: 12.6,
        previousClose: 12,
        change: 0.6,
        changePercent: 5,
        open: 12,
        high: 12.8,
        low: 11.9,
        volume: 1_000_000,
        currency: "CAD" as const,
        exchange: "TOR",
        exchangeName: "Toronto",
        marketState: "REGULAR" as const,
        updatedAt: asOf.toISOString(),
      },
      bars: [{ time: Math.floor(asOf.getTime() / 1000) - 120, open: 12, high: 12.8, low: 12.2, close: 12.6, volume: 250_000 }],
      tradingProfile: DEFAULT_TRADING_PROFILE,
      asOf,
    };

    const failedQuality = await executeAutonomousPaperEntryFromChartSignal({
      ...base,
      signal: { id: "liquidity_sweep_displacement_bullish", direction: "in", time: Math.floor(asOf.getTime() / 1000), barIndex: 1, strength: "strong", confidence: 85, reasons: [], evidence: {} },
      quality: { passed: false, rejectedReasons: ["SIGNAL_BELOW_THRESHOLD"], score: 0, factors: [] },
    });
    const outSignal = await executeAutonomousPaperEntryFromChartSignal({
      ...base,
      signal: { id: "fvg_retrace_bearish", direction: "out", time: Math.floor(asOf.getTime() / 1000), barIndex: 1, strength: "strong", confidence: 85, reasons: [], evidence: {} },
      quality: { passed: true, rejectedReasons: [], score: 80, factors: [] },
    });
    const watchSignal = await executeAutonomousPaperEntryFromChartSignal({
      ...base,
      signal: { id: "liquidity_sweep_displacement_bullish", direction: "in", time: Math.floor(asOf.getTime() / 1000), barIndex: 1, strength: "watch", confidence: 85, reasons: [], evidence: {} },
      quality: { passed: true, rejectedReasons: [], score: 80, factors: [] },
    });

    expect(failedQuality).toBeNull();
    expect(outSignal).toBeNull();
    expect(watchSignal).toBeNull();
    expect(mocks.riskDecisionRecordUpsert).not.toHaveBeenCalled();
    expect(mocks.orderUpsert).not.toHaveBeenCalled();
  });

  it("executes autonomous paper entry from analysis when setup is triggered", async () => {
    const result = await executeAutonomousPaperEntryFromAnalysis({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      analysisId: "analysis-1",
      decisionEvidence: {
        mandate: { passed: true, reasons: [], evidence: {} },
        dataQuality: { passed: true, reasons: [], evidence: {} },
        scannerHits: [{ scanner: "momentum", passed: true, reasons: [], evidence: {} }],
        setupSignals: [
          {
            setup: "breakout",
            state: "triggered",
            reasons: ["Breakout above range"],
            evidence: { atr14: 0.3, close: 12.6 },
          },
        ],
        quality: {
          passed: true,
          rejectedReasons: [],
          scoreCard: { total: 85, max: 100, factors: [] },
        },
      },
      quote: {
        symbol: "SHOP.TO",
        shortName: "Shopify",
        longName: "Shopify Inc.",
        price: 12.59,
        previousClose: 12.0,
        change: 0.59,
        changePercent: 4.9,
        open: 12.0,
        high: 12.7,
        low: 11.9,
        volume: 2_000_000,
        currency: "CAD",
        exchange: "TSX",
        exchangeName: "Toronto Stock Exchange",
        marketState: "REGULAR",
        updatedAt: asOf.toISOString(),
      },
      bars: [
        {
          time: Math.floor(asOf.getTime() / 1000),
          open: 12.5,
          high: 12.7,
          low: 12.4,
          close: 12.6,
          volume: 300_000,
        },
      ],
      tradingProfile: DEFAULT_TRADING_PROFILE,
      asOf,
      enabled: true,
    });

    expect(result).toEqual(
      expect.objectContaining({
        outcome: "ENTRY_CREATED",
        tradeId: "trade-1",
        entryOrderId: "entry-order-1",
      }),
    );
  });

  it("executes an early-entry override from analysis with reduced risk", async () => {
    const profile = {
      ...DEFAULT_TRADING_PROFILE,
      quality: {
        ...DEFAULT_TRADING_PROFILE.quality,
        minScore: 65,
        earlyEntry: {
          enabled: true,
          maxScoreShortfall: 3,
          allowedSetups: ["breakout_retest" as const],
          requireAnyScannerPassed: false,
          riskMultiplier: 0.5,
        },
      },
      risk: {
        ...DEFAULT_TRADING_PROFILE.risk,
        riskPerTradePct: 1,
      },
    };

    const result = await executeAutonomousPaperEntryFromAnalysis({
      userId: "user-1",
      accountId: "account-1",
      symbol: "SHOP.TO",
      analysisId: "analysis-early-1",
      decisionEvidence: {
        mandate: { passed: true, reasons: [], evidence: {} },
        dataQuality: { passed: true, reasons: [], evidence: {} },
        scannerHits: [{ scanner: "momentum", passed: false, reasons: [], evidence: {} }],
        setupSignals: [
          {
            setup: "breakout_retest",
            state: "triggered",
            reasons: ["Price reclaimed VWAP from below"],
            evidence: { atr14: 0.3, close: 12.6 },
          },
        ],
        quality: {
          passed: false,
          rejectedReasons: [
            "No scanner passed",
            "Score is below the configured passing threshold",
            "No planner context was provided for reward/risk hard-gate validation",
          ],
          scoreCard: { total: 63, max: 100, factors: [] },
        },
      },
      quote: {
        symbol: "SHOP.TO",
        shortName: "Shopify",
        longName: "Shopify Inc.",
        price: 12.59,
        previousClose: 12.0,
        change: 0.59,
        changePercent: 4.9,
        open: 12.0,
        high: 12.7,
        low: 11.9,
        volume: 2_000_000,
        currency: "CAD",
        exchange: "TSX",
        exchangeName: "Toronto Stock Exchange",
        marketState: "REGULAR",
        updatedAt: asOf.toISOString(),
      },
      bars: [
        {
          time: Math.floor(asOf.getTime() / 1000),
          open: 12.5,
          high: 12.7,
          low: 12.4,
          close: 12.6,
          volume: 300_000,
        },
      ],
      tradingProfile: profile,
      asOf,
      enabled: true,
    });

    expect(result).toEqual(expect.objectContaining({ outcome: "ENTRY_CREATED" }));
    expect(mocks.riskDecisionRecordUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        approvedQty: "1666",
        riskAmount: "499.8000",
        inputSnapshot: expect.objectContaining({
          profile: expect.objectContaining({
            risk: expect.objectContaining({ riskPerTradePct: 0.5 }),
          }),
        }),
      }),
    }));
  });
});
