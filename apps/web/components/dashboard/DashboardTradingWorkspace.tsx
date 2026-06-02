"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import useSWR, { mutate } from "swr";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { DashboardWatchlistWidget } from "@/components/market/DashboardWatchlistWidget";
import { SymbolSearch } from "@/components/market/SymbolSearch";
import { type Bar } from "@/lib/market-data/types";
import { type ChartRange } from "@/components/market/CandlestickChart";
import { OrderBlotter } from "@/components/trading/OrderBlotter";
import { OrderTicket } from "@/components/trading/OrderTicket";
import { cn } from "@/lib/utils";

const CandlestickChart = dynamic(
  () =>
    import("@/components/market/CandlestickChart").then(
      (mod) => mod.CandlestickChart,
    ),
  { ssr: false, loading: () => <Skeleton className="h-[320px] w-full" /> },
);

const RANGE_TO_INTERVAL: Record<ChartRange, string> = {
  "1d": "5m",
  "5d": "15m",
  "1mo": "1d",
  "3mo": "1d",
  "6mo": "1d",
  "1y": "1d",
  "2y": "1wk",
};

const fetcher = (url: string) => fetch(url).then((r) => r.json());

interface Position {
  id: string;
  symbol: string;
}

interface WatchlistSummary {
  id: string;
  name: string;
}

interface DashboardPortfolioSummary {
  cashBalance: number;
  equity: number;
  dailyPnl: number;
}

interface DashboardTradingWorkspaceProps {
  portfolio: DashboardPortfolioSummary;
}

function fmtCurrency(val: number): string {
  return val.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  });
}

export function DashboardTradingWorkspace({
  portfolio,
}: DashboardTradingWorkspaceProps) {
  const [selectedSymbol, setSelectedSymbol] = React.useState<string | null>(
    null,
  );
  const [range, setRange] = React.useState<ChartRange>("1y");
  const [ticketOpen, setTicketOpen] = React.useState(false);
  const [ticketSymbol, setTicketSymbol] = React.useState<string | undefined>();
  const [addSymbolOpen, setAddSymbolOpen] = React.useState(false);
  const [addingSymbol, setAddingSymbol] = React.useState<string | null>(null);

  const { data: positionsData, isLoading: positionsLoading } = useSWR<{
    positions: Position[];
  }>("/api/v1/positions", fetcher, { refreshInterval: 5000 });

  const { data: watchlistsData } = useSWR<{
    watchlists: WatchlistSummary[];
  }>("/api/v1/watchlists", fetcher, { refreshInterval: 60_000 });

  const positions = positionsData?.positions ?? [];
  const defaultWatchlist = watchlistsData?.watchlists?.[0] ?? null;

  React.useEffect(() => {
    if (positions.length === 0) {
      setSelectedSymbol(null);
      return;
    }

    const selectedStillExists = positions.some(
      (position) => position.symbol === selectedSymbol,
    );
    if (!selectedStillExists) {
      setSelectedSymbol(positions[0].symbol);
    }
  }, [positions, selectedSymbol]);

  const interval = RANGE_TO_INTERVAL[range];
  const barsKey = selectedSymbol
    ? `/api/v1/market/bars/${encodeURIComponent(
        selectedSymbol,
      )}?interval=${interval}&range=${range}`
    : null;

  const { data: barsData, isLoading: barsLoading } = useSWR<{
    bars: Bar[];
  }>(barsKey, fetcher, { revalidateOnFocus: false });

  const bars = barsData?.bars ?? [];

  function openOrderTicket(symbol?: string | null) {
    setTicketSymbol(symbol ?? selectedSymbol ?? undefined);
    setTicketOpen(true);
  }

  function handleOrderPlaced() {
    mutate("/api/v1/positions");
    if (!selectedSymbol) return;

    const encodedSymbol = encodeURIComponent(selectedSymbol);
    mutate(`/api/v1/orders?status=open&symbol=${encodedSymbol}`);
    mutate(`/api/v1/orders?limit=100&symbol=${encodedSymbol}`);
  }

  async function handleAddSymbol(symbol: string) {
    if (!defaultWatchlist) {
      toast.error("Create a watchlist before adding symbols");
      return;
    }

    setAddingSymbol(symbol);
    try {
      const res = await fetch(`/api/v1/watchlists/${defaultWatchlist.id}/symbols`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol }),
      });

      if (res.status === 409) {
        toast.info(`${symbol} is already in this watchlist`);
        setAddSymbolOpen(false);
        return;
      }

      if (!res.ok) throw new Error("Failed to add symbol");

      await Promise.all([
        mutate("/api/v1/watchlists"),
        mutate(`/api/v1/watchlists/${defaultWatchlist.id}`),
      ]);
      toast.success(`${symbol} added to watchlist`);
      setAddSymbolOpen(false);
    } catch {
      toast.error(`Failed to add ${symbol}`);
    } finally {
      setAddingSymbol(null);
    }
  }

  return (
    <>
      <OrderTicket
        open={ticketOpen}
        onOpenChange={setTicketOpen}
        defaultSymbol={ticketSymbol}
        onOrderPlaced={handleOrderPlaced}
      />

      <Dialog open={addSymbolOpen} onOpenChange={setAddSymbolOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Add Symbol</DialogTitle>
          </DialogHeader>
          <div className="py-2">
            <SymbolSearch
              onSelect={handleAddSymbol}
              placeholder="Search symbol..."
            />
            {addingSymbol && (
              <p className="mt-2 text-xs text-muted-foreground">
                Adding {addingSymbol}...
              </p>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <div className="flex min-h-[calc(100svh-8rem)] flex-col border bg-background">
        <section className="grid h-[390px] shrink-0 border-b lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="flex min-h-0 flex-col border-r">
            <div className="flex min-h-0 flex-1 items-center justify-center p-3">
              {!selectedSymbol ? (
                <div className="text-center text-sm text-muted-foreground">
                  {positionsLoading
                    ? "Loading positions..."
                    : "No open positions to chart"}
                </div>
              ) : barsLoading && bars.length === 0 ? (
                <Skeleton className="h-[320px] w-full" />
              ) : (
                <div className="w-full">
                  <CandlestickChart
                    bars={bars}
                    symbol={selectedSymbol}
                    height={300}
                    selectedRange={range}
                    onRangeChange={setRange}
                  />
                </div>
              )}
            </div>

            <div
              role="tablist"
              aria-label="Open positions"
              className="flex h-10 items-end gap-0 border-t bg-muted/30 px-0"
            >
              {positionsLoading ? (
                <>
                  <Skeleton className="ml-0 h-8 w-24 rounded-b-none" />
                  <Skeleton className="h-8 w-24 rounded-b-none" />
                </>
              ) : positions.length === 0 ? (
                <span className="px-4 pb-2 text-xs text-muted-foreground">
                  No position tabs
                </span>
              ) : (
                positions.map((position) => {
                  const active = position.symbol === selectedSymbol;

                  return (
                    <button
                      key={position.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setSelectedSymbol(position.symbol)}
                      className={cn(
                        "h-8 min-w-24 rounded-t-md border border-b-0 px-4 text-xs font-medium transition-colors",
                        active
                          ? "bg-background text-foreground"
                          : "bg-muted text-muted-foreground hover:bg-background/80 hover:text-foreground",
                      )}
                    >
                      {position.symbol}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <aside className="flex min-h-0 flex-col">
            <div className="flex min-h-0 flex-1 flex-col p-4">
              <div className="mb-4 flex items-center justify-between gap-3">
                <h2 className="text-xl font-medium">Market Watch</h2>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 shrink-0"
                  onClick={() => setAddSymbolOpen(true)}
                >
                  <Plus className="size-4" />
                  Add Symbol
                </Button>
              </div>
              <DashboardWatchlistWidget className="min-h-0 flex-1 overflow-auto" />
            </div>
          </aside>
        </section>

        <section className="min-h-[230px] flex-1 border-b p-1">
          <OrderBlotter
            symbol={selectedSymbol}
            onPlaceOrder={openOrderTicket}
          />
        </section>

        <footer className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-4 text-sm">
          <span>Cash Balance: {fmtCurrency(portfolio.cashBalance)}</span>
          <span>Equity: {fmtCurrency(portfolio.equity)}</span>
          <span>Today&apos;s P&amp;L: {fmtCurrency(portfolio.dailyPnl)}</span>
        </footer>
      </div>
    </>
  );
}
