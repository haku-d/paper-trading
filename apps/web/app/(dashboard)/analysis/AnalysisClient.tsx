"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { toast } from "sonner";
import { AlertCircle, BarChart2, Bot, ExternalLink, Info, Loader2, Newspaper, Plus, RefreshCw, Search, Send, Star, Trash2 } from "lucide-react";
import { EntryPlanner } from "@/components/analysis/EntryPlanner";
import { SymbolSearch } from "@/components/market/SymbolSearch";
import { Badge, badgeVariants } from "@/components/ui/badge";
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
  type SearchResult,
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
const ANALYSIS_RIGHT_SIDEBAR_WIDTH_KEY = "analysis:right-sidebar-width";
const ANALYSIS_RIGHT_SIDEBAR_TOOL_KEY = "analysis:right-sidebar-tool";
const ANALYSIS_RECENT_SYMBOLS_KEY = "analysis:recent-symbols";
const ANALYSIS_NEWS_CACHE_KEY_PREFIX = "analysis:news:";
const ANALYSIS_NEWS_CACHE_TTL_MS = 5 * 24 * 60 * 60 * 1_000;
const ANALYSIS_RECENT_SYMBOL_LIMIT = 8;
const DEFAULT_ANALYSIS_RIGHT_SIDEBAR_WIDTH = 384;
const MIN_ANALYSIS_RIGHT_SIDEBAR_WIDTH = 288;
const MAX_ANALYSIS_RIGHT_SIDEBAR_WIDTH = 640;
const ANALYSIS_WATCHLIST_WIDTH = 220;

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
type ApiAnalysisRange = Exclude<AnalysisChartRange, "1h">;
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

function formatNewsTimestamp(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  const diffMs = Date.now() - date.getTime();
  if (diffMs < 0) return "just now";

  const minuteMs = 60_000;
  const hourMs = 60 * minuteMs;
  const dayMs = 24 * hourMs;

  if (diffMs < minuteMs) return "just now";
  if (diffMs < hourMs) {
    const minutes = Math.floor(diffMs / minuteMs);
    return `${minutes} ${minutes === 1 ? "min" : "mins"} ago`;
  }
  if (diffMs < dayMs) {
    const hours = Math.floor(diffMs / hourMs);
    return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  }

  return date.toLocaleString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function getLocalDayStartIso(): string {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}

function inferNewsSectorFromQuote(quote: Quote | undefined): "oil" | "gold" | "ai" | "semiconductor" | null {
  const metadata = quote as (Quote & { sector?: string | null; industry?: string | null }) | undefined;
  const text = [
    metadata?.sector,
    metadata?.industry,
    quote?.longName,
    quote?.shortName,
    quote?.symbol,
  ].filter(Boolean).join(" ").toLowerCase();

  if (/oil|gas|energy|exploration|production|petroleum|crude/.test(text)) return "oil";
  if (/gold|precious metals|mining/.test(text)) return "gold";
  if (/semiconductor|chip|memory|integrated circuit/.test(text)) return "semiconductor";
  if (/artificial intelligence|software|internet|cloud|technology/.test(text)) return "ai";
  return null;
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

function isRightSidebarTool(value: string | null): value is RightSidebarTool {
  return value === "scanner" || value === "ai" || value === "news" || value === "details";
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

function getMarketDataRange(range: AnalysisChartRange): ApiAnalysisRange {
  return range === "1h" ? "1d" : range;
}

function clampSidebarWidth(value: number): number {
  return Math.max(
    MIN_ANALYSIS_RIGHT_SIDEBAR_WIDTH,
    Math.min(value, MAX_ANALYSIS_RIGHT_SIDEBAR_WIDTH),
  );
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

function SymbolDialogQuoteMeta({ quote }: { quote?: Quote }) {
  if (!quote) {
    return <span className="shrink-0 text-right text-xs text-muted-foreground">—</span>;
  }

  const isPositive = quote.changePercent >= 0;

  return (
    <span className="shrink-0 text-right tabular-nums">
      <span className="block text-xs font-semibold">
        {formatMarketPrice(quote.price, quote.currency)}
      </span>
      <span
        className={cn(
          "block text-[11px] font-medium",
          isPositive ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400",
        )}
      >
        {formatSignedPercent(quote.changePercent)}
      </span>
    </span>
  );
}

function AnalysisSymbolSearchDialog({
  recentSymbols,
  onSelect,
}: {
  recentSymbols: string[];
  onSelect: (symbol: string) => void;
}) {
  const [query, setQuery] = React.useState("");
  const [results, setResults] = React.useState<SearchResult[]>([]);
  const [isLoading, setIsLoading] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const normalizedQuery = query.trim();

  React.useEffect(() => {
    inputRef.current?.focus();
  }, []);

  React.useEffect(() => {
    if (!normalizedQuery) {
      setResults([]);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/v1/market/search?q=${encodeURIComponent(normalizedQuery)}`);
        if (!response.ok) {
          setResults([]);
          return;
        }

        const data = await response.json();
        setResults(data.results ?? []);
      } catch {
        setResults([]);
      } finally {
        setIsLoading(false);
      }
    }, 250);

    return () => window.clearTimeout(timer);
  }, [normalizedQuery]);

  const showingRecent = normalizedQuery.length === 0;
  const quoteSymbols = React.useMemo(
    () => (showingRecent ? recentSymbols : results.map((result) => result.symbol)).slice(0, 25),
    [recentSymbols, results, showingRecent],
  );
  const { data: dialogQuotesData } = useSWR<{ quotes: Quote[] }>(
    quoteSymbols.length > 0
      ? `/api/v1/market/quotes?symbols=${encodeURIComponent(quoteSymbols.join(","))}`
      : null,
    fetcher,
    { revalidateOnFocus: false },
  );
  const quoteBySymbol = React.useMemo(() => {
    return new Map(
      (dialogQuotesData?.quotes ?? []).map((quote) => [quote.symbol.toUpperCase(), quote]),
    );
  }, [dialogQuotesData?.quotes]);

  function getDialogQuote(symbol: string) {
    return quoteBySymbol.get(symbol.toUpperCase());
  }

  function getCompanyName(result: SearchResult) {
    const quote = getDialogQuote(result.symbol);
    const fullName = quote?.longName || result.longName;
    return fullName && fullName !== result.shortName ? fullName : null;
  }

  return (
    <div className="flex max-h-[80vh] flex-col overflow-hidden p-3">
      <DialogHeader className="sr-only">
        <DialogTitle>Change symbol</DialogTitle>
        <DialogDescription>Search for another symbol to load in analysis.</DialogDescription>
      </DialogHeader>

      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search name or symbol"
          className="h-9 w-full rounded-xl border-0 bg-muted/60 px-3 pl-9 text-xs outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
        />
        {isLoading ? (
          <Loader2 className="absolute right-3 top-1/2 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" />
        ) : null}
      </div>
      <div className="mt-3 min-h-0 overflow-y-auto pr-1">
        <p className="mb-2 px-2 text-xs text-muted-foreground">
          {showingRecent ? "Recent" : "Search results"}
        </p>

        {showingRecent ? (
          recentSymbols.length > 0 ? (
            <ul className="space-y-1" role="listbox">
              {recentSymbols.map((recentSymbol) => (
                <li key={recentSymbol}>
                  <button
                    type="button"
                    role="option"
                    className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs transition-colors hover:bg-muted"
                    onClick={() => onSelect(recentSymbol)}
                  >
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">
                      {recentSymbol.slice(0, 2)}
                    </span>
                    <span className="min-w-0 flex-1 font-semibold">
                      {recentSymbol}
                    </span>
                    <SymbolDialogQuoteMeta quote={getDialogQuote(recentSymbol)} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
              Recent symbols will appear here after you switch symbols.
            </div>
          )
        ) : results.length > 0 ? (
          <ul className="space-y-1" role="listbox">
            {results.map((result) => (
              <li key={result.symbol}>
                <button
                  type="button"
                  role="option"
                  className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs transition-colors hover:bg-muted"
                  onClick={() => onSelect(result.symbol)}
                >
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground text-[10px] font-semibold text-background">
                    {result.symbol.slice(0, 2)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">
                      <span className="font-semibold">{result.symbol}</span>{" "}
                      <span className="text-muted-foreground">{result.shortName || "—"}</span>
                    </span>
                    {getCompanyName(result) ? (
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {getCompanyName(result)}
                      </span>
                    ) : null}
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    <SymbolDialogQuoteMeta quote={getDialogQuote(result.symbol)} />
                    <Badge variant="outline" className="rounded-md px-2 font-mono text-[11px]">
                      {result.exchangeDisplay || result.exchange || result.quoteType}
                    </Badge>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        ) : isLoading ? (
          <div className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
            Searching...
          </div>
        ) : (
          <div className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
            No symbols found
          </div>
        )}
      </div>
    </div>
  );
}

function SymbolHeader({
  symbol,
  quote,
  ohlc,
  isFavorite,
  isRemovingFavorite,
  onRemoveFavorite,
  onSelectSymbol,
  recentSymbols,
}: {
  symbol: string | null;
  quote?: Quote;
  ohlc?: DailyOhlc;
  isFavorite: boolean;
  isRemovingFavorite: boolean;
  onRemoveFavorite: () => void;
  onSelectSymbol: (symbol: string) => void;
  recentSymbols: string[];
}) {
  const [isSearchOpen, setIsSearchOpen] = React.useState(false);
  const isPositive = quote ? quote.change >= 0 : true;
  const visibleRecentSymbols = React.useMemo(
    () => recentSymbols.filter((recentSymbol) => recentSymbol !== symbol),
    [recentSymbols, symbol],
  );

  function handleSelectSymbol(nextSymbol: string) {
    onSelectSymbol(nextSymbol.toUpperCase());
    setIsSearchOpen(false);
  }

  return (
    <header className="flex min-h-18 flex-col justify-center gap-2 border-b px-5 py-3 md:flex-row md:items-center md:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          {symbol ? (
            <Dialog open={isSearchOpen} onOpenChange={setIsSearchOpen}>
              <DialogTrigger asChild>
                <button
                  type="button"
                  className={cn(badgeVariants({ variant: "secondary" }), "font-mono cursor-pointer")}
                  aria-label={`Change selected symbol from ${symbol}`}
                  title="Click to change symbol"
                >
                  {symbol}
                </button>
              </DialogTrigger>
              <DialogContent
                showClose={false}
                overlayClassName="duration-0 data-[state=closed]:animate-none data-[state=open]:animate-none"
                className="left-1/2 top-6 max-h-[80vh] w-[min(calc(100vw-2rem),42rem)] max-w-none -translate-x-1/2 translate-y-0 gap-0 overflow-hidden rounded-3xl border-0 bg-background/95 p-0 shadow-2xl backdrop-blur duration-0 data-[state=closed]:animate-none data-[state=open]:animate-none"
              >
                <AnalysisSymbolSearchDialog
                  recentSymbols={visibleRecentSymbols}
                  onSelect={handleSelectSymbol}
                />
              </DialogContent>
            </Dialog>
          ) : (
            <Badge variant="secondary" className="font-mono">
              —
            </Badge>
          )}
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

type RightSidebarTool = "scanner" | "ai" | "news" | "details";

interface AiChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  thinking?: string;
  generatedAt?: string;
}

interface AnalysisNewsInstrument {
  symbol: string;
  name?: string | null;
  confidence?: number | null;
  matchReason?: string | null;
}

interface AnalysisNewsItem {
  id?: string;
  title: string;
  url: string;
  summary?: string | null;
  bodySnippet?: string | null;
  sourceName?: string | null;
  providerKey?: string | null;
  publishedAt?: string | null;
  discoveredAt?: string | null;
  sectors?: string[];
  relevanceScore?: number | null;
  instruments?: AnalysisNewsInstrument[];
}

interface AnalysisNewsCacheEntry {
  symbol: string;
  sector?: string | null;
  fetchedAt: string;
  expiresAt: number;
  results: AnalysisNewsItem[];
}

function getAnalysisNewsCacheKey(symbol: string, sector?: string | null): string {
  const suffix = sector ? `:${sector}` : ":symbol-only";
  return `${ANALYSIS_NEWS_CACHE_KEY_PREFIX}${symbol.toUpperCase()}${suffix}`;
}

function readAnalysisNewsCache(symbol: string, sector?: string | null): AnalysisNewsCacheEntry | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(getAnalysisNewsCacheKey(symbol, sector));
    if (!raw) return null;

    const cached = JSON.parse(raw) as Partial<AnalysisNewsCacheEntry>;
    if (!cached || cached.expiresAt !== undefined && cached.expiresAt <= Date.now()) {
      window.localStorage.removeItem(getAnalysisNewsCacheKey(symbol, sector));
      return null;
    }

    if (!Array.isArray(cached.results) || typeof cached.fetchedAt !== "string") return null;
    return {
      symbol: typeof cached.symbol === "string" ? cached.symbol : symbol.toUpperCase(),
      sector: typeof cached.sector === "string" ? cached.sector : sector ?? null,
      fetchedAt: cached.fetchedAt,
      expiresAt: typeof cached.expiresAt === "number" ? cached.expiresAt : Date.now() + ANALYSIS_NEWS_CACHE_TTL_MS,
      results: cached.results.filter((item): item is AnalysisNewsItem => (
        Boolean(item) &&
        typeof item.title === "string" &&
        typeof item.url === "string"
      )),
    };
  } catch {
    return null;
  }
}

function writeAnalysisNewsCache(entry: AnalysisNewsCacheEntry) {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.setItem(getAnalysisNewsCacheKey(entry.symbol, entry.sector), JSON.stringify(entry));
  } catch {
    // Ignore storage failures; the panel can still show the live response.
  }
}

function AnalysisRightSidebar({
  selectedSymbol,
  quote,
  ohlc,
  range,
  interval,
  activeTool,
  onToolChange,
  onSelect,
}: {
  selectedSymbol: string | null;
  quote?: Quote;
  ohlc?: DailyOhlc;
  range: ApiAnalysisRange;
  interval: AnalysisChartInterval;
  activeTool: RightSidebarTool | null;
  onToolChange: (tool: RightSidebarTool | null) => void;
  onSelect: (symbol: string) => void;
}) {

  return (
    <aside className="flex min-h-0 border-l bg-card/30">
      {activeTool ? (
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            {activeTool === "scanner" ? (
              <ScannerPanel onSelect={onSelect} />
            ) : activeTool === "ai" ? (
              <AiQuestionPanel selectedSymbol={selectedSymbol} quote={quote} range={range} interval={interval} />
            ) : activeTool === "news" ? (
              <NewsPanel selectedSymbol={selectedSymbol} quote={quote} />
            ) : (
              <SymbolDetailPanel symbol={selectedSymbol} quote={quote} ohlc={ohlc} />
            )}
          </div>
        </div>
      ) : null}
      <RightUtilityRail activeTool={activeTool} onToolChange={onToolChange} />
    </aside>
  );
}

function RightUtilityRail({
  activeTool,
  onToolChange,
}: {
  activeTool: RightSidebarTool | null;
  onToolChange: (tool: RightSidebarTool | null) => void;
}) {
  const tools: Array<{ id: RightSidebarTool; label: string; icon: React.ReactNode }> = [
    { id: "ai", label: "Ask AI", icon: <Bot className="size-4" aria-hidden="true" /> },
    { id: "scanner", label: "Scanner", icon: <BarChart2 className="size-4" aria-hidden="true" /> },
    { id: "news", label: "News", icon: <Newspaper className="size-4" aria-hidden="true" /> },
    { id: "details", label: "Symbol details", icon: <Info className="size-4" aria-hidden="true" /> },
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
          onClick={() => onToolChange(activeTool === tool.id ? null : tool.id)}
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

function highlightTradingSignals(text: string): React.ReactNode {
  const parts = text.split(/\b(bullish|bearish)\b/gi).filter(Boolean);

  return parts.map((part, index) => {
    const normalized = part.toLowerCase();

    if (normalized === "bullish") {
      return (
        <span key={index} className="rounded-sm bg-green-500/10 px-1 font-semibold text-green-700 dark:text-green-400">
          {part}
        </span>
      );
    }

    if (normalized === "bearish") {
      return (
        <span key={index} className="rounded-sm bg-red-500/10 px-1 font-semibold text-red-700 dark:text-red-400">
          {part}
        </span>
      );
    }

    return <React.Fragment key={index}>{part}</React.Fragment>;
  });
}

function renderInlineMarkdown(text: string, options: { highlightSignals?: boolean } = {}): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean);

  return parts.map((part, index) => {
    const content = part.startsWith("**") && part.endsWith("**") ? part.slice(2, -2) : part;
    const renderedContent = options.highlightSignals ? highlightTradingSignals(content) : content;

    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={index} className="font-semibold text-foreground">{renderedContent}</strong>;
    }

    return <React.Fragment key={index}>{renderedContent}</React.Fragment>;
  });
}

function renderFormattedText(content: string, options: { highlightSignals?: boolean } = {}): React.ReactNode {
  const lines = content.trim().split("\n");
  if (lines.length === 0) return null;

  const nodes: React.ReactNode[] = [];
  let listItems: string[] = [];
  let paragraph: string[] = [];

  function flushParagraph() {
    if (paragraph.length === 0) return;
    const text = paragraph.join("\n").trim();
    if (text) {
      nodes.push(
        <p key={`p-${nodes.length}`} className="whitespace-pre-wrap">
          {renderInlineMarkdown(text, options)}
        </p>,
      );
    }
    paragraph = [];
  }

  function flushList() {
    if (listItems.length === 0) return;
    nodes.push(
      <ul key={`ul-${nodes.length}`} className="list-disc space-y-1 pl-4">
        {listItems.map((item, index) => (
          <li key={index}>{renderInlineMarkdown(item, options)}</li>
        ))}
      </ul>,
    );
    listItems = [];
  }

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }

    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      flushParagraph();
      flushList();
      const level = heading[1].length;
      const headingText = heading[2];
      nodes.push(
        <p
          key={`h-${nodes.length}`}
          className={cn(
            "font-semibold text-foreground",
            level <= 2 ? "mt-2 text-sm" : "mt-1 text-xs uppercase tracking-wide",
          )}
        >
          {renderInlineMarkdown(headingText, options)}
        </p>,
      );
      continue;
    }

    const listItem = trimmed.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (listItem) {
      flushParagraph();
      listItems.push(listItem[1]);
      continue;
    }

    flushList();
    paragraph.push(line);
  }

  flushParagraph();
  flushList();

  return nodes;
}

function AiQuestionPanel({
  selectedSymbol,
  quote,
  range,
  interval,
}: {
  selectedSymbol: string | null;
  quote?: Quote;
  range: ApiAnalysisRange;
  interval: AnalysisChartInterval;
}) {
  const [draft, setDraft] = React.useState("");
  const [messages, setMessages] = React.useState<AiChatMessage[]>([]);
  const [error, setError] = React.useState<AnalysisErrorState | null>(null);
  const [streaming, setStreaming] = React.useState(false);
  const scrollRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    setMessages([]);
    setError(null);
    setDraft("");
  }, [selectedSymbol]);

  React.useEffect(() => {
    scrollRef.current?.scrollIntoView({ block: "end" });
  }, [messages, streaming]);

  async function handleAsk(event: React.FormEvent) {
    event.preventDefault();
    const content = draft.trim();
    if (!selectedSymbol || !content || streaming) return;

    const userMessage: AiChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content,
      generatedAt: new Date().toISOString(),
    };
    const assistantId = crypto.randomUUID();
    const assistantMessage: AiChatMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      thinking: "Preparing market context...",
    };
    const nextMessages = [...messages, userMessage, assistantMessage];

    setMessages(nextMessages);
    setDraft("");
    setError(null);
    setStreaming(true);

    try {
      const response = await fetch("/api/v1/analysis/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: selectedSymbol,
          messages: [...messages, userMessage].map((message) => ({
            role: message.role,
            content: message.content,
          })),
          range,
          interval,
        }),
      });

      if (!response.ok || !response.body) {
        const data = await response.json().catch(() => ({}));
        setError({
          message: data?.error ?? "AI could not answer this question.",
          settingsUrl: data?.settingsUrl,
        });
        setMessages((current) => current.filter((message) => message.id !== assistantId));
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";

        for (const eventBlock of events) {
          const eventName = eventBlock.match(/^event: (.+)$/m)?.[1];
          const dataLine = eventBlock.match(/^data: (.+)$/m)?.[1];
          if (!eventName || !dataLine) continue;

          const data = JSON.parse(dataLine) as { delta?: string; message?: string; generatedAt?: string; error?: string };

          if (eventName === "status") {
            setMessages((current) => current.map((message) =>
              message.id === assistantId
                ? { ...message, thinking: data.message ?? message.thinking }
                : message,
            ));
          } else if (eventName === "thinking") {
            setMessages((current) => current.map((message) =>
              message.id === assistantId
                ? { ...message, thinking: `${message.thinking ?? ""}${data.delta ?? ""}` }
                : message,
            ));
          } else if (eventName === "delta") {
            setMessages((current) => current.map((message) =>
              message.id === assistantId
                ? { ...message, content: `${message.content}${data.delta ?? ""}` }
                : message,
            ));
          } else if (eventName === "done") {
            setMessages((current) => current.map((message) =>
              message.id === assistantId
                ? { ...message, thinking: undefined, generatedAt: data.generatedAt }
                : message,
            ));
          } else if (eventName === "error") {
            setError({ message: data.error ?? "AI stream failed. Please try again." });
          }
        }
      }
    } catch {
      setError({ message: "AI could not answer this question." });
      setMessages((current) => current.filter((message) => message.id !== assistantId));
    } finally {
      setStreaming(false);
    }
  }

  const quickQuestions = [
    "What is the current technical setup?",
    "What risks should I watch right now?",
    "Where are likely support and resistance levels?",
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-3 border-b px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
              <Bot className="size-4" aria-hidden="true" />
              Ask AI
            </h2>
            <p className="truncate text-xs text-muted-foreground">
              {selectedSymbol ? `Chat about ${selectedSymbol}` : "Select a symbol to ask AI"}
            </p>
          </div>
          {selectedSymbol ? (
            <Badge variant="secondary" className="font-mono">
              {selectedSymbol}
            </Badge>
          ) : null}
        </div>

        {quote ? (
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-md border bg-background px-2 py-1.5">
              <p className="text-muted-foreground">Price</p>
              <p className="font-semibold tabular-nums">{formatMarketPrice(quote.price, quote.currency)}</p>
            </div>
            <div className="rounded-md border bg-background px-2 py-1.5">
              <p className="text-muted-foreground">Move</p>
              <p className={cn(
                "font-semibold tabular-nums",
                quote.changePercent >= 0 ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400",
              )}
              >
                {formatSignedPercent(quote.changePercent)}
              </p>
            </div>
          </div>
        ) : null}
      </div>

      {!selectedSymbol ? (
        <div className="flex min-h-0 flex-1 items-center p-4">
          <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground" role="status">
            Choose a symbol from your watchlist or scanner, then chat with AI about the current quote, recent bars, and latest headlines.
          </div>
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto p-3 scrollbar-none">
            <div className="space-y-3">
              {messages.length === 0 ? (
                <div className="rounded-lg border bg-background p-3 text-sm text-muted-foreground">
                  Ask a question to start a chat. Responses stream into this panel and use the selected symbol’s latest quote, chart range, and news.
                </div>
              ) : null}

              {messages.map((message) => (
                <article
                  key={message.id}
                  className={cn(
                    "rounded-lg border p-3 text-sm",
                    message.role === "user"
                      ? "ml-6 bg-primary text-primary-foreground"
                      : "mr-6 bg-background",
                  )}
                >
                  <div className="mb-1 flex items-center justify-between gap-2 text-[11px] opacity-80">
                    <span>{message.role === "user" ? "You" : "AI"}</span>
                    {message.generatedAt ? <span>{formatTimestamp(message.generatedAt)}</span> : null}
                  </div>
                  {message.thinking ? (
                    <div className="mb-2 rounded-md border bg-muted/40 p-2 text-xs text-muted-foreground">
                      <div className="mb-1 flex items-center gap-1.5 font-medium">
                        <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                        Thinking
                      </div>
                      <p className="whitespace-pre-wrap">{message.thinking}</p>
                    </div>
                  ) : null}
                  {message.content ? (
                    <div className={cn(
                      "space-y-2 leading-relaxed",
                      message.role === "assistant" ? "text-muted-foreground" : null,
                    )}
                    >
                      {renderFormattedText(message.content, { highlightSignals: message.role === "assistant" })}
                    </div>
                  ) : message.role === "assistant" ? (
                    <p className="text-muted-foreground">Waiting for response...</p>
                  ) : null}
                </article>
              ))}

              {error ? (
                <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm" role="alert">
                  <div className="flex gap-2 text-muted-foreground">
                    <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
                    <p>{error.message}</p>
                  </div>
                  {error.settingsUrl ? (
                    <Button asChild variant="outline" size="sm" className="w-full">
                      <a href={error.settingsUrl}>Open AI settings</a>
                    </Button>
                  ) : null}
                </div>
              ) : null}

              <div ref={scrollRef} />
            </div>
          </div>

          <form onSubmit={handleAsk} className="space-y-2 border-t p-3">
            {messages.length === 0 ? (
              <div className="flex flex-wrap gap-2">
                {quickQuestions.map((prompt) => (
                  <Button
                    key={prompt}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-auto whitespace-normal py-1.5 text-left text-[11px]"
                    disabled={streaming}
                    onClick={() => setDraft(prompt)}
                  >
                    {prompt}
                  </Button>
                ))}
              </div>
            ) : null}

            <div className="flex items-end gap-2">
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder={`Ask about ${selectedSymbol}'s setup, risk, levels, or news...`}
                disabled={streaming}
                rows={2}
                maxLength={1000}
                className="max-h-28 min-h-10 flex-1 resize-none rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50"
              />
              <Button type="submit" size="icon" disabled={streaming || draft.trim().length < 3} aria-label="Send AI chat message">
                {streaming ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Send className="size-4" aria-hidden="true" />}
              </Button>
            </div>
            <p className="text-[11px] leading-snug text-muted-foreground">
              Educational only. Press Enter to send, Shift+Enter for a new line.
            </p>
          </form>
        </>
      )}
    </div>
  );
}

function NewsPanel({
  selectedSymbol,
  quote,
}: {
  selectedSymbol: string | null;
  quote?: Quote;
}) {
  const [news, setNews] = React.useState<AnalysisNewsCacheEntry | null>(null);
  const [isLoading, setIsLoading] = React.useState(false);
  const [error, setError] = React.useState<AnalysisErrorState | null>(null);

  const symbol = selectedSymbol?.toUpperCase() ?? null;
  const inferredSector = React.useMemo(() => inferNewsSectorFromQuote(quote), [quote]);

  const fetchNews = React.useCallback(async (force = false) => {
    if (!symbol) return;

    if (!force) {
      const cached = readAnalysisNewsCache(symbol, inferredSector);
      if (cached) {
        setNews(cached);
        setError(null);
        return;
      }
    }

    setIsLoading(true);
    setError(null);

    try {
      const params = new URLSearchParams({
        symbol,
        limit: "10",
        since: getLocalDayStartIso(),
      });
      if (inferredSector) params.set("sector", inferredSector);
      const response = await fetch(`/api/news?${params.toString()}`);
      const data = await response.json();

      if (!response.ok) {
        setError({
          message: data?.error ?? "Failed to fetch latest news",
        });
        return;
      }

      const entry: AnalysisNewsCacheEntry = {
        symbol,
        sector: inferredSector,
        fetchedAt: data?.fetchedAt ?? new Date().toISOString(),
        expiresAt: Date.now() + ANALYSIS_NEWS_CACHE_TTL_MS,
        results: Array.isArray(data?.items) ? data.items : [],
      };
      writeAnalysisNewsCache(entry);
      setNews(entry);
      toast.success("News panel updated");
    } catch {
      setError({ message: "Failed to fetch latest news" });
    } finally {
      setIsLoading(false);
    }
  }, [inferredSector, symbol]);

  React.useEffect(() => {
    setError(null);

    if (!symbol) {
      setNews(null);
      return;
    }

    const cached = readAnalysisNewsCache(symbol, inferredSector);
    if (cached) {
      setNews(cached);
      return;
    }

    setNews(null);
    void fetchNews(false);
  }, [fetchNews, inferredSector, symbol]);

  const items = news?.results ?? [];

  return (
    <section className="flex h-full min-h-0 flex-col">
      <div className="space-y-3 border-b px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold tracking-tight">News</h2>
            <p className="truncate text-xs text-muted-foreground">
              {symbol ? `Latest headlines for ${symbol}` : "Select a symbol to load headlines"}
              {news?.fetchedAt ? ` • ${formatTimestamp(news.fetchedAt)}` : ""}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0"
            disabled={!symbol || isLoading}
            onClick={() => void fetchNews(true)}
            aria-label="Fetch latest news"
            title="Fetch latest news"
          >
            <RefreshCw className={cn("size-4", isLoading ? "animate-spin" : null)} aria-hidden="true" />
          </Button>
        </div>

        <Button
          type="button"
          size="sm"
          className="h-8 w-full"
          variant="secondary"
          disabled={!symbol || isLoading}
          onClick={() => void fetchNews(true)}
        >
          {isLoading ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
          Fetch latest news
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2 scrollbar-none">
        {!symbol ? (
          <div className="p-4 text-sm text-muted-foreground" role="status">
            Select a watchlist symbol to see recent related market headlines.
          </div>
        ) : isLoading && !news ? (
          <div className="space-y-2 p-2" aria-label="Loading news headlines" aria-busy="true">
            {Array.from({ length: 5 }).map((_, index) => (
              <Skeleton key={index} className="h-24 w-full" />
            ))}
          </div>
        ) : error ? (
          <div className="space-y-2 p-4 text-sm text-muted-foreground" role="alert">
            <p>{error.message}</p>
            {error.settingsUrl ? (
              <a className="text-primary underline-offset-4 hover:underline" href={error.settingsUrl}>
                Open AI settings
              </a>
            ) : null}
          </div>
        ) : items.length === 0 ? (
          <div className="p-4 text-sm text-muted-foreground" role="status">
            No news headlines were returned for {symbol} today.
          </div>
        ) : (
          <div className="space-y-2">
            {items.map((item) => {
              const snippet = item.summary || item.bodySnippet;
              const primaryInstrument = item.instruments?.[0];

              return (
                <a
                  key={`${item.url}-${item.title}`}
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="block rounded-md border bg-background p-3 transition-colors hover:bg-accent"
                >
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="line-clamp-2 text-sm font-semibold leading-snug">{item.title}</h3>
                    <ExternalLink className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {item.sourceName || item.providerKey ? (
                      <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                        {item.sourceName || item.providerKey}
                      </Badge>
                    ) : null}
                    {item.publishedAt ? (
                      <span className="text-[11px] text-muted-foreground">{formatNewsTimestamp(item.publishedAt)}</span>
                    ) : item.discoveredAt ? (
                      <span className="text-[11px] text-muted-foreground">Found {formatNewsTimestamp(item.discoveredAt)}</span>
                    ) : null}
                    {typeof item.relevanceScore === "number" ? (
                      <span className="text-[11px] text-muted-foreground">
                        {(item.relevanceScore * 100).toFixed(0)}% relevant
                      </span>
                    ) : null}
                  </div>

                  {snippet ? (
                    <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-muted-foreground">{snippet}</p>
                  ) : null}

                  {item.sectors?.length || primaryInstrument ? (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {primaryInstrument ? (
                        <Badge variant="outline" className="h-5 px-1.5 font-mono text-[10px]">
                          {primaryInstrument.symbol}
                          {typeof primaryInstrument.confidence === "number" ? ` ${(primaryInstrument.confidence * 100).toFixed(0)}%` : ""}
                        </Badge>
                      ) : null}
                      {item.sectors?.slice(0, 3).map((sector) => (
                        <Badge key={sector} variant="outline" className="h-5 px-1.5 text-[10px] capitalize">
                          {sector}
                        </Badge>
                      ))}
                    </div>
                  ) : null}

                  <p className="mt-2 truncate text-[11px] text-muted-foreground">{item.url}</p>
                </a>
              );
            })}
          </div>
        )}
      </div>

      {news?.fetchedAt ? (
        <p className="border-t px-4 py-2 text-[11px] leading-snug text-muted-foreground">
          Cached for 5 days. Last fetched {new Date(news.fetchedAt).toLocaleString()}.
        </p>
      ) : null}
    </section>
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
  const [removingSymbol, setRemovingSymbol] = React.useState<string | null>(null);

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

  async function handleRemoveSymbol(symbol: string) {
    if (!activeWatchlist || removingSymbol) return;

    setRemovingSymbol(symbol);
    try {
      const response = await fetch(
        `/api/v1/watchlists/${activeWatchlist.id}/symbols/${encodeURIComponent(symbol)}`,
        { method: "DELETE" },
      );

      if (!response.ok) {
        throw new Error("Failed to remove symbol");
      }

      await mutateWatchlist();
      toast.success(`${symbol} removed from ${activeWatchlist.name}`);
    } catch {
      toast.error(`Failed to remove ${symbol} from ${activeWatchlist.name}`);
    } finally {
      setRemovingSymbol(null);
    }
  }

  return (
    <>
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-start justify-between gap-2 border-b px-3 py-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold tracking-tight">Watchlist</h2>
            {/*<p className="truncate text-[11px] text-muted-foreground">
              {activeWatchlist ? activeWatchlist.name : "No watchlist"}
            </p>*/}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 shrink-0"
            disabled={!activeWatchlist}
            onClick={() => setAddSymbolOpen(true)}
            aria-label="Add symbol to watchlist"
          >
            <Plus className="size-4" aria-hidden="true" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-1.5 scrollbar-none">
          {isLoading ? (
            <div className="space-y-1.5 p-1" aria-label="Loading watchlist" aria-busy="true">
              {Array.from({ length: 8 }).map((_, index) => (
                <Skeleton key={index} className="h-10 w-full" />
              ))}
            </div>
          ) : error ? (
            <div className="p-3 text-xs text-muted-foreground" role="status">
              Failed to load watchlist.
            </div>
          ) : items.length === 0 ? (
            <div className="p-3 text-xs text-muted-foreground" role="status">
              No symbols yet. Use the add button above.
            </div>
          ) : (
            <div className="space-y-1">
              {items.map((item) => (
                <WatchlistRow
                  key={item.symbol}
                  symbol={item.symbol}
                  quote={item.quote}
                  selected={selectedSymbol === item.symbol}
                  removing={removingSymbol === item.symbol}
                  onSelect={onSelect}
                  onRemove={handleRemoveSymbol}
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
  removing,
  onSelect,
  onRemove,
}: {
  symbol: string;
  quote: Quote | null;
  selected: boolean;
  removing: boolean;
  onSelect: (symbol: string) => void;
  onRemove: (symbol: string) => void;
}) {
  const isPositive = (quote?.changePercent ?? 0) >= 0;

  return (
    <div
      className={cn(
        "group grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-1 rounded-md text-xs transition-colors",
        selected ? "bg-primary/10 text-primary" : "hover:bg-accent",
      )}
    >
      <button
        type="button"
        onClick={() => onSelect(symbol)}
        className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-2 pl-2 text-left"
      >
        <p className="min-w-0 truncate font-mono font-semibold">{symbol}</p>
        <div className="shrink-0 text-right tabular-nums">
          <p className="font-medium">{quote ? quote.price.toFixed(2) : "—"}</p>
          <p
            className={cn(
              "text-[11px] font-medium",
              isPositive ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400",
            )}
          >
            {quote ? `${quote.changePercent >= 0 ? "+" : ""}${quote.changePercent.toFixed(2)}%` : "—"}
          </p>
        </div>
      </button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn(
          "mr-1 size-7 shrink-0 text-muted-foreground hover:text-destructive hover:opacity-100 focus-visible:opacity-100 group-hover:opacity-100",
          removing ? "opacity-100" : "opacity-0",
        )}
        disabled={removing}
        onClick={() => onRemove(symbol)}
        aria-label={`Remove ${symbol} from watchlist`}
        title={`Remove ${symbol} from watchlist`}
      >
        {removing ? (
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <Trash2 className="size-3.5" aria-hidden="true" />
        )}
      </Button>
    </div>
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
    <section className="h-full overflow-auto p-4">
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
  const [rightSidebarWidth, setRightSidebarWidth] = React.useState(DEFAULT_ANALYSIS_RIGHT_SIDEBAR_WIDTH);
  const [activeRightSidebarTool, setActiveRightSidebarTool] = React.useState<RightSidebarTool | null>("ai");
  const [recentSymbols, setRecentSymbols] = React.useState<string[]>([]);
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
    try {
      const savedWidth = window.localStorage.getItem(ANALYSIS_RIGHT_SIDEBAR_WIDTH_KEY);
      if (savedWidth) {
        const parsedWidth = Number.parseInt(savedWidth, 10);
        if (Number.isFinite(parsedWidth)) setRightSidebarWidth(clampSidebarWidth(parsedWidth));
      }

      const savedTool = window.localStorage.getItem(ANALYSIS_RIGHT_SIDEBAR_TOOL_KEY);
      if (savedTool === "collapsed") {
        setActiveRightSidebarTool(null);
      } else if (isRightSidebarTool(savedTool)) {
        setActiveRightSidebarTool(savedTool);
      }
    } catch {
      // Ignore storage access failures.
    }
  }, []);

  React.useEffect(() => {
    try {
      const savedRecentSymbols = window.localStorage.getItem(ANALYSIS_RECENT_SYMBOLS_KEY);
      if (!savedRecentSymbols) return;

      const parsedRecentSymbols = JSON.parse(savedRecentSymbols);
      if (!Array.isArray(parsedRecentSymbols)) return;

      setRecentSymbols(
        parsedRecentSymbols
          .filter((recentSymbol): recentSymbol is string => typeof recentSymbol === "string")
          .map((recentSymbol) => recentSymbol.toUpperCase())
          .slice(0, ANALYSIS_RECENT_SYMBOL_LIMIT),
      );
    } catch {
      // Ignore storage access failures.
    }
  }, []);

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
    const normalizedSymbol = symbol.toUpperCase();

    setSelectedSymbol(normalizedSymbol);
    setRecentSymbols((currentSymbols) => {
      const nextSymbols = [
        normalizedSymbol,
        ...currentSymbols.filter((currentSymbol) => currentSymbol !== normalizedSymbol),
      ].slice(0, ANALYSIS_RECENT_SYMBOL_LIMIT);

      try {
        window.localStorage.setItem(ANALYSIS_RECENT_SYMBOLS_KEY, JSON.stringify(nextSymbols));
      } catch {
        // Ignore storage access failures.
      }

      return nextSymbols;
    });
    setAnalysisResult(null);
    setAnalysisError(null);
    setPlannerCalculation(null);
    setHoveredBar(null);
    router.replace(`/analysis?symbol=${encodeURIComponent(normalizedSymbol)}`);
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

  function handleSidebarResizeStart(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = rightSidebarWidth;

    function handlePointerMove(moveEvent: PointerEvent) {
      const nextWidth = clampSidebarWidth(startWidth - (moveEvent.clientX - startX));
      setRightSidebarWidth(nextWidth);
    }

    function handlePointerUp() {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    }

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp, { once: true });
  }

  React.useEffect(() => {
    try {
      window.localStorage.setItem(ANALYSIS_RIGHT_SIDEBAR_WIDTH_KEY, String(rightSidebarWidth));
    } catch {
      // Ignore storage access failures.
    }
  }, [rightSidebarWidth]);

  React.useEffect(() => {
    try {
      window.localStorage.setItem(ANALYSIS_RIGHT_SIDEBAR_TOOL_KEY, activeRightSidebarTool ?? "collapsed");
    } catch {
      // Ignore storage access failures.
    }
  }, [activeRightSidebarTool]);

  const rightSidebarGridColumns = `${ANALYSIS_WATCHLIST_WIDTH}px minmax(0, 1fr) ${activeRightSidebarTool ? "6px" : "0px"} ${activeRightSidebarTool ? `${rightSidebarWidth}px` : "48px"}`;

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

      <div
        className="grid h-full min-h-0"
        style={{ gridTemplateColumns: rightSidebarGridColumns }}
      >
        <aside className="min-h-0 overflow-hidden border-r bg-card/30">
          <WatchlistPanel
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
        </aside>

        <main className="flex min-h-0 min-w-0 flex-col overflow-hidden">
          <SymbolHeader
            symbol={selectedSymbol}
            quote={quote}
            ohlc={headerOhlc}
            isFavorite={selectedSymbolInWatchlist}
            isRemovingFavorite={removingFavorite}
            onRemoveFavorite={handleRemoveSelectedSymbolFromWatchlist}
            onSelectSymbol={handleSelectSymbol}
            recentSymbols={recentSymbols}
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

        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize analysis sidebar"
          title="Resize sidebar"
          tabIndex={0}
          className={cn(
            "group relative cursor-col-resize bg-border/60 outline-none transition-colors hover:bg-primary/40 focus-visible:bg-primary/50",
            !activeRightSidebarTool && "pointer-events-none opacity-0",
          )}
          onPointerDown={handleSidebarResizeStart}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              setRightSidebarWidth((width) => clampSidebarWidth(width + 24));
            } else if (event.key === "ArrowRight") {
              event.preventDefault();
              setRightSidebarWidth((width) => clampSidebarWidth(width - 24));
            } else if (event.key === "Home") {
              event.preventDefault();
              setRightSidebarWidth(MIN_ANALYSIS_RIGHT_SIDEBAR_WIDTH);
            } else if (event.key === "End") {
              event.preventDefault();
              setRightSidebarWidth(MAX_ANALYSIS_RIGHT_SIDEBAR_WIDTH);
            }
          }}
        >
          <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-transparent transition-colors group-hover:bg-primary group-focus-visible:bg-primary" />
        </div>

        <AnalysisRightSidebar
          selectedSymbol={selectedSymbol}
          quote={quote}
          ohlc={headerOhlc}
          range={marketDataRange}
          interval={interval}
          activeTool={activeRightSidebarTool}
          onToolChange={setActiveRightSidebarTool}
          onSelect={handleSelectSymbol}
        />
      </div>
    </div>
  );
}
