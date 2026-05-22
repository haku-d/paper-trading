"use client";

import * as React from "react";
import useSWR from "swr";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { QuoteRow } from "./QuoteRow";
import { type WatchlistSummary, type WatchlistDetail, type Quote } from "@/lib/market-data/types";
import { cn } from "@/lib/utils";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

const MAX_SYMBOLS = 5;

interface DashboardWatchlistWidgetProps {
  className?: string;
}

export function DashboardWatchlistWidget({ className }: DashboardWatchlistWidgetProps) {
  const { data: listData, isLoading: listLoading } = useSWR<{
    watchlists: WatchlistSummary[];
  }>("/api/v1/watchlists", fetcher, { refreshInterval: 60_000 });

  const defaultWatchlist = listData?.watchlists?.[0] ?? null;

  const { data: detailData, isLoading: detailLoading } = useSWR<{
    watchlist: WatchlistDetail;
  }>(defaultWatchlist ? `/api/v1/watchlists/${defaultWatchlist.id}` : null, fetcher, {
    refreshInterval: 30_000,
  });

  const [quotes, setQuotes] = React.useState<Record<string, Quote>>({});

  const symbols =
    detailData?.watchlist?.items.slice(0, MAX_SYMBOLS).map((i) => i.symbol) ?? [];

  // SSE for live prices
  React.useEffect(() => {
    if (!symbols.length) return;

    const url = `/api/v1/market/stream?symbols=${symbols.join(",")}`;
    const es = new EventSource(url);

    es.onmessage = (e) => {
      try {
        const { type, data } = JSON.parse(e.data);
        if (type === "quote") {
          setQuotes((prev) => ({ ...prev, [data.symbol]: data }));
        }
      } catch {
        // ignore
      }
    };

    return () => es.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbols.join(",")]);

  const isLoading = listLoading || detailLoading;

  if (isLoading) {
    return (
      <div className={cn("space-y-2", className)}>
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    );
  }

  if (!defaultWatchlist) {
    return (
      <div className={cn("space-y-2", className)}>
        <p className="text-sm text-muted-foreground">
          No watchlists yet.{" "}
          <Link href="/markets" className="text-primary hover:underline">
            Create one in Markets
          </Link>
          .
        </p>
      </div>
    );
  }

  if (!symbols.length) {
    return (
      <div className={cn("space-y-2", className)}>
        <p className="text-sm text-muted-foreground">
          "{defaultWatchlist.name}" is empty.{" "}
          <Link href="/markets" className="text-primary hover:underline">
            Add symbols
          </Link>
          .
        </p>
      </div>
    );
  }

  return (
    <div className={cn("space-y-1", className)}>
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs text-muted-foreground font-medium">
          {defaultWatchlist.name}
        </span>
        <Link
          href="/markets"
          className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
        >
          View All
          <ArrowRight className="size-3" />
        </Link>
      </div>

      {symbols.map((symbol) => (
        <QuoteRow
          key={symbol}
          symbol={symbol}
          quote={quotes[symbol] ?? null}
        />
      ))}

      {(detailData?.watchlist?.items?.length ?? 0) > MAX_SYMBOLS && (
        <Link
          href="/markets"
          className="block text-center text-xs text-muted-foreground hover:text-foreground py-1 transition-colors"
        >
          +{(detailData?.watchlist?.items?.length ?? 0) - MAX_SYMBOLS} more symbols
        </Link>
      )}
    </div>
  );
}
