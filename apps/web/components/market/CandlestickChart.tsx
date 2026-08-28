"use client";

import * as React from "react";
import {
  createChart,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { ChevronDownIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { type Bar } from "@/lib/market-data/types";

const PERIODS = [
  { label: "1D", range: "1d" },
  { label: "5D", range: "5d" },
  { label: "1M", range: "1mo" },
  { label: "3M", range: "3mo" },
  { label: "6M", range: "6mo" },
  { label: "1Y", range: "1y" },
  { label: "2Y", range: "2y" },
] as const;

const DEFAULT_SHOW_VOLUME = true;
const DEFAULT_SHOW_MOVING_AVERAGE = true;
const DEFAULT_MOVING_AVERAGE_PERIODS = [20];
const MOVING_AVERAGE_PERIOD_OPTIONS = [10, 20, 50, 100, 200];
const MOVING_AVERAGE_COLORS = ["#38bdf8", "#f59e0b", "#a78bfa", "#f472b6", "#eab308"];

export type ChartRange = (typeof PERIODS)[number]["range"];

function normalizeMovingAveragePeriod(period: number) {
  return Math.max(1, Math.floor(period));
}

function normalizeMovingAveragePeriods(periods: number[]) {
  return Array.from(
    new Set(
      periods
        .filter((period) => Number.isFinite(period) && period > 0)
        .map((period) => normalizeMovingAveragePeriod(period))
    )
  ).sort((a, b) => a - b);
}

function getMovingAverageColor(index: number) {
  return MOVING_AVERAGE_COLORS[index % MOVING_AVERAGE_COLORS.length];
}

function getChartDimensions(container: HTMLDivElement, autoSize: boolean, height: number) {
  const fallbackHeight = Math.max(1, height);

  return {
    width: Math.max(1, container.clientWidth),
    height: autoSize ? Math.max(1, container.clientHeight || fallbackHeight) : fallbackHeight,
  };
}

function calculateSimpleMovingAverage(bars: Bar[], period: number) {
  const normalizedPeriod = normalizeMovingAveragePeriod(period);
  const result: Array<{ time: UTCTimestamp; value: number }> = [];
  let rollingCloseTotal = 0;

  bars.forEach((bar, index) => {
    rollingCloseTotal += bar.close;

    if (index >= normalizedPeriod) {
      rollingCloseTotal -= bars[index - normalizedPeriod].close;
    }

    if (index >= normalizedPeriod - 1) {
      result.push({
        time: bar.time as UTCTimestamp,
        value: rollingCloseTotal / normalizedPeriod,
      });
    }
  });

  return result;
}

function syncMovingAverageSeries(
  chart: IChartApi,
  seriesRefs: Map<number, ISeriesApi<"Line">>,
  periods: number[]
) {
  const activePeriods = new Set(periods);

  for (const [period, series] of seriesRefs) {
    if (!activePeriods.has(period)) {
      chart.removeSeries(series);
      seriesRefs.delete(period);
    }
  }

  periods.forEach((period, index) => {
    const color = getMovingAverageColor(index);
    const existingSeries = seriesRefs.get(period);

    if (existingSeries) {
      existingSeries.applyOptions({ color });
      return;
    }

    seriesRefs.set(
      period,
      chart.addSeries(LineSeries, {
        color,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
      })
    );
  });
}

interface CandlestickChartProps {
  bars: Bar[];
  symbol: string;
  currency?: string;
  className?: string;
  height?: number;
  autoSize?: boolean;
  showVolume?: boolean;
  showMovingAverage?: boolean;
  movingAveragePeriod?: number;
  movingAveragePeriods?: number[];
  showIndicatorControls?: boolean;
  selectedRange?: ChartRange;
  onRangeChange?: (range: ChartRange) => void;
  onShowVolumeChange?: (showVolume: boolean) => void;
  onShowMovingAverageChange?: (showMovingAverage: boolean) => void;
  onMovingAveragePeriodChange?: (period: number) => void;
  onMovingAveragePeriodsChange?: (periods: number[]) => void;
}

export function CandlestickChart({
  bars,
  symbol,
  currency = "USD",
  className,
  height = 400,
  autoSize = false,
  showVolume,
  showMovingAverage,
  movingAveragePeriod,
  movingAveragePeriods,
  showIndicatorControls = true,
  selectedRange = "1y",
  onRangeChange,
  onShowVolumeChange,
  onShowMovingAverageChange,
  onMovingAveragePeriodChange,
  onMovingAveragePeriodsChange,
}: CandlestickChartProps) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const chartRef = React.useRef<IChartApi | null>(null);
  const seriesRef = React.useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeSeriesRef = React.useRef<ISeriesApi<"Histogram"> | null>(null);
  const movingAverageSeriesRefs = React.useRef<Map<number, ISeriesApi<"Line">>>(new Map());
  const [internalShowVolume, setInternalShowVolume] = React.useState(showVolume ?? DEFAULT_SHOW_VOLUME);
  const [internalShowMovingAverage, setInternalShowMovingAverage] = React.useState(
    showMovingAverage ?? DEFAULT_SHOW_MOVING_AVERAGE
  );
  const [internalMovingAveragePeriods, setInternalMovingAveragePeriods] = React.useState(() =>
    normalizeMovingAveragePeriods(
      movingAveragePeriods ?? (movingAveragePeriod === undefined ? DEFAULT_MOVING_AVERAGE_PERIODS : [movingAveragePeriod])
    )
  );
  const dimensionsRef = React.useRef({ autoSize, height });
  const hasBars = bars.length > 0;
  const controlledMovingAveragePeriods = React.useMemo(() => {
    if (movingAveragePeriods !== undefined) {
      return normalizeMovingAveragePeriods(movingAveragePeriods);
    }

    if (movingAveragePeriod !== undefined) {
      return [normalizeMovingAveragePeriod(movingAveragePeriod)];
    }

    return undefined;
  }, [movingAveragePeriod, movingAveragePeriods]);
  const effectiveShowVolume = showVolume ?? internalShowVolume;
  const effectiveShowMovingAverage = showMovingAverage ?? internalShowMovingAverage;
  const effectiveMovingAveragePeriods = controlledMovingAveragePeriods ?? internalMovingAveragePeriods;
  const movingAveragePeriodOptions = React.useMemo(
    () => normalizeMovingAveragePeriods([...MOVING_AVERAGE_PERIOD_OPTIONS, ...effectiveMovingAveragePeriods]),
    [effectiveMovingAveragePeriods]
  );
  const chartContainerStyle = autoSize ? { minHeight: height } : { height };

  React.useEffect(() => {
    dimensionsRef.current = { autoSize, height };

    if (!containerRef.current || !chartRef.current) return;

    chartRef.current.applyOptions(getChartDimensions(containerRef.current, autoSize, height));
    chartRef.current.timeScale().fitContent();
  }, [autoSize, height]);

  // Create chart when the chart container is available
  React.useEffect(() => {
    if (!hasBars || !containerRef.current) return;

    const chart = createChart(containerRef.current, {
      ...getChartDimensions(containerRef.current, dimensionsRef.current.autoSize, dimensionsRef.current.height),
      layout: {
        background: { color: "transparent" },
        textColor: "#9CA3AF",
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: "rgba(31, 41, 55, 0.5)" },
        horzLines: { color: "rgba(31, 41, 55, 0.5)" },
      },
      timeScale: {
        borderColor: "#374151",
        timeVisible: true,
        secondsVisible: false,
      },
      rightPriceScale: {
        borderColor: "#374151",
        scaleMargins: {
          top: 0.1,
          bottom: 0.25,
        },
      },
      crosshair: {
        mode: 1,
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: "#22c55e",
      downColor: "#ef4444",
      borderUpColor: "#22c55e",
      borderDownColor: "#ef4444",
      wickUpColor: "#22c55e",
      wickDownColor: "#ef4444",
    });

    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: {
        type: "volume",
      },
      priceScaleId: "volume",
      priceLineVisible: false,
      lastValueVisible: false,
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: {
        top: 0.8,
        bottom: 0,
      },
    });

    chartRef.current = chart;
    seriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;

    // ResizeObserver for responsive dimensions
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry && chartRef.current && containerRef.current) {
        chartRef.current.applyOptions(
          getChartDimensions(containerRef.current, dimensionsRef.current.autoSize, dimensionsRef.current.height)
        );
        chartRef.current.timeScale().fitContent();
      }
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      volumeSeriesRef.current = null;
      movingAverageSeriesRefs.current.clear();
    };
  }, [hasBars]);

  // Update data when bars change
  React.useEffect(() => {
    if (!chartRef.current || !seriesRef.current || !volumeSeriesRef.current || !bars.length) return;

    const sorted = [...bars].sort((a, b) => a.time - b.time);
    seriesRef.current.setData(
      sorted.map((b) => ({
        time: b.time as UTCTimestamp,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      }))
    );

    volumeSeriesRef.current.setData(
      effectiveShowVolume
        ? sorted.map((b) => ({
            time: b.time as UTCTimestamp,
            value: b.volume,
            color: b.close >= b.open ? "rgba(34, 197, 94, 0.35)" : "rgba(239, 68, 68, 0.35)",
          }))
        : []
    );

    const activeMovingAveragePeriods = effectiveShowMovingAverage ? effectiveMovingAveragePeriods : [];
    syncMovingAverageSeries(chartRef.current, movingAverageSeriesRefs.current, activeMovingAveragePeriods);
    activeMovingAveragePeriods.forEach((period) => {
      movingAverageSeriesRefs.current.get(period)?.setData(calculateSimpleMovingAverage(sorted, period));
    });

    chartRef.current?.timeScale().fitContent();
  }, [bars, effectiveMovingAveragePeriods, effectiveShowMovingAverage, effectiveShowVolume]);

  const updateShowVolume = (nextShowVolume: boolean) => {
    if (showVolume === undefined) {
      setInternalShowVolume(nextShowVolume);
    }

    onShowVolumeChange?.(nextShowVolume);
  };

  const updateShowMovingAverage = (nextShowMovingAverage: boolean) => {
    if (showMovingAverage === undefined) {
      setInternalShowMovingAverage(nextShowMovingAverage);
    }

    onShowMovingAverageChange?.(nextShowMovingAverage);
  };

  const updateMovingAveragePeriods = (periods: number[]) => {
    const nextPeriods = normalizeMovingAveragePeriods(periods);

    if (controlledMovingAveragePeriods === undefined) {
      setInternalMovingAveragePeriods(nextPeriods);
    }

    onMovingAveragePeriodsChange?.(nextPeriods);

    if (nextPeriods.length === 1) {
      onMovingAveragePeriodChange?.(nextPeriods[0]);
    }
  };

  const handleMovingAveragePeriodChange = (period: number, checked: boolean) => {
    const nextPeriods = checked
      ? [...effectiveMovingAveragePeriods, period]
      : effectiveMovingAveragePeriods.filter((activePeriod) => activePeriod !== period);

    updateMovingAveragePeriods(nextPeriods);
    updateShowMovingAverage(nextPeriods.length > 0);
  };

  const periodSelector = (
    <div className="flex items-center gap-1">
      {PERIODS.map((p) => (
        <Button
          key={p.range}
          variant={selectedRange === p.range ? "default" : "ghost"}
          size="sm"
          className="h-7 px-2.5 text-xs"
          onClick={() => onRangeChange?.(p.range)}
        >
          {p.label}
        </Button>
      ))}
    </div>
  );

  const indicatorControls = showIndicatorControls ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2.5 text-xs">
          Indicators
          <ChevronDownIcon className="size-3.5" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 rounded-xl p-2">
        <DropdownMenuCheckboxItem
          checked={effectiveShowVolume}
          onCheckedChange={(checked) => updateShowVolume(checked === true)}
          onSelect={(event) => event.preventDefault()}
          className="py-2.5 pl-3 pr-10 text-sm [&>span:first-child]:left-auto [&>span:first-child]:right-3 [&>span:first-child]:size-5 [&>span:first-child]:rounded-sm [&>span:first-child]:border [&>span:first-child]:border-muted-foreground"
        >
          Volume
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        {movingAveragePeriodOptions.map((period, optionIndex) => {
          const activeIndex = effectiveMovingAveragePeriods.indexOf(period);
          const isActive = effectiveShowMovingAverage && activeIndex !== -1;
          const color = getMovingAverageColor(activeIndex === -1 ? optionIndex : activeIndex);

          return (
            <DropdownMenuCheckboxItem
              key={period}
              checked={isActive}
              onCheckedChange={(checked) => handleMovingAveragePeriodChange(period, checked === true)}
              onSelect={(event) => event.preventDefault()}
              className="py-2.5 pl-3 pr-10 text-sm [&>span:first-child]:left-auto [&>span:first-child]:right-3 [&>span:first-child]:size-5 [&>span:first-child]:rounded-sm [&>span:first-child]:border [&>span:first-child]:border-muted-foreground"
            >
              <span className="h-0.5 w-4 rounded" style={{ backgroundColor: color }} />
              {period} Day Moving Average
            </DropdownMenuCheckboxItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    <div className="flex items-center gap-3 text-xs text-muted-foreground">
      {effectiveShowMovingAverage &&
        effectiveMovingAveragePeriods.map((period, index) => (
          <span key={period} className="inline-flex items-center gap-1">
            <span className="h-0.5 w-4 rounded" style={{ backgroundColor: getMovingAverageColor(index) }} />
            SMA {period}
          </span>
        ))}
      {effectiveShowVolume && (
        <span className="inline-flex items-center gap-1">
          <span className="h-2.5 w-3 rounded-sm bg-emerald-500/35" />
          Volume
        </span>
      )}
    </div>
  );

  if (!hasBars) {
    return (
      <div className={cn("flex min-h-0 flex-col gap-2", className)}>
        {periodSelector}
        <Skeleton
          className={cn("w-full rounded-lg", autoSize && "flex-1")}
          style={chartContainerStyle}
        />
      </div>
    );
  }

  return (
    <div className={cn("flex min-h-0 flex-col gap-2", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {periodSelector}
        {indicatorControls}
      </div>

      {/* Chart container */}
      <div
        ref={containerRef}
        className={cn(
          "w-full overflow-hidden rounded-lg border bg-card",
          autoSize && "flex-1",
        )}
        style={chartContainerStyle}
        aria-label={`${symbol} candlestick chart`}
      />
    </div>
  );
}
