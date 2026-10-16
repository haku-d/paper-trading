import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { ROSS_CAMERON_TSX_MOMENTUM_PROFILE } from "./trading-profile";

export type OrderLegRole = "ENTRY" | "PROTECTIVE_STOP" | "TARGET" | "TIME_EXIT" | "EMERGENCY_EXIT";
export type TradeEpisodeStatus = "OPEN" | "CLOSED" | "CANCELED" | "FAULTED";

type JsonValue = unknown;

type TradePlanRecord = {
  id: string;
  accountId: string;
  signalId: string;
  qualityDecisionId: string;
  riskDecisionId: string;
  profileVersionId: string;
  policyVersionId: string;
  symbol: string;
  entryOrder: JsonValue;
  protectiveStop: JsonValue;
  targetOrder: JsonValue;
  timeExitAt: Date;
  status: string;
  idempotencyKey: string;
};

type TradeEpisodeRecord = {
  id: string;
  accountId: string;
  planId: string;
  symbol: string;
  status: TradeEpisodeStatus;
  plannedRiskAmount: Decimal | null;
  continuationExtensionsUsed: number;
  lastGateEvaluationAt: Date | null;
  realizedPnl: Decimal;
  mae: Decimal | null;
  mfe: Decimal | null;
  openedAt: Date | null;
  observationDeadline: Date | null;
  closedAt: Date | null;
  exitReason: string | null;
};

type TradeOrderLegRecord = {
  id: string;
  tradeId: string;
  planId: string;
  orderId: string | null;
  role: OrderLegRole;
  intendedQty: Decimal;
};

type FillRecord = {
  id: string;
  orderId: string;
  symbol: string;
  side: "BUY" | "SELL" | "SELL_SHORT" | "BUY_TO_COVER";
  qty: Decimal;
  price: Decimal;
  commission: Decimal;
  filledAt: Date;
};

type OrderRecord = {
  id: string;
  accountId: string;
  symbol: string;
  side: "BUY" | "SELL" | "SELL_SHORT" | "BUY_TO_COVER";
  status: string;
  qty: Decimal | null;
  filledQty: Decimal;
};

type TradeLifecyclePrisma = Omit<
  typeof prisma,
  "tradePlanRecord" | "tradeEpisode" | "tradeOrderLeg" | "fillAttribution" | "riskReservation" | "dailyRiskState" | "order" | "$transaction" | "$queryRawUnsafe"
> & {
  tradePlanRecord: {
    findUnique(args: unknown): Promise<TradePlanRecord | null>;
    updateMany(args: unknown): Promise<{ count: number }>;
  };
  riskReservation: {
    findUnique(args: unknown): Promise<{ sessionId: string | null } | null>;
  };
  dailyRiskState: {
    updateMany(args: unknown): Promise<{ count: number }>;
  };
  tradeEpisode: {
    upsert(args: unknown): Promise<TradeEpisodeRecord>;
    findUnique(args: unknown): Promise<(TradeEpisodeRecord & { orderLegs: TradeOrderLegRecord[] }) | null>;
    updateMany(args: unknown): Promise<{ count: number }>;
  };
  tradeOrderLeg: {
    upsert(args: unknown): Promise<TradeOrderLegRecord>;
    findFirst(args: unknown): Promise<TradeOrderLegRecord | null>;
    updateMany(args: unknown): Promise<{ count: number }>;
  };
  fillAttribution: {
    upsert(args: unknown): Promise<unknown>;
    findMany(args: unknown): Promise<Array<{ qty: Decimal; price: Decimal; commission: Decimal; orderLeg: { role: OrderLegRole } }>>;
  };
  order: {
    updateMany(args: unknown): Promise<{ count: number }>;
    findMany(args: unknown): Promise<OrderRecord[]>;
  };
  $transaction<T>(fn: (tx: TradeLifecyclePrisma) => Promise<T>): Promise<T>;
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
};

function db(): TradeLifecyclePrisma {
  return prisma as unknown as TradeLifecyclePrisma;
}

function decimal(value: Decimal | string | number | null | undefined): Decimal {
  return new Decimal(value ?? 0);
}

function quantityFromPayload(payload: JsonValue): Decimal {
  if (typeof payload === "object" && payload !== null && "quantity" in payload) {
    return decimal((payload as { quantity?: unknown }).quantity as string | number | Decimal | null | undefined);
  }
  return new Decimal(0);
}

function isExitRole(role: OrderLegRole): boolean {
  return role === "PROTECTIVE_STOP" || role === "TARGET" || role === "TIME_EXIT" || role === "EMERGENCY_EXIT";
}

export async function createOrLinkTradeEpisodeForPlan(input: {
  planId: string;
  entryOrderId?: string | null;
  protectiveStopOrderId?: string | null;
  targetOrderId?: string | null;
  observationDeadline?: Date | null;
  now?: Date;
}): Promise<TradeEpisodeRecord | null> {
  const now = input.now ?? new Date();
  return db().$transaction(async (tx) => {
    await tx.$queryRawUnsafe('SELECT "id" FROM "trade_plan_records" WHERE "id" = $1 FOR UPDATE', input.planId);
    const plan = await tx.tradePlanRecord.findUnique({
      where: { id: input.planId },
      include: { riskDecision: true },
    }) as (TradePlanRecord & { riskDecision?: { riskAmount?: Decimal | null } }) | null;
    if (!plan) return null;

    const trade = await tx.tradeEpisode.upsert({
      where: { planId: plan.id },
      create: {
        accountId: plan.accountId,
        planId: plan.id,
        symbol: plan.symbol,
        status: "OPEN",
        plannedRiskAmount: plan.riskDecision?.riskAmount ?? null,
        observationDeadline: input.observationDeadline ?? null,
      },
      update: input.observationDeadline ? { observationDeadline: input.observationDeadline } : {},
    });

    await Promise.all([
      tx.tradeOrderLeg.upsert({
        where: { tradeId_role: { tradeId: trade.id, role: "ENTRY" } },
        create: { tradeId: trade.id, planId: plan.id, orderId: input.entryOrderId ?? null, role: "ENTRY", intendedQty: quantityFromPayload(plan.entryOrder) },
        update: { ...(input.entryOrderId ? { orderId: input.entryOrderId } : {}) },
      }),
      tx.tradeOrderLeg.upsert({
        where: { tradeId_role: { tradeId: trade.id, role: "PROTECTIVE_STOP" } },
        create: { tradeId: trade.id, planId: plan.id, orderId: input.protectiveStopOrderId ?? null, role: "PROTECTIVE_STOP", intendedQty: quantityFromPayload(plan.protectiveStop) },
        update: { ...(input.protectiveStopOrderId ? { orderId: input.protectiveStopOrderId } : {}) },
      }),
      tx.tradeOrderLeg.upsert({
        where: { tradeId_role: { tradeId: trade.id, role: "TARGET" } },
        create: { tradeId: trade.id, planId: plan.id, orderId: input.targetOrderId ?? null, role: "TARGET", intendedQty: quantityFromPayload(plan.targetOrder) },
        update: { ...(input.targetOrderId ? { orderId: input.targetOrderId } : {}) },
      }),
      tx.tradeOrderLeg.upsert({
        where: { tradeId_role: { tradeId: trade.id, role: "TIME_EXIT" } },
        create: { tradeId: trade.id, planId: plan.id, orderId: null, role: "TIME_EXIT", intendedQty: quantityFromPayload(plan.entryOrder) },
        update: {},
      }),
    ]);

    await tx.tradePlanRecord.updateMany({
      where: { id: plan.id, status: "PLANNED" },
      data: { status: "ACTIVE" },
    });

    return trade;
  });
}

export async function attributeFillToTrade(input: {
  fill: FillRecord;
  now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  return db().$transaction(async (tx) => {
    const leg = await tx.tradeOrderLeg.findFirst({
      where: { orderId: input.fill.orderId },
    });
    if (!leg) return false;

    await tx.fillAttribution.upsert({
      where: { fillId: input.fill.id },
      create: {
        tradeId: leg.tradeId,
        orderLegId: leg.id,
        fillId: input.fill.id,
        qty: input.fill.qty,
        price: input.fill.price,
        commission: input.fill.commission,
        attributedAt: now,
      },
      update: {},
    });

    if (leg.role === "ENTRY") {
      await tx.tradeEpisode.updateMany({
        where: { id: leg.tradeId, openedAt: null },
        data: { openedAt: input.fill.filledAt },
      });
    }

    return true;
  });
}

export async function findTradeOrderLegRole(orderId: string): Promise<OrderLegRole | null> {
  const leg = await db().tradeOrderLeg.findFirst({
    where: { orderId },
  });
  return leg?.role ?? null;
}

export async function prepareOcoExitFill(input: {
  orderId: string;
  client: TradeLifecyclePrisma;
  now?: Date;
}): Promise<{ autonomousExit: boolean; allowed: boolean }> {
  const leg = await input.client.tradeOrderLeg.findFirst({ where: { orderId: input.orderId } });
  if (!leg || !isExitRole(leg.role)) return { autonomousExit: false, allowed: true };

  await input.client.$queryRawUnsafe('SELECT "id" FROM "trade_episodes" WHERE "id" = $1 FOR UPDATE', leg.tradeId);
  const trade = await input.client.tradeEpisode.findUnique({
    where: { id: leg.tradeId },
    include: { orderLegs: true },
  });
  if (!trade || trade.status !== "OPEN") return { autonomousExit: true, allowed: false };

  const activeOrder = await input.client.order.findMany({
    where: {
      id: input.orderId,
      accountId: trade.accountId,
      status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] },
    },
    take: 1,
  });
  if (activeOrder.length === 0) return { autonomousExit: true, allowed: false };

  const now = input.now ?? new Date();
  const siblingOrderIds = trade.orderLegs
    .filter((candidate) => isExitRole(candidate.role) && candidate.orderId && candidate.orderId !== input.orderId)
    .map((candidate) => candidate.orderId as string);
  for (const siblingOrderId of siblingOrderIds) {
    await input.client.order.updateMany({
      where: {
        id: siblingOrderId,
        accountId: trade.accountId,
        status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] },
      },
      data: { status: "CANCELED", canceledAt: now, statusMessage: "OCO sibling exit started filling" },
    });
  }

  return { autonomousExit: true, allowed: true };
}

export function calculateProtectionResize(input: {
  entryFilledQty: Decimal | string | number;
  activeProtectiveQty: Decimal | string | number;
  activeTargetQty: Decimal | string | number;
}): { protectiveStopQtyNeeded: string; targetQtyNeeded: string; unprotectedQty: string } {
  const entryFilledQty = decimal(input.entryFilledQty);
  const activeProtectiveQty = decimal(input.activeProtectiveQty);
  const activeTargetQty = decimal(input.activeTargetQty);
  const protectiveStopQtyNeeded = Decimal.max(new Decimal(0), entryFilledQty.sub(activeProtectiveQty)).toDecimalPlaces(8);
  const targetQtyNeeded = Decimal.max(new Decimal(0), entryFilledQty.sub(activeTargetQty)).toDecimalPlaces(8);
  const unprotectedQty = Decimal.max(new Decimal(0), entryFilledQty.sub(activeProtectiveQty)).toDecimalPlaces(8);

  return {
    protectiveStopQtyNeeded: protectiveStopQtyNeeded.toFixed(8),
    targetQtyNeeded: targetQtyNeeded.toFixed(8),
    unprotectedQty: unprotectedQty.toFixed(8),
  };
}

/**
 * Persist realized P&L onto `trade_episodes.realizedPnl` now that the trade has
 * reached its closing path. The P&L is derived from `FillAttribution` rows:
 *   - entry fills → volume-weighted average price (cost basis)
 *   - exit fills  → volume-weighted average price (proceeds)
 *   - commissions from every attributed fill on either side
 *
 * Realized P&L = (exitVwap − entryVwap) × matchedQty − commissions,
 * where matchedQty is the smaller of the cumulative entry and exit quantities.
 *
 * Idempotent: if no entry or no exit attributions exist yet (e.g. only the
 * entry fill has been attributed and the exit is still pending), we silently
 * skip rather than write a partial number. The trade episode's `realizedPnl`
 * will then be zero (the default) which is the right answer for an open or
 * still-attributing episode.
 */
async function storeRealizedPnlFromAttributions(
  tx: TradeLifecyclePrisma,
  tradeId: string,
): Promise<Decimal | null> {
  const attributions = await tx.fillAttribution.findMany({
    where: { tradeId },
    include: { orderLeg: true },
  });
  // Defensive: tests/stubs may return undefined; treat as "no fills yet".
  if (!attributions || attributions.length === 0) return null;

  const ENTRY_ROLES = new Set<string>(["ENTRY"]);
  const EXIT_ROLES = new Set<string>([
    "PROTECTIVE_STOP",
    "TARGET",
    "TIME_EXIT",
    "EMERGENCY_EXIT",
  ]);

  let totalCommission = new Decimal(0);
  let entryNotional = new Decimal(0);
  let entryQty = new Decimal(0);
  let exitNotional = new Decimal(0);
  let exitQty = new Decimal(0);

  for (const attribution of attributions) {
    const qty = new Decimal(attribution.qty);
    if (qty.lte(0)) continue;
    const price = new Decimal(attribution.price);
    const commission = new Decimal(attribution.commission);
    totalCommission = totalCommission.plus(commission);

    const role = attribution.orderLeg?.role;
    if (role && ENTRY_ROLES.has(role)) {
      entryNotional = entryNotional.plus(qty.times(price));
      entryQty = entryQty.plus(qty);
    } else if (role && EXIT_ROLES.has(role)) {
      exitNotional = exitNotional.plus(qty.times(price));
      exitQty = exitQty.plus(qty);
    }
  }

  if (entryQty.lte(0) || exitQty.lte(0)) return null; // missing one side of the round-trip

  const entryVwap = entryNotional.div(entryQty).toDecimalPlaces(6);
  const exitVwap = exitNotional.div(exitQty).toDecimalPlaces(6);
  const matchedQty = Decimal.min(entryQty, exitQty);
  const grossPnl = exitVwap.sub(entryVwap).mul(matchedQty);
  const realizedPnl = grossPnl.sub(totalCommission).toDecimalPlaces(4);

  await tx.tradeEpisode.updateMany({
    where: { id: tradeId },
    data: { realizedPnl },
  });
  return realizedPnl;
}

async function updateMomentumSessionRiskState(input: {
  tx: TradeLifecyclePrisma;
  trade: Pick<TradeEpisodeRecord, "id" | "accountId" | "planId" | "symbol">;
  exitReason: string;
  realizedPnl: Decimal | null;
}): Promise<void> {
  if (input.realizedPnl === null && input.exitReason !== "stop") return;
  const plan = await input.tx.tradePlanRecord.findUnique({ where: { id: input.trade.planId } });
  if (!plan || plan.profileVersionId !== ROSS_CAMERON_TSX_MOMENTUM_PROFILE.profileVersionId) return;

  const reservation = await input.tx.riskReservation.findUnique({ where: { riskDecisionId: plan.riskDecisionId } });
  if (!reservation?.sessionId) return;

  await input.tx.dailyRiskState.updateMany({
    where: { accountId: input.trade.accountId, sessionId: reservation.sessionId },
    data: {
      ...(input.realizedPnl === null ? {} : {
        realizedPnl: { increment: input.realizedPnl.toFixed(4) },
        consecutiveLosses: input.realizedPnl.lt(0) ? { increment: 1 } : { set: 0 },
      }),
      ...(input.exitReason === "stop" ? { stoppedSymbols: { push: input.trade.symbol.toUpperCase() } } : {}),
    },
  });
}

export async function applyOcoExitFill(input: {
  tradeId: string;
  filledExitOrderId: string;
  exitReason: "stop" | "profit_lock" | "target" | "target_2R" | "time" | "spike_sell" | "flatten_1350" | "emergency" | "reconciliation" | "error/halt";
  now?: Date;
}): Promise<{ closed: boolean; canceledSiblingOrderIds: string[] }> {
  const now = input.now ?? new Date();
  return db().$transaction(async (tx) => {
    await tx.$queryRawUnsafe('SELECT "id" FROM "trade_episodes" WHERE "id" = $1 FOR UPDATE', input.tradeId);
    const trade = await tx.tradeEpisode.findUnique({
      where: { id: input.tradeId },
      include: { orderLegs: true },
    });
    if (!trade || trade.status !== "OPEN") return { closed: false, canceledSiblingOrderIds: [] };

    const filledLeg = trade.orderLegs.find((leg) => leg.orderId === input.filledExitOrderId);
    if (!filledLeg || !isExitRole(filledLeg.role)) return { closed: false, canceledSiblingOrderIds: [] };

    const siblingOrderIds = trade.orderLegs
      .filter((leg) => isExitRole(leg.role) && leg.orderId && leg.orderId !== input.filledExitOrderId)
      .map((leg) => leg.orderId as string);

    for (const orderId of siblingOrderIds) {
      await tx.order.updateMany({
        where: { id: orderId, accountId: trade.accountId, status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] } },
        data: { status: "CANCELED", canceledAt: now, statusMessage: `OCO canceled after ${input.exitReason} exit` },
      });
    }

    const updated = await tx.tradeEpisode.updateMany({
      where: { id: trade.id, status: "OPEN" },
      data: { status: "CLOSED", closedAt: now, exitReason: input.exitReason },
    });

    await tx.tradePlanRecord.updateMany({
      where: { id: trade.planId, status: { in: ["PLANNED", "ACTIVE"] } },
      data: { status: "COMPLETED", completedAt: now },
    });

    // Compute and persist realized P&L from the trade's fill attributions now that
    // both the entry and the closing fill have been attributed. Idempotent — safe to
    // call again if the helper is ever invoked twice on the same trade.
    const realizedPnl = await storeRealizedPnlFromAttributions(tx, trade.id);
    await updateMomentumSessionRiskState({ tx, trade, exitReason: input.exitReason, realizedPnl });

    return { closed: updated.count === 1, canceledSiblingOrderIds: siblingOrderIds };
  });
}

export async function exitTradeEpisode(input: {
  tradeId: string;
  exitReason:
    | "stop"
    | "target"
    | "time"
    | "emergency"
    | "reconciliation"
    | "window_expired"
    | "gate_failed_clauses"
    | "gate_max_extensions"
    | "gate_data_unavailable"
    | "profit_protection"
    | "flatten_1350";
  now?: Date;
}): Promise<{ closed: boolean; canceledOrderIds: string[] }> {
  const now = input.now ?? new Date();
  return db().$transaction(async (tx) => {
    await tx.$queryRawUnsafe('SELECT "id" FROM "trade_episodes" WHERE "id" = $1 FOR UPDATE', input.tradeId);
    const trade = await tx.tradeEpisode.findUnique({
      where: { id: input.tradeId },
      include: { orderLegs: true, plan: true },
    });
    if (!trade || trade.status !== "OPEN") return { closed: false, canceledOrderIds: [] };

    const canceledOrderIds: string[] = [];
    for (const leg of trade.orderLegs) {
      if (!leg.orderId) continue;
      if (!isExitRole(leg.role)) continue;
      const result = await tx.order.updateMany({
        where: {
          id: leg.orderId,
          accountId: trade.accountId,
          status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] },
        },
        data: {
          status: "CANCELED",
          canceledAt: now,
          statusMessage: `Trade episode closed (${input.exitReason})`,
        },
      });
      if (result.count > 0) canceledOrderIds.push(leg.orderId);
    }

    await tx.tradeEpisode.updateMany({
      where: { id: trade.id, status: "OPEN" },
      data: { status: "CLOSED", closedAt: now, exitReason: input.exitReason },
    });

    await tx.tradePlanRecord.updateMany({
      where: { id: trade.planId, status: { in: ["PLANNED", "ACTIVE"] } },
      data: { status: "COMPLETED", completedAt: now },
    });

    // See `applyOcoExitFill` for the rationale.
    const realizedPnl = await storeRealizedPnlFromAttributions(tx, trade.id);
    await updateMomentumSessionRiskState({ tx, trade, exitReason: input.exitReason, realizedPnl });

    return { closed: true, canceledOrderIds };
  });
}

export function preventOversellQuantity(input: {
  positionQty: Decimal | string | number;
  requestedExitQty: Decimal | string | number;
}): { allowed: boolean; cappedQty: string } {
  const positionQty = decimal(input.positionQty);
  const requestedExitQty = decimal(input.requestedExitQty);
  const cappedQty = Decimal.min(Decimal.max(new Decimal(0), positionQty), Decimal.max(new Decimal(0), requestedExitQty)).toDecimalPlaces(8);
  return { allowed: requestedExitQty.lte(positionQty), cappedQty: cappedQty.toFixed(8) };
}

export async function updateTradeExcursionMetrics(input: {
  tradeId: string;
  entryAvgPrice: Decimal | string | number;
  currentPrice: Decimal | string | number;
  openQty: Decimal | string | number;
  now?: Date;
}): Promise<{ mae: string; mfe: string; openRisk: string }> {
  const entryAvgPrice = decimal(input.entryAvgPrice);
  const currentPrice = decimal(input.currentPrice);
  const openQty = decimal(input.openQty);
  const excursion = currentPrice.sub(entryAvgPrice).mul(openQty).toDecimalPlaces(4);
  const mae = Decimal.min(new Decimal(0), excursion);
  const mfe = Decimal.max(new Decimal(0), excursion);
  const openRisk = Decimal.max(new Decimal(0), entryAvgPrice.sub(currentPrice).mul(openQty)).toDecimalPlaces(4);

  await db().tradeEpisode.updateMany({
    where: { id: input.tradeId, status: "OPEN" },
    data: {
      mae,
      mfe,
      updatedAt: input.now ?? new Date(),
    },
  });

  return { mae: mae.toFixed(4), mfe: mfe.toFixed(4), openRisk: openRisk.toFixed(4) };
}

export async function findUnprotectedOpenTrades(input: {
  accountId?: string;
  toleranceQty?: Decimal | string | number;
} = {}): Promise<Array<{ tradeId: string; symbol: string; unprotectedQty: string }>> {
  const tolerance = decimal(input.toleranceQty ?? 0);
  const accountFilter = input.accountId ? `AND t."accountId" = $2` : "";
  const query = `SELECT t."id" AS "tradeId",
            t."symbol" AS "symbol",
            COALESCE(SUM(CASE WHEN l."role" = 'ENTRY' THEN f."qty" ELSE 0 END), 0) AS "entryQty",
            COALESCE(SUM(CASE WHEN l."role" = 'PROTECTIVE_STOP'
                              AND o."status" IN ('ACCEPTED', 'OPEN', 'PARTIALLY_FILLED')
                              THEN l."intendedQty" ELSE 0 END), 0) AS "stopQty"
     FROM "trade_episodes" t
     JOIN "trade_order_legs" l ON l."tradeId" = t."id"
     LEFT JOIN "orders" o ON o."id" = l."orderId"
     LEFT JOIN "fill_attributions" f ON f."orderLegId" = l."id"
     WHERE t."status" = 'OPEN' ${accountFilter}
     GROUP BY t."id", t."symbol"
     HAVING COALESCE(SUM(CASE WHEN l."role" = 'ENTRY' THEN f."qty" ELSE 0 END), 0)
          - COALESCE(SUM(CASE WHEN l."role" = 'PROTECTIVE_STOP' THEN l."intendedQty" ELSE 0 END), 0) > $1`;
  const rows = await db().$queryRawUnsafe<Array<{ tradeId: string; symbol: string; entryQty: Decimal; stopQty: Decimal }>>(
    query,
    tolerance,
    ...(input.accountId ? [input.accountId] : []),
  );

  return rows.map((row) => ({
    tradeId: row.tradeId,
    symbol: row.symbol,
    unprotectedQty: decimal(row.entryQty).sub(row.stopQty).toDecimalPlaces(8).toFixed(8),
  }));
}
