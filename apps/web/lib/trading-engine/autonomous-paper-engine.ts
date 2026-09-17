import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { evaluateRiskDecision, RISK_POLICY_VERSION_ID } from "./risk-evaluation";
import { RiskEvaluationInput, RiskDecision } from "./risk-policy";
import { reserveRiskForApprovedDecision, releaseRiskReservation, getEngineExecutionPermissions } from "./risk-reservations";
import { buildDeterministicTradePlan, TradePlanningInput } from "./trade-planning";
import { createOrLinkTradeEpisodeForPlan, applyOcoExitFill, calculateProtectionResize, preventOversellQuantity } from "./trade-lifecycle";
import { PlannedOrderSchema, type TradePlanContract, STRATEGY_CONTRACT_VERSION } from "./pipeline-contracts";
import {
  journalOrderEvent,
  journalProtectionInterrupted,
  journalRiskReleased,
  journalSignalTriggered,
  journalTradeCompleted,
  journalTradePlanned,
  journalTradeRejected,
  type calculateTradeJournalMetrics,
} from "./journal";
import { evaluateEarlyEntryOverride, type SetupName, type RulesBasedDecisionEvidence } from "./rules-analysis";
import { type EntryPlannerInput } from "@/lib/validations/analysis";
import { type TradingProfileSnapshot } from "./trading-profile";
import { getXtseSession } from "./xtse-calendar";
import { type Bar, type Quote } from "@/lib/market-data/types";
import { z } from "zod";

type PlannedOrder = z.infer<typeof PlannedOrderSchema>;

type AutonomousPaperEnginePrisma = Omit<typeof prisma, "riskDecisionRecord" | "tradePlanRecord" | "order"> & {
  riskDecisionRecord: { upsert(args: unknown): Promise<{ id: string }> };
  tradePlanRecord: { upsert(args: unknown): Promise<{ id: string }> };
  order: { upsert(args: unknown): Promise<{ id: string }> };
};

function db(): AutonomousPaperEnginePrisma {
  return prisma as unknown as AutonomousPaperEnginePrisma;
}

export type AutonomousPaperLifecycleResult =
  | { outcome: "DISABLED" }
  | { outcome: "BLOCKED"; reasonCodes: string[] }
  | { outcome: "RISK_REJECTED"; decision: RiskDecision }
  | { outcome: "PLANNING_REJECTED"; reasonCodes: string[] }
  | {
      outcome: "ENTRY_CREATED";
      riskDecision: Extract<RiskDecision, { outcome: "APPROVE" }>;
      riskDecisionRecordId: string;
      reservationId: string;
      planId: string;
      tradeId: string;
      entryOrderId: string;
    };

function decimal(value: string | number | Decimal): Decimal {
  return new Decimal(value);
}

function orderType(order: PlannedOrder): "MARKET" | "LIMIT" | "STOP" | "STOP_LIMIT" {
  return order.orderType;
}

function orderSide(order: PlannedOrder): "BUY" | "SELL" {
  return order.side;
}

async function ensureMarketSession(asOf: Date): Promise<string> {
  const session = getXtseSession(asOf);
  const sessionDate = new Date(`${session.sessionDate}T00:00:00.000Z`);
  const record = await prisma.marketSession.upsert({
    where: { venue_sessionDate: { venue: session.venue, sessionDate } },
    create: {
      venue: session.venue,
      sessionDate,
      timezone: session.timezone,
      openAt: session.openAt,
      closeAt: session.closeAt,
      forcedExitAt: session.forcedExitAt,
      status: session.status,
      isEarlyClose: session.isEarlyClose,
      notes: session.reason,
    },
    update: {
      openAt: session.openAt,
      closeAt: session.closeAt,
      forcedExitAt: session.forcedExitAt,
      status: session.status,
      isEarlyClose: session.isEarlyClose,
      notes: session.reason,
    },
    select: { id: true },
  });
  return record.id;
}

async function ensureAutonomousDecisionRecords(input: {
  analysisId: string;
  profile: TradingProfileSnapshot;
  symbol: string;
  setup: "BREAKOUT" | "BREAKOUT_RETEST" | "VWAP_RECLAIM" | "TREND_PULLBACK" | "RANGE_BREAK";
  barTime: Date;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  expiresAt: Date;
  evidence: unknown;
  score: number;
  scoreFactors: unknown;
}): Promise<{ signalId: string; qualityDecisionId: string }> {
  await prisma.strategyVersion.upsert({
    where: { key: "rules-mvp-1" },
    create: {
      id: "rules-mvp-1",
      key: "rules-mvp-1",
      name: "Rules MVP",
      schemaVersion: STRATEGY_CONTRACT_VERSION,
      config: {},
      active: true,
    },
    update: { active: true },
  });

  await prisma.riskPolicyVersion.upsert({
    where: { key: RISK_POLICY_VERSION_ID },
    create: {
      id: RISK_POLICY_VERSION_ID,
      key: RISK_POLICY_VERSION_ID,
      profileVersionId: input.profile.profileVersionId,
      schemaVersion: "risk-policy.v1",
      config: input.profile.risk,
      active: true,
    },
    update: {
      profileVersionId: input.profile.profileVersionId,
      config: input.profile.risk,
      active: true,
    },
  });

  const signal = await prisma.setupSignalRecord.upsert({
    where: {
      profileVersionId_strategyVersionId_setup_symbol_barTime: {
        profileVersionId: input.profile.profileVersionId,
        strategyVersionId: "rules-mvp-1",
        setup: input.setup,
        symbol: input.symbol,
        barTime: input.barTime,
      },
    },
    create: {
      profileVersionId: input.profile.profileVersionId,
      strategyVersionId: "rules-mvp-1",
      setup: input.setup,
      direction: "LONG",
      symbol: input.symbol,
      barTime: input.barTime,
      state: "TRIGGERED",
      triggerPrice: input.entryPrice,
      invalidationPrice: input.stopPrice,
      targetPrice: input.targetPrice,
      expiresAt: input.expiresAt,
      evidence: input.evidence as never,
      reasonCodes: [],
    },
    update: {},
    select: { id: true },
  });

  const scoreCard = await prisma.scoreCardRecord.upsert({
    where: {
      profileVersionId_strategyVersionId_symbol_barTime: {
        profileVersionId: input.profile.profileVersionId,
        strategyVersionId: "rules-mvp-1",
        symbol: input.symbol,
        barTime: input.barTime,
      },
    },
    create: {
      signalId: signal.id,
      profileVersionId: input.profile.profileVersionId,
      strategyVersionId: "rules-mvp-1",
      symbol: input.symbol,
      barTime: input.barTime,
      total: input.score,
      factors: input.scoreFactors as never,
    },
    update: {},
    select: { id: true },
  });

  const qualityDecision = await prisma.qualityDecisionRecord.upsert({
    where: {
      profileVersionId_strategyVersionId_symbol_barTime: {
        profileVersionId: input.profile.profileVersionId,
        strategyVersionId: "rules-mvp-1",
        symbol: input.symbol,
        barTime: input.barTime,
      },
    },
    create: {
      signalId: signal.id,
      scoreCardId: scoreCard.id,
      profileVersionId: input.profile.profileVersionId,
      strategyVersionId: "rules-mvp-1",
      outcome: "PASS",
      symbol: input.symbol,
      barTime: input.barTime,
      decidedAt: input.barTime,
      reasonCodes: [],
      inputSnapshot: { analysisId: input.analysisId },
    },
    update: {},
    select: { id: true },
  });

  return { signalId: signal.id, qualityDecisionId: qualityDecision.id };
}

async function persistRiskDecisionRecord(input: {
  accountId: string;
  qualityDecisionId: string;
  symbol: string;
  decision: RiskDecision;
  snapshot: unknown;
  decidedAt: Date;
}): Promise<{ id: string }> {
  return db().riskDecisionRecord.upsert({
    where: {
      qualityDecisionId_policyVersionId: {
        qualityDecisionId: input.qualityDecisionId,
        policyVersionId: input.decision.policyVersionId,
      },
    },
    create: {
      accountId: input.accountId,
      qualityDecisionId: input.qualityDecisionId,
      profileVersionId: input.decision.profileVersionId,
      policyVersionId: input.decision.policyVersionId,
      outcome: input.decision.outcome,
      symbol: input.symbol,
      approvedQty: input.decision.outcome === "APPROVE" ? input.decision.approvedQty : null,
      riskAmount: input.decision.outcome === "APPROVE" ? input.decision.riskAmount : null,
      buyingPowerRequired: input.decision.outcome === "APPROVE" ? input.decision.buyingPowerRequired : null,
      reasonCodes: input.decision.reasonCodes,
      inputSnapshot: input.snapshot as never,
      decidedAt: input.decidedAt,
      expiresAt: input.decision.outcome === "APPROVE" ? new Date(input.decision.expiresAt) : null,
    },
    update: {},
    select: { id: true },
  } as never) as Promise<{ id: string }>;
}

async function persistTradePlanRecord(input: {
  accountId: string;
  riskDecisionRecordId: string;
  plan: TradePlanContract;
}): Promise<{ id: string }> {
  return db().tradePlanRecord.upsert({
    where: { idempotencyKey: input.plan.idempotencyKey },
    create: {
      accountId: input.accountId,
      signalId: input.plan.signalId,
      qualityDecisionId: input.plan.qualityDecisionId,
      riskDecisionId: input.riskDecisionRecordId,
      profileVersionId: input.plan.profileVersionId,
      policyVersionId: input.plan.policyVersionId,
      symbol: input.plan.symbol,
      direction: input.plan.direction,
      entryOrder: input.plan.entry,
      protectiveStop: input.plan.protectiveStop,
      targetOrder: input.plan.target,
      timeExitAt: new Date(input.plan.timeExitAt),
      observationDeadline: new Date(input.plan.observationDeadline),
      status: "PLANNED",
      idempotencyKey: input.plan.idempotencyKey,
    },
    update: {},
    select: { id: true },
  } as never) as Promise<{ id: string }>;
}

async function createPaperOrder(input: {
  accountId: string;
  symbol: string;
  order: PlannedOrder;
  clientOrderId: string;
  reservedCash?: Decimal;
  reservedQty?: Decimal;
}): Promise<{ id: string }> {
  console.log("[AutonomousPaperEngine] Order submitted", {
    symbol: input.symbol,
    side: orderSide(input.order),
    orderType: orderType(input.order),
    timeInForce: input.order.timeInForce,
    qty: input.order.quantity,
    limitPrice: input.order.limitPrice ?? null,
    stopPrice: input.order.stopPrice ?? null,
    clientOrderId: input.clientOrderId,
  });
  return db().order.upsert({
    where: { clientOrderId: input.clientOrderId },
    create: {
      accountId: input.accountId,
      clientOrderId: input.clientOrderId,
      symbol: input.symbol,
      side: orderSide(input.order),
      orderType: orderType(input.order),
      timeInForce: input.order.timeInForce,
      extendedHours: false,
      qty: input.order.quantity,
      limitPrice: input.order.limitPrice ?? null,
      stopPrice: input.order.stopPrice ?? null,
      reservedCash: input.reservedCash ?? new Decimal(0),
      reservedQty: input.reservedQty ?? new Decimal(0),
      status: "PENDING_NEW",
    },
    update: {
      qty: input.order.quantity,
      limitPrice: input.order.limitPrice ?? null,
      stopPrice: input.order.stopPrice ?? null,
      reservedCash: input.reservedCash ?? new Decimal(0),
      reservedQty: input.reservedQty ?? new Decimal(0),
    },
    select: { id: true },
  } as never) as Promise<{ id: string }>;
}

export async function createAutonomousPaperEntry(input: {
  enabled: boolean;
  accountId: string;
  sessionId: string;
  strategyVersionId: string;
  risk: RiskEvaluationInput;
  planning: Omit<TradePlanningInput, "riskDecision" | "profile" | "asOf">;
  asOf: Date;
}): Promise<AutonomousPaperLifecycleResult> {
  if (!input.enabled) return { outcome: "DISABLED" };

  const permissions = await getEngineExecutionPermissions({
    accountId: input.accountId,
    strategyVersionId: input.strategyVersionId,
  });
  if (!permissions.entriesAllowed) {
    await journalTradeRejected({
      userId: input.risk.candidate.userId,
      accountId: input.accountId,
      qualityDecisionId: input.planning.qualityDecisionId,
      signalId: input.planning.signal.signalId,
      profileVersionId: input.risk.profile.profileVersionId,
      strategyVersionId: input.strategyVersionId,
      symbol: input.risk.candidate.symbol,
      reasonCodes: permissions.reasonCodes,
      stage: "EXECUTION",
      occurredAt: input.asOf,
    });
    console.log("[AutonomousPaperEngine] Entry blocked (permissions)", {
      symbol: input.risk.candidate.symbol,
      reasonCodes: permissions.reasonCodes,
    });
    return { outcome: "BLOCKED", reasonCodes: permissions.reasonCodes };
  }

  await journalSignalTriggered({
    userId: input.risk.candidate.userId,
    accountId: input.accountId,
    signalId: input.planning.signal.signalId,
    profileVersionId: input.risk.profile.profileVersionId,
    strategyVersionId: input.strategyVersionId,
    symbol: input.risk.candidate.symbol,
    evidence: input.planning.signal.evidence,
    score: { total: input.risk.candidate.score },
    occurredAt: input.asOf,
  });

  const riskDecision = evaluateRiskDecision(input.risk);
  const riskDecisionRecord = await persistRiskDecisionRecord({
    accountId: input.accountId,
    qualityDecisionId: input.planning.qualityDecisionId,
    symbol: input.risk.candidate.symbol,
    decision: riskDecision,
    snapshot: input.risk,
    decidedAt: input.asOf,
  });

  if (riskDecision.outcome !== "APPROVE") {
    await journalTradeRejected({
      userId: input.risk.candidate.userId,
      accountId: input.accountId,
      qualityDecisionId: input.planning.qualityDecisionId,
      riskDecisionId: riskDecisionRecord.id,
      signalId: input.planning.signal.signalId,
      profileVersionId: riskDecision.profileVersionId,
      strategyVersionId: input.strategyVersionId,
      symbol: input.risk.candidate.symbol,
      reasonCodes: riskDecision.reasonCodes,
      stage: "RISK",
      riskDecision,
      occurredAt: input.asOf,
    });
    console.log("[AutonomousPaperEngine] Entry rejected (risk)", {
      symbol: input.risk.candidate.symbol,
      reasonCodes: riskDecision.reasonCodes,
    });
    return { outcome: "RISK_REJECTED", decision: riskDecision };
  }

  const reservation = await reserveRiskForApprovedDecision({
    riskDecisionId: riskDecisionRecord.id,
    idempotencyKey: `risk-reservation:${riskDecisionRecord.id}`,
    accountId: input.accountId,
    sessionId: input.sessionId,
    symbol: input.risk.candidate.symbol,
    strategyVersionId: input.strategyVersionId,
    decision: riskDecision,
    now: input.asOf,
  });
  if (reservation.outcome === "REJECTED") {
    await journalTradeRejected({
      userId: input.risk.candidate.userId,
      accountId: input.accountId,
      qualityDecisionId: input.planning.qualityDecisionId,
      riskDecisionId: riskDecisionRecord.id,
      signalId: input.planning.signal.signalId,
      profileVersionId: riskDecision.profileVersionId,
      strategyVersionId: input.strategyVersionId,
      symbol: input.risk.candidate.symbol,
      reasonCodes: reservation.reasonCodes,
      stage: "EXECUTION",
      riskDecision,
      occurredAt: input.asOf,
    });
    console.log("[AutonomousPaperEngine] Entry blocked (reservation)", {
      symbol: input.risk.candidate.symbol,
      reasonCodes: reservation.reasonCodes,
    });
    return { outcome: "BLOCKED", reasonCodes: reservation.reasonCodes };
  }

  const planningResult = buildDeterministicTradePlan({
    ...input.planning,
    riskDecision,
    profile: input.risk.profile,
    asOf: input.asOf.toISOString(),
  });
  if (planningResult.outcome === "REJECTED") {
    await journalTradeRejected({
      userId: input.risk.candidate.userId,
      accountId: input.accountId,
      qualityDecisionId: input.planning.qualityDecisionId,
      riskDecisionId: riskDecisionRecord.id,
      signalId: input.planning.signal.signalId,
      profileVersionId: riskDecision.profileVersionId,
      strategyVersionId: input.strategyVersionId,
      symbol: input.risk.candidate.symbol,
      reasonCodes: planningResult.reasonCodes,
      stage: "PLANNING",
      riskDecision,
      planning: planningResult,
      occurredAt: input.asOf,
    });
    console.log("[AutonomousPaperEngine] Entry rejected (planning)", {
      symbol: input.risk.candidate.symbol,
      reasonCodes: planningResult.reasonCodes,
    });
    return { outcome: "PLANNING_REJECTED", reasonCodes: planningResult.reasonCodes };
  }

  const planRecord = await persistTradePlanRecord({
    accountId: input.accountId,
    riskDecisionRecordId: riskDecisionRecord.id,
    plan: planningResult.plan,
  });
  const entryOrder = await createPaperOrder({
    accountId: input.accountId,
    symbol: planningResult.plan.symbol,
    order: planningResult.plan.entry,
    clientOrderId: planningResult.plan.entry.idempotencyKey,
    reservedCash: decimal(riskDecision.buyingPowerRequired),
  });
  const trade = await createOrLinkTradeEpisodeForPlan({
    planId: planRecord.id,
    entryOrderId: entryOrder.id,
    observationDeadline: new Date(planningResult.plan.observationDeadline),
    now: input.asOf,
  });

  if (!trade) {
      console.log("[AutonomousPaperEngine] Entry rejected (trade episode link)", {
        symbol: planningResult.plan.symbol,
        reasonCodes: ["TRADE_EPISODE_LINK_FAILED"],
      });
      return { outcome: "PLANNING_REJECTED", reasonCodes: ["TRADE_EPISODE_LINK_FAILED"] };
    }

  await journalTradePlanned({
    userId: input.risk.candidate.userId,
    accountId: input.accountId,
    planId: planRecord.id,
    tradeId: trade.id,
    signalId: planningResult.plan.signalId,
    qualityDecisionId: planningResult.plan.qualityDecisionId,
    riskDecisionId: riskDecisionRecord.id,
    profileVersionId: planningResult.plan.profileVersionId,
    strategyVersionId: input.strategyVersionId,
    symbol: planningResult.plan.symbol,
    riskDecision,
    plan: planningResult.plan,
    occurredAt: input.asOf,
  });
  await journalOrderEvent({
    userId: input.risk.candidate.userId,
    accountId: input.accountId,
    eventType: "ORDER_SUBMITTED",
    orderId: entryOrder.id,
    planId: planRecord.id,
    tradeId: trade.id,
    symbol: planningResult.plan.symbol,
    order: planningResult.plan.entry,
    occurredAt: input.asOf,
  });

  console.log("[AutonomousPaperEngine] Entry plan created", {
    symbol: planningResult.plan.symbol,
    side: planningResult.plan.entry.side,
    orderType: planningResult.plan.entry.orderType,
    quantity: planningResult.plan.entry.quantity,
    limitPrice: planningResult.plan.entry.limitPrice,
    protectiveStopPrice: planningResult.plan.protectiveStop.stopPrice,
    targetPrice: planningResult.plan.target.limitPrice,
    planId: planRecord.id,
    tradeId: trade.id,
    entryOrderId: entryOrder.id,
  });

  return {
    outcome: "ENTRY_CREATED",
    riskDecision,
    riskDecisionRecordId: riskDecisionRecord.id,
    reservationId: reservation.reservation.id,
    planId: planRecord.id,
    tradeId: trade.id,
    entryOrderId: entryOrder.id,
  };
}

export async function attachProtectionForEntryFill(input: {
  accountId: string;
  userId?: string;
  planId: string;
  tradeId: string;
  symbol: string;
  entryFilledQty: Decimal | string | number;
  currentProtectiveQty: Decimal | string | number;
  currentTargetQty: Decimal | string | number;
  protectiveStop: PlannedOrder;
  target: PlannedOrder;
  observationDeadline?: Date | null;
}): Promise<{ protectiveStopOrderId: string | null; targetOrderId: string | null; unprotectedQty: string }> {
  const resize = calculateProtectionResize({
    entryFilledQty: input.entryFilledQty,
    activeProtectiveQty: input.currentProtectiveQty,
    activeTargetQty: input.currentTargetQty,
  });
  const protectiveQty = decimal(resize.protectiveStopQtyNeeded);

  const cumulativeProtectiveQty = decimal(input.currentProtectiveQty).add(protectiveQty).toDecimalPlaces(8);

  // Detect the upstream "stop canceled at fill time" bug: if a previous run
  // created a protective stop that is now CANCELED, log a journal event so
  // operators can spot the pattern. We do not attempt to repair here — the
  // current run replaces it with a fresh order below.
  const interruptedStop = await findCanceledProtectiveStopForTrade(input.tradeId);
  if (interruptedStop && input.userId) {
    await journalProtectionInterrupted({
      userId: input.userId,
      accountId: input.accountId,
      planId: input.planId,
      tradeId: input.tradeId,
      symbol: input.symbol,
      interruptedStopOrderId: interruptedStop.id,
      detectedStopQty: interruptedStop.intendedQty,
      entryFilledQty: input.entryFilledQty.toString(),
      newProtectiveStopOrderId: null, // populated below after create
      occurredAt: new Date(),
    });
  }

  const protectiveStopOrder = protectiveQty.gt(0)
    ? await createPaperOrder({
      accountId: input.accountId,
      symbol: input.symbol,
      order: { ...input.protectiveStop, quantity: cumulativeProtectiveQty.toFixed(8) },
      clientOrderId: input.protectiveStop.idempotencyKey,
      reservedQty: cumulativeProtectiveQty,
    })
    : null;

  await createOrLinkTradeEpisodeForPlan({
    planId: input.planId,
    protectiveStopOrderId: protectiveStopOrder?.id ?? undefined,
    targetOrderId: undefined,
    observationDeadline: input.observationDeadline ?? null,
  });

  const now = new Date();
  if (input.userId && protectiveStopOrder) {
    await journalOrderEvent({
      userId: input.userId,
      accountId: input.accountId,
      eventType: "ORDER_SUBMITTED",
      orderId: protectiveStopOrder.id,
      planId: input.planId,
      tradeId: input.tradeId,
      symbol: input.symbol,
      order: { ...input.protectiveStop, quantity: protectiveQty.toFixed(8) },
      occurredAt: now,
    });
  }

  return {
    protectiveStopOrderId: protectiveStopOrder?.id ?? null,
    targetOrderId: null,
    unprotectedQty: resize.unprotectedQty,
  };
}

async function findCanceledProtectiveStopForTrade(tradeId: string): Promise<{ id: string; intendedQty: string } | null> {
  const leg = await prisma.tradeOrderLeg.findFirst({
    where: { tradeId, role: "PROTECTIVE_STOP" },
    include: {
      order: { select: { id: true, status: true } },
    },
  });
  if (!leg?.order || leg.order.status !== "CANCELED") return null;
  return { id: leg.order.id, intendedQty: leg.intendedQty.toString() };
}

export async function closeAutonomousPaperTrade(input: {
  tradeId: string;
  filledExitOrderId: string;
  exitReason: "stop" | "target" | "time" | "emergency" | "reconciliation";
  reservationId: string;
  accountId: string;
  userId?: string;
  sessionId: string;
  planId?: string;
  symbol?: string;
  riskAmount: Decimal | string | number;
  cashAmount: Decimal | string | number;
  positionQty: Decimal | string | number;
  exitQty: Decimal | string | number;
  completedJournal?: {
    fills: unknown;
    metrics: ReturnType<typeof calculateTradeJournalMetrics>;
  };
  now?: Date;
}): Promise<{ closed: boolean; riskReleased: boolean; cappedExitQty: string; canceledSiblingOrderIds: string[] }> {
  const oversell = preventOversellQuantity({ positionQty: input.positionQty, requestedExitQty: input.exitQty });
  const closed = await applyOcoExitFill({
    tradeId: input.tradeId,
    filledExitOrderId: input.filledExitOrderId,
    exitReason: input.exitReason,
    now: input.now,
  });
  const releaseReason = `trade-${input.exitReason}`;
  const riskReleased = closed.closed
    ? await releaseRiskReservation({
      reservationId: input.reservationId,
      accountId: input.accountId,
      sessionId: input.sessionId,
      riskAmount: input.riskAmount,
      cashAmount: input.cashAmount,
      reason: releaseReason,
      now: input.now,
    })
    : false;

  if (closed.closed && input.userId && input.planId && input.symbol && input.completedJournal) {
    await journalTradeCompleted({
      userId: input.userId,
      accountId: input.accountId,
      tradeId: input.tradeId,
      planId: input.planId,
      symbol: input.symbol,
      exitReason: input.exitReason,
      fills: input.completedJournal.fills,
      metrics: input.completedJournal.metrics,
      occurredAt: input.now ?? new Date(),
    });
  }
  if (riskReleased && input.userId) {
    await journalRiskReleased({
      userId: input.userId,
      accountId: input.accountId,
      reservationId: input.reservationId,
      tradeId: input.tradeId,
      planId: input.planId ?? null,
      symbol: input.symbol ?? null,
      riskAmount: input.riskAmount,
      cashAmount: input.cashAmount,
      reason: releaseReason,
      occurredAt: input.now ?? new Date(),
    });
  }

  return {
    closed: closed.closed,
    riskReleased,
    cappedExitQty: oversell.cappedQty,
    canceledSiblingOrderIds: closed.canceledSiblingOrderIds,
  };
}

export async function executeAutonomousPaperEntryFromAnalysis(input: {
  userId: string;
  accountId: string;
  symbol: string;
  analysisId: string;
  decisionEvidence: RulesBasedDecisionEvidence;
  quote: Quote;
  bars: Bar[];
  dailyBars?: Bar[];
  planner?: EntryPlannerInput;
  tradingProfile: TradingProfileSnapshot;
  asOf?: Date;
  sessionId?: string;
  enabled?: boolean;
}): Promise<AutonomousPaperLifecycleResult | null> {
  const asOf = input.asOf ?? new Date();
  const triggeredSignal = input.decisionEvidence.setupSignals.find((s) => s.state === "triggered");
  if (!triggeredSignal) return null;

  const qualityPassed = Boolean(input.decisionEvidence.quality?.passed);
  const earlyEntry = evaluateEarlyEntryOverride(input.decisionEvidence, input.tradingProfile);
  if (!qualityPassed && !earlyEntry.allowed) return null;

  const setupNameMap: Record<SetupName, "BREAKOUT" | "BREAKOUT_RETEST" | "VWAP_RECLAIM" | "TREND_PULLBACK" | "RANGE_BREAK"> = {
    breakout: "BREAKOUT",
    breakout_retest: "BREAKOUT_RETEST",
    vwap_reclaim: "VWAP_RECLAIM",
    pullback_in_trend: "TREND_PULLBACK",
    range_break_compression: "RANGE_BREAK",
  };
  const setup = setupNameMap[triggeredSignal.setup] ?? "BREAKOUT";

  const latestClose = input.quote.price > 0 ? input.quote.price : (input.bars.at(-1)?.close ?? 0);
  const atr = Number(triggeredSignal.evidence.atr14 ?? latestClose * 0.02);
  const entryPrice = input.planner?.entryPrice ?? latestClose;
  const stopPrice = input.planner?.stopLossPrice ?? Math.max(0.01, entryPrice - atr);
  const targetPrice = input.planner?.targetPrice ?? (entryPrice + (entryPrice - stopPrice) * 2);

  const account = await prisma.account.findUnique({
    where: { id: input.accountId },
    select: { id: true, currency: true, cashBalance: true, initialBalance: true },
  });
  if (!account || account.currency !== "CAD") {
    return { outcome: "BLOCKED", reasonCodes: ["ACCOUNT_UNSUPPORTED_OR_MISSING"] };
  }

  const [positions, activeReservations, dailyRiskState] = await Promise.all([
    prisma.position.findMany({ where: { accountId: input.accountId } }),
    (prisma as unknown as { riskReservation: { aggregate(args: unknown): Promise<{ _sum: { riskAmount: Decimal | null } }> } }).riskReservation.aggregate({
      where: { accountId: input.accountId, status: "ACTIVE" },
      _sum: { riskAmount: true },
    }),
    (prisma as unknown as { dailyRiskState: { findFirst(args: unknown): Promise<{ realizedPnl: Decimal; consecutiveLosses: number; currentDrawdownPct: number } | null> } }).dailyRiskState.findFirst({
      where: { accountId: input.accountId },
      orderBy: { updatedAt: "desc" },
    }),
  ]);

  const openPositions = positions.filter((p) => Number(p.quantity) > 0);
  const grossExposure = positions.reduce(
    (sum, p) => sum + Number(p.marketValue ?? Number(p.quantity) * Number(p.averageCost)),
    0,
  );
  const symbolPos = positions.find((p) => p.symbol === input.symbol);
  const symbolExposure = symbolPos
    ? Number(symbolPos.marketValue ?? Number(symbolPos.quantity) * Number(symbolPos.averageCost))
    : 0;
  const equity = Number(account.cashBalance) + grossExposure;
  const openRisk = Number(activeReservations?._sum?.riskAmount ?? 0);

  const dailyBars = input.dailyBars ?? [];
  const adv20 = dailyBars.length > 0
    ? dailyBars.slice(-20).reduce((sum, b) => sum + b.volume, 0) / Math.min(dailyBars.length, 20)
    : input.quote.volume || 1_000_000;

  const riskProfile = earlyEntry.allowed && earlyEntry.riskMultiplier !== 1
    ? {
      ...input.tradingProfile,
      risk: {
        ...input.tradingProfile.risk,
        riskPerTradePct: input.tradingProfile.risk.riskPerTradePct * earlyEntry.riskMultiplier,
      },
    }
    : input.tradingProfile;

  const riskInput: RiskEvaluationInput = {
    candidate: {
      analysisId: input.analysisId,
      userId: input.userId,
      accountId: input.accountId,
      symbol: input.symbol,
      strategyVersion: "rules-mvp-1",
      profileVersionId: input.tradingProfile.profileVersionId,
      barTime: asOf.toISOString(),
      qualityPassed: true as const,
      score: input.decisionEvidence.quality?.scoreCard?.total ?? 80,
    },
    account: {
      id: input.accountId,
      currency: "CAD",
      equity: equity.toFixed(4),
      cashAvailable: Number(account.cashBalance).toFixed(4),
    },
    proposedTrade: {
      symbol: input.symbol,
      direction: "long",
      entryPrice: entryPrice.toFixed(4),
      stopPrice: stopPrice.toFixed(4),
      targetPrice: targetPrice.toFixed(4),
      latestPrice: input.quote.price.toFixed(4),
      estimatedSlippageBps: 10,
    },
    portfolio: {
      openPositionCount: openPositions.length,
      openRiskAmount: openRisk.toFixed(4),
      grossExposureAmount: grossExposure.toFixed(4),
      symbolExposureAmount: symbolExposure.toFixed(4),
      sectorExposureAmount: "0.0000",
      dayRealizedPnl: (Number(dailyRiskState?.realizedPnl ?? 0)).toFixed(4),
      currentDrawdownPct: dailyRiskState?.currentDrawdownPct ?? 0,
      consecutiveLosses: dailyRiskState?.consecutiveLosses ?? 0,
    },
    liquidity: {
      averageDailyVolumeShares: Math.max(1, Math.round(adv20)),
    },
    controls: {
      killSwitchActive: false,
      inputsStale: false,
    },
    profile: riskProfile,
    asOf: asOf.toISOString(),
  };

  const expiresAt = new Date(asOf.getTime() + 10 * 60 * 1000);
  const decisionRecords = await ensureAutonomousDecisionRecords({
    analysisId: input.analysisId,
    profile: input.tradingProfile,
    symbol: input.symbol,
    setup,
    barTime: asOf,
    entryPrice,
    stopPrice,
    targetPrice,
    expiresAt,
    evidence: triggeredSignal.evidence,
    score: input.decisionEvidence.quality?.scoreCard?.total ?? 80,
    scoreFactors: input.decisionEvidence.quality?.scoreCard?.factors ?? [],
  });

  const signalContract = {
    contractVersion: STRATEGY_CONTRACT_VERSION as typeof STRATEGY_CONTRACT_VERSION,
    signalId: decisionRecords.signalId,
    profileVersionId: input.tradingProfile.profileVersionId,
    strategyVersionId: "rules-mvp-1",
    setup,
    direction: "LONG" as const,
    symbol: input.symbol,
    barTime: asOf.toISOString(),
    state: "TRIGGERED" as const,
    triggerPrice: entryPrice.toFixed(4),
    invalidationPrice: stopPrice.toFixed(4),
    targetPrice: targetPrice.toFixed(4),
    expiresAt: expiresAt.toISOString(),
    evidence: [
      {
        code: `SETUP_${setup}_TRIGGERED`,
        passed: true,
        message: triggeredSignal.reasons[0] ?? `${setup} triggered`,
        measured: (triggeredSignal.evidence ?? {}) as Record<string, string | number | boolean | null>,
      },
    ],
  };

  const planningInput: Omit<TradePlanningInput, "riskDecision" | "profile" | "asOf"> = {
    signal: signalContract,
    qualityDecisionId: decisionRecords.qualityDecisionId,
    market: {
      currentPrice: input.quote.price.toFixed(4),
    },
    execution: {
      tickSize: "0.01",
      lotSize: 1,
    },
  };

  const sessionId = input.sessionId ?? await ensureMarketSession(asOf);

  return createAutonomousPaperEntry({
    enabled: input.enabled ?? true,
    accountId: input.accountId,
    sessionId,
    strategyVersionId: "rules-mvp-1",
    risk: riskInput,
    planning: planningInput,
    asOf,
  });
}
