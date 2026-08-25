"use client";

import * as React from "react";
import useSWR from "swr";
import Link from "next/link";
import { ArrowUpRight, ArrowDownRight } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { MarketClock } from "@/components/market/MarketClock";
import { WatchlistManager } from "@/components/market/WatchlistManager";
import { type Quote } from "@/lib/market-data/types";
import { cn } from "@/lib/utils";

const MARKET_MOVERS_SYMBOLS = [
  "AAPL",
  "MSFT",
  "GOOGL",
  "AMZN",
  "TSLA",
  "META",
  "NVDA",
  "JPM",
  "V",
  "WMT",
];

const fetcher = (url: string) => fetch(url).then((r) => r.json());

function formatPrice(price: number): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(price);
}

function formatChangePercent(changePercent: number): string {
  const sign = changePercent >= 0 ? "+" : "";
  return `${sign}${changePercent.toFixed(2)}%`;
}

function MoverRow({ quote }: { quote: Quote }) {
  const isPositive = quote.change >= 0;

  return (
    <Link
      href={`/markets/${quote.symbol}`}
      className="flex items-center justify-between rounded-md px-3 py-2 hover:bg-accent hover:text-accent-foreground transition-colors"
    >
      <div className="flex items-center gap-3 min-w-0">
        <span className="font-semibold text-sm w-12 shrink-0">
          {quote.symbol}
        </span>
        <span className="text-xs text-muted-foreground truncate hidden sm:block">
          {quote.shortName}
        </span>
      </div>
      <div className="flex items-center gap-3 shrink-0">
        <span className="text-sm font-medium">${formatPrice(quote.price)}</span>
        <div
          className={cn(
            "flex items-center gap-0.5 text-xs font-medium w-20 justify-end",
            isPositive
              ? "text-green-600 dark:text-green-400"
              : "text-red-600 dark:text-red-400",
          )}
        >
          {isPositive ? (
            <ArrowUpRight className="size-3.5" />
          ) : (
            <ArrowDownRight className="size-3.5" />
          )}
          {formatChangePercent(quote.changePercent)}
        </div>
      </div>
    </Link>
  );
}

function MarketMovers() {
  const symbolsParam = MARKET_MOVERS_SYMBOLS.join(",");
  const { data, isLoading } = useSWR<{ quotes: Quote[] }>(
    `/api/v1/market/quotes?symbols=${symbolsParam}`,
    fetcher,
    { refreshInterval: 30_000 },
  );

  const quotes = data?.quotes ?? [];
  const sorted = [...quotes].sort((a, b) => b.changePercent - a.changePercent);
  const gainers = sorted.filter((q) => q.changePercent >= 0).slice(0, 5);
  const losers = [...sorted]
    .reverse()
    .filter((q) => q.changePercent < 0)
    .slice(0, 5);

  if (isLoading) {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        {[0, 1].map((i) => (
          <Card key={i}>
            <CardHeader className="pb-3">
              <Skeleton className="h-5 w-24" />
            </CardHeader>
            <CardContent className="space-y-1">
              {Array.from({ length: 5 }).map((_, j) => (
                <Skeleton key={j} className="h-9 w-full" />
              ))}
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  return (
    <div className="grid gap-4 md:grid-cols-2">
      {/* Top Gainers */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <span className="size-2 rounded-full bg-green-500 inline-block" />
            Top Gainers
          </CardTitle>
        </CardHeader>
        <CardContent className="px-3 py-0 pb-3">
          {gainers.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">
              No data
            </p>
          ) : (
            gainers.map((q) => <MoverRow key={q.symbol} quote={q} />)
          )}
        </CardContent>
      </Card>

      {/* Top Losers */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <span className="size-2 rounded-full bg-red-500 inline-block" />
            Top Losers
          </CardTitle>
        </CardHeader>
        <CardContent className="px-3 py-0 pb-3">
          {losers.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">
              No data
            </p>
          ) : (
            losers.map((q) => <MoverRow key={q.symbol} quote={q} />)
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function MarketsPage() {
  return (
    <div className="space-y-6 h-full flex flex-col">
      {/* Header */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Markets</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Live market data and watchlists
          </p>
        </div>
        <MarketClock />
      </div>

      {/* Main grid */}
      <div className="flex gap-6 flex-1 min-h-0">
        {/* Left: Watchlist manager */}
        <div className="w-100 shrink-0">
          <Card className="h-full flex flex-col py-0 overflow-hidden">
            <WatchlistManager />
          </Card>
        </div>

        {/* Right: Market movers */}
        <div className="flex-1 min-w-0">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
                Market Movers
              </h2>
              <Badge variant="outline" className="text-xs">
                {MARKET_MOVERS_SYMBOLS.join(", ")}
              </Badge>
            </div>
            <MarketMovers />
          </div>
        </div>
      </div>
    </div>
  );
}
