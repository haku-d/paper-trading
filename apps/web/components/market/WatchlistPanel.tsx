"use client";

import * as React from "react";
import useSWR from "swr";
import { toast } from "sonner";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SymbolSearch } from "./SymbolSearch";
import { QuoteRow } from "./QuoteRow";
import { type WatchlistDetail, type Quote } from "@/lib/market-data/types";
import { cn } from "@/lib/utils";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

interface WatchlistPanelProps {
  watchlistId: string;
  selectedSymbol?: string | null;
  onSymbolSelect?: (symbol: string | null) => void;
  className?: string;
}

export function WatchlistPanel({
  watchlistId,
  selectedSymbol = null,
  onSymbolSelect,
  className,
}: WatchlistPanelProps) {
  const { data, isLoading, mutate } = useSWR<{ watchlist: WatchlistDetail }>(
    `/api/v1/watchlists/${watchlistId}`,
    fetcher,
    { refreshInterval: 30_000 }
  );

  const [quotes, setQuotes] = React.useState<Record<string, Quote>>({});
  const [addingSymbol, setAddingSymbol] = React.useState(false);

  const watchlist = data?.watchlist;
  const symbols = watchlist?.items.map((i) => i.symbol) ?? [];

  React.useEffect(() => {
    if (!watchlist || !selectedSymbol || symbols.includes(selectedSymbol)) return;
    onSymbolSelect?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchlist, selectedSymbol, symbols.join(",")]);

  // SSE for live price updates
  React.useEffect(() => {
    if (!symbols.length) return;

    const url = `/api/v1/market/stream?symbols=${symbols.join(",")}`;
    const es = new EventSource(url);

    es.onmessage = (e) => {
      try {
        const { type, data: quoteData } = JSON.parse(e.data);
        if (type === "quote") {
          setQuotes((prev) => ({ ...prev, [quoteData.symbol]: quoteData }));
        }
      } catch {
        // Ignore malformed messages
      }
    };

    es.onerror = () => {
      // EventSource will automatically reconnect
    };

    return () => es.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbols.join(",")]);

  async function handleAddSymbol(symbol: string) {
    if (symbols.includes(symbol)) {
      toast.info(`${symbol} is already in this watchlist`);
      return;
    }

    setAddingSymbol(true);
    try {
      const res = await fetch(`/api/v1/watchlists/${watchlistId}/symbols`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol }),
      });

      if (!res.ok) throw new Error("Failed to add symbol");

      await mutate();
      toast.success(`${symbol} added to watchlist`);
    } catch {
      toast.error(`Failed to add ${symbol}`);
    } finally {
      setAddingSymbol(false);
    }
  }

  async function handleRemoveSymbol(symbol: string) {
    try {
      const res = await fetch(
        `/api/v1/watchlists/${watchlistId}/symbols/${symbol}`,
        { method: "DELETE" }
      );

      if (!res.ok) throw new Error("Failed to remove symbol");

      // Optimistically update
      await mutate(
        (prev) => {
          if (!prev?.watchlist) return prev;
          return {
            watchlist: {
              ...prev.watchlist,
              items: prev.watchlist.items.filter((i) => i.symbol !== symbol),
            },
          };
        },
        { revalidate: false }
      );

      setQuotes((prev) => {
        const next = { ...prev };
        delete next[symbol];
        return next;
      });

      if (selectedSymbol === symbol) {
        onSymbolSelect?.(null);
      }

      toast.success(`${symbol} removed from watchlist`);
    } catch {
      toast.error(`Failed to remove ${symbol}`);
    }
  }

  if (isLoading) {
    return (
      <div className={cn("flex flex-col gap-2 p-3", className)}>
        <Skeleton className="h-9 w-full" />
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col h-full", className)}>
      {/* Search to add symbols */}
      <div className="p-3 border-b">
        <SymbolSearch
          onSelect={(symbol) => handleAddSymbol(symbol)}
          placeholder="Add symbol..."
        />
        {addingSymbol && (
          <p className="text-xs text-muted-foreground mt-1">Adding...</p>
        )}
      </div>

      {/* Symbol list */}
      <ScrollArea className="flex-1">
        <div className="p-2">
          {!symbols.length ? (
            <div className="py-8 text-center text-sm text-muted-foreground">
              <p>No symbols yet.</p>
              <p className="mt-1">Search above to add symbols.</p>
            </div>
          ) : (
            <div role="table" className="flex flex-col gap-0.5">
              {/* Column headers */}
              <div className="flex items-center justify-between gap-2 px-2 py-1 text-xs text-muted-foreground">
                <span className="flex-1">Symbol</span>
                <span className="w-16 text-right">Last</span>
                <span className="w-16 text-right">Chg</span>
                <span className="w-16 text-right">Chg%</span>
                {/* spacer for remove button */}
                <span className="w-4" />
              </div>
              {symbols.map((symbol) => (
                <QuoteRow
                  key={symbol}
                  symbol={symbol}
                  quote={quotes[symbol] ?? null}
                  selected={selectedSymbol === symbol}
                  onClick={onSymbolSelect ?? undefined}
                  onRemove={handleRemoveSymbol}
                />
              ))}
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
