import { auth } from "@/auth";
import { cookies } from "next/headers";
import { cn } from "@/lib/utils";
import { prisma } from "@/lib/db";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CardAction,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DollarSign,
  TrendingUp,
  BookOpen,
  Activity,
  ArrowRight,
  BarChart2,
  FlaskConical,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { DashboardWatchlistWidget } from "@/components/market/DashboardWatchlistWidget";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { Decimal } from "@prisma/client/runtime/library";

export default async function DashboardPage() {
  const session = await auth();
  const userId = session!.user.id;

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

  // ── Fetch real counts & recent orders in parallel ─────────────────────────

  const [positionCount, openOrderCount, rawRecentOrders] = await Promise.all([
    account
      ? prisma.position.count({ where: { accountId: account.id } })
      : Promise.resolve(0),
    account
      ? prisma.order.count({
          where: {
            accountId: account.id,
            status: {
              in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"],
            },
          },
        })
      : Promise.resolve(0),
    account
      ? prisma.order.findMany({
          where: { accountId: account.id },
          orderBy: { submittedAt: "desc" },
          take: 5,
          select: {
            id: true,
            symbol: true,
            side: true,
            orderType: true,
            qty: true,
            filledAvgPrice: true,
            status: true,
            submittedAt: true,
          },
        })
      : Promise.resolve([]),
  ]);

  // Convert Prisma Decimal -> plain number for easy rendering
  const recentOrders = rawRecentOrders.map((o) => ({
    ...o,
    qty: o.qty != null ? Number(o.qty) : null,
    filledAvgPrice: o.filledAvgPrice != null ? Number(o.filledAvgPrice) : null,
  }));

  // ── Formatting helpers ─────────────────────────────────────────────────────

  function fmtCurrency(val: number): string {
    return val.toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
    });
  }

  function fmtPct(val: number): string {
    const sign = val >= 0 ? "+" : "";
    return `${sign}${val.toFixed(2)}%`;
  }

  const pnlUp = portfolio.dailyPnl >= 0;
  const unrealUp = portfolio.unrealizedPnl >= 0;

  // ── Stats ─────────────────────────────────────────────────────────────────

  const stats = [
    {
      title: "Equity",
      value: fmtCurrency(portfolio.equity),
      description:
        portfolio.marketValue > 0
          ? `${fmtCurrency(portfolio.marketValue)} in positions`
          : "No open positions",
      icon: DollarSign,
      iconColor: "text-muted-foreground",
    },
    {
      title: "Today's P&L",
      value: fmtCurrency(portfolio.dailyPnl),
      extra: portfolio.dailyPnlPct !== 0 ? fmtPct(portfolio.dailyPnlPct) : null,
      description: pnlUp ? "Up today" : "Down today",
      icon: TrendingUp,
      iconColor: pnlUp
        ? "text-green-600 dark:text-green-400"
        : "text-red-600 dark:text-red-400",
      valueColor: pnlUp
        ? "text-green-600 dark:text-green-400"
        : "text-red-600 dark:text-red-400",
    },
    {
      title: "Unrealized P&L",
      value: fmtCurrency(portfolio.unrealizedPnl),
      description: unrealUp ? "From open positions" : "From open positions",
      icon: Activity,
      iconColor: unrealUp
        ? "text-green-600 dark:text-green-400"
        : "text-red-600 dark:text-red-400",
      valueColor: unrealUp
        ? "text-green-600 dark:text-green-400"
        : "text-red-600 dark:text-red-400",
    },
    {
      title: "Cash Balance",
      value: fmtCurrency(portfolio.cashBalance),
      description: "Available to trade",
      icon: DollarSign,
      iconColor: "text-muted-foreground",
    },
    {
      title: "Buying Power",
      value: fmtCurrency(portfolio.buyingPower),
      description: "Margin buying power",
      icon: BarChart2,
      iconColor: "text-muted-foreground",
    },
    {
      title: "Open Positions",
      value: positionCount.toString(),
      description:
        positionCount === 1
          ? "1 active position"
          : positionCount > 0
            ? `${positionCount} active positions`
            : "No open positions",
      icon: TrendingUp,
    },
    {
      title: "Open Orders",
      value: openOrderCount.toString(),
      description:
        openOrderCount === 1
          ? "1 pending order"
          : openOrderCount > 0
            ? `${openOrderCount} pending orders`
            : "No pending orders",
      icon: BookOpen,
    },
  ];

  // ── Terminal status set for badge colouring ───────────────────────────────

  const terminalStatuses = new Set([
    "CANCELED",
    "REJECTED",
    "EXPIRED",
    "DONE_FOR_DAY",
  ]);

  return (
    <div className="space-y-6">
      {/* Page header with Place Order CTA */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
          <div className="flex items-center gap-2 mt-1">
            <p className="text-muted-foreground text-sm">
              Welcome back,{" "}
              <span className="font-medium text-foreground">
                {session?.user?.name ?? session?.user?.email}
              </span>
              .
            </p>
            {account && (
              <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium">
                {account.mode === "SANDBOX" ? (
                  <FlaskConical className="size-3 text-muted-foreground" />
                ) : (
                  <Zap className="size-3 text-orange-500" />
                )}
                <span
                  className={
                    account.mode === "LIVE"
                      ? "text-orange-600 dark:text-orange-400"
                      : ""
                  }
                >
                  {account.name}
                </span>
              </span>
            )}
          </div>
        </div>
        <Button asChild className="shrink-0">
          <Link href="/orders">
            <BookOpen className="size-4" />
            Place Order
          </Link>
        </Button>
      </div>

      {/* Stats grid */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.slice(0, 4).map((stat) => (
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
                {stat.extra && (
                  <span className="ml-1 text-sm font-medium text-muted-foreground">
                    {stat.extra}
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                {stat.description}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Positions + Orders row */}
      <div className="grid gap-4 md:grid-cols-2">
        {/* Open positions mini count */}
        <Card>
          <CardHeader>
            <CardTitle>Open Positions</CardTitle>
            <CardDescription>Active holdings</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold">{positionCount}</div>
            <p className="text-sm text-muted-foreground mt-1">
              {positionCount === 0
                ? "No positions. Place a trade to get started."
                : positionCount === 1
                  ? "1 active position"
                  : `${positionCount} active positions`}
            </p>
          </CardContent>
        </Card>

        {/* Open orders mini count */}
        <Card>
          <CardHeader>
            <CardTitle>Pending Orders</CardTitle>
            <CardDescription>Working orders</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold">{openOrderCount}</div>
            <p className="text-sm text-muted-foreground mt-1">
              {openOrderCount === 0
                ? "No pending orders."
                : openOrderCount === 1
                  ? "1 pending order"
                  : `${openOrderCount} pending orders`}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Watchlist + Recent Orders */}
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Watchlist</CardTitle>
            <CardDescription>
              Your tracked symbols with live prices
            </CardDescription>
          </CardHeader>
          <CardContent>
            <DashboardWatchlistWidget />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent Orders</CardTitle>
            <CardDescription>Your most recent paper trades</CardDescription>
            <CardAction>
              <Link
                href="/orders"
                className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
              >
                View all
                <ArrowRight className="size-3" />
              </Link>
            </CardAction>
          </CardHeader>
          <CardContent>
            {recentOrders.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No orders yet.{" "}
                <Link href="/orders" className="text-primary hover:underline">
                  Place your first order
                </Link>
                .
              </p>
            ) : (
              <div className="space-y-2.5">
                {recentOrders.map((order) => {
                  const isBuy =
                    order.side === "BUY" || order.side === "BUY_TO_COVER";
                  const isFilled = order.status === "FILLED";
                  const isTerminal = terminalStatuses.has(order.status);

                  return (
                    <div
                      key={order.id}
                      className="flex items-center justify-between gap-3 text-sm"
                    >
                      {/* Left: side badge + symbol + qty */}
                      <div className="flex items-center gap-2 min-w-0">
                        <Badge
                          className={
                            isBuy
                              ? "border-transparent bg-green-500/15 text-green-700 dark:bg-green-500/20 dark:text-green-400 text-xs shrink-0"
                              : "border-transparent bg-red-500/15 text-red-700 dark:bg-red-500/20 dark:text-red-400 text-xs shrink-0"
                          }
                        >
                          {order.side}
                        </Badge>
                        <span className="font-mono font-semibold truncate">
                          {order.symbol}
                        </span>
                        {order.qty != null && (
                          <span className="text-muted-foreground shrink-0">
                            {order.qty.toLocaleString()} sh
                          </span>
                        )}
                      </div>

                      {/* Right: fill price + status badge */}
                      <div className="flex items-center gap-2 shrink-0">
                        {order.filledAvgPrice != null && (
                          <span className="tabular-nums text-xs text-muted-foreground">
                            {order.filledAvgPrice.toLocaleString("en-US", {
                              style: "currency",
                              currency: "USD",
                            })}
                          </span>
                        )}
                        <Badge
                          variant={
                            isFilled
                              ? "success"
                              : isTerminal
                                ? "destructive"
                                : "default"
                          }
                          className="text-xs"
                        >
                          {order.status.replace(/_/g, " ")}
                        </Badge>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
