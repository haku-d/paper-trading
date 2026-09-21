"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import useSWR from "swr";
import { toast } from "sonner";
import { Plus, BookmarkPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogClose,
} from "@/components/ui/dialog";
import { type Quote, type Bar, type BarMeta, type WatchlistSummary } from "@/lib/market-data/types";
import { type ChartRange } from "@/components/market/CandlestickChart";
import { cn } from "@/lib/utils";
import { useChartSettings, type ChartSettings } from "@/hooks/use-chart-settings";

const MARKETS_CHART_SETTINGS_KEY = "chart-settings:markets";
const MARKETS_AVAILABLE_RANGES: readonly ChartRange[] = [
  "1h",
  "1d",
  "5d",
  "1mo",
  "3mo",
  "ytd",
  "6mo",
  "1y",
  "2y",
];
const MARKETS_AVAILABLE_INTERVALS: readonly string[] = [
  "1m",
  "2m",
  "5m",
  "15m",
  "30m",
  "60m",
  "90m",
  "1h",
  "1d",
  "5d",
  "1wk",
  "1mo",
  "3mo",
];

// Dynamic import to avoid SSR issues with lightweight-charts
const CandlestickChart = dynamic(
  () =>
    import("@/components/market/CandlestickChart").then(
      (mod) => mod.CandlestickChart
    ),
  { ssr: false, loading: () => <Skeleton className="h-110 w-full" /> }
);

const RANGE_TO_INTERVAL: Record<ChartRange, string> = {
  "1h": "1m",
  "1d": "5m",
  "5d": "1h",
  "1mo": "30m",
  "3mo": "1d",
  "ytd": "1d",
  "6mo": "1d",
  "1y": "1d",
  "2y": "1wk",
};

function getMarketDataRange(range: ChartRange) {
  return range === "1h" ? "1d" : range;
}

const DEFAULT_MARKETS_CHART_SETTINGS: ChartSettings = {
  selectedRange: "1y",
  selectedInterval: RANGE_TO_INTERVAL["1y"],
  showVolume: true,
  showMovingAverage: true,
  showCandlePatterns: false,
  showContinuationCandlePatterns: false,
  enabledCandlePatternIds: [],
  movingAveragePeriods: [20],
};

const fetcher = (url: string) => fetch(url).then((r) => r.json());

function formatPrice(price: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(price);
}

function formatLargeNumber(n: number): string {
  if (n >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(2)}K`;
  return `$${n}`;
}

function formatVolume(volume: number): string {
  if (volume >= 1e9) return `${(volume / 1e9).toFixed(2)}B`;
  if (volume >= 1e6) return `${(volume / 1e6).toFixed(2)}M`;
  if (volume >= 1e3) return `${(volume / 1e3).toFixed(2)}K`;
  return volume.toString();
}

interface StatItemProps {
  label: string;
  value: React.ReactNode;
}

function StatItem({ label, value }: StatItemProps) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-sm font-medium">{value ?? "—"}</span>
    </div>
  );
}

interface AddToWatchlistDialogProps {
  symbol: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function AddToWatchlistDialog({
  symbol,
  open,
  onOpenChange,
}: AddToWatchlistDialogProps) {
  const { data } = useSWR<{ watchlists: WatchlistSummary[] }>(
    open ? "/api/v1/watchlists" : null,
    fetcher
  );
  const watchlists = data?.watchlists ?? [];
  const [adding, setAdding] = React.useState<string | null>(null);

  async function handleAdd(watchlistId: string, watchlistName: string) {
    setAdding(watchlistId);
    try {
      const res = await fetch(`/api/v1/watchlists/${watchlistId}/symbols`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol }),
      });
      if (!res.ok) throw new Error("Failed");
      toast.success(`${symbol} added to "${watchlistName}"`);
      onOpenChange(false);
    } catch {
      toast.error(`Failed to add ${symbol}`);
    } finally {
      setAdding(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Add {symbol} to Watchlist</DialogTitle>
        </DialogHeader>
        <div className="py-2 space-y-1">
          {watchlists.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">
              No watchlists found. Create one on the Markets page.
            </p>
          ) : (
            watchlists.map((wl) => (
              <button
                key={wl.id}
                type="button"
                disabled={adding === wl.id}
                onClick={() => handleAdd(wl.id, wl.name)}
                className="flex w-full items-center justify-between rounded-md px-3 py-2 hover:bg-accent transition-colors text-sm"
              >
                <span className="font-medium">{wl.name}</span>
                <span className="text-xs text-muted-foreground">
                  {wl.symbolCount} symbol{wl.symbolCount !== 1 ? "s" : ""}
                </span>
              </button>
            ))
          )}
        </div>
        <DialogClose asChild>
          <Button variant="outline" size="sm" className="w-full">
            Cancel
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}

interface SymbolDetailClientProps {
  symbol: string;
  initialQuote: Quote | null;
}

export function SymbolDetailClient({
  symbol,
  initialQuote,
}: SymbolDetailClientProps) {
  const { settings: chartSettings, updateSettings: updateChartSettings } = useChartSettings({
    storageKey: MARKETS_CHART_SETTINGS_KEY,
    defaults: DEFAULT_MARKETS_CHART_SETTINGS,
    availableRanges: MARKETS_AVAILABLE_RANGES,
    availableIntervals: MARKETS_AVAILABLE_INTERVALS,
  });
  const range = chartSettings.selectedRange;
  const setRange = (nextRange: ChartRange) => {
    updateChartSettings({ selectedRange: nextRange, selectedInterval: RANGE_TO_INTERVAL[nextRange] });
  };
  const [watchlistOpen, setWatchlistOpen] = React.useState(false);

  const interval = RANGE_TO_INTERVAL[range];
  const marketDataRange = getMarketDataRange(range);

  const { data: barsData, isLoading: barsLoading } = useSWR<{
    bars: Bar[];
    meta: BarMeta;
  }>(
    `/api/v1/market/bars/${symbol}?interval=${interval}&range=${marketDataRange}`,
    fetcher,
    { revalidateOnFocus: false }
  );

  const bars = barsData?.bars ?? [];
  const quote = initialQuote;

  const isPositive = quote ? quote.change >= 0 : true;
  const changeColor = isPositive
    ? "text-green-600 dark:text-green-400"
    : "text-red-600 dark:text-red-400";

  return (
    <div className="space-y-6">
      {/* Price header */}
      {quote && (
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-baseline gap-3">
              <span className="text-3xl font-bold">
                {formatPrice(quote.price, quote.currency)}
              </span>
              <span className={cn("text-lg font-semibold", changeColor)}>
                {quote.change >= 0 ? "+" : ""}
                {quote.change.toFixed(2)}
              </span>
              <span className={cn("text-base font-medium", changeColor)}>
                ({quote.changePercent >= 0 ? "+" : ""}
                {quote.changePercent.toFixed(2)}%)
              </span>
            </div>

            {/* Extended-hours price */}
            {quote.marketState === "PRE" && quote.preMarketPrice && (
              <p className="text-sm text-muted-foreground">
                Pre-Market:{" "}
                <span className="font-medium text-foreground">
                  {formatPrice(quote.preMarketPrice, quote.currency)}
                </span>
                {quote.preMarketChangePercent !== null &&
                  quote.preMarketChangePercent !== undefined && (
                    <span
                      className={cn(
                        "ml-1",
                        quote.preMarketChangePercent >= 0
                          ? "text-green-600 dark:text-green-400"
                          : "text-red-600 dark:text-red-400"
                      )}
                    >
                      ({quote.preMarketChangePercent >= 0 ? "+" : ""}
                      {quote.preMarketChangePercent.toFixed(2)}%)
                    </span>
                  )}
              </p>
            )}
            {(quote.marketState === "POST" || quote.marketState === "POSTPOST") &&
              quote.postMarketPrice && (
                <p className="text-sm text-muted-foreground">
                  After-Hours:{" "}
                  <span className="font-medium text-foreground">
                    {formatPrice(quote.postMarketPrice, quote.currency)}
                  </span>
                  {quote.postMarketChangePercent !== null &&
                    quote.postMarketChangePercent !== undefined && (
                      <span
                        className={cn(
                          "ml-1",
                          quote.postMarketChangePercent >= 0
                            ? "text-green-600 dark:text-green-400"
                            : "text-red-600 dark:text-red-400"
                        )}
                      >
                        ({quote.postMarketChangePercent >= 0 ? "+" : ""}
                        {quote.postMarketChangePercent.toFixed(2)}%)
                      </span>
                    )}
                </p>
              )}
          </div>

          {/* Add to watchlist */}
          <Button
            variant="outline"
            size="sm"
            onClick={() => setWatchlistOpen(true)}
            className="shrink-0"
          >
            <BookmarkPlus className="size-4 mr-1.5" />
            Add to Watchlist
          </Button>
        </div>
      )}

      {/* Candlestick chart */}
      <div>
        {barsLoading && bars.length === 0 ? (
          <div className="space-y-2">
            <div className="flex gap-1">
              {["1D", "5D", "1M", "3M", "6M", "1Y", "2Y"].map((l) => (
                <Skeleton key={l} className="h-7 w-10" />
              ))}
            </div>
            <Skeleton className="h-100 w-full rounded-lg" />
          </div>
        ) : (
          <CandlestickChart
            bars={bars}
            symbol={symbol}
            interval={interval}
            currency={quote?.currency}
            selectedRange={range}
            showVolume={chartSettings.showVolume}
            showMovingAverage={chartSettings.showMovingAverage}
            showCandlePatterns={chartSettings.showCandlePatterns}
            showContinuationCandlePatterns={chartSettings.showContinuationCandlePatterns}
            enabledCandlePatternIds={chartSettings.enabledCandlePatternIds}
            movingAveragePeriods={chartSettings.movingAveragePeriods}
            onRangeChange={setRange}
            onShowVolumeChange={(value) => updateChartSettings({ showVolume: value })}
            onShowMovingAverageChange={(value) => updateChartSettings({ showMovingAverage: value })}
            onShowCandlePatternsChange={(value) => updateChartSettings({ showCandlePatterns: value })}
            onShowContinuationCandlePatternsChange={(value) =>
              updateChartSettings({ showContinuationCandlePatterns: value })
            }
            onEnabledCandlePatternIdsChange={(ids) => updateChartSettings({ enabledCandlePatternIds: ids })}
            onMovingAveragePeriodsChange={(periods) => updateChartSettings({ movingAveragePeriods: periods })}
          />
        )}
      </div>

      {/* Stats grid */}
      {quote && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 p-4 rounded-lg border bg-card">
          <StatItem label="Open" value={formatPrice(quote.open, quote.currency)} />
          <StatItem label="High" value={formatPrice(quote.high, quote.currency)} />
          <StatItem label="Low" value={formatPrice(quote.low, quote.currency)} />
          <StatItem
            label="Volume"
            value={formatVolume(quote.volume)}
          />
          <StatItem
            label="Avg Volume"
            value={quote.avgVolume ? formatVolume(quote.avgVolume) : "—"}
          />
          <StatItem
            label="Market Cap"
            value={quote.marketCap ? formatLargeNumber(quote.marketCap) : "—"}
          />
          <StatItem
            label="P/E Ratio"
            value={
              quote.peRatio != null ? quote.peRatio.toFixed(2) : "—"
            }
          />
          <StatItem
            label="52W High"
            value={
              quote.fiftyTwoWeekHigh
                ? formatPrice(quote.fiftyTwoWeekHigh, quote.currency)
                : "—"
            }
          />
          <StatItem
            label="52W Low"
            value={
              quote.fiftyTwoWeekLow
                ? formatPrice(quote.fiftyTwoWeekLow, quote.currency)
                : "—"
            }
          />
          <StatItem
            label="Prev Close"
            value={formatPrice(quote.previousClose, quote.currency)}
          />
          <StatItem label="Exchange" value={quote.exchangeName || quote.exchange} />
          <StatItem label="Currency" value={quote.currency} />
        </div>
      )}

      <AddToWatchlistDialog
        symbol={symbol}
        open={watchlistOpen}
        onOpenChange={setWatchlistOpen}
      />
    </div>
  );
}
