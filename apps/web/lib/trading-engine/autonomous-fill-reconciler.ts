import type { Fill, OrderLegRole } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { attachProtectionForEntryFill, closeAutonomousPaperTrade } from "./autonomous-paper-engine";
import { journalOrderEvent } from "./journal";
import { PlannedOrderSchema } from "./pipeline-contracts";
import { consumeRiskReservation, releaseRiskReservation } from "./risk-reservations";
import { attributeFillToTrade } from "./trade-lifecycle";

type ReconciliationInput = {
  accountId?: string;
  orderId?: string;
};

type FillWithOrder = Fill & {
  order: {
    accountId: string;
  };
};

function activeOrderQty(leg: {
  order: { qty: Decimal | null; status: string } | null;
} | undefined): Decimal {
  if (!leg?.order || !["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"].includes(leg.order.status)) {
    return new Decimal(0);
  }
  return new Decimal(leg.order.qty ?? 0);
}

export async function reconcileAutonomousPaperFills(input: ReconciliationInput = {}): Promise<number> {
  const fills = await prisma.fill.findMany({
    where: {
      attribution: null,
      ...(input.orderId ? { orderId: input.orderId } : {}),
      order: {
        ...(input.accountId ? { accountId: input.accountId } : {}),
        tradeOrderLegs: { some: {} },
      },
    },
    include: { order: { select: { accountId: true } } },
    orderBy: { filledAt: "asc" },
    take: 100,
  }) as FillWithOrder[];

  let reconciled = 0;
  for (const fill of fills) {
    try {
      if (await reconcileFill(fill)) reconciled += 1;
    } catch (error) {
      console.error(`[AutonomousFillReconciler] Failed to reconcile fill ${fill.id}:`, error);
    }
  }
  return reconciled;
}

async function reconcileFill(fill: FillWithOrder): Promise<boolean> {
  const leg = await prisma.tradeOrderLeg.findFirst({
    where: { orderId: fill.orderId },
    include: {
      trade: {
        include: {
          plan: {
            include: {
              account: { select: { userId: true } },
              riskDecision: { include: { reservation: true } },
            },
          },
          orderLegs: { include: { order: true } },
        },
      },
    },
  });
  if (!leg) return false;

  const { trade } = leg;
  const { plan } = trade;
  const reservation = plan.riskDecision.reservation;

  await journalOrderEvent({
    userId: plan.account.userId,
    accountId: fill.order.accountId,
    eventType: "ORDER_FILLED",
    orderId: fill.orderId,
    idempotencyKey: `journal:order_filled:${fill.id}`,
    planId: plan.id,
    tradeId: trade.id,
    symbol: fill.symbol,
    fill: {
      fillId: fill.id,
      qty: fill.qty.toString(),
      price: fill.price.toString(),
      commission: fill.commission.toString(),
    },
    occurredAt: fill.filledAt,
  });

  if (leg.role === "ENTRY") {
    if (!reservation) {
      throw new Error(`Cannot protect autonomous trade ${trade.id}: risk reservation is missing`);
    }

    const protectiveStop = PlannedOrderSchema.parse(plan.protectiveStop);
    const target = PlannedOrderSchema.parse(plan.targetOrder);
    const entryLeg = trade.orderLegs.find((candidate) => candidate.role === "ENTRY");
    const stopLeg = trade.orderLegs.find((candidate) => candidate.role === "PROTECTIVE_STOP");
    const targetLeg = trade.orderLegs.find((candidate) => candidate.role === "TARGET");
    const entryFilledQty = new Decimal(entryLeg?.order?.filledQty ?? fill.qty);

    await attachProtectionForEntryFill({
      accountId: fill.order.accountId,
      userId: plan.account.userId,
      planId: plan.id,
      tradeId: trade.id,
      symbol: fill.symbol,
      entryFilledQty,
      currentProtectiveQty: activeOrderQty(stopLeg),
      currentTargetQty: activeOrderQty(targetLeg),
      protectiveStop,
      target,
    });

    const consumed = await consumeRiskReservation({
      reservationId: reservation.id,
      accountId: fill.order.accountId,
      now: fill.filledAt,
    });
    if (!consumed) {
      const currentReservation = await prisma.riskReservation.findUnique({
        where: { id: reservation.id },
        select: { status: true },
      });
      if (currentReservation?.status !== "CONSUMED") {
        throw new Error(`Cannot open autonomous trade ${trade.id}: risk reservation was not consumed`);
      }
    }
    return attributeFillToTrade({ fill });
  }

  if (!isExitRole(leg.role)) return attributeFillToTrade({ fill });
  if (!reservation?.sessionId) {
    throw new Error(`Cannot close autonomous trade ${trade.id}: risk reservation session is missing`);
  }

  const position = await prisma.position.findUnique({
    where: { accountId_symbol: { accountId: fill.order.accountId, symbol: fill.symbol } },
    select: { quantity: true },
  });
  const remainingQty = new Decimal(position?.quantity ?? 0);
  if (remainingQty.gt(0)) {
    return attributeFillToTrade({ fill });
  }

  const attributed = await attributeFillToTrade({ fill });
  if (!attributed) return false;

  const closeResult = await closeAutonomousPaperTrade({
    tradeId: trade.id,
    filledExitOrderId: fill.orderId,
    exitReason: exitReason(leg.role),
    reservationId: reservation.id,
    accountId: fill.order.accountId,
    userId: plan.account.userId,
    sessionId: reservation.sessionId,
    planId: plan.id,
    symbol: fill.symbol,
    riskAmount: reservation.riskAmount,
    cashAmount: reservation.cashAmount,
    positionQty: remainingQty.add(fill.qty),
    exitQty: fill.qty,
    now: fill.filledAt,
  });

  if (!closeResult.riskReleased) {
    const currentTrade = await prisma.tradeEpisode.findUnique({
      where: { id: trade.id },
      select: { status: true },
    });
    if (currentTrade?.status === "CLOSED") {
      await releaseRiskReservation({
      reservationId: reservation.id,
      accountId: fill.order.accountId,
      sessionId: reservation.sessionId,
      riskAmount: reservation.riskAmount,
      cashAmount: reservation.cashAmount,
        reason: `trade-${exitReason(leg.role)}`,
        now: fill.filledAt,
      });
    }
  }

  return true;
}

function isExitRole(role: OrderLegRole): boolean {
  return role === "PROTECTIVE_STOP" || role === "TARGET" || role === "TIME_EXIT" || role === "EMERGENCY_EXIT";
}

function exitReason(role: Exclude<OrderLegRole, "ENTRY">): "stop" | "target" |"time" | "emergency" {
  if (role === "PROTECTIVE_STOP") return "stop";
  if (role === "TARGET") return "target";
  if (role === "TIME_EXIT") return "time";
  return "emergency";
}
