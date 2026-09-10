"use client";

import * as React from "react";
import useSWR from "swr";
import { Loader2, RefreshCw } from "lucide-react";
import { MostActiveScreenerTable } from "@/components/screener/MostActiveScreenerTable";
import { ScreenerAnalysisPanel } from "@/components/screener/ScreenerAnalysisPanel";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Select, SelectItem } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { type AnalyzeStockSuccess } from "@/lib/analysis/types";
import { type MostActiveSymbol } from "@/lib/market-data/types";

const SCREENER_LIMITS = [10, 25, 50, 100] as const;

type ScreenerLimit = (typeof SCREENER_LIMITS)[number];

type ScreenerResponse = {
  screen: "most_active";
  region: "CA";
  generatedAt: string;
  items: MostActiveSymbol[];
  provider: {
    name: string;
    delayed: boolean;
    disclaimer: string;
  };
};

type AnalyzeStockApiResponse = AnalyzeStockSuccess | { error: string };

type AnalyzeStocksBatchApiResponse = {
  requested: number;
  completed: number;
  failed: number;
  results: Record<string, AnalyzeStockSuccess>;
  errors: Record<string, string>;
} | { error: string };

const fetcher = async (url: string) => {
  const response = await fetch(url);
  const data = await response.json();

  if (!response.ok) {
    throw new Error(data?.error ?? "Failed to fetch screener results");
  }

  return data;
};

function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString();
}

export function ScreenerPageClient() {
  const [limit, setLimit] = React.useState<ScreenerLimit>(25);
  const [selectedSymbol, setSelectedSymbol] = React.useState<string | null>(null);
  const [analyzingSymbol, setAnalyzingSymbol] = React.useState<string | null>(null);
  const [isAnalyzingAll, setIsAnalyzingAll] = React.useState(false);
  const [analyzeAllProgress, setAnalyzeAllProgress] = React.useState({ completed: 0, total: 0 });
  const [analysisResults, setAnalysisResults] = React.useState<Record<string, AnalyzeStockSuccess>>({});
  const [analysisErrors, setAnalysisErrors] = React.useState<Record<string, string>>({});

  const screenerUrl = `/api/v1/market/screener?screen=most_active&region=CA&limit=${limit}`;
  const { data, error, isLoading, isValidating, mutate } = useSWR<ScreenerResponse>(
    screenerUrl,
    fetcher,
    { refreshInterval: 60_000 },
  );

  const selectedResult = selectedSymbol ? analysisResults[selectedSymbol] ?? null : null;
  const selectedError = selectedSymbol ? analysisErrors[selectedSymbol] ?? null : null;
  async function analyzeSymbol(symbol: string): Promise<void> {
    setAnalysisErrors((current) => {
      const next = { ...current };
      delete next[symbol];
      return next;
    });

    try {
      const response = await fetch("/api/v1/analysis/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol,
          range: "1mo",
          interval: "5m",
        }),
      });
      const payload = (await response.json()) as AnalyzeStockApiResponse;

      if (!response.ok || "error" in payload) {
        throw new Error("error" in payload ? payload.error : "Failed to analyze symbol");
      }

      setAnalysisResults((current) => ({ ...current, [symbol]: payload }));
    } catch (err) {
      setAnalysisErrors((current) => ({
        ...current,
        [symbol]: err instanceof Error ? err.message : "Failed to analyze symbol",
      }));
    }
  }

  async function handleAnalyze(symbol: string) {
    setSelectedSymbol(symbol);
    setAnalyzingSymbol(symbol);

    try {
      await analyzeSymbol(symbol);
    } finally {
      setAnalyzingSymbol((current) => (current === symbol ? null : current));
    }
  }

  async function handleAnalyzeAll() {
    if (!data?.items.length || isAnalyzingAll) return;

    const symbols = data.items.map((item) => item.symbol);
    setIsAnalyzingAll(true);
    setAnalyzeAllProgress({ completed: 0, total: symbols.length });
    setSelectedSymbol(symbols[0] ?? null);
    setAnalyzingSymbol(null);

    try {
      const response = await fetch("/api/v1/analysis/analyze-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbols,
          range: "1mo",
          interval: "5m",
        }),
      });
      const payload = (await response.json()) as AnalyzeStocksBatchApiResponse;

      if (!response.ok || "error" in payload) {
        throw new Error("error" in payload ? payload.error : "Failed to analyze symbols");
      }

      setAnalysisResults((current) => ({ ...current, ...payload.results }));
      setAnalysisErrors((current) => ({ ...current, ...payload.errors }));
      setAnalyzeAllProgress({ completed: payload.completed + payload.failed, total: payload.requested });

      const firstResultSymbol = Object.keys(payload.results)[0];
      const firstErrorSymbol = Object.keys(payload.errors)[0];
      setSelectedSymbol(firstResultSymbol ?? firstErrorSymbol ?? symbols[0] ?? null);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to analyze symbols";
      setAnalysisErrors((current) => ({
        ...current,
        ...Object.fromEntries(symbols.map((symbol) => [symbol, message])),
      }));
    } finally {
      setIsAnalyzingAll(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-6 overflow-hidden">
      <div className="shrink-0">
        <h1 className="text-2xl font-semibold tracking-tight">Screener</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">
          View Canada’s most active stocks and run per-symbol trading analysis.
        </p>
      </div>

      <div className="grid min-h-0 flex-1 gap-6 overflow-hidden xl:grid-cols-[minmax(0,1.35fr)_minmax(360px,0.9fr)]">
        <Card className="min-h-0 min-w-0 overflow-hidden py-0">
          <CardHeader className="shrink-0 border-b py-4">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle>Most active stocks</CardTitle>
                <CardDescription>
                  Default screen: Canada most-active equities. Provider order is preserved.
                  {data?.generatedAt ? ` Updated ${formatTimestamp(data.generatedAt)}.` : ""}
                </CardDescription>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void handleAnalyzeAll()}
                  disabled={!data?.items.length || isAnalyzingAll || Boolean(analyzingSymbol)}
                >
                  {isAnalyzingAll ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                  {isAnalyzingAll
                    ? `Analyzing ${analyzeAllProgress.total}`
                    : "Analyze all"}
                </Button>
                <label className="whitespace-nowrap text-sm font-medium" htmlFor="screener-limit">
                  Rows
                </label>
                <Select
                  id="screener-limit"
                  className="w-24"
                  value={String(limit)}
                  onChange={(event) => setLimit(Number(event.target.value) as ScreenerLimit)}
                >
                  {SCREENER_LIMITS.map((value) => (
                    <SelectItem key={value} value={String(value)}>
                      {value}
                    </SelectItem>
                  ))}
                </Select>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  aria-label="Refresh screener results"
                  title="Refresh"
                  onClick={() => void mutate()}
                  disabled={isValidating}
                >
                  <RefreshCw className={isValidating ? "size-4 animate-spin" : "size-4"} aria-hidden="true" />
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="relative min-h-0 flex-1 overflow-auto p-0">
            {isLoading ? (
              <div className="space-y-3 p-4" aria-busy="true" aria-label="Loading screener results">
                {Array.from({ length: 8 }).map((_, index) => (
                  <Skeleton key={index} className="h-12 w-full" />
                ))}
              </div>
            ) : error ? (
              <div className="p-6 text-sm text-muted-foreground" role="alert">
                {error instanceof Error ? error.message : "Failed to load screener results"}
              </div>
            ) : !data || data.items.length === 0 ? (
              <div className="p-6 text-sm text-muted-foreground">
                No most-active stocks were returned for Canada. Try refreshing later.
              </div>
            ) : (
              <MostActiveScreenerTable
                items={data.items}
                selectedSymbol={selectedSymbol}
                analyzingSymbol={analyzingSymbol}
                analysisResults={analysisResults}
                onAnalyze={handleAnalyze}
              />
            )}
          </CardContent>
        </Card>

        <aside className="min-h-0 min-w-0 overflow-auto">
          <div className="space-y-3">
            <ScreenerAnalysisPanel
              symbol={selectedSymbol}
              result={selectedResult}
              error={selectedError}
              isLoading={Boolean(selectedSymbol && analyzingSymbol === selectedSymbol)}
            />
            {data?.provider.disclaimer ? (
              <p className="px-1 text-xs text-muted-foreground">
                {data.provider.disclaimer}
              </p>
            ) : null}
          </div>
        </aside>
      </div>
    </div>
  );
}
