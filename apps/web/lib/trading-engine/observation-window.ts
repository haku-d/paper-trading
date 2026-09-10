import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { fillEngine } from "@/lib/trading/fill-engine";
import { exitTradeEpisode } from "./trade-lifecycle";
import { releaseRiskReservation } from "./risk-reservations";
import { journalOrderEvent } from "./journal";

export interface ObservationWindowSweepInput {
  accountId?: string;
  now?: Date;
}

export interface ObservationWindowSweepResult {
  sweptCount: number;
  tradeIds: string[];
  exitOrderIds: string[];
}

/**
 * Force-close every open trade episode whose `observationDeadline` has passed.
 *
 * For each past-deadline episode:
 *   1. Read the current `Position.quantity` for the symbol/account.
 *   2. Place a market SELL order with `clientOrderId = window-expired-exit:{planId}`
 *      (stable, idempotent on re-run).
 *   3. Drive the order through the fill engine so `_executeFill` decrements the
 *      position ledger to zero and attributes the exit fill to the trade episode.
 *   4. Call `exitTradeEpisode` to mark the episode CLOSED, cancel any leftover
 *      protective stop, and complete the plan.
 *   5. Release the consumed risk reservation.
 *
 * Idempotent: re-running the sweep is safe because (a) `Order.upsert` on
 * `clientOrderId` prevents duplicate orders, and (b) `exitTradeEpisode`
 * short-circuits when `status !== "OPEN"`.
 *
 * Called from `startOrderMonitor()` on every poll.
 */
export async function runObservationWindowSweep(
  input: ObservationWindowSweepInput = {},
): Promise<ObservationWindowSweepResult> {
  const now = input.now ?? new Date();
  const episodes = await prisma.tradeEpisode.findMany({
    where: {
      status: "OPEN",
      observationDeadline: { lte: now, not: null },
      ...(input.accountId ? { accountId: input.accountId } : {}),
    },
    select: {
      id: true,
      accountId: true,
      planId: true,
      symbol: true,
    },
  });

  const sweptTradeIds: string[] = [];
  const exitOrderIds: string[] = [];

  for (const episode of episodes) {
    try {
      const exitOrderId = await placeWindowExpiredExitOrder({
        accountId: episode.accountId,
        planId: episode.planId,
        tradeId: episode.id,
        symbol: episode.symbol,
        now,
      });
      if (exitOrderId) exitOrderIds.push(exitOrderId);

      const closed = await exitTradeEpisode({
        tradeId: episode.id,
        exitReason: "window_expired",
        now,
      });
      if (!closed.closed) continue;

      const reservation = await prisma.riskReservation.findFirst({
        where: { riskDecision: { tradePlan: { id: episode.planId } } },
        select: {
          id: true,
          accountId: true,
          sessionId: true,
          riskAmount: true,
          cashAmount: true,
          status: true,
        },
      });
      if (reservation && reservation.status === "CONSUMED" && reservation.sessionId) {
        await releaseRiskReservation({
          reservationId: reservation.id,
          accountId: reservation.accountId,
          sessionId: reservation.sessionId,
          riskAmount: reservation.riskAmount,
          cashAmount: reservation.cashAmount,
          reason: "trade-window_expired",
          now,
        });
      }
      sweptTradeIds.push(episode.id);
    } catch (error) {
      console.error(
        `[ObservationWindowSweep] Failed to force-close trade ${episode.id}:`,
        error,
      );
    }
  }

  if (sweptTradeIds.length > 0) {
    console.log("[ObservationWindowSweep] Force-closed trades past observation deadline", {
      sweptCount: sweptTradeIds.length,
      tradeIds: sweptTradeIds,
      exitOrderIds,
      now: now.toISOString(),
    });
  }

  return { sweptCount: sweptTradeIds.length, tradeIds: sweptTradeIds, exitOrderIds };
}

interface PlaceWindowExpiredExitOrderInput {
  accountId: string;
  planId: string;
  tradeId: string;
  symbol: string;
  now: Date;
}

/**
 * Create (or fetch the existing) market SELL exit order, then drive it through
 * the fill engine. Returns the order id, or null if no exit was needed
 * (e.g. position ledger is already at zero).
 */
async function placeWindowExpiredExitOrder(input: PlaceWindowExpiredExitOrderInput): Promise<string | null> {
  const clientOrderId = `window-expired-exit:${input.planId}`;
  const existing = await prisma.order.findUnique({
    where: { clientOrderId },
    select: { id: true, status: true, filledQty: true, qty: true },
  });

  if (existing) {
    // Re-run path: ensure the order has been driven through the fill engine at
    // least once. If it's still pending and hasn't filled yet, dispatch it now.
    if (existing.status === "PENDING_NEW") {
      await fillEngine.processNewOrder(existing.id);
    }
    return existing.id;
  }

  const position = await prisma.position.findUnique({
    where: { accountId_symbol: { accountId: input.accountId, symbol: input.symbol } },
    select: { quantity: true, reservedQty: true },
  });
  const openQty = position ? new Decimal(position.quantity).sub(new Decimal(position.reservedQty ?? 0)) : new Decimal(0);
  if (openQty.lte(0)) {
    // Position already at zero (e.g. manual close). Nothing to do.
    return null;
  }

  const order = await prisma.order.upsert({
    where: { clientOrderId },
    create: {
      accountId: input.accountId,
      clientOrderId,
      symbol: input.symbol,
      side: "SELL",
      orderType: "MARKET",
      timeInForce: "DAY",
      extendedHours: false,
      qty: openQty.toFixed(8),
      limitPrice: null,
      stopPrice: null,
      reservedCash: new Decimal(0),
      reservedQty: openQty.toFixed(8),
      status: "PENDING_NEW",
    },
    update: {},
    select: { id: true },
  });

  await fillEngine.processNewOrder(order.id);

  // Best-effort journal entry. Failures here must not block the sweep.
  try {
    const userId = await prisma.account.findUnique({
      where: { id: input.accountId },
      select: { userId: true },
    });
    if (userId) {
      await journalOrderEvent({
        userId: userId.userId,
        accountId: input.accountId,
        eventType: "ORDER_SUBMITTED",
        orderId: order.id,
        planId: input.planId,
        tradeId: input.tradeId,
        symbol: input.symbol,
        order: {
          role: "EMERGENCY_EXIT",
          side: "SELL",
          orderType: "MARKET",
          timeInForce: "DAY",
          quantity: openQty.toFixed(8),
          idempotencyKey: clientOrderId,
        },
        occurredAt: input.now,
      });
    }
  } catch (error) {
    console.error(`[ObservationWindowSweep] Journal emit failed for exit order ${order.id}:`, error);
  }

  return order.id;
}
