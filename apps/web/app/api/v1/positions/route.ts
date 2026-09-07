// GET /api/v1/positions — all open positions for the sandbox account

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { canAccessAccountMode } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";

export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const account = await resolveAccount(requestAuth, request);

  if (!account) {
    return NextResponse.json({ positions: [] });
  }
  if (!canAccessAccountMode(requestAuth, account.mode, "read")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const positions = await prisma.position.findMany({
    where: { accountId: account.id },
    orderBy: { symbol: "asc" },
  });

  if (positions.length === 0) {
    return NextResponse.json({ positions: [] });
  }

  // Enrich with current market prices
  const symbols = positions.map((p) => p.symbol);
  let quoteMap = new Map<string, number>();

  try {
    const quotes = await marketDataService.getQuotes(symbols);
    quoteMap = new Map(quotes.map((q) => [q.symbol, q.price]));
  } catch (err) {
    console.warn("[GET /api/v1/positions] Failed to fetch quotes:", err);
  }

  // Compute unrealized P&L and update currentPrice in DB (fire-and-forget)
  const enriched = positions.map((p) => {
    const currentPrice =
      quoteMap.get(p.symbol) ?? Number(p.currentPrice) ?? Number(p.averageCost);
    const qty = Number(p.quantity);
    const avgCost = Number(p.averageCost);
    const marketValue = currentPrice * qty;
    const unrealizedPnl = (currentPrice - avgCost) * qty;
    const unrealizedPnlPct =
      avgCost > 0 ? ((currentPrice - avgCost) / avgCost) * 100 : 0;

    // Fire-and-forget price update
    if (quoteMap.has(p.symbol)) {
      prisma.position
        .update({
          where: { id: p.id },
          data: {
            currentPrice,
            marketValue,
            unrealizedPnl,
            unrealizedPnlPct,
          },
        })
        .catch(() => {});
    }

    return {
      id: p.id,
      symbol: p.symbol,
      assetType: p.assetType,
      quantity: qty,
      averageCost: avgCost,
      totalCost: Number(p.totalCost),
      currentPrice,
      marketValue,
      unrealizedPnl,
      unrealizedPnlPct,
      realizedPnl: Number(p.realizedPnl),
    };
  });

  return NextResponse.json({ positions: enriched });
}
