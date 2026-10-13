import { Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { evaluateRiskDecision, RISK_POLICY_VERSION_ID } from "./risk-evaluation";
import { RiskEvaluationInput, RiskDecision, RiskDecisionSchema, RiskEvaluationInputSchema } from "./risk-policy";
import { reserveRiskForApprovedDecision, releaseRiskReservation, getEngineExecutionPermissions, expireRiskReservations } from "./risk-reservations";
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
import { type RuntimeTradingProfileSnapshot, DEFAULT_TRADING_PROFILE, TRADING_PROFILE_V2_SCHEMA_VERSION } from "./trading-profile";
import { STRATEGY_V2_ID } from "./pipeline-contracts";
import { getOrCreateActiveTradingProfile } from "./trading-profile-repository";
import { getXtseSession } from "./xtse-calendar";
import { type Bar, type Quote } from "@/lib/market-data/types";
import { type TradeCandidateSignal } from "./trade-candidate-markers";
import { buildChartSignalAllocationPreview, type ChartSignalAllocationPreview, type ChartSignalQualityDecision } from "./chart-signal-entry";
import { z } from "zod";
import { calculateChartAtr14 as calculateAtr14 } from "./chart-entry-volatility";
import { evaluateChartDailyLiquidity } from "./chart-daily-liquidity";

type PlannedOrder = z.infer<typeof PlannedOrderSchema>;

type AutonomousPaperEnginePrisma = Omit<typeof prisma, "riskDecisionRecord" | "tradePlanRecord" | "order"> & {
  riskDecisionRecord: { upsert(args: unknown): Promise<{ id: string }> };
  tradePlanRecord: { upsert(args: unknown): Promise<{ id: string }> };
  order: { upsert(args: unknown): Promise<{ id: string }> };
};

function db(): AutonomousPaperEnginePrisma {
  return prisma as unknown as AutonomousPaperEnginePrisma;
}

// Prisma can implement empty-update upserts as read-then-insert. A concurrent
// winner can therefore cause P2002; retry once to read its committed decision.
// Only use outside interactive transactions, which are aborted by a SQL error.
async function retryDecisionUpsert<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    return operation();
  }
}

export type AutonomousPaperLifecycleResult =
  | { outcome: "DISABLED" }
  | { outcome: "BLOCKED"; reasonCodes: string[]; planId?: string; entryOrderId?: string; reservationId?: string }
  | { outcome: "RISK_REJECTED"; decision: RiskDecision; allocationPreview?: ChartSignalAllocationPreview }
  | { outcome: "PLANNING_REJECTED"; reasonCodes: string[] }
  | {
      outcome: "ENTRY_CREATED";
      riskDecision: Extract<RiskDecision, { outcome: "APPROVE" }>;
      allocationPreview: ChartSignalAllocationPreview;
      riskDecisionRecordId: string;
      reservationId: string;
      planId: string;
      tradeId: string;
      entryOrderId: string;
    }
  | {
      outcome: "EXIT_CREATED";
      tradeId: string;
      exitOrderId: string;
      reasonCodes: string[];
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

async function ensureMarketSession(asOf: Date, cutoffMinutes?: number): Promise<string> {
  const session = getXtseSession(asOf, { cutoffMinutes });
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

function strategyVersionName(key: string): string {
  if (key === "rules-mvp-1") return "Rules MVP";
  if (key === "chart-signal-v1") return "Chart Signal V1";
  return key;
}

async function ensureStrategyVersion(key: string): Promise<{ id: string }> {
  return prisma.strategyVersion.upsert({
    where: { key },
    create: {
      id: key,
      key,
      name: strategyVersionName(key),
      schemaVersion: STRATEGY_CONTRACT_VERSION,
      config: {},
      active: true,
    },
    update: { active: true },
    select: { id: true },
  });
}

async function resolvePersistedTradingProfile(input: {
  userId: string;
  accountId: string;
  tradingProfile: RuntimeTradingProfileSnapshot;
}): Promise<RuntimeTradingProfileSnapshot> {
  const existing = await prisma.tradingProfileVersion.findUnique({
    where: { id: input.tradingProfile.profileVersionId },
    select: { id: true, profileId: true },
  });
  if (existing) {
    const owner = await prisma.tradingProfile.findFirst({
      where: { id: existing.profileId, userId: input.userId, accountId: input.accountId },
      select: { id: true },
    });
    if (!owner || existing.profileId !== input.tradingProfile.profileId) {
      throw new Error("PROFILE_ACCOUNT_MISMATCH");
    }
    return input.tradingProfile;
  }
  // V2 quality and structural planning have already used this pinned snapshot.
  // Replacing it here would execute a decision under a different policy.
  if (input.tradingProfile.schemaVersion === TRADING_PROFILE_V2_SCHEMA_VERSION) {
    throw new Error("V2_PROFILE_SNAPSHOT_STALE");
  }

  const active = await getOrCreateActiveTradingProfile({
    userId: input.userId,
    accountId: input.accountId,
    actorId: input.userId,
  });
  console.warn("[AutonomousPaperEngine] Replaced stale trading profile snapshot with active persisted profile", {
    accountId: input.accountId,
    staleProfileVersionId: input.tradingProfile.profileVersionId,
    activeProfileVersionId: active.snapshot.profileVersionId,
  });
  return active.snapshot;
}

async function ensureRiskPolicyVersion(profile: RuntimeTradingProfileSnapshot): Promise<{ id: string }> {
  return prisma.riskPolicyVersion.upsert({
    where: { key: RISK_POLICY_VERSION_ID },
    create: {
      id: RISK_POLICY_VERSION_ID,
      key: RISK_POLICY_VERSION_ID,
      profileVersionId: profile.profileVersionId,
      schemaVersion: "risk-policy.v1",
      config: profile.risk,
      active: true,
    },
    update: {
      profileVersionId: profile.profileVersionId,
      config: profile.risk,
      active: true,
    },
    select: { id: true },
  });
}

function withRiskPolicyVersionId(decision: RiskDecision, policyVersionId: string): RiskDecision {
  return { ...decision, policyVersionId } as RiskDecision;
}

async function ensureAutonomousDecisionRecords(input: {
  analysisId: string;
  profile: RuntimeTradingProfileSnapshot;
  strategyVersionKey: string;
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
}): Promise<{ signalId: string; qualityDecisionId: string; strategyVersionId: string; riskPolicyVersionId: string }> {
  const [strategyVersion, riskPolicyVersion] = await Promise.all([
    ensureStrategyVersion(input.strategyVersionKey),
    ensureRiskPolicyVersion(input.profile),
  ]);

  const signal = await retryDecisionUpsert(() => prisma.setupSignalRecord.upsert({
    where: {
      profileVersionId_strategyVersionId_setup_symbol_barTime: {
        profileVersionId: input.profile.profileVersionId,
        strategyVersionId: strategyVersion.id,
        setup: input.setup,
        symbol: input.symbol,
        barTime: input.barTime,
      },
    },
    create: {
      profileVersionId: input.profile.profileVersionId,
      strategyVersionId: strategyVersion.id,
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
  }));

  const scoreCard = await retryDecisionUpsert(() => prisma.scoreCardRecord.upsert({
    where: {
      profileVersionId_strategyVersionId_symbol_barTime: {
        profileVersionId: input.profile.profileVersionId,
        strategyVersionId: strategyVersion.id,
        symbol: input.symbol,
        barTime: input.barTime,
      },
    },
    create: {
      signalId: signal.id,
      profileVersionId: input.profile.profileVersionId,
      strategyVersionId: strategyVersion.id,
      symbol: input.symbol,
      barTime: input.barTime,
      total: input.score,
      factors: input.scoreFactors as never,
    },
    update: {},
    select: { id: true },
  }));

  const qualityDecision = await retryDecisionUpsert(() => prisma.qualityDecisionRecord.upsert({
    where: {
      profileVersionId_strategyVersionId_symbol_barTime: {
        profileVersionId: input.profile.profileVersionId,
        strategyVersionId: strategyVersion.id,
        symbol: input.symbol,
        barTime: input.barTime,
      },
    },
    create: {
      signalId: signal.id,
      scoreCardId: scoreCard.id,
      profileVersionId: input.profile.profileVersionId,
      strategyVersionId: strategyVersion.id,
      outcome: "PASS",
      symbol: input.symbol,
      barTime: input.barTime,
      decidedAt: input.barTime,
      reasonCodes: [],
      inputSnapshot: { analysisId: input.analysisId },
    },
    update: {},
    select: { id: true },
  }));

  return {
    signalId: signal.id,
    qualityDecisionId: qualityDecision.id,
    strategyVersionId: strategyVersion.id,
    riskPolicyVersionId: riskPolicyVersion.id,
  };
}

async function persistRiskDecisionRecord(input: {
  accountId: string;
  qualityDecisionId: string;
  symbol: string;
  decision: RiskDecision;
  snapshot: unknown;
  decidedAt: Date;
}): Promise<{ id: string }> {
  return retryDecisionUpsert(() => db().riskDecisionRecord.upsert({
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
  } as never));
}

async function persistTradePlanRecord(input: {
  accountId: string;
  riskDecisionRecordId: string;
  plan: TradePlanContract;
}, tx?: Prisma.TransactionClient): Promise<{ id: string }> {
  return (tx ?? db()).tradePlanRecord.upsert({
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
      strategyVersionId: input.plan.strategyVersionId,
      exitModel: input.plan.exitModel,
      invalidationLevel: input.plan.invalidationLevel,
      triggerLevel: input.plan.triggerLevel,
      barStateConfig: input.plan.barStateMachine,
      regimeSnapshot: input.plan.regime,
      gapBand: input.plan.gapBand,
      entryExpiryAt: new Date(input.plan.entryExpiryAt),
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
}, tx?: Prisma.TransactionClient): Promise<{ id: string }> {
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
  return (tx ?? db()).order.upsert({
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

async function recoverPersistedAutonomousEntry(input: {
  accountId: string;
  signalId: string;
  qualityDecisionId: string;
  profileVersionId: string;
  strategyVersionId: string;
  symbol: string;
  asOf: Date;
}): Promise<AutonomousPaperLifecycleResult | null> {
  const plan = await prisma.tradePlanRecord.findFirst({
    where: {
      accountId: input.accountId, signalId: input.signalId, qualityDecisionId: input.qualityDecisionId,
      profileVersionId: input.profileVersionId, strategyVersionId: input.strategyVersionId, symbol: input.symbol,
    },
    include: { riskDecision: { include: { reservation: true } } },
  });
  if (!plan) return null;
  const entry = PlannedOrderSchema.safeParse(plan.entryOrder);
  const stop = PlannedOrderSchema.safeParse(plan.protectiveStop);
  const target = PlannedOrderSchema.safeParse(plan.targetOrder);
  if (!entry.success || !stop.success || !target.success || !entry.data.limitPrice || !stop.data.stopPrice || !target.data.limitPrice) {
    return { outcome: "BLOCKED", reasonCodes: ["PERSISTED_ENTRY_PLAN_INVALID"], planId: plan.id };
  }
  const order = await prisma.order.findUnique({ where: { clientOrderId: entry.data.idempotencyKey } });
  if (!order) return { outcome: "BLOCKED", reasonCodes: ["PERSISTED_PLAN_WITHOUT_ENTRY_ORDER"], planId: plan.id };
  const reservation = plan.riskDecision.reservation;
  const record = plan.riskDecision;
  const approval = RiskDecisionSchema.safeParse({
    outcome: record.outcome,
    approvedQty: record.approvedQty?.toString(), riskAmount: record.riskAmount?.toFixed(4),
    buyingPowerRequired: record.buyingPowerRequired?.toFixed(4), reasonCodes: record.reasonCodes,
    profileVersionId: record.profileVersionId, policyVersionId: record.policyVersionId,
    expiresAt: record.expiresAt?.toISOString(),
  });
  if (order.accountId !== input.accountId || order.symbol !== input.symbol || !reservation ||
      reservation.accountId !== input.accountId || !approval.success || approval.data.outcome !== "APPROVE") {
    return { outcome: "BLOCKED", reasonCodes: ["PERSISTED_ENTRY_STATE_INVALID"], planId: plan.id, entryOrderId: order.id };
  }
  let trade: { id: string } | null = null;
  try {
    trade = await prisma.tradeEpisode.findUnique({ where: { planId: plan.id } });
    if (!trade) trade = await createOrLinkTradeEpisodeForPlan({
      planId: plan.id, entryOrderId: order.id, observationDeadline: plan.observationDeadline, now: input.asOf,
    });
  } catch (error) {
    console.error("[AutonomousPaperEngine] Persisted entry link recovery failed", {
      planId: plan.id, entryOrderId: order.id, error: error instanceof Error ? error.message : String(error),
    });
  }
  if (!trade) return {
    outcome: "BLOCKED", reasonCodes: ["ENTRY_ORDER_CREATED_LINK_PENDING"],
    planId: plan.id, entryOrderId: order.id, reservationId: reservation.id,
  };
  const riskDecision = approval.data;
  const snapshot = RiskEvaluationInputSchema.safeParse(record.inputSnapshot);
  const originalPrices = snapshot.success ? snapshot.data.proposedTrade : null;
  const originalEquity = snapshot.success ? Number(snapshot.data.account.equity) : null;
  return {
    outcome: "ENTRY_CREATED", riskDecision,
    allocationPreview: {
      symbol: plan.symbol,
            entryPrice: originalPrices?.entryPrice ?? entry.data.limitPrice,
            stopPrice: originalPrices?.stopPrice ?? stop.data.stopPrice,
            targetPrice: originalPrices?.targetPrice ?? target.data.limitPrice,
      approvedQty: riskDecision.approvedQty, riskAmount: riskDecision.riskAmount,
      buyingPowerRequired: riskDecision.buyingPowerRequired,
            buyingPowerPercentOfEquity: originalEquity && Number.isFinite(originalEquity)
              ? Number(riskDecision.buyingPowerRequired) / originalEquity * 100 : null,
      outcome: "APPROVED", reasonCodes: [],
    },
    riskDecisionRecordId: record.id, reservationId: reservation.id, planId: plan.id, tradeId: trade.id, entryOrderId: order.id,
  };
}

export async function createAutonomousPaperEntry(input: {
  enabled: boolean;
  accountId: string;
  sessionId: string;
  strategyVersionId: string;
  riskPolicyVersionId?: string;
  risk: RiskEvaluationInput;
  planning: Omit<TradePlanningInput, "riskDecision" | "profile" | "asOf">;
  asOf: Date;
}): Promise<AutonomousPaperLifecycleResult> {
  const existingEntry = await recoverPersistedAutonomousEntry({
    accountId: input.accountId, signalId: input.planning.signal.signalId, qualityDecisionId: input.planning.qualityDecisionId,
    profileVersionId: input.planning.signal.profileVersionId, strategyVersionId: input.strategyVersionId,
    symbol: input.risk.candidate.symbol, asOf: input.asOf,
  });
  if (existingEntry) return existingEntry;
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

  const allocationPreview = buildChartSignalAllocationPreview(input.risk);
  console.log("[AutonomousPaperEngine] Allocation preview", {
    symbol: allocationPreview.symbol,
    outcome: allocationPreview.outcome,
    approvedQty: allocationPreview.approvedQty,
    riskAmount: allocationPreview.riskAmount,
    buyingPowerRequired: allocationPreview.buyingPowerRequired,
    buyingPowerPercentOfEquity: allocationPreview.buyingPowerPercentOfEquity,
    reasonCodes: allocationPreview.reasonCodes,
  });

  const riskDecision = withRiskPolicyVersionId(
    evaluateRiskDecision(input.risk),
    input.riskPolicyVersionId ?? RISK_POLICY_VERSION_ID,
  );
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
    return { outcome: "RISK_REJECTED", decision: riskDecision, allocationPreview };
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

  if (!reservation.created) {
    // Another attempt owns this capacity. It may have committed an order since
    // our first read; recover it, but never replan or release its backing risk.
    return await recoverPersistedAutonomousEntry({
      accountId: input.accountId, signalId: input.planning.signal.signalId, qualityDecisionId: input.planning.qualityDecisionId,
      profileVersionId: input.planning.signal.profileVersionId, strategyVersionId: input.strategyVersionId,
      symbol: input.risk.candidate.symbol, asOf: input.asOf,
    }) ?? { outcome: "BLOCKED", reasonCodes: ["ENTRY_RESERVATION_ALREADY_IN_PROGRESS"], reservationId: reservation.reservation.id };
  }

  let trade: { id: string } | null = null;
  let entryOrder: { id: string } | undefined;
  let planRecord: { id: string } | undefined;
  let planningResult: ReturnType<typeof buildDeterministicTradePlan> | undefined;
  let orderKey: string | undefined;
  let compensationAttempted = false;
  try {
    planningResult = buildDeterministicTradePlan({
      ...input.planning,
      strategyVersionId: input.strategyVersionId,
      riskDecision,
      profile: input.risk.profile,
      asOf: input.asOf.toISOString(),
    });
    if (planningResult.outcome === "REJECTED") {
      compensationAttempted = true;
      await releaseRiskReservation({
        reservationId: reservation.reservation.id,
        accountId: input.accountId,
        sessionId: input.sessionId,
        riskAmount: riskDecision.riskAmount,
        cashAmount: riskDecision.buyingPowerRequired,
        reason: "PLANNING_REJECTED",
        now: input.asOf,
      });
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

    const plan = planningResult.plan;
    orderKey = plan.entry.idempotencyKey;
    const committed = await prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT "id" FROM "Account" WHERE "id" = $1 FOR UPDATE', input.accountId);
      const heldReservation = await tx.riskReservation.findUnique({ where: { id: reservation.reservation.id } });
      if (!heldReservation || heldReservation.status !== "ACTIVE" || heldReservation.accountId !== input.accountId ||
          heldReservation.riskDecisionId !== riskDecisionRecord.id || heldReservation.symbol !== input.risk.candidate.symbol) return null;
      const persistedPlan = await persistTradePlanRecord({ accountId: input.accountId, riskDecisionRecordId: riskDecisionRecord.id, plan }, tx);
      // RiskReservation owns autonomous pending cash; do not fabricate an
      // order-local cash hold that fills could debit from unrelated account holds.
      const order = await createPaperOrder({ accountId: input.accountId, symbol: plan.symbol, order: plan.entry, clientOrderId: plan.entry.idempotencyKey }, tx);
      const episode = await tx.tradeEpisode.upsert({
        where: { planId: persistedPlan.id },
        create: { accountId: input.accountId, planId: persistedPlan.id, symbol: plan.symbol, status: "OPEN", plannedRiskAmount: decimal(riskDecision.riskAmount), observationDeadline: new Date(plan.observationDeadline) },
        update: {},
      });
      for (const leg of [plan.entry, plan.protectiveStop, plan.target, { ...plan.entry, role: "TIME_EXIT" as const }]) {
        await tx.tradeOrderLeg.upsert({
          where: { tradeId_role: { tradeId: episode.id, role: leg.role } },
          create: { tradeId: episode.id, planId: persistedPlan.id, role: leg.role, orderId: leg.role === "ENTRY" ? order.id : null, intendedQty: decimal(leg.quantity) },
          update: leg.role === "ENTRY" ? { orderId: order.id } : {},
        });
      }
      await tx.tradePlanRecord.updateMany({ where: { id: persistedPlan.id, status: "PLANNED" }, data: { status: "ACTIVE" } });
      return { persistedPlan, order, episode };
    });
    if (!committed) return { outcome: "BLOCKED", reasonCodes: ["RISK_RESERVATION_NOT_ACTIVE"], reservationId: reservation.reservation.id };
    planRecord = committed.persistedPlan;
    entryOrder = committed.order;
    trade = committed.episode;
  } catch (error) {
    // An order write can commit before its response fails. Only compensate when
    // there is no order; an unreadable outcome must retain capacity for recovery.
    if (orderKey) {
      try {
        const committedOrder = await prisma.order.findUnique({ where: { clientOrderId: orderKey } });
        if (committedOrder && (committedOrder.accountId !== input.accountId || committedOrder.symbol !== input.risk.candidate.symbol)) {
          console.error("[AutonomousPaperEngine] Recovered order identity mismatch; reservation retained", { entryOrderId: committedOrder.id, accountId: input.accountId });
          return { outcome: "BLOCKED", reasonCodes: ["PERSISTED_ENTRY_STATE_INVALID"], planId: planRecord?.id, reservationId: reservation.reservation.id };
        }
        entryOrder = committedOrder ?? undefined;
        if (committedOrder) {
          const recovered = await recoverPersistedAutonomousEntry({ accountId: input.accountId, signalId: input.planning.signal.signalId, qualityDecisionId: input.planning.qualityDecisionId, profileVersionId: input.planning.signal.profileVersionId, strategyVersionId: input.strategyVersionId, symbol: input.risk.candidate.symbol, asOf: input.asOf });
          return recovered ?? { outcome: "BLOCKED", reasonCodes: ["ENTRY_PERSISTENCE_OUTCOME_UNKNOWN"], entryOrderId: committedOrder.id, reservationId: reservation.reservation.id };
        }
      } catch (lookupError) {
        console.error("[AutonomousPaperEngine] Entry persistence outcome unknown; reservation retained", {
          reservationId: reservation.reservation.id, planId: planRecord?.id,
          error: error instanceof Error ? error.message : String(error),
          lookupError: lookupError instanceof Error ? lookupError.message : String(lookupError),
        });
        return { outcome: "BLOCKED", reasonCodes: ["ENTRY_PERSISTENCE_OUTCOME_UNKNOWN"], reservationId: reservation.reservation.id, planId: planRecord?.id };
      }
    }
    if (!entryOrder) {
      if (!compensationAttempted) await releaseRiskReservation({
        reservationId: reservation.reservation.id, accountId: input.accountId, sessionId: input.sessionId,
        riskAmount: riskDecision.riskAmount, cashAmount: riskDecision.buyingPowerRequired,
        reason: "ENTRY_CREATION_FAILED", now: input.asOf,
      });
      throw error;
    }
    console.error("[AutonomousPaperEngine] Recovered committed entry after order-write failure", {
      entryOrderId: entryOrder.id, error: error instanceof Error ? error.message : String(error),
    });
  }
  if (!planRecord || !entryOrder || !planningResult || planningResult.outcome !== "PLANNED") {
    throw new Error("ENTRY_CREATION_STATE_INVALID");
  }
  // The executable order and all lifecycle links become visible at the same commit.
  if (!trade) return {
    outcome: "BLOCKED", reasonCodes: ["ENTRY_ORDER_CREATED_LINK_PENDING"],
    planId: planRecord.id, entryOrderId: entryOrder.id, reservationId: reservation.reservation.id,
  };

  const journalResults = await Promise.allSettled([
    journalTradePlanned({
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
  }),
  journalOrderEvent({
    userId: input.risk.candidate.userId,
    accountId: input.accountId,
    eventType: "ORDER_SUBMITTED",
    orderId: entryOrder.id,
    planId: planRecord.id,
    tradeId: trade.id,
    symbol: planningResult.plan.symbol,
    order: planningResult.plan.entry,
    occurredAt: input.asOf,
  }),
  ]);
  for (const [index, result] of journalResults.entries()) {
    if (result.status === "rejected") {
      console.error("[AutonomousPaperEngine] Entry audit persistence failed after order creation", {
        event: index === 0 ? "TRADE_PLANNED" : "ORDER_SUBMITTED",
        accountId: input.accountId, planId: planRecord.id, tradeId: trade.id, entryOrderId: entryOrder.id,
        error: result.reason instanceof Error ? result.reason.message : String(result.reason),
      });
    }
  }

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
    allocationPreview,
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

  const protectiveStopOrder = await prisma.$transaction(async (tx) => {
    const order = protectiveQty.gt(0)
    ? await createPaperOrder({
      accountId: input.accountId,
      symbol: input.symbol,
      order: { ...input.protectiveStop, quantity: cumulativeProtectiveQty.toFixed(8) },
      clientOrderId: input.protectiveStop.idempotencyKey,
      reservedQty: cumulativeProtectiveQty,
    }, tx)
    : null;
    if (order) await tx.tradeOrderLeg.upsert({
      where: { tradeId_role: { tradeId: input.tradeId, role: "PROTECTIVE_STOP" } },
      create: { tradeId: input.tradeId, planId: input.planId, orderId: order.id, role: "PROTECTIVE_STOP", intendedQty: cumulativeProtectiveQty },
      update: { orderId: order.id, intendedQty: cumulativeProtectiveQty },
    });
    if (input.observationDeadline) await tx.tradeEpisode.update({ where: { id: input.tradeId }, data: { observationDeadline: input.observationDeadline } });
    return order;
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

type AutonomousEntrySetup = "BREAKOUT" | "BREAKOUT_RETEST" | "VWAP_RECLAIM" | "TREND_PULLBACK" | "RANGE_BREAK";

type PreparedAutonomousEntryInput = {
  userId: string;
  accountId: string;
  symbol: string;
  analysisId: string;
  strategyVersionId: string;
  setup: AutonomousEntrySetup;
  quote: Quote;
  bars: Bar[];
  dailyBars?: Bar[];
  averageDailyVolumeShares?: number;
  tradingProfile: RuntimeTradingProfileSnapshot;
  riskProfile?: RuntimeTradingProfileSnapshot;
  planMetadata?: Pick<TradePlanningInput, "regime" | "gapBand" | "exitModel">;
  asOf: Date;
  sessionId?: string;
  enabled?: boolean;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  score: number;
  scoreFactors: unknown;
  evidence: Record<string, string | number | boolean | null>;
  reason: string;
  barTime?: Date;
};

async function executePreparedAutonomousPaperEntry(input: PreparedAutonomousEntryInput): Promise<AutonomousPaperLifecycleResult> {
  const account = await prisma.account.findUnique({
    where: { id: input.accountId },
    select: { id: true, userId: true, mode: true, currency: true, cashBalance: true, reservedCash: true, initialBalance: true },
  });
  const accountCurrency = account?.currency?.trim().toUpperCase() ?? null;
  if (!account || account.userId !== input.userId || account.mode !== "SANDBOX" || accountCurrency !== "CAD") {
    console.warn("[AutonomousPaperEngine] Account blocked for autonomous CAD entry", {
      accountId: input.accountId,
      foundAccount: Boolean(account),
      currency: account?.currency ?? null,
      normalizedCurrency: accountCurrency,
    });
    return { outcome: "BLOCKED", reasonCodes: ["ACCOUNT_UNSUPPORTED_OR_MISSING"] };
  }

  const tradingProfile = await resolvePersistedTradingProfile({
    userId: input.userId,
    accountId: input.accountId,
    tradingProfile: input.tradingProfile,
  });
  const riskProfile: RuntimeTradingProfileSnapshot = input.riskProfile && input.riskProfile.profileVersionId === input.tradingProfile.profileVersionId
    ? { ...input.riskProfile, profileId: tradingProfile.profileId, profileVersionId: tradingProfile.profileVersionId }
    : input.riskProfile ?? tradingProfile;

  const expiresAt = new Date(input.asOf.getTime() + 10 * 60 * 1000);
  const barTime = input.barTime ?? input.asOf;
  const decisionRecords = await ensureAutonomousDecisionRecords({
    analysisId: input.analysisId, profile: tradingProfile, strategyVersionKey: input.strategyVersionId,
    symbol: input.symbol, setup: input.setup, barTime,
    entryPrice: input.entryPrice, stopPrice: input.stopPrice, targetPrice: input.targetPrice,
    expiresAt, evidence: input.evidence, score: input.score, scoreFactors: input.scoreFactors,
  });
  const existingEntry = await recoverPersistedAutonomousEntry({
    accountId: input.accountId, signalId: decisionRecords.signalId, qualityDecisionId: decisionRecords.qualityDecisionId,
    profileVersionId: tradingProfile.profileVersionId, strategyVersionId: decisionRecords.strategyVersionId,
    symbol: input.symbol, asOf: input.asOf,
  });
  if (existingEntry) return existingEntry;
  await expireRiskReservations({ accountId: input.accountId, now: input.asOf });

  const [positions, activeReservations, dailyRiskState] = await Promise.all([
    prisma.position.findMany({ where: { accountId: input.accountId } }),
    (prisma as unknown as { riskReservation: { aggregate(args: unknown): Promise<{ _sum: { riskAmount: Decimal | null } }> } }).riskReservation.aggregate({
      where: { accountId: input.accountId, status: { in: ["ACTIVE", "CONSUMED"] } },
      _sum: { riskAmount: true },
    }),
    (prisma as unknown as { dailyRiskState: { findFirst(args: unknown): Promise<{ realizedPnl: Decimal; consecutiveLosses: number; currentDrawdownPct: number } | null> } }).dailyRiskState.findFirst({
      where: { accountId: input.accountId },
      orderBy: { updatedAt: "desc" },
    }),
  ]);

  const openPositions = positions.filter((p) => Number(p.quantity) > 0);
  const grossExposure = positions.reduce(
    (sum, p) => sum + Number(p.quantity) * Number(p.currentPrice ?? p.averageCost),
    0,
  );
  const symbolPos = positions.find((p) => p.symbol === input.symbol);
  const symbolExposure = symbolPos
    ? Number(symbolPos.quantity) * Number(symbolPos.currentPrice ?? symbolPos.averageCost)
    : 0;
  const equity = Number(account.cashBalance) + grossExposure;
  const openRisk = Number(activeReservations?._sum?.riskAmount ?? 0);

  const dailyBars = input.dailyBars ?? [];
  const averageDailyVolume = input.averageDailyVolumeShares ?? (dailyBars.length > 0
    ? dailyBars.slice(-20).reduce((sum, bar) => sum + bar.volume, 0) / Math.min(dailyBars.length, 20)
    : input.quote.volume || 1_000_000);


  const riskInput: RiskEvaluationInput = {
    candidate: {
      analysisId: input.analysisId,
      userId: input.userId,
      accountId: input.accountId,
      symbol: input.symbol,
      strategyVersion: decisionRecords.strategyVersionId,
      profileVersionId: tradingProfile.profileVersionId,
      barTime: (input.barTime ?? input.asOf).toISOString(),
      qualityPassed: true as const,
      score: input.score,
    },
    account: {
      id: input.accountId,
      currency: "CAD",
      equity: equity.toFixed(4),
      cashAvailable: Math.max(0, Number(account.cashBalance) - Number(account.reservedCash ?? 0)).toFixed(4),
    },
    proposedTrade: {
      symbol: input.symbol,
      direction: "long",
      entryPrice: input.entryPrice.toFixed(4),
      stopPrice: input.stopPrice.toFixed(4),
      targetPrice: input.targetPrice.toFixed(4),
      latestPrice: input.quote.price.toFixed(4),
      estimatedSlippageBps: 10,
    },
    portfolio: {
      openPositionCount: openPositions.length,
      openRiskAmount: openRisk.toFixed(4),
      grossExposureAmount: grossExposure.toFixed(4),
      symbolExposureAmount: symbolExposure.toFixed(4),
      sectorExposureAmount: grossExposure.toFixed(4),
      dayRealizedPnl: (Number(dailyRiskState?.realizedPnl ?? 0)).toFixed(4),
      currentDrawdownPct: dailyRiskState?.currentDrawdownPct ?? 0,
      consecutiveLosses: dailyRiskState?.consecutiveLosses ?? 0,
    },
    liquidity: {
      averageDailyVolumeShares: Math.max(1, Math.round(averageDailyVolume)),
    },
    controls: {
      killSwitchActive: false,
      inputsStale: false,
    },
    profile: riskProfile,
    asOf: input.asOf.toISOString(),
  };

  const signalContract = {
    contractVersion: STRATEGY_CONTRACT_VERSION as typeof STRATEGY_CONTRACT_VERSION,
    signalId: decisionRecords.signalId,
    profileVersionId: tradingProfile.profileVersionId,
    strategyVersionId: decisionRecords.strategyVersionId,
    setup: input.setup,
    direction: "LONG" as const,
    symbol: input.symbol,
    barTime: barTime.toISOString(),
    state: "TRIGGERED" as const,
    triggerPrice: input.entryPrice.toFixed(4),
    invalidationPrice: input.stopPrice.toFixed(4),
    targetPrice: input.targetPrice.toFixed(4),
    expiresAt: expiresAt.toISOString(),
    evidence: [
      {
        code: `SETUP_${input.setup}_TRIGGERED`,
        passed: true,
        message: input.reason,
        measured: input.evidence,
      },
    ],
  };

  const planningInput: Omit<TradePlanningInput, "riskDecision" | "profile" | "asOf"> = {
    signal: signalContract,
    qualityDecisionId: decisionRecords.qualityDecisionId,
    strategyVersionId: decisionRecords.strategyVersionId,
    gapBand: "NORMAL",
    exitModel: "FIXED_2R",
    ...input.planMetadata,
    market: {
      currentPrice: input.quote.price.toFixed(4),
    },
    execution: {
      tickSize: "0.01",
      lotSize: 1,
    },
  };

  const sessionId = input.sessionId ?? await ensureMarketSession(input.asOf, tradingProfile.session.closeCutoffMinutes);

  return createAutonomousPaperEntry({
    enabled: input.enabled ?? true,
    accountId: input.accountId,
    sessionId,
    strategyVersionId: decisionRecords.strategyVersionId,
    riskPolicyVersionId: decisionRecords.riskPolicyVersionId,
    risk: riskInput,
    planning: planningInput,
    asOf: input.asOf,
  });
}

function chartSignalSetup(signal: TradeCandidateSignal): AutonomousEntrySetup | null {
  if (signal.direction !== "in" || signal.strength === "watch") return null;
  switch (signal.id) {
    case "momentum_breakout":
    case "breakout_candidate":
    case "volume_expansion":
      return "BREAKOUT";
    case "range_expansion":
      return "RANGE_BREAK";
    case "vwap_reclaim":
      return "VWAP_RECLAIM";
    case "sma_reclaim":
      return "TREND_PULLBACK";
    case "candle_pattern_entry":
      return "BREAKOUT_RETEST";
    default:
      return null;
  }
}

function finiteEvidenceNumber(signal: TradeCandidateSignal, keys: string[]): number | null {
  for (const key of keys) {
    const value = signal.evidence[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  }
  return null;
}


export function deriveChartSignalPrices(input: {
  signal: TradeCandidateSignal;
  quote: Quote;
  bars: Bar[];
  planner?: EntryPlannerInput;
  profile: RuntimeTradingProfileSnapshot;
}): { entryPrice: number; stopPrice: number; targetPrice: number } | null {
  const latestBar = input.bars.at(-1);
  const entryPrice = input.planner?.entryPrice ?? (input.quote.price > 0 ? input.quote.price : latestBar?.close ?? 0);
  const atr14 = calculateAtr14(input.bars);
  if (input.profile.schemaVersion === TRADING_PROFILE_V2_SCHEMA_VERSION) {
    const structuralStop = input.planner?.stopLossPrice ??
      finiteEvidenceNumber(input.signal, ["invalidationPrice", "compressedLow", "support", "sma", "vwap", "low"]);
    if (!atr14 || !structuralStop || !Number.isFinite(entryPrice) || entryPrice <= 0 ||
        !Number.isFinite(Number(structuralStop)) || Number(structuralStop) >= entryPrice) return null;
    const tick = new Decimal("0.01");
    const entry = new Decimal(String(entryPrice)).div(tick).ceil().mul(tick);
    const distance = Decimal.max(
      entry.minus(String(structuralStop)),
      entry.mul(String(input.profile.quality.minStopBps)).div(10_000),
      new Decimal(String(atr14)).mul(String(input.profile.quality.minStopAtrMultiple)),
    );
    const stop = entry.minus(distance).div(tick).floor().mul(tick);
    if (stop.lte(0)) return null;
    // Explicit targets/resistance are constraints, not permission to invent headroom.
    const explicitTarget = input.planner?.targetPrice ?? finiteEvidenceNumber(input.signal, ["targetPrice"]);
    const resistance = finiteEvidenceNumber(input.signal, ["resistance", "nextResistance"]);
    const rawTarget = explicitTarget != null
      ? new Decimal(String(explicitTarget))
      : entry.plus(entry.minus(stop).mul(2));
    const target = (resistance ? Decimal.min(rawTarget, resistance) : rawTarget).div(tick).floor().mul(tick);
    if (target.lte(entry)) return null;
    return { entryPrice: entry.toNumber(), stopPrice: stop.toNumber(), targetPrice: target.toNumber() };
  }
  const minimumStopDistance = Math.max(
    entryPrice * input.profile.quality.minStopBps / 10_000,
    atr14 && atr14 > 0 ? atr14 * input.profile.quality.minStopAtrMultiple : 0,
  );
  const fallbackStopDistance = Math.max(entryPrice * 0.02, minimumStopDistance);
  const evidenceStop = finiteEvidenceNumber(input.signal, ["compressedLow", "support", "sma", "vwap", "low"]);
  const evidenceStopDistance = evidenceStop && evidenceStop < entryPrice ? entryPrice - evidenceStop : null;
  const stopDistance = Math.max(evidenceStopDistance ?? fallbackStopDistance, minimumStopDistance);
  const derivedStopPrice = Math.max(0.01, entryPrice - stopDistance);
  const derivedTargetPrice = entryPrice + stopDistance * input.profile.quality.minRewardRisk;
  const stopPrice = input.planner?.stopLossPrice ?? derivedStopPrice;
  const targetPrice = input.planner?.targetPrice ?? derivedTargetPrice;
  return { entryPrice, stopPrice, targetPrice };
}

export async function executeAutonomousPaperExitFromChartSignal(input: {
  userId: string;
  accountId: string;
  symbol: string;
  signal: TradeCandidateSignal;
  asOf?: Date;
}): Promise<AutonomousPaperLifecycleResult> {
  const asOf = input.asOf ?? new Date();
  const symbol = input.symbol.trim().toUpperCase();
  if (input.signal.direction !== "out") {
    return { outcome: "BLOCKED", reasonCodes: ["EXIT_SIGNAL_REQUIRED"] };
  }

  const account = await prisma.account.findUnique({ where: { id: input.accountId }, select: { userId: true, mode: true } });
  if (!account || account.userId !== input.userId || account.mode !== "SANDBOX") {
    return { outcome: "BLOCKED", reasonCodes: ["ACCOUNT_UNSUPPORTED_OR_MISSING"] };
  }
  const candidateTrade = await prisma.tradeEpisode.findFirst({
    where: { accountId: input.accountId, symbol, status: "OPEN" },
    select: { id: true },
    orderBy: { createdAt: "desc" },
  });
  if (!candidateTrade) return { outcome: "BLOCKED", reasonCodes: ["NO_OPEN_POSITION_FOR_EXIT"] };

  const persisted = await prisma.$transaction(async (tx) => {
    // Use the same row lock as OCO fill processing. Marker keys alone do not
    // serialize exits: competing markers must recheck the leg after this lock.
    await tx.$queryRawUnsafe('SELECT "id" FROM "trade_episodes" WHERE "id" = $1 FOR UPDATE', candidateTrade.id);
    const trade = await tx.tradeEpisode.findUnique({
      where: { id: candidateTrade.id },
      include: { orderLegs: { include: { order: true } } },
    });
    const position = await tx.position.findUnique({
      where: { accountId_symbol: { accountId: input.accountId, symbol } },
      select: { quantity: true },
    });
    const quantity = new Decimal(position?.quantity ?? 0).toDecimalPlaces(8);
    if (!trade || trade.status !== "OPEN" || trade.accountId !== input.accountId || trade.symbol !== symbol || quantity.lte(0)) {
      return { outcome: "BLOCKED" as const, reasonCodes: ["NO_OPEN_POSITION_FOR_EXIT"] };
    }
    const existingExit = trade.orderLegs.find((leg) => leg.role === "EMERGENCY_EXIT" && leg.order &&
      ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"].includes(leg.order.status));
    if (existingExit?.orderId) return {
      outcome: "EXIT_CREATED" as const, tradeId: trade.id, exitOrderId: existingExit.orderId, reasonCodes: ["EXIT_ALREADY_PENDING"],
    };
    const pendingExits = await tx.order.findMany({
      where: { accountId: input.accountId, symbol, side: "SELL", orderType: "MARKET", status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] } },
    });
    const unlinkedExit = pendingExits.find((order) => order.clientOrderId?.startsWith(`chart-exit:${trade.id}:`));
    const order = unlinkedExit ?? await createPaperOrder({
    accountId: input.accountId,
    symbol,
    order: {
      role: "TIME_EXIT",
      idempotencyKey: `chart-exit:${trade.id}:${input.signal.id}:${input.signal.time}`,
      side: "SELL",
      orderType: "MARKET",
      timeInForce: "DAY",
      quantity: quantity.toFixed(8),
    },
    clientOrderId: `chart-exit:${trade.id}:${input.signal.id}:${input.signal.time}`,
    reservedQty: quantity,
  }, tx);

  await tx.tradeOrderLeg.upsert({
    where: { tradeId_role: { tradeId: trade.id, role: "EMERGENCY_EXIT" } },
    create: {
      tradeId: trade.id,
      planId: trade.planId,
      orderId: order.id,
      role: "EMERGENCY_EXIT",
      intendedQty: quantity,
    },
    update: {
      orderId: order.id,
      intendedQty: quantity,
    },
  });

    return { outcome: "PERSISTED" as const, trade, quantity, exitOrder: order };
  });
  if (persisted.outcome !== "PERSISTED") return persisted;
  const { trade, quantity, exitOrder } = persisted;

  try {
  await journalOrderEvent({
    userId: input.userId,
    accountId: input.accountId,
    eventType: "ORDER_SUBMITTED",
    orderId: exitOrder.id,
    planId: trade.planId,
    tradeId: trade.id,
    symbol,
    order: {
      side: "SELL",
      orderType: "MARKET",
      quantity: quantity.toFixed(8),
      reason: input.signal.reasons[0] ?? input.signal.id,
      markerId: input.signal.id,
      markerTime: input.signal.time,
    },
    occurredAt: asOf,
  });
  } catch (error) {
    console.error("[AutonomousPaperEngine] Exit audit persistence failed after order creation", {
      tradeId: trade.id, exitOrderId: exitOrder.id, error: error instanceof Error ? error.message : String(error),
    });
  }

  console.log("[AutonomousPaperEngine] Chart exit order created", {
    symbol,
    tradeId: trade.id,
    exitOrderId: exitOrder.id,
    markerId: input.signal.id,
    markerTime: input.signal.time,
    quantity: quantity.toFixed(8),
  });

  return { outcome: "EXIT_CREATED", tradeId: trade.id, exitOrderId: exitOrder.id, reasonCodes: [] };
}

export async function executeAutonomousPaperEntryFromChartSignal(input: {
  userId: string;
  accountId: string;
  symbol: string;
  analysisId: string;
  signal: TradeCandidateSignal;
  quality: ChartSignalQualityDecision;
  quote: Quote;
  bars: Bar[];
  dailyBars?: Bar[];
  planner?: EntryPlannerInput;
  prices?: { entryPrice: number; stopPrice: number; targetPrice: number };
  planMetadata?: Pick<TradePlanningInput, "regime" | "gapBand" | "exitModel">;
  tradingProfile: RuntimeTradingProfileSnapshot;
  asOf?: Date;
  sessionId?: string;
  enabled?: boolean;
}): Promise<AutonomousPaperLifecycleResult | null> {
  if (!input.quality.passed) return null;
  const setup = chartSignalSetup(input.signal);
  if (!setup) return null;
  const asOf = input.asOf ?? new Date();
  const dailyLiquidity = evaluateChartDailyLiquidity({
    dailyBars: input.dailyBars,
    asOf,
    // This helper only consumes mandate; project that shared policy rather than
    // casting a v2 snapshot through its legacy v1-only type boundary.
    profile: { ...DEFAULT_TRADING_PROFILE, mandate: input.tradingProfile.mandate },
  });
  if (!dailyLiquidity.passed || dailyLiquidity.evidence.advShares === null) return null;
  const prices = input.prices ?? deriveChartSignalPrices({
    signal: input.signal,
    quote: input.quote,
    bars: input.bars,
    planner: input.planner,
    profile: input.tradingProfile,
  });
  if (!prices) return { outcome: "PLANNING_REJECTED", reasonCodes: ["PLAN_INPUT_UNAVAILABLE"] };
  const { entryPrice, stopPrice, targetPrice } = prices;
  const evidence = {
    markerId: input.signal.id,
    markerDirection: input.signal.direction,
    markerStrength: input.signal.strength,
    markerConfidence: input.signal.confidence,
    markerTime: input.signal.time,
    markerBarIndex: input.signal.barIndex,
    ...input.signal.evidence,
  } satisfies Record<string, string | number | boolean | null>;

  return executePreparedAutonomousPaperEntry({
    userId: input.userId,
    accountId: input.accountId,
    symbol: input.symbol,
    analysisId: input.analysisId,
    strategyVersionId: input.tradingProfile.schemaVersion === TRADING_PROFILE_V2_SCHEMA_VERSION ? STRATEGY_V2_ID : "chart-signal-v1",
    planMetadata: input.planMetadata,
    setup,
    quote: input.quote,
    bars: input.bars,
    dailyBars: input.dailyBars,
    averageDailyVolumeShares: dailyLiquidity.evidence.advShares,
    tradingProfile: input.tradingProfile,
    asOf,
    sessionId: input.sessionId,
    enabled: input.enabled,
    entryPrice,
    stopPrice,
    targetPrice,
    score: input.quality.score,
    scoreFactors: input.quality.factors,
    evidence,
    reason: input.signal.reasons[0] ?? `${input.signal.id} triggered`,
    barTime: new Date(input.signal.time * 1000),
  });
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
  tradingProfile: RuntimeTradingProfileSnapshot;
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

  const setupNameMap: Record<SetupName, AutonomousEntrySetup> = {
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
  const riskProfile: RuntimeTradingProfileSnapshot = { ...input.tradingProfile };
  riskProfile.risk = { ...riskProfile.risk };
  if (earlyEntry.allowed) riskProfile.risk.riskPerTradePct *= earlyEntry.riskMultiplier;

  return executePreparedAutonomousPaperEntry({
    userId: input.userId,
    accountId: input.accountId,
    symbol: input.symbol,
    analysisId: input.analysisId,
    strategyVersionId: "rules-mvp-1",
    setup,
    quote: input.quote,
    bars: input.bars,
    dailyBars: input.dailyBars,
    tradingProfile: input.tradingProfile,
    riskProfile,
    asOf,
    sessionId: input.sessionId,
    enabled: input.enabled,
    entryPrice,
    stopPrice,
    targetPrice,
    score: input.decisionEvidence.quality?.scoreCard?.total ?? 80,
    scoreFactors: input.decisionEvidence.quality?.scoreCard?.factors ?? [],
    evidence: triggeredSignal.evidence,
    reason: triggeredSignal.reasons[0] ?? `${setup} triggered`,
    barTime: asOf,
  });
}
