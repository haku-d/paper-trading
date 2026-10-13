import { Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";

export type EngineJournalEventType =
  | "UNIVERSE_SCANNED"
  | "SIGNAL_TRIGGERED"
  | "SIGNAL_REJECTED"
  | "SIGNAL_REJECTED_AFTER_TRIGGER"
  | "TRADE_PLANNED"
  | "TRADE_REJECTED"
  | "ORDER_SUBMITTED"
  | "ORDER_FILLED"
  | "ORDER_CANCELED"
  | "TRADE_COMPLETED"
  | "RISK_RELEASED"
  | "ENGINE_FAULT"
  | "STOP_PROTECTION_INTERRUPTED"
  | "LEDGER_DRIFT_RECONCILED"
  | "DAILY_REPORT_GENERATED";

type JsonValue = unknown;

type EngineJournalEntryRecord = {
  id: string;
  idempotencyKey: string;
  eventType: EngineJournalEventType;
};

type JournalPrisma = Omit<typeof prisma, "engineJournalEntry"> & {
  engineJournalEntry: {
    upsert(args: unknown): Promise<EngineJournalEntryRecord>;
  };
};

function db(): JournalPrisma {
  return prisma as unknown as JournalPrisma;
}

function decimal(value: Decimal | string | number | null | undefined): Decimal {
  return new Decimal(value ?? 0);
}

function decimalString(value: Decimal | string | number | null | undefined, places = 4): string {
  return decimal(value).toDecimalPlaces(places).toFixed(places);
}

function optionalDecimalString(value: Decimal | string | number | null | undefined, places = 4): string | null {
  if (value === null || value === undefined) return null;
  return decimalString(value, places);
}

export type JournalEntryInput = {
  userId: string;
  accountId: string;
  idempotencyKey: string;
  eventType: EngineJournalEventType;
  occurredAt: Date;
  profileVersionId?: string | null;
  strategyVersionId?: string | null;
  tradeId?: string | null;
  signalId?: string | null;
  qualityDecisionId?: string | null;
  riskDecisionId?: string | null;
  planId?: string | null;
  symbol?: string | null;
  reasonCodes?: string[];
  payload: JsonValue;
};

export async function recordEngineJournalEntry(input: JournalEntryInput): Promise<EngineJournalEntryRecord> {
  const args = {
    where: { idempotencyKey: input.idempotencyKey },
    create: {
      userId: input.userId,
      accountId: input.accountId,
      profileVersionId: input.profileVersionId ?? null,
      strategyVersionId: input.strategyVersionId ?? null,
      tradeId: input.tradeId ?? null,
      signalId: input.signalId ?? null,
      qualityDecisionId: input.qualityDecisionId ?? null,
      riskDecisionId: input.riskDecisionId ?? null,
      planId: input.planId ?? null,
      idempotencyKey: input.idempotencyKey,
      eventType: input.eventType,
      symbol: input.symbol ?? null,
      reasonCodes: input.reasonCodes ?? [],
      payload: input.payload as never,
      occurredAt: input.occurredAt,
    },
    update: {},
    select: { id: true, idempotencyKey: true, eventType: true },
  };

  // Empty-update upserts can race on insert; retry once to read the winner.
  // Keep this outside interactive transactions, which a SQL error aborts.
  try { return await db().engineJournalEntry.upsert(args); }
  catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    return db().engineJournalEntry.upsert(args);
  }
}

export function calculateTradeJournalMetrics(input: {
  plannedEntryPrice: Decimal | string | number;
  plannedStopPrice: Decimal | string | number;
  plannedTargetPrice: Decimal | string | number;
  plannedRiskAmount: Decimal | string | number;
  entryAvgPrice: Decimal | string | number;
  exitAvgPrice: Decimal | string | number;
  quantity: Decimal | string | number;
  entryCommission?: Decimal | string | number | null;
  exitCommission?: Decimal | string | number | null;
  mae?: Decimal | string | number | null;
  mfe?: Decimal | string | number | null;
  openedAt?: Date | string | null;
  closedAt?: Date | string | null;
}): {
  plannedRiskAmount: string;
  actualPnl: string;
  rMultiple: string;
  plannedVsActualEntrySlippage: string;
  plannedVsActualExitDelta: string;
  mae: string | null;
  mfe: string | null;
  holdTimeSeconds: number | null;
} {
  const plannedEntryPrice = decimal(input.plannedEntryPrice);
  const plannedStopPrice = decimal(input.plannedStopPrice);
  const entryAvgPrice = decimal(input.entryAvgPrice);
  const exitAvgPrice = decimal(input.exitAvgPrice);
  const quantity = decimal(input.quantity);
  const commissions = decimal(input.entryCommission).plus(decimal(input.exitCommission));
  const riskPerShare = plannedEntryPrice.sub(plannedStopPrice);
  const plannedRiskAmount = decimal(input.plannedRiskAmount);
  const actualPnl = exitAvgPrice.sub(entryAvgPrice).mul(quantity).sub(commissions).toDecimalPlaces(4);
  const rMultiple = plannedRiskAmount.gt(0) ? actualPnl.div(plannedRiskAmount).toDecimalPlaces(4) : new Decimal(0);
  const holdTimeSeconds = input.openedAt && input.closedAt
    ? Math.max(0, Math.floor((new Date(input.closedAt).getTime() - new Date(input.openedAt).getTime()) / 1000))
    : null;

  return {
    plannedRiskAmount: plannedRiskAmount.toDecimalPlaces(4).toFixed(4),
    actualPnl: actualPnl.toFixed(4),
    rMultiple: rMultiple.toFixed(4),
    plannedVsActualEntrySlippage: entryAvgPrice.sub(plannedEntryPrice).mul(quantity).toDecimalPlaces(4).toFixed(4),
    plannedVsActualExitDelta: exitAvgPrice.sub(decimal(input.plannedTargetPrice)).mul(quantity).toDecimalPlaces(4).toFixed(4),
    mae: optionalDecimalString(input.mae),
    mfe: optionalDecimalString(input.mfe),
    holdTimeSeconds,
  };
}

export async function journalUniverseScanned(input: {
  userId: string;
  accountId: string;
  sessionDate: string;
  symbols: string[];
  rankings: JsonValue;
  occurredAt: Date;
}): Promise<EngineJournalEntryRecord> {
  const refreshBucket = Math.floor(input.occurredAt.getTime() / (5 * 60_000));
  return recordEngineJournalEntry({
    userId: input.userId,
    accountId: input.accountId,
    idempotencyKey: `journal:universe-scanned:${input.accountId}:${input.sessionDate}:${refreshBucket}`,
    eventType: "UNIVERSE_SCANNED",
    occurredAt: input.occurredAt,
    payload: {
      source: "profile_activity",
      sessionDate: input.sessionDate,
      count: input.symbols.length,
      symbols: input.symbols,
      rankings: input.rankings,
    },
  });
}

export async function journalDailyReportGenerated(input: {
  userId: string;
  accountId: string;
  sessionDate: string;
  report: JsonValue;
  occurredAt: Date;
}): Promise<EngineJournalEntryRecord> {
  return recordEngineJournalEntry({
    userId: input.userId,
    accountId: input.accountId,
    idempotencyKey: `journal:daily-report:${input.accountId}:${input.sessionDate}`,
    eventType: "DAILY_REPORT_GENERATED",
    occurredAt: input.occurredAt,
    payload: input.report,
  });
}

export async function journalSignalTriggered(input: {
  userId: string;
  accountId: string;
  signalId: string;
  profileVersionId: string;
  strategyVersionId: string;
  symbol: string;
  evidence: JsonValue;
  score?: JsonValue;
  occurredAt: Date;
}): Promise<EngineJournalEntryRecord> {
  return recordEngineJournalEntry({
    userId: input.userId,
    accountId: input.accountId,
    idempotencyKey: `journal:signal-triggered:${input.signalId}`,
    eventType: "SIGNAL_TRIGGERED",
    occurredAt: input.occurredAt,
    profileVersionId: input.profileVersionId,
    strategyVersionId: input.strategyVersionId,
    signalId: input.signalId,
    symbol: input.symbol,
    payload: { evidence: input.evidence, score: input.score ?? null },
  });
}

export async function journalSignalRejected(input: {
  userId: string;
  accountId: string;
  qualityDecisionId: string;
  signalId?: string | null;
  profileVersionId: string;
  strategyVersionId: string;
  symbol: string;
  reasonCodes: string[];
  evidence?: JsonValue;
  score?: JsonValue;
  shadowOutcome?: JsonValue;
  occurredAt: Date;
}): Promise<EngineJournalEntryRecord> {
  return recordEngineJournalEntry({
    userId: input.userId,
    accountId: input.accountId,
    idempotencyKey: `journal:signal-rejected:${input.qualityDecisionId}`,
    eventType: "SIGNAL_REJECTED",
    occurredAt: input.occurredAt,
    profileVersionId: input.profileVersionId,
    strategyVersionId: input.strategyVersionId,
    signalId: input.signalId ?? null,
    qualityDecisionId: input.qualityDecisionId,
    symbol: input.symbol,
    reasonCodes: input.reasonCodes,
    payload: {
      evidence: input.evidence ?? null,
      score: input.score ?? null,
      shadowOutcome: input.shadowOutcome ?? null,
    },
  });
}

export async function journalTradePlanned(input: {
  userId: string;
  accountId: string;
  planId: string;
  tradeId?: string | null;
  signalId: string;
  qualityDecisionId: string;
  riskDecisionId: string;
  profileVersionId: string;
  strategyVersionId: string;
  symbol: string;
  riskDecision: JsonValue;
  plan: JsonValue;
  occurredAt: Date;
}): Promise<EngineJournalEntryRecord> {
  return recordEngineJournalEntry({
    userId: input.userId,
    accountId: input.accountId,
    idempotencyKey: `journal:trade-planned:${input.planId}`,
    eventType: "TRADE_PLANNED",
    occurredAt: input.occurredAt,
    profileVersionId: input.profileVersionId,
    strategyVersionId: input.strategyVersionId,
    tradeId: input.tradeId ?? null,
    signalId: input.signalId,
    qualityDecisionId: input.qualityDecisionId,
    riskDecisionId: input.riskDecisionId,
    planId: input.planId,
    symbol: input.symbol,
    payload: { riskDecision: input.riskDecision, plan: input.plan },
  });
}

export async function journalTradeRejected(input: {
  userId: string;
  accountId: string;
  qualityDecisionId?: string | null;
  riskDecisionId?: string | null;
  signalId?: string | null;
  profileVersionId?: string | null;
  strategyVersionId?: string | null;
  symbol: string;
  reasonCodes: string[];
  stage: "RISK" | "PLANNING" | "EXECUTION";
  riskDecision?: JsonValue;
  planning?: JsonValue;
  occurredAt: Date;
}): Promise<EngineJournalEntryRecord> {
  return recordEngineJournalEntry({
    userId: input.userId,
    accountId: input.accountId,
    idempotencyKey: `journal:trade-rejected:${input.stage.toLowerCase()}:${input.qualityDecisionId ?? input.signalId ?? input.symbol}`,
    eventType: "TRADE_REJECTED",
    occurredAt: input.occurredAt,
    profileVersionId: input.profileVersionId ?? null,
    strategyVersionId: input.strategyVersionId ?? null,
    signalId: input.signalId ?? null,
    qualityDecisionId: input.qualityDecisionId ?? null,
    riskDecisionId: input.riskDecisionId ?? null,
    symbol: input.symbol,
    reasonCodes: input.reasonCodes,
    payload: {
      stage: input.stage,
      riskDecision: input.riskDecision ?? null,
      planning: input.planning ?? null,
    },
  });
}

export async function journalOrderEvent(input: {
  userId: string;
  accountId: string;
  eventType: "ORDER_SUBMITTED" | "ORDER_FILLED" | "ORDER_CANCELED";
  orderId: string;
  idempotencyKey?: string;
  planId?: string | null;
  tradeId?: string | null;
  symbol: string;
  order?: JsonValue;
  fill?: JsonValue;
  reasonCodes?: string[];
  occurredAt: Date;
}): Promise<EngineJournalEntryRecord> {
  return recordEngineJournalEntry({
    userId: input.userId,
    accountId: input.accountId,
    idempotencyKey: input.idempotencyKey ?? `journal:${input.eventType.toLowerCase()}:${input.orderId}`,
    eventType: input.eventType,
    occurredAt: input.occurredAt,
    tradeId: input.tradeId ?? null,
    planId: input.planId ?? null,
    symbol: input.symbol,
    reasonCodes: input.reasonCodes ?? [],
    payload: { order: input.order ?? null, fill: input.fill ?? null },
  });
}

export async function journalProtectionInterrupted(input: {
  userId: string;
  accountId: string;
  planId: string;
  tradeId: string;
  symbol: string;
  interruptedStopOrderId: string;
  detectedStopQty: string;
  entryFilledQty: string;
  newProtectiveStopOrderId?: string | null;
  occurredAt: Date;
}): Promise<EngineJournalEntryRecord> {
  return recordEngineJournalEntry({
    userId: input.userId,
    accountId: input.accountId,
    idempotencyKey: `journal:stop-protection-interrupted:${input.tradeId}`,
    eventType: "STOP_PROTECTION_INTERRUPTED",
    occurredAt: input.occurredAt,
    tradeId: input.tradeId,
    planId: input.planId,
    symbol: input.symbol,
    payload: {
      interruptedStopOrderId: input.interruptedStopOrderId,
      detectedStopQty: input.detectedStopQty,
      entryFilledQty: input.entryFilledQty,
      newProtectiveStopOrderId: input.newProtectiveStopOrderId ?? null,
    },
  });
}

export async function journalLedgerDriftReconciled(input: {
  userId: string;
  accountId: string;
  tradeId: string;
  planId: string;
  symbol: string;
  driftedPositionQty: string;
  exitOrderId: string;
  exitFillPrice?: string | null;
  occurredAt: Date;
}): Promise<EngineJournalEntryRecord> {
  return recordEngineJournalEntry({
    userId: input.userId,
    accountId: input.accountId,
    idempotencyKey: `journal:ledger-drift-reconciled:${input.tradeId}`,
    eventType: "LEDGER_DRIFT_RECONCILED",
    occurredAt: input.occurredAt,
    tradeId: input.tradeId,
    planId: input.planId,
    symbol: input.symbol,
    payload: {
      driftedPositionQty: input.driftedPositionQty,
      exitOrderId: input.exitOrderId,
      exitFillPrice: input.exitFillPrice ?? null,
    },
  });
}

export async function journalTradeCompleted(input: {
  userId: string;
  accountId: string;
  tradeId: string;
  planId: string;
  symbol: string;
  exitReason: string;
  fills: JsonValue;
  metrics: ReturnType<typeof calculateTradeJournalMetrics>;
  occurredAt: Date;
}): Promise<EngineJournalEntryRecord> {
  return recordEngineJournalEntry({
    userId: input.userId,
    accountId: input.accountId,
    idempotencyKey: `journal:trade-completed:${input.tradeId}`,
    eventType: "TRADE_COMPLETED",
    occurredAt: input.occurredAt,
    tradeId: input.tradeId,
    planId: input.planId,
    symbol: input.symbol,
    payload: {
      exitReason: input.exitReason,
      fills: input.fills,
      metrics: input.metrics,
    },
  });
}

export async function journalRiskReleased(input: {
  userId: string;
  accountId: string;
  reservationId: string;
  tradeId?: string | null;
  planId?: string | null;
  symbol?: string | null;
  riskAmount: Decimal | string | number;
  cashAmount: Decimal | string | number;
  reason: string;
  occurredAt: Date;
}): Promise<EngineJournalEntryRecord> {
  return recordEngineJournalEntry({
    userId: input.userId,
    accountId: input.accountId,
    idempotencyKey: `journal:risk-released:${input.reservationId}:${input.reason}`,
    eventType: "RISK_RELEASED",
    occurredAt: input.occurredAt,
    tradeId: input.tradeId ?? null,
    planId: input.planId ?? null,
    symbol: input.symbol ?? null,
    payload: {
      reservationId: input.reservationId,
      riskAmount: decimalString(input.riskAmount),
      cashAmount: decimalString(input.cashAmount),
      reason: input.reason,
    },
  });
}
