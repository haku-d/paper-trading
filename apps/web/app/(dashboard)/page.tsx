import { auth } from "@/auth";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { Decimal } from "@prisma/client/runtime/library";
import { DashboardTradingWorkspace } from "@/components/dashboard/DashboardTradingWorkspace";

export default async function DashboardPage() {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/login");
  }
  const userId = session.user.id;

  // Read the active account from the cookie set by the client-side store.
  // Fall back to the first active account if the cookie is absent or stale.
  const cookieStore = await cookies();
  const cookieAccountId = cookieStore.get("active-account-id")?.value;

  let account = cookieAccountId
    ? await prisma.account.findFirst({
        where: { id: cookieAccountId, userId, active: true },
      })
    : null;

  if (!account) {
    account = await prisma.account.findFirst({
      where: { userId, active: true },
      orderBy: { createdAt: "asc" },
    });
  }

  // ── Portfolio data (computed, same logic as GET /api/v1/portfolio) ─────────

  let portfolio = {
    equity: 100000,
    cashBalance: 100000,
    marketValue: 0,
    dailyPnl: 0,
    dailyPnlPct: 0,
    unrealizedPnl: 0,
    buyingPower: 400000,
  };

  if (account) {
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
        // fall back to stored prices
      }
      const quoteMap = new Map(quotes.map((q) => [q.symbol, q.price]));

      for (const p of positions) {
        const currentPrice =
          quoteMap.get(p.symbol) ?? Number(p.currentPrice ?? p.averageCost);
        const qty = Number(p.quantity);
        marketValue += currentPrice * qty;
        unrealizedPnl += Number(p.unrealizedPnl ?? new Decimal(0));
      }
    }

    const cash = Number(account.cashBalance);
    const equity = cash + marketValue;
    const initialBalance = Number(account.initialBalance);

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const lastSnapshot = await prisma.equitySnapshot.findFirst({
      where: { accountId: account.id, snapshotAt: { gte: todayStart } },
      orderBy: { snapshotAt: "desc" },
    });

    const baseEquity = lastSnapshot
      ? Number(lastSnapshot.equity)
      : initialBalance;
    const dailyPnl = equity - baseEquity;
    const dailyPnlPct = baseEquity !== 0 ? (dailyPnl / baseEquity) * 100 : 0;

    portfolio = {
      equity,
      cashBalance: cash,
      marketValue,
      dailyPnl,
      dailyPnlPct,
      unrealizedPnl,
      buyingPower: cash * 4,
    };
  }

  return <DashboardTradingWorkspace portfolio={portfolio} />;
}
