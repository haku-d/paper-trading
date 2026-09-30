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
    return NextResponse.json({
      portfolio: {
        accountId: null,
        equity: 0,
        cash: 0,
        marketValue: 0,
        initialBalance: 0,
        dailyPnl: 0,
        dailyPnlPct: 0,
        unrealizedPnl: 0,
        buyingPower: 0,
        cashBalance: 0,
      },
    });
  }
  if (!canAccessAccountMode(requestAuth, account.mode, "read")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const positions = await prisma.position.findMany({
    where: { accountId: account.id },
  });

  let marketValue = 0;
  let unrealizedPnl = 0;

  if (positions.length > 0) {
    const symbols = positions.map((p) => p.symbol);
    let quotes: { symbol: string; price: number }[] = [];
    try {
      quotes = await marketDataService.getQuotes(symbols);
    } catch {
      // Fall back to stored prices
    }
    const quoteMap = new Map(quotes.map((q) => [q.symbol, q.price]));

    for (const p of positions) {
      const currentPrice =
        quoteMap.get(p.symbol) ?? Number(p.currentPrice ?? p.averageCost);
      const qty = Number(p.quantity);
      const avgCost = Number(p.averageCost);
      marketValue += currentPrice * qty;
      // Compute unrealized P&L from quote + cost basis. The stored column is only
      // populated for live (SnapTrade) accounts; for sandbox/paper accounts it is
      // always null, so summing it produces 0 even when positions exist.
      unrealizedPnl += (currentPrice - avgCost) * qty;
    }
  }

  const cash = Number(account.cashBalance);
  const equity = cash + marketValue;
  const initialBalance = Number(account.initialBalance);

  // Daily P&L: compare current equity to the FIRST EquitySnapshot from today (start-of-day
  // baseline). Picking the LATEST snapshot makes dailyPnl identically zero because the latest
  // snapshot was just recorded against the same equity we're computing here.
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const firstSnapshot = await prisma.equitySnapshot.findFirst({
    where: { accountId: account.id, snapshotAt: { gte: todayStart } },
    orderBy: { snapshotAt: "asc" },
  });

  const baseEquity = firstSnapshot
    ? Number(firstSnapshot.equity)
    : initialBalance;
  const dailyPnl = equity - baseEquity;
  const dailyPnlPct = baseEquity !== 0 ? (dailyPnl / baseEquity) * 100 : 0;

  // Reg T buying power = cash * 4 for paper trading
  const buyingPower = cash * 4;

  return NextResponse.json({
    portfolio: {
      accountId: account.id,
      equity,
      cash,
      marketValue,
      initialBalance,
      dailyPnl,
      dailyPnlPct,
      unrealizedPnl,
      buyingPower,
      cashBalance: cash,
    },
  });
}
