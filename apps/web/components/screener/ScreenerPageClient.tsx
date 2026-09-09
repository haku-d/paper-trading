"use client";

import * as React from "react";
import useSWR from "swr";
import { RefreshCw } from "lucide-react";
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
  const analyzedSymbols = React.useMemo(
    () => new Set(Object.keys(analysisResults)),
    [analysisResults],
  );

  async function handleAnalyze(symbol: string) {
    setSelectedSymbol(symbol);
    setAnalyzingSymbol(symbol);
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
    } finally {
      setAnalyzingSymbol((current) => (current === symbol ? null : current));
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Screener</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            View Canada’s most active stocks and run per-symbol trading analysis.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-sm font-medium" htmlFor="screener-limit">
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
            variant="outline"
            onClick={() => void mutate()}
            disabled={isValidating}
          >
            <RefreshCw className={isValidating ? "size-4 animate-spin" : "size-4"} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(360px,0.9fr)]">
        <Card className="min-w-0 py-0 overflow-hidden">
          <CardHeader className="border-b py-4">
            <CardTitle>Most active stocks</CardTitle>
            <CardDescription>
              Default screen: Canada most-active equities. Provider order is preserved.
              {data?.generatedAt ? ` Updated ${formatTimestamp(data.generatedAt)}.` : ""}
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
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
                analyzedSymbols={analyzedSymbols}
                onAnalyze={handleAnalyze}
              />
            )}
          </CardContent>
        </Card>

        <aside className="min-w-0">
          <div className="sticky top-4 space-y-3">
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
