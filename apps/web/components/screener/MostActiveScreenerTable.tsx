"use client";

import * as React from "react";
import useSWR from "swr";
import { ArrowUpDown, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { CandlestickChart } from "@/components/market/CandlestickChart";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { type AnalyzeStockSuccess } from "@/lib/analysis/types";
import { type Bar, type BarMeta, type MostActiveSymbol } from "@/lib/market-data/types";

interface MostActiveScreenerTableProps {
  items: MostActiveSymbol[];
  selectedSymbol: string | null;
  analyzingSymbol: string | null;
  analysisResults: Record<string, AnalyzeStockSuccess>;
  onAnalyze: (symbol: string) => void;
}

type SortKey = "price" | "change" | "changePercent" | "volume" | "status";
type SortDirection = "asc" | "desc";

type SortState = {
  key: SortKey;
  direction: SortDirection;
} | null;

type ChartBarsResponse = {
  bars: Bar[];
  meta: BarMeta;
};

const chartFetcher = async (url: string): Promise<ChartBarsResponse> => {
  const response = await fetch(url);
  const data = await response.json();

  if (!response.ok) {
    throw new Error(data?.error ?? "Failed to fetch chart data");
  }

  return data;
};

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 0,
  }).format(value);
}

function formatPrice(value: number, currency: string): string {
  if (!Number.isFinite(value) || value <= 0) return "—";

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency || "CAD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatSignedPrice(value: number, currency: string): string {
  if (!Number.isFinite(value)) return "—";

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency || "CAD",
    signDisplay: "exceptZero",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatSignedPercent(value: number): string {
  if (!Number.isFinite(value)) return "—";

  return new Intl.NumberFormat("en-US", {
    signDisplay: "exceptZero",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value) + "%";
}

function getChangeClassName(value: number): string {
  if (value > 0) return "text-green-600 dark:text-green-400";
  if (value < 0) return "text-red-600 dark:text-red-400";
  return "text-muted-foreground";
}

function getAnalysisStatus(result: AnalyzeStockSuccess | undefined, isAnalyzing = false) {
  if (isAnalyzing) return { label: "Analyzing", variant: "secondary" as const, rank: 5 };

  const recommendation = result?.analysis.recommendation;

  switch (recommendation) {
    case "bullish":
      return { label: "Pass", variant: "success" as const, rank: 1 };
    case "watch":
      return { label: "Watch", variant: "warning" as const, rank: 2 };
    case "neutral":
      return { label: "Neutral", variant: "secondary" as const, rank: 3 };
    case "bearish":
      return { label: "Bearish", variant: "destructive" as const, rank: 4 };
    default:
      return { label: "Ready", variant: "outline" as const, rank: 6 };
  }
}

function getSortValue(item: MostActiveSymbol, sortKey: SortKey, analysisResults: Record<string, AnalyzeStockSuccess>, analyzingSymbol: string | null): number | string {
  switch (sortKey) {
    case "price":
      return item.regularMarketPrice;
    case "change":
      return item.regularMarketChange;
    case "changePercent":
      return item.regularMarketChangePercent;
    case "volume":
      return item.volume;
    case "status":
      return getAnalysisStatus(analysisResults[item.symbol], analyzingSymbol === item.symbol).rank;
  }
}

function SortableHeader({
  label,
  sortKey,
  sort,
  onSort,
  className = "",
}: {
  label: string;
  sortKey: SortKey;
  sort: SortState;
  onSort: (key: SortKey) => void;
  className?: string;
}) {
  const isActive = sort?.key === sortKey;
  const directionLabel = isActive ? (sort.direction === "asc" ? "ascending" : "descending") : "not sorted";

  return (
    <button
      type="button"
      className={`inline-flex items-center gap-1 hover:text-foreground ${className}`}
      aria-label={`Sort by ${label}; currently ${directionLabel}`}
      onClick={() => onSort(sortKey)}
    >
      <span>{label}</span>
      <ArrowUpDown className="size-3.5" aria-hidden="true" />
      {isActive ? <span className="sr-only">({directionLabel})</span> : null}
    </button>
  );
}

export function MostActiveScreenerTable({
  items,
  selectedSymbol,
  analyzingSymbol,
  analysisResults,
  onAnalyze,
}: MostActiveScreenerTableProps) {
  const [sort, setSort] = React.useState<SortState>(null);
  const [chartSymbol, setChartSymbol] = React.useState<string | null>(null);

  function handleSort(key: SortKey) {
    setSort((current) => {
      if (current?.key === key) {
        return { key, direction: current.direction === "asc" ? "desc" : "asc" };
      }

      return { key, direction: "desc" };
    });
  }

  const sortedItems = React.useMemo(() => {
    if (!sort) return items;

    return [...items].sort((a, b) => {
      const aValue = getSortValue(a, sort.key, analysisResults, analyzingSymbol);
      const bValue = getSortValue(b, sort.key, analysisResults, analyzingSymbol);

      const comparison = typeof aValue === "number" && typeof bValue === "number"
        ? aValue - bValue
        : String(aValue).localeCompare(String(bValue));

      return sort.direction === "asc" ? comparison : -comparison;
    });
  }, [analysisResults, analyzingSymbol, items, sort]);

  const chartItem = chartSymbol ? items.find((item) => item.symbol === chartSymbol) ?? null : null;
  const chartUrl = chartSymbol
    ? `/api/v1/market/bars/${encodeURIComponent(chartSymbol)}?range=1d&interval=5m`
    : null;
  const { data: chartData, error: chartError, isLoading: isChartLoading } = useSWR<ChartBarsResponse>(
    chartUrl,
    chartFetcher,
  );

  return (
    <div className="relative min-h-full">
      <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Symbol</TableHead>
          <TableHead>Name</TableHead>
          <TableHead className="text-right">
            <SortableHeader label="Price" sortKey="price" sort={sort} onSort={handleSort} className="ml-auto" />
          </TableHead>
          <TableHead className="text-right">
            <SortableHeader label="Change" sortKey="change" sort={sort} onSort={handleSort} className="ml-auto" />
          </TableHead>
          <TableHead className="text-right">
            <SortableHeader label="Change %" sortKey="changePercent" sort={sort} onSort={handleSort} className="ml-auto" />
          </TableHead>
          <TableHead className="text-right">
            <SortableHeader label="Volume" sortKey="volume" sort={sort} onSort={handleSort} className="ml-auto" />
          </TableHead>
          <TableHead className="text-right">Avg Vol (3M)</TableHead>
          <TableHead>
            <SortableHeader label="Status" sortKey="status" sort={sort} onSort={handleSort} />
          </TableHead>
          <TableHead className="text-right">Action</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sortedItems.map((item) => {
          const isAnalyzing = analyzingSymbol === item.symbol;
          const isSelected = selectedSymbol === item.symbol;
          const analysisResult = analysisResults[item.symbol];
          const status = getAnalysisStatus(analysisResult, isAnalyzing);
          const hasAnalysis = Boolean(analysisResult);

          return (
            <TableRow key={item.symbol} data-state={isSelected ? "selected" : undefined}>
              <TableCell>
                <Button
                  type="button"
                  variant="link"
                  className="h-auto p-0 font-mono font-semibold"
                  aria-label={`Open 1 day chart for ${item.symbol}`}
                  onClick={() => setChartSymbol(item.symbol)}
                >
                  {item.symbol}
                </Button>
              </TableCell>
              <TableCell className="min-w-48 whitespace-normal">
                <div className="font-medium">{item.shortName || item.symbol}</div>
                <div className="text-xs text-muted-foreground">{item.quoteType || "EQUITY"}</div>
              </TableCell>
              <TableCell className="text-right font-mono">
                {formatPrice(item.regularMarketPrice, item.currency)}
              </TableCell>
              <TableCell className={`text-right font-mono ${getChangeClassName(item.regularMarketChange)}`}>
                {formatSignedPrice(item.regularMarketChange, item.currency)}
              </TableCell>
              <TableCell className={`text-right font-mono ${getChangeClassName(item.regularMarketChangePercent)}`}>
                {formatSignedPercent(item.regularMarketChangePercent)}
              </TableCell>
              <TableCell className="text-right font-mono">
                {formatNumber(item.volume)}
              </TableCell>
              <TableCell className="text-right font-mono">
                {formatNumber(item.averageDailyVolume3Month)}
              </TableCell>
              <TableCell>
                {isAnalyzing ? (
                  <Badge variant="secondary">Analyzing</Badge>
                ) : (
                  <Badge variant={status.variant}>{status.label}</Badge>
                )}
              </TableCell>
              <TableCell className="text-right">
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={hasAnalysis ? "outline" : "default"}
                    disabled={isAnalyzing}
                    aria-label={`${hasAnalysis ? "Rerun analysis for" : "Analyze"} ${item.symbol}`}
                    onClick={() => onAnalyze(item.symbol)}
                  >
                    {isAnalyzing ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
                    {hasAnalysis ? "Rerun" : "Analyze"}
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
      </Table>

      {chartSymbol ? (
        <div className="absolute inset-0 z-10 flex min-h-full flex-col bg-card" role="region" aria-label={`${chartSymbol} 1 day chart`}>
          <div className="flex shrink-0 items-start justify-between gap-4 border-b bg-card/95 p-4">
            <div>
              <h3 className="text-base font-semibold">{chartSymbol} 1D chart</h3>
              <p className="text-sm text-muted-foreground">
                {chartItem?.shortName ?? chartSymbol} • 5-minute bars for the current 1-day range.
              </p>
            </div>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={`Close ${chartSymbol} chart`}
              onClick={() => setChartSymbol(null)}
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-auto p-4">
            {isChartLoading ? (
              <div className="flex h-full min-h-[420px] items-center justify-center rounded-md border text-sm text-muted-foreground" aria-busy="true">
                <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
                Loading chart…
              </div>
            ) : chartError ? (
              <div className="rounded-md border border-destructive/40 p-6 text-sm text-muted-foreground" role="alert">
                {chartError instanceof Error ? chartError.message : "Failed to load chart data"}
              </div>
            ) : chartData && chartSymbol ? (
              <CandlestickChart
                bars={chartData.bars}
                symbol={chartSymbol}
                interval="5m"
                currency={chartData.meta.currency || chartItem?.currency || "CAD"}
                height={420}
                selectedRange="1d"
                availableRanges={["1d"]}
                showIntervalControls={false}
                showIndicatorControls={false}
                enableRealtime={false}
              />
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
