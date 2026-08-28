import { auth } from "@/auth";
import { cookies } from "next/headers";
import { Suspense } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { DollarSign, TrendingUp, Activity, BarChart2 } from "lucide-react";
import { PortfolioChart } from "@/components/portfolio/PortfolioChart";
import { PositionsTable } from "@/components/trading/PositionsTable";
import { cn } from "@/lib/utils";
import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { Decimal } from "@prisma/client/runtime/library";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmtCurrency(val: number | null | undefined): string {
  if (val == null) return "$0.00";
  return Number(val).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  });
}

function fmtPct(val: number | null | undefined): string {
  if (val == null) return "—";
  const n = Number(val);
  const sign = n >= 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}

// ─── Server fetch ─────────────────────────────────────────────────────────────

async function getPortfolioData(userId: string, cookieAccountId?: string) {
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

  if (!account) {
    return {
      equity: 100000,
      cash: 100000,
      marketValue: 0,
      initialBalance: 100000,
      dailyPnl: 0,
      dailyPnlPct: 0,
      unrealizedPnl: 0,
      buyingPower: 400000,
      cashBalance: 100000,
    };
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
      marketValue += currentPrice * qty;
      unrealizedPnl += Number(p.unrealizedPnl ?? new Decimal(0));
    }
  }

  const cash = Number(account.cashBalance);
  const equity = cash + marketValue;
  const initialBalance = Number(account.initialBalance);

  // Daily P&L: compare equity to last EquitySnapshot from today, or initialBalance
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

  // Reg T buying power = cash * 4 for paper trading
  const buyingPower = cash * 4;

  return {
    equity,
    cash,
    marketValue,
    initialBalance,
    dailyPnl,
    dailyPnlPct,
    unrealizedPnl,
    buyingPower,
    cashBalance: cash,
  };
}

// ─── Stat card skeleton ───────────────────────────────────────────────────────

function StatCardSkeleton() {
  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-4 rounded" />
        </div>
      </CardHeader>
      <CardContent>
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-3 w-20 mt-1" />
      </CardContent>
    </Card>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default async function PortfolioPage() {
  const session = await auth();
  const userId = session!.user.id;

  const cookieStore = await cookies();
  const cookieAccountId = cookieStore.get("active-account-id")?.value;

  const portfolio = await getPortfolioData(userId, cookieAccountId);

  const pnlUp = portfolio.unrealizedPnl >= 0;
  const dailyUp = portfolio.dailyPnl >= 0;

  const stats = [
    {
      title: "Portfolio Value",
      value: fmtCurrency(portfolio.equity),
      description: `${fmtCurrency(portfolio.marketValue)} in positions`,
      icon: DollarSign,
      iconColor: "text-muted-foreground",
    },
    {
      title: "Today's P&L",
      value: fmtCurrency(portfolio.dailyPnl),
      extra: portfolio.dailyPnlPct !== 0 ? fmtPct(portfolio.dailyPnlPct) : null,
      description: dailyUp ? "Up today" : "Down today",
      icon: TrendingUp,
      iconColor: dailyUp
        ? "text-green-600 dark:text-green-400"
        : "text-red-600 dark:text-red-400",
      valueColor: dailyUp
        ? "text-green-600 dark:text-green-400"
        : "text-red-600 dark:text-red-400",
    },
    {
      title: "Unrealized P&L",
      value: fmtCurrency(portfolio.unrealizedPnl),
      description: pnlUp ? "From open positions" : "From open positions",
      icon: Activity,
      iconColor: pnlUp
        ? "text-green-600 dark:text-green-400"
        : "text-red-600 dark:text-red-400",
      valueColor: pnlUp
        ? "text-green-600 dark:text-green-400"
        : "text-red-600 dark:text-red-400",
    },
    {
      title: "Buying Power",
      value: fmtCurrency(portfolio.buyingPower),
      description: `${fmtCurrency(portfolio.cashBalance)} cash available`,
      icon: BarChart2,
      iconColor: "text-muted-foreground",
    },
  ];

  return (
    <div className="min-h-0 flex-1 space-y-6 overflow-y-auto pb-3 pr-1">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Portfolio</h1>
        <p className="text-muted-foreground text-sm mt-1">
          Your paper trading account overview
        </p>
      </div>

      {/* Stats grid */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((stat) => (
          <Card key={stat.title}>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  {stat.title}
                </CardTitle>
                <stat.icon className={cn("size-4", stat.iconColor)} />
              </div>
            </CardHeader>
            <CardContent>
              <div className={cn("text-2xl font-bold", stat.valueColor)}>
                {stat.value}
              </div>
              {stat.extra && (
                <span className="text-sm font-medium ml-1">{stat.extra}</span>
              )}
              <p className="text-xs text-muted-foreground mt-1">
                {stat.description}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Equity chart */}
      <Card>
        <CardHeader>
          <CardTitle>Equity Curve</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="mx-auto w-full max-w-4xl">
            <Suspense fallback={<Skeleton className="aspect-15/4 min-h-40 w-full" />}>
              <PortfolioChart period="1m" />
            </Suspense>
          </div>
        </CardContent>
      </Card>

      {/* Holdings */}
      <Card>
        <CardHeader>
          <CardTitle>Holdings</CardTitle>
        </CardHeader>
        <CardContent>
          <PositionsTable />
        </CardContent>
      </Card>
    </div>
  );
}
