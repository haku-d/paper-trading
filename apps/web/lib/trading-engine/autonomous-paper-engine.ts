import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { evaluateRiskDecision } from "./risk-evaluation";
import { RiskEvaluationInput, RiskDecision } from "./risk-policy";
import { reserveRiskForApprovedDecision, releaseRiskReservation, getEngineExecutionPermissions } from "./risk-reservations";
import { buildDeterministicTradePlan, TradePlanningInput } from "./trade-planning";
import { createOrLinkTradeEpisodeForPlan, applyOcoExitFill, calculateProtectionResize, preventOversellQuantity } from "./trade-lifecycle";
import { PlannedOrderSchema, type TradePlanContract } from "./pipeline-contracts";
import {
  journalOrderEvent,
  journalRiskReleased,
  journalSignalTriggered,
  journalTradeCompleted,
  journalTradePlanned,
  journalTradeRejected,
  type calculateTradeJournalMetrics,
} from "./journal";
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
    update: {},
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
    now: input.asOf,
  });

  if (!trade) return { outcome: "PLANNING_REJECTED", reasonCodes: ["TRADE_EPISODE_LINK_FAILED"] };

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
}): Promise<{ protectiveStopOrderId: string | null; targetOrderId: string | null; unprotectedQty: string }> {
  const resize = calculateProtectionResize({
    entryFilledQty: input.entryFilledQty,
    activeProtectiveQty: input.currentProtectiveQty,
    activeTargetQty: input.currentTargetQty,
  });
  const protectiveQty = decimal(resize.protectiveStopQtyNeeded);
  const targetQty = decimal(resize.targetQtyNeeded);

  const protectiveStopOrder = protectiveQty.gt(0)
    ? await createPaperOrder({
      accountId: input.accountId,
      symbol: input.symbol,
      order: { ...input.protectiveStop, quantity: protectiveQty.toFixed(8) },
      clientOrderId: `${input.protectiveStop.idempotencyKey}:qty:${protectiveQty.toFixed(8)}`,
      reservedQty: protectiveQty,
    })
    : null;
  const targetOrder = targetQty.gt(0)
    ? await createPaperOrder({
      accountId: input.accountId,
      symbol: input.symbol,
      order: { ...input.target, quantity: targetQty.toFixed(8) },
      clientOrderId: `${input.target.idempotencyKey}:qty:${targetQty.toFixed(8)}`,
      reservedQty: targetQty,
    })
    : null;

  await createOrLinkTradeEpisodeForPlan({
    planId: input.planId,
    protectiveStopOrderId: protectiveStopOrder?.id ?? undefined,
    targetOrderId: targetOrder?.id ?? undefined,
  });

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
      occurredAt: new Date(),
    });
  }
  if (input.userId && targetOrder) {
    await journalOrderEvent({
      userId: input.userId,
      accountId: input.accountId,
      eventType: "ORDER_SUBMITTED",
      orderId: targetOrder.id,
      planId: input.planId,
      tradeId: input.tradeId,
      symbol: input.symbol,
      order: { ...input.target, quantity: targetQty.toFixed(8) },
      occurredAt: new Date(),
    });
  }

  return {
    protectiveStopOrderId: protectiveStopOrder?.id ?? null,
    targetOrderId: targetOrder?.id ?? null,
    unprotectedQty: resize.unprotectedQty,
  };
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
