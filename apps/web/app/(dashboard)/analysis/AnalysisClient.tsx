"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { toast } from "sonner";
import { AlertCircle, BarChart2, GripHorizontal, Loader2, Plus, Star } from "lucide-react";
import { AnalysisNewsList } from "@/components/analysis/AnalysisNewsList";
import { AnalysisResultCard } from "@/components/analysis/AnalysisResultCard";
import { EntryPlanner } from "@/components/analysis/EntryPlanner";
import { SymbolSearch } from "@/components/market/SymbolSearch";
import { OrderBlotter } from "@/components/trading/OrderBlotter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import {
  type Bar,
  type BarMeta,
  type NewsItem,
  type Quote,
  type WatchlistDetail,
  type WatchlistSummary,
} from "@/lib/market-data/types";
import { type ChartRange } from "@/components/market/CandlestickChart";
import { calculateAtrRiskReward, calculateRiskReward, type RiskRewardCalculation } from "@/lib/analysis/risk-reward";
import { calculateTechnicalFeatures } from "@/lib/trading-engine/rules-analysis";
import { type AnalyzeStockResponse, type AnalyzeStockSuccess } from "@/lib/analysis/types";

const CandlestickChart = dynamic(
  () =>
    import("@/components/market/CandlestickChart").then(
      (mod) => mod.CandlestickChart,
    ),
  { ssr: false, loading: () => <Skeleton className="h-96 w-full rounded-lg" /> },
);

const ANALYSIS_RANGES = ["1h", "1d", "5d", "1mo", "3mo", "ytd"] as const satisfies readonly ChartRange[];
type AnalysisChartRange = (typeof ANALYSIS_RANGES)[number];
const ANALYSIS_INTERVALS = [
  { label: "1m", value: "1m" },
  { label: "2m", value: "2m" },
  { label: "5m", value: "5m" },
  { label: "15m", value: "15m" },
  { label: "30m", value: "30m" },
  { label: "60m", value: "60m" },
  { label: "90m", value: "90m" },
  { label: "1h", value: "1h" },
  { label: "1d", value: "1d" },
  { label: "5d", value: "5d" },
  { label: "1wk", value: "1wk" },
  { label: "1mo", value: "1mo" },
  { label: "3mo", value: "3mo" },
] as const;

type AnalysisChartInterval = (typeof ANALYSIS_INTERVALS)[number]["value"];

const ANALYSIS_RANGE_TO_INTERVAL = {
  "1h": "1m",
  "1d": "5m",
  "5d": "1h",
  "1mo": "30m",
  "3mo": "1d",
  "ytd": "1d",
} as const satisfies Record<AnalysisChartRange, AnalysisChartInterval>;
const ANALYSIS_RANGE_TO_INTERVALS = {
  "1h": ["1m", "2m", "5m", "15m", "30m", "60m", "90m", "1h"],
  "1d": ["1m", "2m", "5m", "15m", "30m", "60m", "90m", "1h"],
  "5d": ["1m", "2m", "5m", "15m", "30m", "60m", "90m", "1h", "1d"],
  "1mo": ["15m", "30m", "60m", "90m", "1h", "1d", "5d", "1wk"],
  "3mo": ["1d", "5d", "1wk", "1mo"],
  "ytd": ["1d", "5d", "1wk", "1mo", "3mo"],
} as const satisfies Record<AnalysisChartRange, readonly AnalysisChartInterval[]>;
const ORDERS_PANEL_DEFAULT_HEIGHT = 260;
const ORDERS_PANEL_MIN_HEIGHT = 16;
const ORDERS_PANEL_MAX_HEIGHT = 460;

const fetcher = async (url: string) => {
  const response = await fetch(url);
  const data = await response.json();

  if (!response.ok) {
    throw new Error(data?.error ?? "Failed to fetch data");
  }

  return data;
};

interface AnalysisClientProps {
  initialSymbol: string | null;
}

interface AnalysisErrorState {
  message: string;
  settingsUrl?: string;
}

interface DailyOhlc {
  open?: number;
  high?: number;
  low?: number;
  close?: number;
}

function normalizeCurrency(currency: string | null | undefined): string {
  const normalizedCurrency = currency?.trim().toUpperCase();
  return normalizedCurrency || "USD";
}

function formatPrice(value: number, currency?: string | null): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: normalizeCurrency(currency),
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function hasValidMarketPrice(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function formatMarketPrice(value: number | null | undefined, currency = "USD"): string {
  return hasValidMarketPrice(value) ? formatPrice(value, currency) : "—";
}

function formatOhlcValue(value: number | null | undefined): string {
  return hasValidMarketPrice(value) ? value.toFixed(2) : "—";
}

function formatQuoteDocumentTitle(symbol: string, quote: Quote): string {
  const direction = quote.changePercent > 0 ? "▲" : quote.changePercent < 0 ? "▼" : "";
  const percentChange = Math.abs(quote.changePercent).toFixed(2);

  return `${symbol} ${formatMarketPrice(quote.price, quote.currency)} (${direction}${percentChange}%)`;
}

function calculateDailyOhlc(bars: Bar[], quote?: Quote): DailyOhlc {
  const validBars = bars.filter(
    (bar) =>
      hasValidMarketPrice(bar.open) &&
      hasValidMarketPrice(bar.high) &&
      hasValidMarketPrice(bar.low) &&
      hasValidMarketPrice(bar.close),
  );
  const currentPrice = hasValidMarketPrice(quote?.price)
    ? quote.price
    : validBars.at(-1)?.close;

  if (validBars.length === 0) {
    return {
      open: quote?.open,
      high: quote?.high,
      low: quote?.low,
      close: currentPrice,
    };
  }

  const intradayHigh = Math.max(...validBars.map((bar) => bar.high));
  const intradayLow = Math.min(...validBars.map((bar) => bar.low));

  return {
    open: validBars[0].open,
    high: hasValidMarketPrice(currentPrice)
      ? Math.max(intradayHigh, currentPrice)
      : intradayHigh,
    low: hasValidMarketPrice(currentPrice)
      ? Math.min(intradayLow, currentPrice)
      : intradayLow,
    close: currentPrice,
  };
}

function isAnalysisRange(range: ChartRange): range is AnalysisChartRange {
  return ANALYSIS_RANGES.includes(range as (typeof ANALYSIS_RANGES)[number]);
}

function clampOrdersPanelHeight(height: number) {
  return Math.min(
    ORDERS_PANEL_MAX_HEIGHT,
    Math.max(ORDERS_PANEL_MIN_HEIGHT, height),
  );
}

function getDefaultAnalysisInterval(range: AnalysisChartRange) {
  return ANALYSIS_RANGE_TO_INTERVAL[range];
}

function getCompatibleAnalysisInterval(
  range: AnalysisChartRange,
  selectedInterval: AnalysisChartInterval,
) {
  return (ANALYSIS_RANGE_TO_INTERVALS[range] as readonly AnalysisChartInterval[]).includes(selectedInterval)
    ? selectedInterval
    : getDefaultAnalysisInterval(range);
}

function getMarketDataRange(range: AnalysisChartRange) {
  return range === "1h" ? "1d" : range;
}

function getVisibleBarsForRange(bars: Bar[], range: AnalysisChartRange) {
  if (range !== "1h" || bars.length === 0) return bars;

  const latestTime = Math.max(...bars.map((bar) => bar.time));
  const oneHourAgo = latestTime - 60 * 60;
  return bars.filter((bar) => bar.time >= oneHourAgo);
}

function EmptyAnalysisState() {
  return (
    <Card className="min-h-96">
      <CardContent className="flex min-h-96 flex-col items-center justify-center gap-3 p-8 text-center">
        <div className="rounded-full border bg-muted p-3">
          <BarChart2 className="size-6 text-muted-foreground" />
        </div>
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">Select a symbol to start</h2>
          <p className="max-w-md text-sm text-muted-foreground">
            Choose a symbol from the watchlist, then review chart context and plan an entry.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

function SymbolHeader({
  symbol,
  quote,
  ohlc,
  isFavorite,
  isRemovingFavorite,
  onRemoveFavorite,
}: {
  symbol: string | null;
  quote?: Quote;
  ohlc?: DailyOhlc;
  isFavorite: boolean;
  isRemovingFavorite: boolean;
  onRemoveFavorite: () => void;
}) {
  const isPositive = quote ? quote.change >= 0 : true;
  const currency = quote?.currency ?? "USD";

  return (
    <header className="flex min-h-18 flex-col justify-center gap-2 border-b px-5 py-3 md:flex-row md:items-center md:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary" className="font-mono">
            {symbol ?? "—"}
          </Badge>
          {symbol && isFavorite ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7 text-amber-500 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-300"
              disabled={isRemovingFavorite}
              onClick={onRemoveFavorite}
              aria-label={`Remove ${symbol} from watchlist`}
              title={`Remove ${symbol} from watchlist`}
            >
              {isRemovingFavorite ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Star className="size-4 fill-current" aria-hidden="true" />
              )}
            </Button>
          ) : null}
        </div>
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {symbol ? <span>O {formatOhlcValue(ohlc?.open)}</span> : null}
          {symbol ? <span>H {formatOhlcValue(ohlc?.high)}</span> : null}
          {symbol ? <span>L {formatOhlcValue(ohlc?.low)}</span> : null}
          {symbol ? <span>C {formatOhlcValue(ohlc?.close)}</span> : null}
        </div>
      </div>

      {quote ? (
        <div className="shrink-0 text-left md:text-right">
          <p className="text-2xl font-semibold tracking-tight">
            {formatMarketPrice(quote.price, quote.currency)}
          </p>
          <p
            className={cn(
              "text-sm font-medium",
              isPositive
                ? "text-green-600 dark:text-green-400"
                : "text-red-600 dark:text-red-400",
            )}
          >
            {quote.change >= 0 ? "+" : ""}
            {quote.change.toFixed(2)} ({quote.changePercent >= 0 ? "+" : ""}
            {quote.changePercent.toFixed(2)}%)
          </p>
        </div>
      ) : null}
    </header>
  );
}

function TradingControls({
  disabled,
  quotePrice,
  atr14,
  onPlannerChange,
}: {
  disabled: boolean;
  quotePrice?: number | null;
  atr14?: number | null;
  onPlannerChange: (calculation: RiskRewardCalculation | null) => void;
}) {
  const [entryPlannerOpen, setEntryPlannerOpen] = React.useState(false);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" disabled={disabled} className="rounded-full px-5">
          Buy
        </Button>
        <Button type="button" size="sm" variant="secondary" disabled={disabled} className="rounded-full px-5">
          Sell
        </Button>
      </div>

      <Dialog open={entryPlannerOpen} onOpenChange={setEntryPlannerOpen}>
        <DialogTrigger asChild>
          <Button type="button" size="sm" variant="outline" disabled={disabled} className="rounded-full px-5">
            Entry planner
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Entry planner</DialogTitle>
            <DialogDescription>
              Estimate stop, target, and risk/reward before requesting AI analysis.
            </DialogDescription>
          </DialogHeader>
          <EntryPlanner
            quotePrice={quotePrice}
            atr14={atr14}
            canAnalyze={!disabled}
            showHeader={false}
            showAnalyzeButton={false}
            className="border-0 bg-transparent p-0 shadow-none"
            contentClassName="px-0"
            onChange={onPlannerChange}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ChartPanel({
  symbol,
  bars,
  quote,
  range,
  interval,
  isLoading,
  error,
  onRangeChange,
  onIntervalChange,
  onHoverBarChange,
}: {
  symbol: string;
  bars: Bar[];
  quote?: Quote;
  range: AnalysisChartRange;
  interval: AnalysisChartInterval;
  isLoading: boolean;
  error?: Error;
  onRangeChange: (range: ChartRange) => void;
  onIntervalChange: (interval: AnalysisChartInterval) => void;
  onHoverBarChange: (bar: Bar | null) => void;
}) {
  if (isLoading && bars.length === 0) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col gap-2 p-5" aria-label="Loading analysis chart" aria-busy="true">
        <Skeleton className="h-8 w-72 max-w-full shrink-0" />
        <Skeleton className="min-h-0 flex-1 rounded-lg" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full min-h-0 w-full p-5">
        <div className="flex min-h-0 w-full flex-1 items-center justify-center gap-2 rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground" role="status">
          <AlertCircle className="size-4" />
          Failed to load chart data for {symbol}.
        </div>
      </div>
    );
  }

  if (bars.length === 0) {
    return (
      <div className="flex h-full min-h-0 w-full p-5">
        <div className="flex min-h-0 w-full flex-1 items-center justify-center rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground" role="status">
          No chart bars returned for {symbol}.
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full p-5">
      <CandlestickChart
        bars={bars}
        symbol={symbol}
        interval={interval}
        currency={quote?.currency}
        height={1}
        autoSize
        selectedRange={range}
        availableRanges={ANALYSIS_RANGES}
        selectedInterval={interval}
        availableIntervals={ANALYSIS_RANGE_TO_INTERVALS[range]}
        showIntervalControls
        onRangeChange={onRangeChange}
        onIntervalChange={(nextInterval) => onIntervalChange(nextInterval as AnalysisChartInterval)}
        onHoverBarChange={onHoverBarChange}
        className="min-h-0 w-full flex-1"
      />
    </div>
  );
}

function OrdersPanel({ symbol }: { symbol: string | null }) {
  return (
    <Card className="flex h-full min-h-0 flex-col overflow-hidden py-0">
      <Tabs defaultValue="pending" className="min-h-0 flex-1 gap-0">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3">
          <TabsList>
            <TabsTrigger value="pending">Pending orders</TabsTrigger>
            <TabsTrigger value="holdings">Holdings</TabsTrigger>
            <TabsTrigger value="history">Order history</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="pending" className="m-0 min-h-0 flex-1 overflow-auto p-4">
          {symbol ? <OrderBlotter symbol={symbol} /> : <OrdersEmptyState>Select a symbol to view orders.</OrdersEmptyState>}
        </TabsContent>
        <TabsContent value="holdings" className="m-0 min-h-0 flex-1 overflow-auto p-8">
          <OrdersEmptyState>Holdings for this symbol will appear here.</OrdersEmptyState>
        </TabsContent>
        <TabsContent value="history" className="m-0 min-h-0 flex-1 overflow-auto p-8">
          <OrdersEmptyState>Order history for this symbol will appear here.</OrdersEmptyState>
        </TabsContent>
      </Tabs>
    </Card>
  );
}

function OrdersEmptyState({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-28 items-center justify-center rounded-lg border border-dashed text-center text-sm text-muted-foreground" role="status">
      {children}
    </div>
  );
}

function WatchlistSidebar({
  selectedSymbol,
  activeWatchlist,
  watchlistData,
  watchlistsLoading,
  watchlistLoading,
  watchlistsError,
  watchlistError,
  mutateWatchlist,
  onSelect,
}: {
  selectedSymbol: string | null;
  activeWatchlist?: WatchlistSummary;
  watchlistData?: { watchlist: WatchlistDetail };
  watchlistsLoading: boolean;
  watchlistLoading: boolean;
  watchlistsError?: Error;
  watchlistError?: Error;
  mutateWatchlist: () => Promise<unknown>;
  onSelect: (symbol: string) => void;
}) {
  const [addSymbolOpen, setAddSymbolOpen] = React.useState(false);
  const [addingSymbol, setAddingSymbol] = React.useState(false);

  const isLoading = watchlistsLoading || watchlistLoading;
  const error = watchlistsError || watchlistError;
  const items = watchlistData?.watchlist.items ?? [];

  async function handleAddSymbol(symbol: string) {
    if (!activeWatchlist || addingSymbol) return;

    const normalizedSymbol = symbol.trim().toUpperCase();
    if (items.some((item) => item.symbol === normalizedSymbol)) {
      toast.info(`${normalizedSymbol} is already in ${activeWatchlist.name}`);
      setAddSymbolOpen(false);
      return;
    }

    setAddingSymbol(true);
    try {
      const response = await fetch(`/api/v1/watchlists/${activeWatchlist.id}/symbols`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: normalizedSymbol }),
      });

      if (!response.ok) {
        throw new Error("Failed to add symbol");
      }

      await mutateWatchlist();
      onSelect(normalizedSymbol);
      setAddSymbolOpen(false);
      toast.success(`${normalizedSymbol} added to ${activeWatchlist.name}`);
    } catch {
      toast.error(`Failed to add ${normalizedSymbol}`);
    } finally {
      setAddingSymbol(false);
    }
  }

  return (
    <>
      <aside className="min-h-0 border-r bg-card/30">
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex items-start justify-between gap-3 border-b px-4 py-3">
            <div className="min-w-0">
              <h2 className="text-base font-semibold tracking-tight">Watchlist</h2>
              <p className="truncate text-xs text-muted-foreground">
                {activeWatchlist ? activeWatchlist.name : "No watchlist available"}
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 shrink-0"
              disabled={!activeWatchlist}
              onClick={() => setAddSymbolOpen(true)}
              aria-label="Add symbol to watchlist"
            >
              <Plus className="size-4" aria-hidden="true" />
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2 scrollbar-none">
            {isLoading ? (
              <div className="space-y-2 p-2" aria-label="Loading watchlist" aria-busy="true">
                {Array.from({ length: 8 }).map((_, index) => (
                  <Skeleton key={index} className="h-12 w-full" />
                ))}
              </div>
            ) : error ? (
              <div className="p-4 text-sm text-muted-foreground" role="status">
                Failed to load watchlist.
              </div>
            ) : items.length === 0 ? (
              <div className="p-4 text-sm text-muted-foreground" role="status">
                No watchlist symbols yet. Use the add button above to add one.
              </div>
            ) : (
              <div className="space-y-1">
                {items.map((item) => (
                  <WatchlistRow
                    key={item.symbol}
                    symbol={item.symbol}
                    quote={item.quote}
                    selected={selectedSymbol === item.symbol}
                    onSelect={onSelect}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </aside>

      <Dialog open={addSymbolOpen} onOpenChange={setAddSymbolOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Add symbol</DialogTitle>
            <DialogDescription>
              Search for a symbol to add to {activeWatchlist?.name ?? "your watchlist"}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <SymbolSearch
              placeholder="Search symbol..."
              onSelect={(symbol) => handleAddSymbol(symbol)}
            />
            {addingSymbol ? (
              <p className="text-xs text-muted-foreground" role="status">
                Adding symbol...
              </p>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function WatchlistRow({
  symbol,
  quote,
  selected,
  onSelect,
}: {
  symbol: string;
  quote: Quote | null;
  selected: boolean;
  onSelect: (symbol: string) => void;
}) {
  const isPositive = (quote?.changePercent ?? 0) >= 0;

  return (
    <button
      type="button"
      onClick={() => onSelect(symbol)}
      className={cn(
        "flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left transition-colors",
        selected ? "bg-primary/10 text-primary" : "hover:bg-accent",
      )}
    >
      <div className="min-w-0">
        <p className="truncate font-mono text-sm font-semibold">{symbol}</p>
        <p className="truncate text-xs text-muted-foreground">{quote?.shortName || quote?.exchange || "—"}</p>
      </div>
      <div className="shrink-0 text-right">
        <p className="text-sm font-semibold tabular-nums">
          {quote ? formatPrice(quote.price, quote.currency) : "—"}
        </p>
        <p
          className={cn(
            "text-xs font-medium tabular-nums",
            isPositive ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400",
          )}
        >
          {quote ? `${quote.changePercent >= 0 ? "+" : ""}${quote.changePercent.toFixed(2)}%` : "—"}
        </p>
      </div>
    </button>
  );
}

function EntryPlannerColumn({
  selectedSymbol,
  plannerCalculation,
  isAnalyzing,
  analysisError,
  analysisResult,
  news,
  newsLoading,
  newsError,
  onAnalyze,
}: {
  selectedSymbol: string | null;
  plannerCalculation: RiskRewardCalculation | null;
  isAnalyzing: boolean;
  analysisError: AnalysisErrorState | null;
  analysisResult: AnalyzeStockResponse | null;
  news: NewsItem[];
  newsLoading: boolean;
  newsError?: Error;
  onAnalyze: (calculation: RiskRewardCalculation) => void;
}) {
  return (
    <aside className="min-h-0 border-l bg-card/30">
      <div className="flex h-full min-h-0 flex-col overflow-y-auto p-4 scrollbar-none">
        <div className="space-y-4">
          <Card>
            <CardContent className="space-y-3 p-4">
              <Button
                type="button"
                className="w-full"
                disabled={!selectedSymbol || !plannerCalculation || isAnalyzing}
                onClick={() => {
                  if (!plannerCalculation) return;
                  onAnalyze(plannerCalculation);
                }}
              >
                {isAnalyzing ? "Analyzing..." : "Analyze"}
              </Button>
              {!plannerCalculation ? (
                <p className="text-xs text-muted-foreground" role="status">
                  Waiting for a valid trade plan. Open the entry planner to adjust the defaults.
                </p>
              ) : null}
            </CardContent>
          </Card>

          {analysisError ? (
            <Card className="border-destructive/30">
              <CardContent className="space-y-3 p-4 text-sm" role="status">
                <div className="flex gap-2 text-muted-foreground">
                  <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
                  <p>{analysisError.message}</p>
                </div>
                {analysisError.settingsUrl ? (
                  <Link
                    href={analysisError.settingsUrl}
                    className="font-medium text-primary hover:underline"
                  >
                    Open AI settings
                  </Link>
                ) : null}
              </CardContent>
            </Card>
          ) : null}

          {analysisResult ? <AnalysisResultCard analysis={analysisResult} /> : null}

          {selectedSymbol ? (
            <AnalysisNewsList
              symbol={selectedSymbol}
              news={news}
              isLoading={newsLoading}
              error={newsError}
            />
          ) : null}
        </div>
      </div>
    </aside>
  );
}

function AnalysisLoadingDialog({ open, symbol }: { open: boolean; symbol: string | null }) {
  return (
    <Dialog open={open}>
      <DialogContent
        showClose={false}
        className="sm:max-w-sm"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Loader2 className="size-5 animate-spin text-primary" aria-hidden="true" />
            Analyzing {symbol ?? "symbol"}
          </DialogTitle>
          <DialogDescription>
            Reviewing the latest 5-minute candles, quote data, news, and your trade plan.
          </DialogDescription>
        </DialogHeader>
        <div className="rounded-md border bg-muted/30 p-3 text-sm text-muted-foreground" role="status" aria-live="polite">
          This can take up to 30 seconds. Please keep this page open.
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function AnalysisClient({ initialSymbol }: AnalysisClientProps) {
  const router = useRouter();
  const [selectedSymbol, setSelectedSymbol] = React.useState(initialSymbol);
  const [range, setRange] = React.useState<AnalysisChartRange>("1mo");
  const [interval, setInterval] = React.useState<AnalysisChartInterval>(() => getDefaultAnalysisInterval("1mo"));
  const [analysisResult, setAnalysisResult] = React.useState<AnalyzeStockResponse | null>(null);
  const [analysisError, setAnalysisError] = React.useState<AnalysisErrorState | null>(null);
  const [plannerCalculation, setPlannerCalculation] = React.useState<RiskRewardCalculation | null>(null);
  const [isAnalyzing, setIsAnalyzing] = React.useState(false);
  const [ordersPanelHeight, setOrdersPanelHeight] = React.useState(ORDERS_PANEL_DEFAULT_HEIGHT);
  const [removingFavorite, setRemovingFavorite] = React.useState(false);
  const [hoveredBar, setHoveredBar] = React.useState<Bar | null>(null);
  const originalDocumentTitleRef = React.useRef<string | null>(null);
  const marketDataRange = getMarketDataRange(range);

  const { data: watchlistsData, isLoading: watchlistsLoading, error: watchlistsError } = useSWR<{
    watchlists: WatchlistSummary[];
  }>("/api/v1/watchlists", fetcher, { refreshInterval: 60_000 });

  const watchlists = watchlistsData?.watchlists ?? [];
  const activeWatchlist = watchlists[0];

  const {
    data: watchlistData,
    isLoading: watchlistLoading,
    error: watchlistError,
    mutate: mutateWatchlist,
  } = useSWR<{
    watchlist: WatchlistDetail;
  }>(activeWatchlist ? `/api/v1/watchlists/${activeWatchlist.id}` : null, fetcher, {
    refreshInterval: 30_000,
  });
  const watchlistItems = watchlistData?.watchlist.items ?? [];
  const selectedSymbolInWatchlist = selectedSymbol
    ? watchlistItems.some((item) => item.symbol === selectedSymbol)
    : false;

  const { data: quotesData } = useSWR<{
    quotes: Quote[];
  }>(
    selectedSymbol
      ? `/api/v1/market/quotes?symbols=${encodeURIComponent(selectedSymbol)}`
      : null,
    fetcher,
    { refreshInterval: 15_000 },
  );

  const quote = quotesData?.quotes[0];

  React.useEffect(() => {
    originalDocumentTitleRef.current = document.title;

    return () => {
      if (originalDocumentTitleRef.current) {
        document.title = originalDocumentTitleRef.current;
      }
    };
  }, []);

  React.useEffect(() => {
    if (originalDocumentTitleRef.current === null) {
      originalDocumentTitleRef.current = document.title;
    }

    if (!selectedSymbol) {
      document.title = originalDocumentTitleRef.current;
      return;
    }

    document.title = quote
      ? formatQuoteDocumentTitle(selectedSymbol, quote)
      : `${selectedSymbol} | ${originalDocumentTitleRef.current}`;
  }, [quote, selectedSymbol]);

  const { data: barsData, isLoading: barsLoading, error: barsError } = useSWR<{
    bars: Bar[];
    meta: BarMeta;
  }>(
    selectedSymbol
      ? `/api/v1/market/bars/${encodeURIComponent(selectedSymbol)}?interval=${interval}&range=${marketDataRange}`
      : null,
    fetcher,
    { revalidateOnFocus: false },
  );

  const { data: dailyBarsData } = useSWR<{
    bars: Bar[];
    meta: BarMeta;
  }>(
    selectedSymbol && range !== "1d"
      ? `/api/v1/market/bars/${encodeURIComponent(selectedSymbol)}?interval=5m&range=1d`
      : null,
    fetcher,
    { revalidateOnFocus: false, refreshInterval: 15_000 },
  );

  const visibleBars = React.useMemo(
    () => getVisibleBarsForRange(barsData?.bars ?? [], range),
    [barsData?.bars, range],
  );
  const dailyBars = range === "1d" ? (barsData?.bars ?? []) : (dailyBarsData?.bars ?? []);
  const dailyOhlc = React.useMemo(
    () => calculateDailyOhlc(dailyBars, quote),
    [dailyBars, quote],
  );
  const decisionAtr14 = React.useMemo(() => {
    if (!quote || dailyBars.length === 0) return null;
    return calculateTechnicalFeatures(dailyBars, quote)?.atr14 ?? null;
  }, [dailyBars, quote]);
  const headerOhlc = hoveredBar ?? dailyOhlc;
  const defaultPlannerCalculation = React.useMemo(() => {
    if (!quote?.price || !Number.isFinite(quote.price)) return null;

    return calculateAtrRiskReward({
      direction: "long",
      entryPrice: quote.price,
      atr14: decisionAtr14,
    }) ?? calculateRiskReward({
      direction: "long",
      entryPrice: quote.price,
      targetProfitPercent: 10,
      maxLossPercent: 5,
    });
  }, [decisionAtr14, quote?.price]);
  const activePlannerCalculation = plannerCalculation ?? defaultPlannerCalculation;

  const { data: newsData, isLoading: newsLoading, error: newsError } = useSWR<{
    news: NewsItem[];
  }>(
    selectedSymbol
      ? `/api/v1/market/news?symbol=${encodeURIComponent(selectedSymbol)}&limit=8`
      : null,
    fetcher,
    { refreshInterval: 5 * 60_000 },
  );

  function handleSelectSymbol(symbol: string) {
    setSelectedSymbol(symbol);
    setAnalysisResult(null);
    setAnalysisError(null);
    setPlannerCalculation(null);
    setHoveredBar(null);
    router.replace(`/analysis?symbol=${encodeURIComponent(symbol)}`);
  }

  async function handleRemoveSelectedSymbolFromWatchlist() {
    if (!activeWatchlist || !selectedSymbol || removingFavorite) return;

    setRemovingFavorite(true);
    try {
      const response = await fetch(
        `/api/v1/watchlists/${activeWatchlist.id}/symbols/${encodeURIComponent(selectedSymbol)}`,
        { method: "DELETE" },
      );

      if (!response.ok) {
        throw new Error("Failed to remove symbol");
      }

      await mutateWatchlist();
      toast.success(`${selectedSymbol} removed from ${activeWatchlist.name}`);
    } catch {
      toast.error(`Failed to remove ${selectedSymbol} from ${activeWatchlist.name}`);
    } finally {
      setRemovingFavorite(false);
    }
  }

  function handleOrdersResizeStart(
    event: React.PointerEvent<HTMLButtonElement>,
  ) {
    event.preventDefault();

    const startY = event.clientY;
    const startHeight = ordersPanelHeight;
    const originalCursor = document.body.style.cursor;
    const originalUserSelect = document.body.style.userSelect;

    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";

    function handlePointerMove(moveEvent: PointerEvent) {
      const deltaY = moveEvent.clientY - startY;
      setOrdersPanelHeight(clampOrdersPanelHeight(startHeight - deltaY));
    }

    function stopResize() {
      document.body.style.cursor = originalCursor;
      document.body.style.userSelect = originalUserSelect;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", stopResize);
      window.removeEventListener("pointercancel", stopResize);
    }

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", stopResize);
    window.addEventListener("pointercancel", stopResize);
  }

  function handleOrdersResizeKeyDown(
    event: React.KeyboardEvent<HTMLButtonElement>,
  ) {
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setOrdersPanelHeight((height) => clampOrdersPanelHeight(height + 20));
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOrdersPanelHeight((height) => clampOrdersPanelHeight(height - 20));
    }

    if (event.key === "Home") {
      event.preventDefault();
      setOrdersPanelHeight(ORDERS_PANEL_MIN_HEIGHT);
    }

    if (event.key === "End") {
      event.preventDefault();
      setOrdersPanelHeight(ORDERS_PANEL_MAX_HEIGHT);
    }
  }

  async function handleAnalyze(calculation: RiskRewardCalculation) {
    if (!selectedSymbol || isAnalyzing) return;

    setIsAnalyzing(true);
    setAnalysisError(null);

    try {
      const response = await fetch("/api/v1/analysis/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: selectedSymbol,
          range: marketDataRange,
          interval,
          planner: {
            direction: calculation.direction,
            entryPrice: calculation.entryPrice,
            targetProfitPercent: calculation.targetProfitPercent,
            maxLossPercent: calculation.maxLossPercent,
            targetPrice: calculation.targetPrice,
            stopLossPrice: calculation.stopLossPrice,
            riskRewardRatio: calculation.riskRewardRatio,
          },
        }),
      });
      const data = await response.json();

      if (!response.ok) {
        setAnalysisResult(null);
        setAnalysisError({
          message: data?.error ?? "AI analysis failed. Please try again.",
          settingsUrl: data?.settingsUrl,
        });
        return;
      }

      setAnalysisResult((data as AnalyzeStockSuccess).analysis);
    } catch {
      setAnalysisResult(null);
      setAnalysisError({ message: "AI analysis failed. Please try again." });
    } finally {
      setIsAnalyzing(false);
    }
  }

  return (
    <div className="h-full min-h-0 overflow-hidden rounded-xl border bg-background">
      <AnalysisLoadingDialog open={isAnalyzing} symbol={selectedSymbol} />

      <div className="grid h-full min-h-0 grid-cols-[18rem_minmax(0,1fr)_24rem]">
        <WatchlistSidebar
          selectedSymbol={selectedSymbol}
          activeWatchlist={activeWatchlist}
          watchlistData={watchlistData}
          watchlistsLoading={watchlistsLoading}
          watchlistLoading={watchlistLoading}
          watchlistsError={watchlistsError}
          watchlistError={watchlistError}
          mutateWatchlist={mutateWatchlist}
          onSelect={handleSelectSymbol}
        />

        <main className="flex min-h-0 min-w-0 flex-col overflow-hidden">
          <SymbolHeader
            symbol={selectedSymbol}
            quote={quote}
            ohlc={headerOhlc}
            isFavorite={selectedSymbolInWatchlist}
            isRemovingFavorite={removingFavorite}
            onRemoveFavorite={handleRemoveSelectedSymbolFromWatchlist}
          />
          <TradingControls
            disabled={!selectedSymbol}
            quotePrice={quote?.price}
            atr14={decisionAtr14}
            onPlannerChange={setPlannerCalculation}
          />

          {!selectedSymbol ? (
            <section className="min-h-0 flex-1 overflow-hidden p-5">
              <EmptyAnalysisState />
            </section>
          ) : (
            <>
              <section className="flex min-h-0 flex-1 overflow-hidden border-b">
                <ChartPanel
                  symbol={selectedSymbol}
                  bars={visibleBars}
                  quote={quote}
                  range={range}
                  interval={interval}
                  isLoading={barsLoading}
                  error={barsError}
                  onRangeChange={(nextRange) => {
                    if (!isAnalysisRange(nextRange)) return;
                    setRange(nextRange);
                    setInterval((currentInterval) => getCompatibleAnalysisInterval(nextRange, currentInterval));
                    setAnalysisResult(null);
                    setAnalysisError(null);
                    setHoveredBar(null);
                  }}
                  onIntervalChange={(nextInterval) => {
                    setInterval(getCompatibleAnalysisInterval(range, nextInterval as AnalysisChartInterval));
                    setAnalysisResult(null);
                    setAnalysisError(null);
                    setHoveredBar(null);
                  }}
                  onHoverBarChange={setHoveredBar}
                />
              </section>

              <section
                className="flex shrink-0 flex-col bg-background"
                style={{ height: ordersPanelHeight, maxHeight: ORDERS_PANEL_MAX_HEIGHT }}
              >
                <button
                  type="button"
                  role="separator"
                  aria-label="Resize orders panel"
                  aria-orientation="horizontal"
                  aria-valuemin={ORDERS_PANEL_MIN_HEIGHT}
                  aria-valuemax={ORDERS_PANEL_MAX_HEIGHT}
                  aria-valuenow={ordersPanelHeight}
                  className="group flex h-3 shrink-0 cursor-row-resize items-center justify-center border-b bg-muted/30 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onPointerDown={handleOrdersResizeStart}
                  onKeyDown={handleOrdersResizeKeyDown}
                >
                  <GripHorizontal className="size-4 text-muted-foreground transition-colors group-hover:text-foreground" />
                </button>

                <div className="min-h-0 flex-1 overflow-hidden p-2">
                  <OrdersPanel symbol={selectedSymbol} />
                </div>
              </section>
            </>
          )}
        </main>

        <EntryPlannerColumn
          selectedSymbol={selectedSymbol}
          plannerCalculation={activePlannerCalculation}
          isAnalyzing={isAnalyzing}
          analysisError={analysisError}
          analysisResult={analysisResult}
          news={newsData?.news ?? []}
          newsLoading={newsLoading}
          newsError={newsError}
          onAnalyze={handleAnalyze}
        />
      </div>
    </div>
  );
}
