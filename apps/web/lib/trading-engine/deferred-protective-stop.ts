import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { fillEngine } from "@/lib/trading/fill-engine";
import { marketDataService } from "@/lib/market-data/market-data-service";
import {
  computeDeferredProtectiveStopPrice,
} from "./deferred-protective-stop-helpers";
import { journalOrderEvent } from "./journal";

export {
  computeDeferredProtectiveStopPrice,
  nextBarBoundaryClose,
} from "./deferred-protective-stop-helpers";

export interface DeferredProtectiveStopPlacementInput {
  accountId?: string;
  now?: Date;
}

export interface DeferredProtectiveStopPlacementResult {
  placedCount: number;
  tradeIds: string[];
  fallbackCount: number;
}

/**
 * Place deferred protective stops for any open trade episodes whose
 * `protectiveStopScheduledFor` time has passed and which do not yet have a
 * live protective-stop order.
 *
 * Called from `startOrderMonitor()` on every poll.
 */
export async function runDeferredProtectiveStopPlacement(
  input: DeferredProtectiveStopPlacementInput = {},
): Promise<DeferredProtectiveStopPlacementResult> {
  const now = input.now ?? new Date();
  const episodes = await prisma.tradeEpisode.findMany({
    where: {
      status: "OPEN",
      protectiveStopScheduledFor: { lte: now, not: null },
      ...(input.accountId ? { accountId: input.accountId } : {}),
    },
    select: {
      id: true,
      accountId: true,
      planId: true,
      symbol: true,
    },
  });

  const placedTradeIds: string[] = [];
  let fallbackCount = 0;

  for (const episode of episodes) {
    try {
      const placed = await placeDeferredStopForEpisode({
        accountId: episode.accountId,
        planId: episode.planId,
        tradeId: episode.id,
        symbol: episode.symbol,
        now,
      });
      if (placed.placed) placedTradeIds.push(episode.id);
      if (placed.usedFallback) fallbackCount += 1;
    } catch (error) {
      console.error(
        `[DeferredProtectiveStop] Failed to place stop for trade ${episode.id}:`,
        error,
      );
    }
  }

  if (placedTradeIds.length > 0) {
    console.log("[DeferredProtectiveStop] Placed deferred protective stops", {
      placedCount: placedTradeIds.length,
      fallbackCount,
      tradeIds: placedTradeIds,
      now: now.toISOString(),
    });
  }

  return {
    placedCount: placedTradeIds.length,
    tradeIds: placedTradeIds,
    fallbackCount,
  };
}

interface PlaceDeferredStopInput {
  accountId: string;
  planId: string;
  tradeId: string;
  symbol: string;
  now: Date;
}

interface PlaceDeferredStopResult {
  placed: boolean;
  usedFallback: boolean;
}

async function placeDeferredStopForEpisode(input: PlaceDeferredStopInput): Promise<PlaceDeferredStopResult> {
  // Stable idempotency key: re-runs return the existing order.
  const clientOrderId = `protective-stop-deferred:${input.planId}`;
  const existing = await prisma.order.findUnique({
    where: { clientOrderId },
    select: { id: true, status: true },
  });
  if (existing && existing.status !== "CANCELED" && existing.status !== "REJECTED" && existing.status !== "EXPIRED") {
    if (existing.status === "PENDING_NEW") {
      await fillEngine.processNewOrder(existing.id);
    }
    return { placed: false, usedFallback: false };
  }

  const plan = await prisma.tradePlanRecord.findUnique({
    where: { id: input.planId },
    include: {
      account: { select: { userId: true } },
    },
  });
  if (!plan) return { placed: false, usedFallback: false };

  const tradeLeg = await prisma.tradeOrderLeg.findFirst({
    where: { tradeId: input.tradeId, role: "PROTECTIVE_STOP" },
    select: { id: true, intendedQty: true },
  });
  const stopQty = tradeLeg ? new Decimal(tradeLeg.intendedQty) : new Decimal(0);
  if (stopQty.lte(0)) return { placed: false, usedFallback: false };

  const entryLeg = await prisma.tradeOrderLeg.findFirst({
    where: { tradeId: input.tradeId, role: "ENTRY" },
    select: { order: { select: { filledAvgPrice: true } } },
  });
  const entryFillPrice = entryLeg?.order?.filledAvgPrice
    ? new Decimal(entryLeg.order.filledAvgPrice)
    : null;

  const protectiveStopPayload = plan.protectiveStop as {
    stopPrice?: string;
    side?: string;
    orderType?: string;
    timeInForce?: string;
  };
  const plannedStopPrice = protectiveStopPayload.stopPrice ? new Decimal(protectiveStopPayload.stopPrice) : null;
  const entryBarClose = await fetchEntryBarClose(input.symbol, input.now);
  const tickSize = new Decimal("0.01");

  const stopPrice = computeDeferredProtectiveStopPrice({
    entryLimitPrice: entryFillPrice ?? plannedStopPrice ?? new Decimal(0),
    plannedStopPrice: plannedStopPrice ?? new Decimal(0),
    entryBarClose,
    tickSize,
  });

  const usedFallback = entryBarClose === null;
  const order = await prisma.order.upsert({
    where: { clientOrderId },
    create: {
      accountId: input.accountId,
      clientOrderId,
      symbol: input.symbol,
      side: (protectiveStopPayload.side as "SELL" | "BUY") ?? "SELL",
      orderType: (protectiveStopPayload.orderType as "MARKET" | "LIMIT" | "STOP" | "STOP_LIMIT") ?? "STOP",
      timeInForce: (protectiveStopPayload.timeInForce as "DAY" | "GTC") ?? "DAY",
      extendedHours: false,
      qty: stopQty.toFixed(8),
      limitPrice: null,
      stopPrice: stopPrice.toFixed(4),
      reservedCash: new Decimal(0),
      reservedQty: stopQty.toFixed(8),
      status: "PENDING_NEW",
    },
    update: {
      qty: stopQty.toFixed(8),
      stopPrice: stopPrice.toFixed(4),
      reservedQty: stopQty.toFixed(8),
    },
    select: { id: true },
  });

  await fillEngine.processNewOrder(order.id);

  // Link the new order to the protective-stop leg.
  if (tradeLeg) {
    await prisma.tradeOrderLeg.update({
      where: { id: tradeLeg.id },
      data: { orderId: order.id },
    });
  }

  // Persist the entry-bar close anchor for journal/debug visibility and
  // clear the deferred-placement sentinel so subsequent sweeps skip this
  // episode.
  await prisma.tradeEpisode.update({
    where: { id: input.tradeId },
    data: {
      entryBarClose: entryBarClose ? entryBarClose.toFixed(4) : null,
      protectiveStopScheduledFor: null,
    },
  });

  // Best-effort journal entry. Failures here must not block the placement.
  try {
    await journalOrderEvent({
      userId: plan.account.userId,
      accountId: input.accountId,
      eventType: "ORDER_SUBMITTED",
      orderId: order.id,
      idempotencyKey: `journal:protective-stop-deferred-placed:${input.tradeId}`,
      planId: input.planId,
      tradeId: input.tradeId,
      symbol: input.symbol,
      order: {
        role: "PROTECTIVE_STOP",
        side: protectiveStopPayload.side ?? "SELL",
        orderType: protectiveStopPayload.orderType ?? "STOP",
        timeInForce: protectiveStopPayload.timeInForce ?? "DAY",
        quantity: stopQty.toFixed(8),
        stopPrice: stopPrice.toFixed(4),
        idempotencyKey: clientOrderId,
      },
      occurredAt: input.now,
    });
    if (usedFallback) {
      console.warn(
        `[DeferredProtectiveStop] Entry bar close unavailable for ${input.symbol}; placed stop at planned price ${stopPrice.toFixed(4)}.`,
      );
    }
  } catch (error) {
    console.error(
      `[DeferredProtectiveStop] Journal emit failed for trade ${input.tradeId}:`,
      error,
    );
  }

  return { placed: true, usedFallback };
}

async function fetchEntryBarClose(symbol: string, now: Date): Promise<Decimal | null> {
  try {
    const result = await marketDataService.getBars(symbol, "5m", "1d");
    if (!result.bars.length) return null;
    const epochSeconds = Math.floor(now.getTime() / 1000);
    let chosenBar = result.bars.find((bar) => bar.time > epochSeconds);
    if (!chosenBar) chosenBar = result.bars[result.bars.length - 1];
    return new Decimal(chosenBar.close);
  } catch (error) {
    console.error(`[DeferredProtectiveStop] Failed to fetch bars for ${symbol}:`, error);
    return null;
  }
}
