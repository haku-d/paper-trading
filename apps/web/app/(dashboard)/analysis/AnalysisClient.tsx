"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { toast } from "sonner";
import { AlertCircle, BarChart2, Loader2, Plus, RefreshCw, Star } from "lucide-react";
import { EntryPlanner } from "@/components/analysis/EntryPlanner";
import { SymbolSearch } from "@/components/market/SymbolSearch";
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
import { cn } from "@/lib/utils";
import {
  type Bar,
  type BarMeta,
  type Quote,
  type WatchlistDetail,
  type WatchlistSummary,
} from "@/lib/market-data/types";
import { type ChartRange } from "@/components/market/CandlestickChart";
import { type CandlePatternId } from "@/lib/trading-engine/candlestick-patterns";
import { calculateAtrRiskReward, calculateRiskReward, type RiskRewardCalculation } from "@/lib/analysis/risk-reward";
import { calculateTechnicalFeatures } from "@/lib/trading-engine/rules-analysis";
import { type AnalyzeStockResponse, type AnalyzeStockSuccess } from "@/lib/analysis/types";
import { useChartSettings, type ChartSettings } from "@/hooks/use-chart-settings";

const ANALYSIS_CHART_SETTINGS_KEY = "chart-settings:analysis";

const CandlestickChart = dynamic(
  () =>
    import("@/components/market/CandlestickChart").then(
      (mod) => mod.CandlestickChart,
    ),
  { ssr: false, loading: () => <Skeleton className="h-96 w-full rounded-lg" /> },
);

const ANALYSIS_RANGES = ["1h", "1d", "5d", "1mo", "3mo", "ytd"] as const satisfies readonly ChartRange[];
const SCANNER_LIMITS = [10, 25, 50] as const;
type AnalysisChartRange = (typeof ANALYSIS_RANGES)[number];
type ScannerLimit = (typeof SCANNER_LIMITS)[number];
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

interface ProfileActivityScannerItem {
  symbol: string;
  shortName: string;
  exchange: string;
  currency: string;
  price: number;
  changePercent: number;
  sessionMovePercent: number | null;
  volume: number;
  adv20: number;
  percentAdvTraded: number | null;
  volumeAcceleration: number | null;
  dollarVolumeVelocity: number | null;
  vwap: number | null;
  ema20: number | null;
  ema50: number | null;
  aboveVwap: boolean;
  higherLow: boolean;
  openingRangeHigh: number | null;
  nearOrAboveOpeningRangeHigh: boolean;
  scannerHits: Array<{ scanner: string; passed: boolean }>;
  setups: Array<{ setup: string; state: string }>;
  activityScore: number;
  rank: number;
}

interface ScreenerResponse {
  screen: "most_active";
  region: "CA";
  mode: "raw" | "profile_activity";
  generatedAt: string;
  items: ProfileActivityScannerItem[];
  provider: {
    name: string;
    delayed: boolean;
    disclaimer: string;
  };
}

const DEFAULT_ANALYSIS_CHART_SETTINGS: ChartSettings<AnalysisChartRange> = {
  selectedRange: "1mo",
  selectedInterval: getDefaultAnalysisInterval("1mo"),
  showVolume: true,
  showMovingAverage: true,
  showCandlePatterns: false,
  showContinuationCandlePatterns: false,
  enabledCandlePatternIds: [],
  movingAveragePeriods: [20],
};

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

function formatCompactNumber(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(value)
    : "—";
}

function formatSignedPercent(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`
    : "—";
}

function formatTimestamp(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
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
  chartSettings,
  isLoading,
  error,
  onRangeChange,
  onIntervalChange,
  onChartSettingsChange,
  onHoverBarChange,
  onRealtimeQuote,
}: {
  symbol: string;
  bars: Bar[];
  quote?: Quote;
  range: AnalysisChartRange;
  interval: AnalysisChartInterval;
  chartSettings: ChartSettings;
  isLoading: boolean;
  error?: Error;
  onRangeChange: (range: ChartRange) => void;
  onIntervalChange: (interval: AnalysisChartInterval) => void;
  onChartSettingsChange: (partial: Partial<ChartSettings<AnalysisChartRange>>) => void;
  onHoverBarChange: (bar: Bar | null) => void;
  onRealtimeQuote: (quote: Quote) => void;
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
        showVolume={chartSettings.showVolume}
        showMovingAverage={chartSettings.showMovingAverage}
        showCandlePatterns={chartSettings.showCandlePatterns}
        showContinuationCandlePatterns={chartSettings.showContinuationCandlePatterns}
        enabledCandlePatternIds={chartSettings.enabledCandlePatternIds}
        movingAveragePeriods={chartSettings.movingAveragePeriods}
        onRealtimeQuote={onRealtimeQuote}
        onRangeChange={onRangeChange}
        onIntervalChange={(nextInterval) => onIntervalChange(nextInterval as AnalysisChartInterval)}
        onShowVolumeChange={(value) => onChartSettingsChange({ showVolume: value })}
        onShowMovingAverageChange={(value) => onChartSettingsChange({ showMovingAverage: value })}
        onShowCandlePatternsChange={(value) => onChartSettingsChange({ showCandlePatterns: value })}
        onShowContinuationCandlePatternsChange={(value) =>
          onChartSettingsChange({ showContinuationCandlePatterns: value })
        }
        onEnabledCandlePatternIdsChange={(ids) => onChartSettingsChange({ enabledCandlePatternIds: ids })}
        onMovingAveragePeriodsChange={(periods) => onChartSettingsChange({ movingAveragePeriods: periods })}
        onHoverBarChange={onHoverBarChange}
        className="min-h-0 w-full flex-1"
      />
    </div>
  );
}

type RightSidebarTool = "watchlist" | "scanner";

function AnalysisRightSidebar({
  selectedSymbol,
  quote,
  ohlc,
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
  quote?: Quote;
  ohlc?: DailyOhlc;
  activeWatchlist?: WatchlistSummary;
  watchlistData?: { watchlist: WatchlistDetail };
  watchlistsLoading: boolean;
  watchlistLoading: boolean;
  watchlistsError?: Error;
  watchlistError?: Error;
  mutateWatchlist: () => Promise<unknown>;
  onSelect: (symbol: string) => void;
}) {
  const [activeTool, setActiveTool] = React.useState<RightSidebarTool>("watchlist");

  return (
    <aside className="flex min-h-0 border-l bg-card/30">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 border-b">
          {activeTool === "watchlist" ? (
            <WatchlistPanel
              selectedSymbol={selectedSymbol}
              activeWatchlist={activeWatchlist}
              watchlistData={watchlistData}
              watchlistsLoading={watchlistsLoading}
              watchlistLoading={watchlistLoading}
              watchlistsError={watchlistsError}
              watchlistError={watchlistError}
              mutateWatchlist={mutateWatchlist}
              onSelect={onSelect}
            />
          ) : (
            <ScannerPanel onSelect={onSelect} />
          )}
        </div>
        <SymbolDetailPanel symbol={selectedSymbol} quote={quote} ohlc={ohlc} />
      </div>
      <RightUtilityRail activeTool={activeTool} onToolChange={setActiveTool} />
    </aside>
  );
}

function RightUtilityRail({
  activeTool,
  onToolChange,
}: {
  activeTool: RightSidebarTool;
  onToolChange: (tool: RightSidebarTool) => void;
}) {
  const tools: Array<{ id: RightSidebarTool; label: string; icon: React.ReactNode }> = [
    { id: "watchlist", label: "Watchlist", icon: <Star className="size-4" aria-hidden="true" /> },
    { id: "scanner", label: "Scanner", icon: <BarChart2 className="size-4" aria-hidden="true" /> },
  ];

  return (
    <nav className="flex w-12 shrink-0 flex-col items-center gap-2 border-l bg-background py-3" aria-label="Analysis tools">
      {tools.map((tool) => (
        <Button
          key={tool.id}
          type="button"
          variant={activeTool === tool.id ? "secondary" : "ghost"}
          size="icon"
          className="size-9 rounded-lg"
          onClick={() => onToolChange(tool.id)}
          aria-label={tool.label}
          aria-pressed={activeTool === tool.id}
          title={tool.label}
        >
          {tool.icon}
        </Button>
      ))}
    </nav>
  );
}

function ScannerPanel({ onSelect }: { onSelect: (symbol: string) => void }) {
  const [limit, setLimit] = React.useState<ScannerLimit>(10);

  const screenerUrl = `/api/v1/market/screener?screen=most_active&region=CA&mode=profile_activity&limit=${limit}`;
  const { data, error, isLoading, isValidating, mutate } = useSWR<ScreenerResponse>(screenerUrl, fetcher, {
    refreshInterval: 60_000,
  });
  const items = data?.items ?? [];
  const topScore = items[0]?.activityScore ?? 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-3 border-b px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold tracking-tight">Scanner</h2>
            <p className="truncate text-xs text-muted-foreground">
              Mandate-pass activity{data?.generatedAt ? ` • ${formatTimestamp(data.generatedAt)}` : ""}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0"
            disabled={isValidating}
            onClick={() => void mutate()}
            aria-label="Refresh scanner symbols"
            title="Refresh"
          >
            <RefreshCw className={cn("size-4", isValidating ? "animate-spin" : null)} aria-hidden="true" />
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            className="h-8 flex-1"
            variant="secondary"
            disabled={isValidating}
            onClick={() => void mutate()}
          >
            {isValidating ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
            Refresh scan
          </Button>
          <div className="flex rounded-md border p-0.5" aria-label="Scanner row limit">
            {SCANNER_LIMITS.map((value) => (
              <Button
                key={value}
                type="button"
                variant={limit === value ? "secondary" : "ghost"}
                size="sm"
                className="h-7 px-2 text-xs"
                disabled={isValidating}
                onClick={() => setLimit(value)}
                aria-pressed={limit === value}
              >
                {value}
              </Button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 text-xs">
          <div className="rounded-md border bg-background px-2 py-1.5">
            <p className="text-muted-foreground">Eligible</p>
            <p className="font-semibold tabular-nums">{items.length}</p>
          </div>
          <div className="rounded-md border bg-background px-2 py-1.5">
            <p className="text-muted-foreground">Top score</p>
            <p className="font-semibold tabular-nums text-green-600 dark:text-green-400">{topScore}</p>
          </div>
          <div className="rounded-md border bg-background px-2 py-1.5">
            <p className="text-muted-foreground">Mode</p>
            <p className="font-semibold">Live</p>
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2 scrollbar-none">
        {isLoading ? (
          <div className="space-y-2 p-2" aria-label="Loading scanner symbols" aria-busy="true">
            {Array.from({ length: 8 }).map((_, index) => (
              <Skeleton key={index} className="h-24 w-full" />
            ))}
          </div>
        ) : error ? (
          <div className="p-4 text-sm text-muted-foreground" role="alert">
            {error instanceof Error ? error.message : "Failed to load scanner symbols"}
          </div>
        ) : items.length === 0 ? (
          <div className="p-4 text-sm text-muted-foreground" role="status">
            No most-active symbols currently pass the active trading-profile mandate.
          </div>
        ) : (
          <div className="space-y-1">
            {items.map((item) => (
              <ScannerRow key={item.symbol} item={item} onSelect={onSelect} />
            ))}
          </div>
        )}
      </div>

      {data?.provider.disclaimer ? (
        <p className="border-t px-4 py-2 text-[11px] leading-snug text-muted-foreground">
          {data.provider.disclaimer}
        </p>
      ) : null}
    </div>
  );
}

function ScannerRow({
  item,
  onSelect,
}: {
  item: ProfileActivityScannerItem;
  onSelect: (symbol: string) => void;
}) {
  const isPositive = item.changePercent >= 0;
  const hasSetup = item.setups.some((setup) => setup.state === "triggered");
  const scannerPassed = item.scannerHits.some((hit) => hit.passed);

  return (
    <button
      type="button"
      className="w-full rounded-md px-3 py-2 text-left transition-colors hover:bg-accent"
      onClick={() => onSelect(item.symbol)}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-muted-foreground">#{item.rank}</span>
            <p className="truncate font-mono text-sm font-semibold">{item.symbol}</p>
            <Badge variant={hasSetup ? "success" : scannerPassed ? "warning" : "secondary"} className="shrink-0 text-[10px]">
              {hasSetup ? "Setup" : scannerPassed ? "Watch" : "Eligible"}
            </Badge>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{item.shortName || item.exchange}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-sm font-semibold tabular-nums">{item.price.toFixed(2)}</p>
          <p
            className={cn(
              "text-xs font-medium tabular-nums",
              isPositive ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400",
            )}
          >
            {formatSignedPercent(item.changePercent)}
          </p>
        </div>
      </div>

      <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
        <Metric label="% ADV" value={item.percentAdvTraded === null ? "—" : `${item.percentAdvTraded.toFixed(0)}%`} />
        <Metric label="Accel" value={item.volumeAcceleration === null ? "—" : `${item.volumeAcceleration.toFixed(2)}×`} />
        <Metric label="$/5m" value={formatCompactNumber(item.dollarVolumeVelocity)} />
      </div>

      <div className="mt-2 flex flex-wrap gap-1 text-[10px]">
        <Badge variant={item.aboveVwap ? "success" : "outline"} className="px-1.5 py-0">
          VWAP
        </Badge>
        <Badge variant={item.higherLow ? "success" : "outline"} className="px-1.5 py-0">
          HL
        </Badge>
        <Badge variant={item.nearOrAboveOpeningRangeHigh ? "success" : "outline"} className="px-1.5 py-0">
          ORH
        </Badge>
        <Badge variant="secondary" className="px-1.5 py-0">
          Score {item.activityScore}
        </Badge>
      </div>
    </button>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border bg-background px-1.5 py-1">
      <p className="text-[10px] text-muted-foreground">{label}</p>
      <p className="font-medium tabular-nums">{value}</p>
    </div>
  );
}

function WatchlistPanel({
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
        "grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 rounded-md px-3 py-2 text-left text-sm transition-colors",
        selected ? "bg-primary/10 text-primary" : "hover:bg-accent",
      )}
    >
      <div className="min-w-0">
        <p className="truncate font-mono font-semibold">{symbol}</p>
        <p className="truncate text-xs text-muted-foreground">{quote?.shortName || quote?.exchange || "—"}</p>
      </div>
      <p className="shrink-0 font-medium tabular-nums">
        {quote ? quote.price.toFixed(2) : "—"}
      </p>
      <p
        className={cn(
          "w-14 shrink-0 text-right text-xs font-medium tabular-nums",
          isPositive ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400",
        )}
      >
        {quote ? `${quote.changePercent >= 0 ? "+" : ""}${quote.changePercent.toFixed(2)}%` : "—"}
      </p>
    </button>
  );
}

function SymbolDetailPanel({
  symbol,
  quote,
  ohlc,
}: {
  symbol: string | null;
  quote?: Quote;
  ohlc?: DailyOhlc;
}) {
  const isPositive = quote ? quote.change >= 0 : true;
  const displayName = quote?.longName || quote?.shortName || symbol || "No symbol selected";

  return (
    <section className="shrink-0 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="font-mono">
              {symbol ?? "—"}
            </Badge>
            {quote?.marketState ? (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium uppercase text-muted-foreground">
                {quote.marketState.toLowerCase()}
              </span>
            ) : null}
          </div>
          <h3 className="mt-2 truncate text-sm font-semibold">{displayName}</h3>
          <p className="truncate text-xs text-muted-foreground">
            {[quote?.exchangeName || quote?.exchange, quote?.instrumentType].filter(Boolean).join(" • ") ||
              "Select a watchlist symbol"}
          </p>
        </div>
      </div>

      <div className="mt-4">
        <div className="flex items-end gap-2">
          <p className="text-2xl font-semibold tracking-tight">
            {quote ? quote.price.toFixed(2) : "—"}
          </p>
          <span className="pb-1 text-xs font-medium text-muted-foreground">{quote?.currency ?? "USD"}</span>
        </div>
        {quote ? (
          <p
            className={cn(
              "text-sm font-medium tabular-nums",
              isPositive ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400",
            )}
          >
            {quote.change >= 0 ? "+" : ""}
            {quote.change.toFixed(2)} ({quote.changePercent >= 0 ? "+" : ""}
            {quote.changePercent.toFixed(2)}%)
          </p>
        ) : null}
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
        <div>
          <dt className="text-muted-foreground">Open</dt>
          <dd className="font-medium tabular-nums">{formatOhlcValue(ohlc?.open ?? quote?.open)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Prev close</dt>
          <dd className="font-medium tabular-nums">{formatOhlcValue(quote?.previousClose)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">High</dt>
          <dd className="font-medium tabular-nums">{formatOhlcValue(ohlc?.high ?? quote?.high)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Low</dt>
          <dd className="font-medium tabular-nums">{formatOhlcValue(ohlc?.low ?? quote?.low)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Volume</dt>
          <dd className="font-medium tabular-nums">{formatCompactNumber(quote?.volume)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Market cap</dt>
          <dd className="font-medium tabular-nums">{formatCompactNumber(quote?.marketCap)}</dd>
        </div>
      </dl>
    </section>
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
  const { settings: chartSettings, updateSettings: updateChartSettings } = useChartSettings<AnalysisChartRange>({
    storageKey: ANALYSIS_CHART_SETTINGS_KEY,
    defaults: DEFAULT_ANALYSIS_CHART_SETTINGS,
    availableRanges: ANALYSIS_RANGES,
    availableIntervals: Object.values(ANALYSIS_RANGE_TO_INTERVALS).flat() as readonly string[],
  });
  const range = chartSettings.selectedRange;
  const interval = getCompatibleAnalysisInterval(range, chartSettings.selectedInterval as AnalysisChartInterval);
  const setRange = (nextRange: AnalysisChartRange) => {
    const compatibleInterval = getCompatibleAnalysisInterval(nextRange, interval);
    updateChartSettings({ selectedRange: nextRange, selectedInterval: compatibleInterval });
  };
  const setInterval = (
    nextInterval: AnalysisChartInterval | ((current: AnalysisChartInterval) => AnalysisChartInterval),
  ) => {
    const resolved =
      typeof nextInterval === "function"
        ? nextInterval(interval)
        : nextInterval;
    updateChartSettings({ selectedInterval: resolved });
  };
  const [analysisResult, setAnalysisResult] = React.useState<AnalyzeStockResponse | null>(null);
  const [analysisError, setAnalysisError] = React.useState<AnalysisErrorState | null>(null);
  const [plannerCalculation, setPlannerCalculation] = React.useState<RiskRewardCalculation | null>(null);
  const [isAnalyzing, setIsAnalyzing] = React.useState(false);
  const [removingFavorite, setRemovingFavorite] = React.useState(false);
  const [hoveredBar, setHoveredBar] = React.useState<Bar | null>(null);
  const [streamedQuote, setStreamedQuote] = React.useState<Quote | null>(null);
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
    { revalidateOnFocus: false },
  );

  const fallbackQuote = quotesData?.quotes[0];
  const selectedSymbolKey = selectedSymbol?.toUpperCase();
  const liveQuote = streamedQuote?.symbol.toUpperCase() === selectedSymbolKey ? streamedQuote : undefined;
  const quote = liveQuote ?? fallbackQuote;

  React.useEffect(() => {
    setStreamedQuote(null);
  }, [selectedSymbol]);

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
    { revalidateOnFocus: false, refreshInterval: 15_000 },
  );

  const visibleBars = React.useMemo(
    () => getVisibleBarsForRange(barsData?.bars ?? [], range),
    [barsData?.bars, range],
  );
  const dailyBars = React.useMemo(() => {
    const allBars = barsData?.bars ?? [];
    if (allBars.length === 0) return [];
    // When the chart's market data range is already 1d, every bar is from today.
    if (marketDataRange === "1d") return allBars;
    // Otherwise, narrow the multi-day payload to bars on the same calendar day
    // as the most recent bar (interpreted in the user's local timezone).
    const todayKey = new Date(allBars[allBars.length - 1].time * 1000).toDateString();
    return allBars.filter(
      (bar) => new Date(bar.time * 1000).toDateString() === todayKey,
    );
  }, [barsData?.bars, marketDataRange]);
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

      <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_24rem]">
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
            <section className="flex min-h-0 flex-1 overflow-hidden border-b">
              <ChartPanel
                symbol={selectedSymbol}
                bars={visibleBars}
                quote={quote}
                range={range}
                interval={interval}
                chartSettings={chartSettings}
                isLoading={barsLoading}
                error={barsError}
                onRangeChange={(nextRange) => {
                  if (!isAnalysisRange(nextRange)) return;
                  setRange(nextRange);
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
                onChartSettingsChange={updateChartSettings}
                onHoverBarChange={setHoveredBar}
                onRealtimeQuote={(nextQuote) => {
                  if (nextQuote.symbol.toUpperCase() === selectedSymbolKey) {
                    setStreamedQuote(nextQuote);
                  }
                }}
              />
            </section>
          )}
        </main>

        <AnalysisRightSidebar
          selectedSymbol={selectedSymbol}
          quote={quote}
          ohlc={headerOhlc}
          activeWatchlist={activeWatchlist}
          watchlistData={watchlistData}
          watchlistsLoading={watchlistsLoading}
          watchlistLoading={watchlistLoading}
          watchlistsError={watchlistsError}
          watchlistError={watchlistError}
          mutateWatchlist={mutateWatchlist}
          onSelect={handleSelectSymbol}
        />
      </div>
    </div>
  );
}
