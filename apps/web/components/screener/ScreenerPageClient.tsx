"use client";

import * as React from "react";
import useSWR from "swr";
import { RefreshCw } from "lucide-react";
import { DayTradingScreenerTable } from "@/components/screener/DayTradingScreenerTable";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectItem } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { type DayTradingScannerItem } from "@/lib/trading-engine/market-active-symbols";

const SCREENER_LIMITS = [10, 25, 50, 100] as const;

const DEFAULT_CRITERIA = {
  minRelativeVolume: "2",
  minAverageDailyVolume: "1000000",
  minPrice: "2",
  maxPrice: "30",
  minAtrPercent: "2",
} as const;

type ScreenerLimit = (typeof SCREENER_LIMITS)[number];
type CriteriaKey = keyof typeof DEFAULT_CRITERIA;
type CriteriaState = Record<CriteriaKey, string>;

type ScreenerResponse = {
  screen: "most_active";
  region: "CA";
  mode: "day_trading";
  generatedAt: string;
  items: DayTradingScannerItem[];
  criteria?: Record<CriteriaKey, number>;
  provider: {
    name: string;
    delayed: boolean;
    disclaimer: string;
  };
};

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

function formatVolume(value: string): string {
  const number = Number(value || DEFAULT_CRITERIA.minAverageDailyVolume);
  if (!Number.isFinite(number)) return value;
  if (number >= 1_000_000) return `${number / 1_000_000}M`;
  if (number >= 1_000) return `${number / 1_000}K`;
  return new Intl.NumberFormat("en-US").format(number);
}

function criteriaValue(criteria: CriteriaState, key: CriteriaKey): string {
  return criteria[key] || DEFAULT_CRITERIA[key];
}

export function ScreenerPageClient() {
  const [limit, setLimit] = React.useState<ScreenerLimit>(25);
  const [criteria, setCriteria] = React.useState<CriteriaState>({ ...DEFAULT_CRITERIA });

  const screenerUrl = React.useMemo(() => {
    const params = new URLSearchParams({
      screen: "most_active",
      region: "CA",
      mode: "day_trading",
      limit: String(limit),
      ...criteria,
    });

    return `/api/v1/market/screener?${params.toString()}`;
  }, [criteria, limit]);

  const { data, error, isLoading, isValidating, mutate } = useSWR<ScreenerResponse>(
    screenerUrl,
    fetcher,
    { refreshInterval: 60_000 },
  );

  function updateCriteria(key: CriteriaKey, value: string) {
    setCriteria((current) => ({ ...current, [key]: value }));
  }

  function resetCriteria() {
    setCriteria({ ...DEFAULT_CRITERIA });
  }

  const minRelativeVolume = criteriaValue(criteria, "minRelativeVolume");
  const minAverageDailyVolume = criteriaValue(criteria, "minAverageDailyVolume");
  const minPrice = criteriaValue(criteria, "minPrice");
  const maxPrice = criteriaValue(criteria, "maxPrice");
  const minAtrPercent = criteriaValue(criteria, "minAtrPercent");

  return (
    <div className="flex h-full min-h-0 flex-col gap-6 overflow-hidden">
      <div className="shrink-0">
        <h1 className="text-2xl font-semibold tracking-tight">Screener</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Find liquid, volatile Canada-listed stocks matching a day-trading setup.
        </p>
      </div>

      <Card className="min-h-0 min-w-0 flex-1 overflow-hidden py-0">
        <CardHeader className="shrink-0 border-b py-4">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <CardTitle>Day-trading candidates</CardTitle>
              <CardDescription>
                Configure the screening criteria below. Results refresh as values change.
                {data?.generatedAt ? ` Updated ${formatTimestamp(data.generatedAt)}.` : ""}
              </CardDescription>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Label className="whitespace-nowrap" htmlFor="screener-limit">
                Rows
              </Label>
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

          <div className="grid gap-3 rounded-md border bg-muted/20 p-3 sm:grid-cols-2 lg:grid-cols-6">
            <div className="space-y-1.5">
              <Label htmlFor="min-relative-volume">Min RVOL</Label>
              <Input
                id="min-relative-volume"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.1"
                value={criteria.minRelativeVolume}
                onChange={(event) => updateCriteria("minRelativeVolume", event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="min-average-daily-volume">Min avg volume</Label>
              <Input
                id="min-average-daily-volume"
                type="number"
                inputMode="numeric"
                min="0"
                step="100000"
                value={criteria.minAverageDailyVolume}
                onChange={(event) => updateCriteria("minAverageDailyVolume", event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="min-price">Min price</Label>
              <Input
                id="min-price"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                value={criteria.minPrice}
                onChange={(event) => updateCriteria("minPrice", event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="max-price">Max price</Label>
              <Input
                id="max-price"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                value={criteria.maxPrice}
                onChange={(event) => updateCriteria("maxPrice", event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="min-atr-percent">Min ATR %</Label>
              <Input
                id="min-atr-percent"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.1"
                value={criteria.minAtrPercent}
                onChange={(event) => updateCriteria("minAtrPercent", event.target.value)}
              />
            </div>
            <div className="flex items-end">
              <Button type="button" variant="outline" className="w-full" onClick={resetCriteria}>
                Reset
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
              No stocks currently match the day-trading criteria. Try refreshing during active market hours or loosening the filters.
            </div>
          ) : (
            <div className="min-w-max">
              <div className="grid gap-2 border-b bg-muted/20 p-3 text-xs text-muted-foreground sm:grid-cols-2 lg:grid-cols-4">
                <span><strong className="text-foreground">RVOL:</strong> &gt; {minRelativeVolume}x</span>
                <span><strong className="text-foreground">Avg volume:</strong> &gt; {formatVolume(minAverageDailyVolume)}</span>
                <span><strong className="text-foreground">Price:</strong> CAD {minPrice}–{maxPrice}</span>
                <span><strong className="text-foreground">ATR(14):</strong> &gt; {minAtrPercent}% of price</span>
              </div>
              <DayTradingScreenerTable items={data.items} />
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
