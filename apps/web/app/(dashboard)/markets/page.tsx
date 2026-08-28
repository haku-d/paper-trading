"use client";

import * as React from "react";
import useSWR from "swr";
import { ExternalLink } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { MarketClock } from "@/components/market/MarketClock";
import { WatchlistManager } from "@/components/market/WatchlistManager";
import { type NewsItem } from "@/lib/market-data/types";

const fetcher = async (url: string) => {
  const response = await fetch(url);
  const data = await response.json();

  if (!response.ok) {
    throw new Error(data?.error ?? "Failed to fetch data");
  }

  return data;
};

function formatPublishedAt(value: string): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "";
  }

  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function SymbolNews({ symbol }: { symbol: string | null }) {
  const { data, isLoading, error } = useSWR<{ news: NewsItem[] }>(
    symbol
      ? `/api/v1/market/news?symbol=${encodeURIComponent(symbol)}&limit=10`
      : null,
    fetcher,
    { refreshInterval: 5 * 60_000 },
  );

  const news = data?.news ?? [];

  return (
    <Card className="h-full flex flex-col py-0 overflow-hidden">
      <CardHeader className="border-b py-3">
        <CardTitle className="text-base">Latest News</CardTitle>
        <p className="text-sm text-muted-foreground">
          {symbol
            ? `News related to ${symbol}`
            : "Select a watchlist symbol to load related news."}
        </p>
      </CardHeader>
      <CardContent className="flex-1 min-h-0 p-0">
        {!symbol ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
            Choose a symbol from your watchlist.
          </div>
        ) : isLoading ? (
          <div className="space-y-3 p-4" aria-label="Loading news" aria-busy="true">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="space-y-2">
                <Skeleton className="h-4 w-5/6" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
            Failed to load news for {symbol}.
          </div>
        ) : news.length === 0 ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
            No recent news found for {symbol}.
          </div>
        ) : (
          <ScrollArea className="h-full">
            <div className="divide-y">
              {news.map((item) => (
                <a
                  key={item.uuid}
                  href={item.link}
                  target="_blank"
                  rel="noreferrer"
                  className="group block p-4 transition-colors hover:bg-accent hover:text-accent-foreground"
                >
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="text-sm font-medium leading-5 group-hover:underline">
                      {item.title}
                    </h2>
                    <ExternalLink className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {[item.publisher, formatPublishedAt(item.publishedAt)]
                      .filter(Boolean)
                      .join(" • ")}
                  </p>
                </a>
              ))}
            </div>
          </ScrollArea>
        )}
      </CardContent>
    </Card>
  );
}

export default function MarketsPage() {
  const [selectedSymbol, setSelectedSymbol] = React.useState<string | null>(null);

  return (
    <div className="space-y-6 h-full flex flex-col">
      {/* Header */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Markets</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Live market data, watchlists, and symbol news
          </p>
        </div>
        <MarketClock />
      </div>

      {/* Main grid */}
      <div className="flex flex-col gap-6 flex-1 min-h-0 lg:flex-row">
        {/* Watchlist manager */}
        <div className="w-full shrink-0 lg:w-100">
          <Card className="h-full flex flex-col py-0 overflow-hidden">
            <WatchlistManager
              selectedSymbol={selectedSymbol}
              onSymbolSelect={setSelectedSymbol}
            />
          </Card>
        </div>

        {/* Selected symbol news */}
        <div className="flex-1 min-w-0">
          <SymbolNews symbol={selectedSymbol} />
        </div>
      </div>
    </div>
  );
}
