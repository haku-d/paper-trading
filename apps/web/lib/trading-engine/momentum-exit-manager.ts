import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { evaluateMomentumExit } from "./momentum-exit-policy";

const ACTIVE_STOP_STATUSES = ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] as const;
const quoteHistory = new Map<string, Array<{ at: number; bid: number }>>();

interface ExitLegOrder {
  id?: string;
  status?: string;
  stopPrice?: Decimal | string | number | null;
  filledAvgPrice?: Decimal | string | number | null;
}

interface ExitEpisode {
  id: string;
  accountId: string;
  symbol: string;
  planId: string;
  plan: { protectiveStop: unknown };
  orderLegs: Array<{ role: string; order: ExitLegOrder | null }>;
}

function plannedStopPrice(value: unknown): Decimal | null {
  if (!value || typeof value !== "object" || !("stopPrice" in value)) return null;
  const stopPrice = (value as { stopPrice?: unknown }).stopPrice;
  if (typeof stopPrice !== "string" && typeof stopPrice !== "number") return null;
  const price = new Decimal(stopPrice);
  return price.gt(0) ? price : null;
}

export async function runMomentumStopProtection(input: {
  accountId: string;
  now?: Date;
  maxQuoteAgeMs?: number;
}): Promise<number> {
  const now = input.now ?? new Date();
  const maxQuoteAgeMs = input.maxQuoteAgeMs ?? 5_000;
  const episodes = await prisma.tradeEpisode.findMany({
    where: { accountId: input.accountId, status: "OPEN" },
    select: {
      id: true,
      accountId: true,
      symbol: true,
      planId: true,
      plan: { select: { protectiveStop: true } },
      orderLegs: {
        where: { role: { in: ["ENTRY", "PROTECTIVE_STOP", "EMERGENCY_EXIT"] } },
        select: {
          role: true,
          order: { select: { id: true, status: true, stopPrice: true, filledAvgPrice: true } },
        },
      },
    },
  }) as unknown as ExitEpisode[];
  if (episodes.length === 0) return 0;

  const quotes = await marketDataService.getQuotes([...new Set(episodes.map((episode) => episode.symbol))]);
  const quoteMap = new Map(quotes.map((quote) => [quote.symbol.toUpperCase(), quote]));
  let actionCount = 0;

  for (const episode of episodes) {
    const entryOrder = episode.orderLegs.find((leg) => leg.role === "ENTRY")?.order;
    const stopOrder = episode.orderLegs.find((leg) => leg.role === "PROTECTIVE_STOP")?.order;
    if (!entryOrder?.filledAvgPrice || !stopOrder?.id || !stopOrder.stopPrice) continue;
    if (!ACTIVE_STOP_STATUSES.includes(stopOrder.status as typeof ACTIVE_STOP_STATUSES[number])) continue;

    const quote = quoteMap.get(episode.symbol.toUpperCase());
    if (!quote || quote.marketState === "HALTED" || quote.bidPrice == null || quote.bidPrice <= 0) continue;
    const quoteTime = new Date(quote.updatedAt).getTime();
    const quoteAgeMs = now.getTime() - quoteTime;
    if (!Number.isFinite(quoteAgeMs) || quoteAgeMs < 0 || quoteAgeMs > maxQuoteAgeMs) continue;

    const initialStop = plannedStopPrice(episode.plan.protectiveStop);
    if (!initialStop) continue;
    const historyKey = `${episode.accountId}:${episode.symbol.toUpperCase()}`;
    const samples = (quoteHistory.get(historyKey) ?? []).filter((sample) => sample.at >= now.getTime() - 120_000);
    const cutoff = now.getTime() - 60_000;
    const priorSample = samples
      .filter((sample) => sample.at <= cutoff && sample.at >= cutoff - 10_000)
      .sort((left, right) => right.at - left.at)[0];
    samples.push({ at: quoteTime, bid: quote.bidPrice });
    quoteHistory.set(historyKey, samples);

    const decision = evaluateMomentumExit({
      entryPrice: entryOrder.filledAvgPrice,
      initialStopPrice: initialStop,
      currentStopPrice: stopOrder.stopPrice,
      bidPrice: quote.bidPrice,
      bidPrice60SecondsAgo: priorSample?.bid ?? quote.bidPrice,
    });
    if (decision.action === "EXIT") {
      const existingExit = episode.orderLegs.find((leg) => leg.role === "EMERGENCY_EXIT")?.order;
      if (existingExit) continue;
      const position = await prisma.position.findUnique({
        where: { accountId_symbol: { accountId: episode.accountId, symbol: episode.symbol } },
        select: { quantity: true, reservedQty: true },
      });
      const quantity = new Decimal(position?.quantity ?? 0)
        .sub(new Decimal(position?.reservedQty ?? 0))
        .toDecimalPlaces(8);
      if (quantity.lte(0)) continue;

      const clientOrderId = `momentum-exit:${episode.id}:spike_sell`;
      const order = await prisma.order.upsert({
        where: { clientOrderId },
        create: {
          accountId: episode.accountId,
          clientOrderId,
          symbol: episode.symbol,
          side: "SELL",
          orderType: "MARKET",
          timeInForce: "DAY",
          extendedHours: false,
          qty: quantity.toFixed(8),
          reservedQty: quantity.toFixed(8),
          reservedCash: new Decimal(0),
          status: "PENDING_NEW",
          statusMessage: "momentum_exit:spike_sell",
        },
        update: {},
        select: { id: true },
      });
      await prisma.tradeOrderLeg.upsert({
        where: { tradeId_role: { tradeId: episode.id, role: "EMERGENCY_EXIT" } },
        create: {
          tradeId: episode.id,
          planId: episode.planId,
          orderId: order.id,
          role: "EMERGENCY_EXIT",
          intendedQty: quantity.toFixed(8),
        },
        update: { orderId: order.id, intendedQty: quantity.toFixed(8) },
      });
      actionCount += 1;
      console.log("[MomentumExitManager] Spike exit submitted", {
        accountId: episode.accountId,
        tradeId: episode.id,
        symbol: episode.symbol,
        exitOrderId: order.id,
        quantity: quantity.toFixed(8),
        reason: decision.reason,
      });
      continue;
    }
    if (decision.action !== "MOVE_STOP") continue;

    const updated = await prisma.order.updateMany({
      where: {
        id: stopOrder.id,
        status: { in: [...ACTIVE_STOP_STATUSES] },
        stopPrice: { lt: decision.stopPrice },
      },
      data: {
        stopPrice: decision.stopPrice,
        statusMessage: "momentum_exit:profit_lock",
      },
    });
    if (updated.count === 1) {
      actionCount += 1;
      console.log("[MomentumExitManager] Protective stop moved", {
        accountId: episode.accountId,
        tradeId: episode.id,
        symbol: episode.symbol,
        stopOrderId: stopOrder.id,
        stopPrice: decision.stopPrice,
        reason: decision.reason,
      });
    }
  }

  return actionCount;
}
