import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { getExecutionPlaneWorkerStatus } from "@/worker/execution-plane";
import { getEngineExecutionPermissions } from "./risk-reservations";

export type PaginationParams = {
  page?: number;
  pageSize?: number;
};

export type EngineDashboardAccount = {
  id: string;
  mode: "SANDBOX" | "LIVE";
};

type CountDelegate = { count(args?: unknown): Promise<number> };
type FindManyDelegate<T> = { findMany(args: unknown): Promise<T[]> };
type AggregateDelegate = { aggregate(args: unknown): Promise<{ _sum?: Record<string, Decimal | null> }> };

type DashboardPrisma = Omit<
  typeof prisma,
  | "universeMembership"
  | "scannerDecision"
  | "setupSignalRecord"
  | "qualityDecisionRecord"
  | "riskDecisionRecord"
  | "tradePlanRecord"
  | "order"
  | "tradeEpisode"
  | "riskReservation"
  | "dailyRiskState"
  | "engineKillSwitch"
  | "engineJournalEntry"
> & {
  universeMembership: CountDelegate;
  scannerDecision: CountDelegate;
  setupSignalRecord: CountDelegate;
  qualityDecisionRecord: CountDelegate & FindManyDelegate<QualityDecisionRow>;
  riskDecisionRecord: CountDelegate;
  tradePlanRecord: CountDelegate;
  order: CountDelegate;
  riskReservation: CountDelegate & AggregateDelegate;
  tradeEpisode: CountDelegate & FindManyDelegate<TradeEpisodeRow>;
  dailyRiskState: FindManyDelegate<DailyRiskStateRow>;
  engineKillSwitch: CountDelegate & FindManyDelegate<KillSwitchRow> & { create(args: unknown): Promise<KillSwitchRow>; updateMany(args: unknown): Promise<{ count: number }> };
  engineJournalEntry: CountDelegate & FindManyDelegate<JournalRow>;
};

type TradeEpisodeRow = {
  id: string;
  symbol: string;
  status: string;
  plannedRiskAmount: Decimal | null;
  realizedPnl: Decimal;
  mae: Decimal | null;
  mfe: Decimal | null;
  openedAt: Date | null;
  observationDeadline: Date | null;
  closedAt: Date | null;
  exitReason: string | null;
  createdAt: Date;
  plan?: { id: string; timeExitAt: Date; observationDeadline: Date; status: string } | null;
  orderLegs?: Array<{ role: string; orderId: string | null; intendedQty: Decimal }>;
};

type DailyRiskStateRow = {
  sessionId: string;
  realizedPnl: Decimal;
  openRiskAmount: Decimal;
  grossExposureAmount: Decimal;
  consecutiveLosses: number;
  entriesApproved: number;
  entriesRejected: number;
  locked: boolean;
  lockReason: string | null;
  updatedAt: Date;
};

type KillSwitchRow = {
  id: string;
  scope: string;
  accountId: string | null;
  strategyVersionId: string | null;
  active: boolean;
  reasonCode: string;
  reason: string;
  activatedAt: Date;
  clearedAt?: Date | null;
};

type QualityDecisionRow = {
  id: string;
  signalId: string | null;
  scoreCardId: string | null;
  profileVersionId: string;
  strategyVersionId: string;
  outcome: string;
  symbol: string;
  barTime: Date;
  decidedAt: Date;
  reasonCodes: unknown;
  inputSnapshot: unknown;
  signal?: {
    setup: string;
    direction: string;
    state: string;
    triggerPrice: Decimal;
    invalidationPrice: Decimal;
    targetPrice: Decimal;
    evidence: unknown;
    reasonCodes: unknown;
  } | null;
  scoreCard?: {
    total: number;
    factors: unknown;
  } | null;
  riskDecisions?: Array<{
    id: string;
    outcome: string;
    reasonCodes: unknown;
    decidedAt: Date;
  }>;
  tradePlans?: Array<{
    id: string;
    status: string;
    createdAt: Date;
    orderLegs?: Array<{
      role: string;
      orderId: string | null;
    }>;
  }>;
};

type JournalRow = {
  id: string;
  idempotencyKey: string;
  eventType: string;
  symbol: string | null;
  reasonCodes: unknown;
  payload: unknown;
  occurredAt: Date;
  tradeId: string | null;
  signalId: string | null;
  qualityDecisionId: string | null;
  riskDecisionId: string | null;
  planId: string | null;
};

function db(): DashboardPrisma {
  return prisma as unknown as DashboardPrisma;
}

function decimalString(value: Decimal | null | undefined, places = 4): string {
  return new Decimal(value ?? 0).toDecimalPlaces(places).toFixed(places);
}

function pageParams(params: PaginationParams = {}) {
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const pageSize = Math.min(100, Math.max(1, Math.floor(params.pageSize ?? 20)));
  return { page, pageSize, skip: (page - 1) * pageSize };
}

export async function getEngineDashboardStatus(input: {
  account: EngineDashboardAccount;
  strategyVersionId?: string | null;
}) {
  const worker = getExecutionPlaneWorkerStatus();
  const permissions = await getEngineExecutionPermissions({
    accountId: input.account.id,
    strategyVersionId: input.strategyVersionId ?? null,
  });
  const [activeKillSwitchCount, activeReservationCount, activeRisk, dailyStates] = await Promise.all([
    db().engineKillSwitch.count({ where: { active: true, OR: [{ scope: "GLOBAL" }, { scope: "ACCOUNT", accountId: input.account.id }] } }),
    db().riskReservation.count({ where: { accountId: input.account.id, status: "ACTIVE" } }),
    db().riskReservation.aggregate({ where: { accountId: input.account.id, status: "ACTIVE" }, _sum: { riskAmount: true, cashAmount: true } }),
    db().dailyRiskState.findMany({ where: { accountId: input.account.id }, orderBy: { updatedAt: "desc" }, take: 1 }),
  ]);
  const daily = dailyStates[0] ?? null;

  return {
    account: input.account,
    health: {
      status: activeKillSwitchCount > 0 || !permissions.entriesAllowed ? "PAUSED" : worker.running ? "RUNNING" : "IDLE",
      autonomousPaperEnabled: worker.config.autonomousPaperEngine,
      workerRunning: worker.running,
      processId: worker.processId,
      startedAt: worker.startedAt,
      entriesAllowed: permissions.entriesAllowed,
      exitProtectionAllowed: permissions.exitProtectionAllowed,
      reasonCodes: permissions.reasonCodes,
    },
    risk: {
      activeReservationCount,
      openRiskAmount: decimalString(activeRisk._sum?.riskAmount ?? null),
      reservedCashAmount: decimalString(activeRisk._sum?.cashAmount ?? null),
      dayRealizedPnl: decimalString(daily?.realizedPnl ?? null),
      dailyOpenRiskAmount: decimalString(daily?.openRiskAmount ?? null),
      grossExposureAmount: decimalString(daily?.grossExposureAmount ?? null),
      consecutiveLosses: daily?.consecutiveLosses ?? 0,
      entriesApproved: daily?.entriesApproved ?? 0,
      entriesRejected: daily?.entriesRejected ?? 0,
      locked: daily?.locked ?? false,
      lockReason: daily?.lockReason ?? null,
    },
  };
}

export async function getEngineStrategyMetrics(input: { accountId: string }) {
  const closedTrades = await db().tradeEpisode.findMany({
    where: { accountId: input.accountId, status: "CLOSED" },
  });

  let totalPnl = new Decimal(0);
  let grossProfit = new Decimal(0);
  let grossLoss = new Decimal(0);

  for (const trade of closedTrades) {
    const pnl = trade.realizedPnl;
    totalPnl = totalPnl.plus(pnl);
    if (pnl.gt(0)) {
      grossProfit = grossProfit.plus(pnl);
    } else if (pnl.lt(0)) {
      grossLoss = grossLoss.plus(pnl.abs());
    }
  }

  const expectancy = closedTrades.length > 0 ? totalPnl.div(closedTrades.length).toDecimalPlaces(4) : new Decimal(0);
  const profitFactor = grossLoss.gt(0) ? grossProfit.div(grossLoss).toDecimalPlaces(4) : (grossProfit.gt(0) ? new Decimal(9999) : new Decimal(0));

  return {
    closedTrades: closedTrades.length,
    expectancy: expectancy.toFixed(4),
    profitFactor: profitFactor.toFixed(4),
    totalPnl: totalPnl.toFixed(4),
  };
}

export async function getEngineFunnel(input: { accountId: string }) {
  const where = { accountId: input.accountId };
  const [universeIncluded, scannerPassed, signalsTriggered, qualityPassed, qualityRejected, riskApproved, riskRejected, plans, entries, openTrades, closedTrades] = await Promise.all([
    db().universeMembership.count({ where: { included: true, snapshot: where } }),
    db().scannerDecision.count({ where: { passed: true } }),
    db().setupSignalRecord.count({ where: { state: "TRIGGERED" } }),
    db().qualityDecisionRecord.count({ where: { outcome: "PASS" } }),
    db().qualityDecisionRecord.count({ where: { outcome: "REJECT" } }),
    db().riskDecisionRecord.count({ where: { ...where, outcome: "APPROVE" } }),
    db().riskDecisionRecord.count({ where: { ...where, outcome: "REJECT" } }),
    db().tradePlanRecord.count({ where }),
    db().order.count({ where: { ...where, side: "BUY" } }),
    db().tradeEpisode.count({ where: { ...where, status: "OPEN" } }),
    db().tradeEpisode.count({ where: { ...where, status: "CLOSED" } }),
  ]);

  return {
    universeIncluded,
    scannerPassed,
    signalsTriggered,
    qualityPassed,
    qualityRejected,
    riskApproved,
    riskRejected,
    plans,
    entries,
    openTrades,
    closedTrades,
  };
}

export async function listEngineTrades(input: { accountId: string; status?: "OPEN" | "CLOSED" | "CANCELED" | "FAULTED" } & PaginationParams) {
  const { page, pageSize, skip } = pageParams(input);
  const where = { accountId: input.accountId, ...(input.status ? { status: input.status } : {}) };
  const [totalItems, rows] = await Promise.all([
    db().tradeEpisode.count({ where }),
    db().tradeEpisode.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take: pageSize,
      include: { plan: { select: { id: true, timeExitAt: true, observationDeadline: true, status: true } }, orderLegs: true },
    }),
  ]);

  return {
    data: rows.map((trade) => ({
      id: trade.id,
      symbol: trade.symbol,
      status: trade.status,
      plannedRiskAmount: decimalString(trade.plannedRiskAmount),
      realizedPnl: decimalString(trade.realizedPnl),
      mae: trade.mae ? decimalString(trade.mae) : null,
      mfe: trade.mfe ? decimalString(trade.mfe) : null,
      openedAt: trade.openedAt?.toISOString() ?? null,
      closedAt: trade.closedAt?.toISOString() ?? null,
      exitReason: trade.exitReason,
      observationDeadline: trade.observationDeadline?.toISOString() ?? null,
      plan: trade.plan ? { id: trade.plan.id, status: trade.plan.status, timeExitAt: trade.plan.timeExitAt.toISOString(), observationDeadline: trade.plan.observationDeadline.toISOString() } : null,
      protection: {
        entryOrderId: trade.orderLegs?.find((leg) => leg.role === "ENTRY")?.orderId ?? null,
        stopOrderId: trade.orderLegs?.find((leg) => leg.role === "PROTECTIVE_STOP")?.orderId ?? null,
        targetOrderId: trade.orderLegs?.find((leg) => leg.role === "TARGET")?.orderId ?? null,
      },
    })),
    pagination: { page, pageSize, totalItems, totalPages: Math.ceil(totalItems / pageSize) },
  };
}

export async function listEngineDecisions(input: {
  accountId: string;
  outcome?: "PASS" | "REJECT";
  symbol?: string;
} & PaginationParams) {
  const { page, pageSize, skip } = pageParams(input);
  const where = {
    ...(input.outcome ? { outcome: input.outcome } : {}),
    ...(input.symbol ? { symbol: input.symbol.toUpperCase() } : {}),
  };
  const [totalItems, rows] = await Promise.all([
    db().qualityDecisionRecord.count({ where }),
    db().qualityDecisionRecord.findMany({
      where,
      orderBy: { decidedAt: "desc" },
      skip,
      take: pageSize,
      include: {
        signal: {
          select: {
            setup: true,
            direction: true,
            state: true,
            triggerPrice: true,
            invalidationPrice: true,
            targetPrice: true,
            evidence: true,
            reasonCodes: true,
          },
        },
        scoreCard: {
          select: {
            total: true,
            factors: true,
          },
        },
        riskDecisions: {
          where: { accountId: input.accountId },
          orderBy: { decidedAt: "desc" },
          take: 1,
          select: {
            id: true,
            outcome: true,
            reasonCodes: true,
            decidedAt: true,
          },
        },
        tradePlans: {
          where: { accountId: input.accountId },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            id: true,
            status: true,
            createdAt: true,
            orderLegs: {
              select: {
                role: true,
                orderId: true,
              },
            },
          },
        },
      },
    }),
  ]);

  return {
    data: rows.map((decision) => ({
      id: decision.id,
      signalId: decision.signalId,
      scoreCardId: decision.scoreCardId,
      profileVersionId: decision.profileVersionId,
      strategyVersionId: decision.strategyVersionId,
      outcome: decision.outcome,
      symbol: decision.symbol,
      barTime: decision.barTime.toISOString(),
      decidedAt: decision.decidedAt.toISOString(),
      reasonCodes: decision.reasonCodes,
      inputSnapshot: decision.inputSnapshot,
      signal: decision.signal
        ? {
          setup: decision.signal.setup,
          direction: decision.signal.direction,
          state: decision.signal.state,
          triggerPrice: decimalString(decision.signal.triggerPrice),
          invalidationPrice: decimalString(decision.signal.invalidationPrice),
          targetPrice: decimalString(decision.signal.targetPrice),
          evidence: decision.signal.evidence,
          reasonCodes: decision.signal.reasonCodes,
        }
        : null,
      scoreCard: decision.scoreCard
        ? {
          total: decision.scoreCard.total,
          factors: decision.scoreCard.factors,
        }
        : null,
      riskDecision: decision.riskDecisions?.[0]
        ? {
          id: decision.riskDecisions[0].id,
          outcome: decision.riskDecisions[0].outcome,
          reasonCodes: decision.riskDecisions[0].reasonCodes,
          decidedAt: decision.riskDecisions[0].decidedAt.toISOString(),
        }
        : null,
      tradePlan: decision.tradePlans?.[0]
        ? {
          id: decision.tradePlans[0].id,
          status: decision.tradePlans[0].status,
          createdAt: decision.tradePlans[0].createdAt.toISOString(),
          entryOrderId: decision.tradePlans[0].orderLegs?.find((leg) => leg.role === "ENTRY")?.orderId ?? null,
        }
        : null,
    })),
    pagination: { page, pageSize, totalItems, totalPages: Math.ceil(totalItems / pageSize) },
  };
}

export async function listEngineJournal(input: {
  accountId: string;
  eventType?: string;
  symbol?: string;
} & PaginationParams) {
  const { page, pageSize, skip } = pageParams(input);
  const where = {
    accountId: input.accountId,
    ...(input.eventType ? { eventType: input.eventType } : {}),
    ...(input.symbol ? { symbol: input.symbol.toUpperCase() } : {}),
  };
  const [totalItems, rows] = await Promise.all([
    db().engineJournalEntry.count({ where }),
    db().engineJournalEntry.findMany({ where, orderBy: { occurredAt: "desc" }, skip, take: pageSize }),
  ]);

  return {
    data: rows.map((entry) => ({
      id: entry.id,
      idempotencyKey: entry.idempotencyKey,
      eventType: entry.eventType,
      symbol: entry.symbol,
      reasonCodes: entry.reasonCodes,
      payload: entry.payload,
      occurredAt: entry.occurredAt.toISOString(),
      tradeId: entry.tradeId,
      signalId: entry.signalId,
      qualityDecisionId: entry.qualityDecisionId,
      riskDecisionId: entry.riskDecisionId,
      planId: entry.planId,
    })),
    pagination: { page, pageSize, totalItems, totalPages: Math.ceil(totalItems / pageSize) },
  };
}

export async function listEngineKillSwitches(input: { accountId: string }) {
  const rows = await db().engineKillSwitch.findMany({
    where: { active: true, OR: [{ scope: "GLOBAL" }, { scope: "ACCOUNT", accountId: input.accountId }] },
    orderBy: { activatedAt: "desc" },
  });
  return rows.map((row) => ({
    id: row.id,
    scope: row.scope,
    accountId: row.accountId,
    strategyVersionId: row.strategyVersionId,
    active: row.active,
    reasonCode: row.reasonCode,
    reason: row.reason,
    activatedAt: row.activatedAt.toISOString(),
  }));
}

export async function pauseEngineForAccount(input: { accountId: string; reason: string; actorId: string; reasonCode?: string; now?: Date }) {
  const now = input.now ?? new Date();
  return db().engineKillSwitch.create({
    data: {
      scope: "ACCOUNT",
      accountId: input.accountId,
      active: true,
      reasonCode: input.reasonCode ?? "ENGINE_ACCOUNT_PAUSED",
      reason: input.reason,
      metadata: { source: "engine-dashboard" },
      activatedBy: input.actorId,
      activatedAt: now,
    },
  } as never);
}

export async function resumeEngineForAccount(input: { accountId: string; actorId: string; now?: Date }) {
  const now = input.now ?? new Date();
  return db().engineKillSwitch.updateMany({
    where: { scope: "ACCOUNT", accountId: input.accountId, active: true },
    data: { active: false, clearedBy: input.actorId, clearedAt: now },
  });
}
