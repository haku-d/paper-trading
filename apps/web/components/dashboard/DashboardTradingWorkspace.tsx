"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import useSWR, { mutate } from "swr";
import { toast } from "sonner";
import { GripHorizontal, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectItem } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
  { ssr: false, loading: () => <Skeleton className="h-80 w-full" /> },
);

const CHART_INTERVALS = [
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

type ChartInterval = (typeof CHART_INTERVALS)[number]["value"];

const RANGE_TO_INTERVAL: Record<ChartRange, ChartInterval> = {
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

const RANGE_TO_INTERVALS: Record<ChartRange, readonly ChartInterval[]> = {
  "1h": ["1m", "2m", "5m", "15m", "30m", "60m", "90m", "1h"],
  "1d": ["1m", "2m", "5m", "15m", "30m", "60m", "90m", "1h"],
  "5d": ["1m", "2m", "5m", "15m", "30m", "60m", "90m", "1h", "1d"],
  "1mo": ["15m", "30m", "60m", "90m", "1h", "1d", "5d", "1wk"],
  "3mo": ["1d", "5d", "1wk", "1mo"],
  "ytd": ["1d", "5d", "1wk", "1mo", "3mo"],
  "6mo": ["1d", "5d", "1wk", "1mo", "3mo"],
  "1y": ["1d", "5d", "1wk", "1mo", "3mo"],
  "2y": ["1d", "5d", "1wk", "1mo", "3mo"],
};

const MAX_WORKSPACE_CHARTS = 4;
const INTRADAY_BARS_RECONCILE_INTERVAL_MS = 60_000;
const DAILY_BARS_RECONCILE_INTERVAL_MS = 5 * 60_000;
const BLOTTER_DEFAULT_HEIGHT = 300;
const BLOTTER_MIN_HEIGHT = 0;
const BLOTTER_MAX_HEIGHT = 520;
const WORKSPACE_CHARTS_STORAGE_KEY = "alpha-trader-dashboard-charts";

interface WorkspaceChart {
  id: string;
  symbol: string | null;
  range: ChartRange;
  interval: ChartInterval;
}

interface PersistedWorkspaceCharts {
  charts: WorkspaceChart[];
  activeChartId: string;
}

const fetcher = (url: string) => fetch(url).then((r) => r.json());

interface Position {
  id: string;
  symbol: string;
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

function clampBlotterHeight(height: number): number {
  return Math.min(
    BLOTTER_MAX_HEIGHT,
    Math.max(BLOTTER_MIN_HEIGHT, height),
  );
}

function getCompatibleInterval(
  range: ChartRange,
  interval: ChartInterval,
): ChartInterval {
  return RANGE_TO_INTERVALS[range].includes(interval)
    ? interval
    : RANGE_TO_INTERVAL[range];
}

function isIntradayInterval(interval: ChartInterval): boolean {
  return interval.endsWith("m") || interval === "1h";
}

function getBarsRefreshInterval(interval: ChartInterval): number {
  return isIntradayInterval(interval)
    ? INTRADAY_BARS_RECONCILE_INTERVAL_MS
    : DAILY_BARS_RECONCILE_INTERVAL_MS;
}

function getMarketDataRange(range: ChartRange) {
  return range === "1h" ? "1d" : range;
}

const CHART_INTERVAL_VALUES = new Set<string>(
  CHART_INTERVALS.map((interval) => interval.value),
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isChartRange(value: unknown): value is ChartRange {
  return typeof value === "string" && value in RANGE_TO_INTERVAL;
}

function isChartInterval(value: unknown): value is ChartInterval {
  return typeof value === "string" && CHART_INTERVAL_VALUES.has(value);
}

function normalizePersistedChart(
  value: unknown,
  fallbackId: string,
): WorkspaceChart | null {
  if (!isRecord(value)) return null;

  const range = isChartRange(value.range) ? value.range : "1y";
  const interval = isChartInterval(value.interval)
    ? getCompatibleInterval(range, value.interval)
    : RANGE_TO_INTERVAL[range];
  const symbol =
    typeof value.symbol === "string" && value.symbol.trim().length > 0
      ? value.symbol.trim().toUpperCase()
      : null;
  const id =
    typeof value.id === "string" && value.id.trim().length > 0
      ? value.id.trim()
      : fallbackId;

  return { id, symbol, range, interval };
}

function getNextChartId(charts: WorkspaceChart[]): number {
  const maxChartId = Math.max(
    1,
    ...charts.map((chart) => {
      const match = /^chart-(\d+)$/.exec(chart.id);
      return match ? Number(match[1]) : 0;
    }),
  );

  return maxChartId + 1;
}

function readPersistedWorkspaceCharts():
  | (PersistedWorkspaceCharts & { nextChartId: number })
  | null {
  try {
    const raw = window.localStorage.getItem(WORKSPACE_CHARTS_STORAGE_KEY);
    if (!raw) return null;

    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.charts)) return null;

    const usedIds = new Set<string>();
    const charts: WorkspaceChart[] = [];

    for (const rawChart of parsed.charts.slice(0, MAX_WORKSPACE_CHARTS)) {
      const chart = normalizePersistedChart(
        rawChart,
        `chart-${charts.length + 1}`,
      );
      if (!chart) continue;

      let id = chart.id;
      let fallbackIdIndex = charts.length + 1;
      while (usedIds.has(id)) {
        fallbackIdIndex += 1;
        id = `chart-${fallbackIdIndex}`;
      }

      usedIds.add(id);
      charts.push({ ...chart, id });
    }

    if (charts.length === 0) return null;

    const activeChartId =
      typeof parsed.activeChartId === "string" &&
      charts.some((chart) => chart.id === parsed.activeChartId)
        ? parsed.activeChartId
        : charts[0].id;

    return {
      charts,
      activeChartId,
      nextChartId: getNextChartId(charts),
    };
  } catch {
    return null;
  }
}

function persistWorkspaceCharts(
  charts: WorkspaceChart[],
  activeChartId: string,
): void {
  try {
    window.localStorage.setItem(
      WORKSPACE_CHARTS_STORAGE_KEY,
      JSON.stringify({ charts, activeChartId } satisfies PersistedWorkspaceCharts),
    );
  } catch {}
}

function createWorkspaceChart(
  id: string,
  symbol: string | null = null,
): WorkspaceChart {
  const range: ChartRange = "1y";
  return {
    id,
    symbol,
    range,
    interval: RANGE_TO_INTERVAL[range],
  };
}

interface WorkspaceChartPanelProps {
  chart: WorkspaceChart;
  chartNumber: number;
  chartCount: number;
  isActive: boolean;
  canRemove: boolean;
  onActivate: () => void;
  onRemove: () => void;
  onSymbolChange: (symbol: string | null) => void;
  onRangeChange: (range: ChartRange) => void;
  onIntervalChange: (interval: ChartInterval) => void;
  onPlaceOrder: () => void;
}

function WorkspaceChartPanel({
  chart,
  chartNumber,
  chartCount,
  isActive,
  canRemove,
  onActivate,
  onRemove,
  onSymbolChange,
  onRangeChange,
  onIntervalChange,
  onPlaceOrder,
}: WorkspaceChartPanelProps) {
  const encodedSymbol = chart.symbol ? encodeURIComponent(chart.symbol) : null;
  const marketDataRange = getMarketDataRange(chart.range);
  const barsKey = encodedSymbol
    ? `/api/v1/market/bars/${encodedSymbol}?interval=${chart.interval}&range=${marketDataRange}`
    : null;

  const {
    data: barsData,
    isLoading: barsLoading,
    isValidating: barsRefreshing,
  } = useSWR<{
    bars?: Bar[];
    error?: string;
  }>(barsKey, fetcher, {
    refreshInterval: getBarsRefreshInterval(chart.interval),
    revalidateOnFocus: true,
    revalidateOnReconnect: true,
  });

  const bars = barsData?.bars ?? [];
  const barsError = barsData?.error;
  const chartHeight = chartCount > 2 ? 145 : 260;
  const allowedIntervals = RANGE_TO_INTERVALS[chart.range];

  return (
    <article
      aria-label={`Workspace chart ${chartNumber}`}
      aria-current={isActive ? "true" : undefined}
      onClick={onActivate}
      onFocusCapture={onActivate}
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-md border bg-background transition-colors",
        isActive ? "border-primary/70" : "border-border",
      )}
    >
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/20 p-2">
        <div className="flex min-w-0 items-center gap-2">
          {chart.symbol && (
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-semibold">
              {chart.symbol}
            </span>
          )}
          {chart.symbol && barsRefreshing && bars.length > 0 && !barsError && (
            <span
              aria-live="polite"
              className="inline-flex items-center gap-1 text-xs text-muted-foreground"
            >
              <span
                aria-hidden="true"
                className="size-1.5 animate-pulse rounded-full bg-muted-foreground"
              />
              Syncing bars
            </span>
          )}
        </div>

        <SymbolSearch
          className="min-w-36 flex-1 sm:max-w-56"
          placeholder={chart.symbol ? "Change symbol..." : "Search symbol..."}
          onSelect={(symbol) => onSymbolChange(symbol.toUpperCase())}
        />

        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          Interval
          <Select
            aria-label={`Chart ${chartNumber} interval`}
            value={chart.interval}
            onChange={(event) =>
              onIntervalChange(event.target.value as ChartInterval)
            }
            className="h-8 w-24 text-xs"
          >
            {CHART_INTERVALS.map((interval) => (
              <SelectItem
                key={interval.value}
                value={interval.value}
                disabled={!allowedIntervals.includes(interval.value)}
              >
                {interval.label}
              </SelectItem>
            ))}
          </Select>
        </label>

        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8"
          onClick={(event) => {
            event.stopPropagation();
            onPlaceOrder();
          }}
          disabled={!chart.symbol}
        >
          Trade
        </Button>

        {canRemove && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="h-8 w-8 text-muted-foreground hover:text-destructive"
            onClick={(event) => {
              event.stopPropagation();
              onRemove();
            }}
            aria-label={`Remove chart ${chartNumber}`}
          >
            <X className="size-4" />
          </Button>
        )}
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-2">
        {!chart.symbol ? (
          <div className="text-center text-sm text-muted-foreground">
            Search a symbol to load this chart
          </div>
        ) : barsLoading && bars.length === 0 ? (
          <Skeleton className="w-full" style={{ height: chartHeight }} />
        ) : barsError ? (
          <div className="max-w-md text-center text-sm text-muted-foreground">
            {barsError}
          </div>
        ) : bars.length === 0 ? (
          <div className="text-center text-sm text-muted-foreground">
            No bars returned for {chart.symbol}
          </div>
        ) : (
          <div className="h-full min-h-0 w-full">
            <CandlestickChart
              bars={bars}
              symbol={chart.symbol}
              interval={chart.interval}
              height={chartHeight}
              autoSize
              selectedRange={chart.range}
              onRangeChange={onRangeChange}
              className="h-full"
            />
          </div>
        )}
      </div>

    </article>
  );
}

export function DashboardTradingWorkspace({
  portfolio,
}: DashboardTradingWorkspaceProps) {
  const [charts, setCharts] = React.useState<WorkspaceChart[]>(() => [
    createWorkspaceChart("chart-1"),
  ]);
  const [activeChartId, setActiveChartId] = React.useState("chart-1");
  const nextChartId = React.useRef(2);
  const [isWorkspaceLoaded, setIsWorkspaceLoaded] = React.useState(false);
  const [ticketOpen, setTicketOpen] = React.useState(false);
  const [ticketSymbol, setTicketSymbol] = React.useState<string | undefined>();
  const [blotterHeight, setBlotterHeight] = React.useState(
    BLOTTER_DEFAULT_HEIGHT,
  );

  const { data: positionsData } = useSWR<{
    positions: Position[];
  }>("/api/v1/positions", fetcher, { refreshInterval: 5000 });

  const positions = positionsData?.positions ?? [];

  const activeChart =
    charts.find((chart) => chart.id === activeChartId) ?? charts[0];
  const selectedSymbol = activeChart?.symbol ?? null;

  React.useEffect(() => {
    const persisted = readPersistedWorkspaceCharts();
    if (persisted) {
      setCharts(persisted.charts);
      setActiveChartId(persisted.activeChartId);
      nextChartId.current = persisted.nextChartId;
    }

    setIsWorkspaceLoaded(true);
  }, []);

  React.useEffect(() => {
    if (!isWorkspaceLoaded) return;
    persistWorkspaceCharts(charts, activeChartId);
  }, [activeChartId, charts, isWorkspaceLoaded]);

  React.useEffect(() => {
    if (positions.length === 0) return;

    setCharts((currentCharts) => {
      let changed = false;
      const nextCharts = currentCharts.map((chart) => {
        if (chart.symbol) return chart;
        changed = true;
        return { ...chart, symbol: positions[0].symbol };
      });

      return changed ? nextCharts : currentCharts;
    });
  }, [positions]);

  React.useEffect(() => {
    if (charts.some((chart) => chart.id === activeChartId)) return;
    setActiveChartId(charts[0]?.id ?? "chart-1");
  }, [activeChartId, charts]);

  function updateChart(chartId: string, patch: Partial<WorkspaceChart>) {
    setCharts((currentCharts) =>
      currentCharts.map((chart) =>
        chart.id === chartId ? { ...chart, ...patch } : chart,
      ),
    );
  }

  function updateChartRange(chartId: string, nextRange: ChartRange) {
    setCharts((currentCharts) =>
      currentCharts.map((chart) => {
        if (chart.id !== chartId) return chart;

        return {
          ...chart,
          range: nextRange,
          interval: getCompatibleInterval(nextRange, chart.interval),
        };
      }),
    );
  }

  function updateChartInterval(chartId: string, nextInterval: ChartInterval) {
    setCharts((currentCharts) =>
      currentCharts.map((chart) => {
        if (chart.id !== chartId) return chart;

        return {
          ...chart,
          interval: getCompatibleInterval(chart.range, nextInterval),
        };
      }),
    );
  }

  function addChart() {
    if (charts.length >= MAX_WORKSPACE_CHARTS) {
      toast.info(`Each workspace supports up to ${MAX_WORKSPACE_CHARTS} charts`);
      return;
    }

    const existingSymbols = new Set(
      charts.map((chart) => chart.symbol).filter(Boolean),
    );
    const nextPosition = positions.find(
      (position) => !existingSymbols.has(position.symbol),
    );
    const nextSymbol =
      nextPosition?.symbol ?? selectedSymbol ?? positions[0]?.symbol ?? null;
    const nextChart = createWorkspaceChart(
      `chart-${nextChartId.current++}`,
      nextSymbol,
    );

    setCharts((currentCharts) => [...currentCharts, nextChart]);
    setActiveChartId(nextChart.id);
  }

  function removeChart(chartId: string) {
    if (charts.length === 1) return;

    const chartIndex = charts.findIndex((chart) => chart.id === chartId);
    const nextCharts = charts.filter((chart) => chart.id !== chartId);

    setCharts(nextCharts);

    if (activeChartId === chartId) {
      const nextActiveChart =
        nextCharts[Math.max(0, chartIndex - 1)] ?? nextCharts[0];
      setActiveChartId(nextActiveChart.id);
    }
  }

  function openOrderTicket(symbol?: string | null) {
    setTicketSymbol(symbol ?? selectedSymbol ?? undefined);
    setTicketOpen(true);
  }

  function handleOrderPlaced() {
    mutate("/api/v1/positions");

    const symbols = new Set(
      charts
        .map((chart) => chart.symbol)
        .filter((symbol): symbol is string => Boolean(symbol)),
    );

    if (symbols.size === 0) {
      mutate("/api/v1/orders?limit=100");
      return;
    }

    for (const symbol of symbols) {
      const encodedSymbol = encodeURIComponent(symbol);
      mutate(`/api/v1/orders?status=open&symbol=${encodedSymbol}`);
      mutate(`/api/v1/orders?limit=100&symbol=${encodedSymbol}`);
    }
  }

  function handleBlotterResizeStart(
    event: React.PointerEvent<HTMLButtonElement>,
  ) {
    event.preventDefault();

    const startY = event.clientY;
    const startHeight = blotterHeight;
    const originalCursor = document.body.style.cursor;
    const originalUserSelect = document.body.style.userSelect;

    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";

    function handlePointerMove(moveEvent: PointerEvent) {
      const deltaY = moveEvent.clientY - startY;
      setBlotterHeight(clampBlotterHeight(startHeight - deltaY));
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

  function handleBlotterResizeKeyDown(
    event: React.KeyboardEvent<HTMLButtonElement>,
  ) {
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setBlotterHeight((height) => clampBlotterHeight(height + 20));
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      setBlotterHeight((height) => clampBlotterHeight(height - 20));
    }

    if (event.key === "Home") {
      event.preventDefault();
      setBlotterHeight(BLOTTER_MIN_HEIGHT);
    }

    if (event.key === "End") {
      event.preventDefault();
      setBlotterHeight(BLOTTER_MAX_HEIGHT);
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

      <div className="flex min-h-0 flex-1 flex-col border bg-background">
        <section className="flex min-h-80 flex-1 flex-col border-b">
          <div className="flex min-h-11 items-center justify-between gap-3 border-b px-3">
            <div className="min-w-0">
              <h2 className="text-sm font-medium">Charts</h2>
              <p className="text-xs text-muted-foreground">
                {charts.length} of {MAX_WORKSPACE_CHARTS} in this workspace
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 shrink-0"
              onClick={addChart}
              disabled={charts.length >= MAX_WORKSPACE_CHARTS}
              title={
                charts.length >= MAX_WORKSPACE_CHARTS
                  ? `Maximum ${MAX_WORKSPACE_CHARTS} charts per workspace`
                  : "Add chart"
              }
            >
              <Plus className="size-4" />
              Add Chart
            </Button>
          </div>

          <div
            className={cn(
              "grid min-h-0 flex-1 gap-2 overflow-auto p-2",
              charts.length > 2 ? "auto-rows-[minmax(240px,1fr)]" : "auto-rows-fr",
              charts.length === 1
                ? "grid-cols-1"
                : "grid-cols-1 lg:grid-cols-2",
            )}
          >
            {charts.map((chart, index) => (
              <WorkspaceChartPanel
                key={chart.id}
                chart={chart}
                chartNumber={index + 1}
                chartCount={charts.length}
                isActive={chart.id === activeChartId}
                canRemove={charts.length > 1}
                onActivate={() => setActiveChartId(chart.id)}
                onRemove={() => removeChart(chart.id)}
                onSymbolChange={(symbol) =>
                  updateChart(chart.id, {
                    symbol: symbol?.toUpperCase() ?? null,
                  })
                }
                onRangeChange={(range) => updateChartRange(chart.id, range)}
                onIntervalChange={(interval) =>
                  updateChartInterval(chart.id, interval)
                }
                onPlaceOrder={() => openOrderTicket(chart.symbol)}
              />
            ))}
          </div>
        </section>

        <section
          className="flex shrink-0 flex-col border-b bg-background"
          style={{ height: blotterHeight, maxHeight: BLOTTER_MAX_HEIGHT }}
        >
          <button
            type="button"
            role="separator"
            aria-label="Resize order blotter"
            aria-orientation="horizontal"
            aria-valuemin={BLOTTER_MIN_HEIGHT}
            aria-valuemax={BLOTTER_MAX_HEIGHT}
            aria-valuenow={blotterHeight}
            className="group flex h-3 shrink-0 cursor-row-resize items-center justify-center border-b bg-muted/30 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onPointerDown={handleBlotterResizeStart}
            onKeyDown={handleBlotterResizeKeyDown}
          >
            <GripHorizontal className="size-4 text-muted-foreground transition-colors group-hover:text-foreground" />
          </button>

          <div className="min-h-0 flex-1 overflow-auto p-1">
            {charts.length > 1 ? (
            <Tabs
              value={activeChartId}
              onValueChange={setActiveChartId}
              className="h-full gap-2"
            >
              <TabsList className="h-8 max-w-full overflow-x-auto rounded-md">
                {charts.map((chart, index) => (
                  <TabsTrigger
                    key={chart.id}
                    value={chart.id}
                    className="h-6 px-2.5 text-xs"
                  >
                    {chart.symbol ?? `Chart ${index + 1}`}
                  </TabsTrigger>
                ))}
              </TabsList>

              {charts.map((chart) => (
                <TabsContent key={chart.id} value={chart.id} className="mt-0">
                  <OrderBlotter symbol={chart.symbol} />
                </TabsContent>
              ))}
            </Tabs>
            ) : (
              <OrderBlotter symbol={selectedSymbol} />
            )}
          </div>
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
