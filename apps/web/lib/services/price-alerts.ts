import type { AlertCondition } from "@prisma/client";
import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import type { Quote } from "@/lib/market-data/types";

type TriggeredAlert = {
  id: string;
  symbol: string;
  condition: AlertCondition;
  threshold: number;
  price: number;
  note: string | null;
  triggeredAt: string;
};

function shouldTrigger(
  condition: AlertCondition,
  threshold: number,
  quote: Quote,
): boolean {
  if (condition === "ABOVE") return quote.price >= threshold;
  if (condition === "BELOW") return quote.price <= threshold;
  if (condition === "PERCENT_CHANGE_UP") {
    return quote.changePercent >= threshold;
  }
  return quote.changePercent <= -threshold;
}

export async function checkPriceAlertsForQuotes(
  userId: string,
  quotes: Quote[],
): Promise<TriggeredAlert[]> {
  if (quotes.length === 0) return [];

  const quoteBySymbol = new Map(quotes.map((quote) => [quote.symbol, quote]));
  const alerts = await prisma.priceAlert.findMany({
    where: {
      userId,
      triggered: false,
      symbol: { in: [...quoteBySymbol.keys()] },
    },
    select: {
      id: true,
      symbol: true,
      condition: true,
      threshold: true,
      note: true,
    },
  });

  const triggered: TriggeredAlert[] = [];

  for (const alert of alerts) {
    const quote = quoteBySymbol.get(alert.symbol);
    if (!quote) continue;

    const threshold = Number(alert.threshold);
    if (!shouldTrigger(alert.condition, threshold, quote)) continue;

    const triggeredAt = new Date();
    const updated = await prisma.priceAlert.updateMany({
      where: { id: alert.id, triggered: false },
      data: { triggered: true, triggeredAt },
    });

    if (updated.count === 0) continue;

    triggered.push({
      id: alert.id,
      symbol: alert.symbol,
      condition: alert.condition,
      threshold,
      price: quote.price,
      note: alert.note,
      triggeredAt: triggeredAt.toISOString(),
    });
  }

  return triggered;
}

export async function checkOpenPriceAlertsForUser(
  userId: string,
): Promise<TriggeredAlert[]> {
  const alerts = await prisma.priceAlert.findMany({
    where: { userId, triggered: false },
    select: { symbol: true },
  });
  const symbols = [...new Set(alerts.map((alert) => alert.symbol))];

  if (symbols.length === 0) return [];

  const quotes = await marketDataService.getQuotes(symbols);
  return checkPriceAlertsForQuotes(userId, quotes);
}
