"use client";

import * as React from "react";
import useSWR from "swr";
import { ListChecks, RefreshCw, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
  TodayTradesTable,
  type TodayTradesResponse,
} from "./TodayTradesTable";
import { useMarketStream } from "@/hooks/use-market-stream";
import type { Quote } from "@/lib/market-data/types";

const EMPTY_TODAY_TRADES: TodayTradesResponse["trades"] = [];

const fetcher = async <T,>(url: string): Promise<T> => {
  const res = await fetch(url);
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error ?? "Request failed");
  return json;
};

function fmtCurrency(value: number | null | undefined): string {
  if (value == null || Number.isNaN(Number(value))) return "—";
  return Number(value).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
}

export function TodayTradesWindow() {
  const { data: tradesData, isLoading, mutate, isValidating } = useSWR<TodayTradesResponse>(
    "/api/v1/engine/trades/today",
    fetcher,
    { refreshInterval: 5000 },
  );
  const { data: profileData } = useSWR<{ user: { timezone: string | null } }>(
    "/api/v1/auth/me",
    fetcher,
    { refreshInterval: 60_000 },
  );

  const trades = tradesData?.trades ?? EMPTY_TODAY_TRADES;
  const summary = tradesData?.summary ?? {
    total: 0,
    holding: 0,
    wins: 0,
    losses: 0,
    winRate: 0,
    totalPnl: "0",
  };
  const userTimeZone = profileData?.user.timezone ?? null;
  const refreshing = isLoading || isValidating;

  // Live marks for every symbol represented in the pop-out window's trades
  // streamed via SSE/WebSocket (with flash on tick) so just-closed positions
  // keep ticking alongside open ones. When no trades are visible we skip the
  // subscription entirely.
  const subscribedSymbols = React.useMemo(
    () => Array.from(new Set(trades.map((trade) => trade.symbol))),
    [trades],
  );
  const [currentQuotes, setCurrentQuotes] = React.useState<Record<string, Quote>>({});
  React.useEffect(() => {
    setCurrentQuotes((prev) => {
      const next: Record<string, Quote> = {};
      for (const symbol of subscribedSymbols) {
        if (prev[symbol]) next[symbol] = prev[symbol];
      }

      if (Object.keys(prev).length === Object.keys(next).length) return prev;
      return next;
    });
  }, [subscribedSymbols]);
  useMarketStream({
    symbols: subscribedSymbols,
    enabled: subscribedSymbols.length > 0,
    onQuote: (quote) => {
      setCurrentQuotes((prev) => ({ ...prev, [quote.symbol]: quote }));
    },
  });

  function handleRefresh() {
    void mutate();
  }

  function handleClose() {
    window.close();
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto flex max-w-7xl flex-col gap-4 p-4">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ListChecks className="size-5 text-muted-foreground" />
              <h1 className="truncate text-xl font-semibold tracking-tight">Today’s trades</h1>
              <Badge variant="outline" className="ml-1">Live</Badge>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              Episodes opened or closed since midnight, server time. Refreshes every 5 seconds.
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button size="sm" variant="outline" onClick={handleRefresh} disabled={refreshing}>
              <RefreshCw className={cn("size-4", refreshing && "animate-spin")} />
              Refresh
            </Button>
            <Button size="sm" variant="ghost" onClick={handleClose} aria-label="Close window">
              <X className="size-4" />
              Close
            </Button>
          </div>
        </header>

        <div className="flex flex-wrap gap-2">
          <Badge variant="secondary">{summary.total} total</Badge>
          <Badge variant="outline">{summary.holding} holding</Badge>
          <Badge variant="success">{summary.wins} win</Badge>
          <Badge variant="destructive">{summary.losses} lose</Badge>
          <Badge variant={Number(summary.totalPnl) >= 0 ? "success" : "destructive"}>
            {`P&L ${fmtCurrency(Number(summary.totalPnl))}`}
          </Badge>
        </div>

        <Card className="gap-0 py-0">
          <CardContent className="p-3">
            <TodayTradesTable
              trades={trades}
              loading={isLoading}
              userTimeZone={userTimeZone}
              currentQuotes={currentQuotes}
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}