"use client";

import * as React from "react";
import { createChart, CandlestickSeries, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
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

export type ChartRange = (typeof PERIODS)[number]["range"];

interface CandlestickChartProps {
  bars: Bar[];
  symbol: string;
  currency?: string;
  className?: string;
  height?: number;
  selectedRange?: ChartRange;
  onRangeChange?: (range: ChartRange) => void;
}

export function CandlestickChart({
  bars,
  symbol,
  currency = "USD",
  className,
  height = 400,
  selectedRange = "1y",
  onRangeChange,
}: CandlestickChartProps) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const chartRef = React.useRef<IChartApi | null>(null);
  const seriesRef = React.useRef<ISeriesApi<"Candlestick"> | null>(null);

  // Create chart on mount
  React.useEffect(() => {
    if (!containerRef.current) return;

    const chart = createChart(containerRef.current, {
      width: containerRef.current.clientWidth,
      height,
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

    chartRef.current = chart;
    seriesRef.current = candleSeries;

    // ResizeObserver for responsive width
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry && chartRef.current) {
        chartRef.current.applyOptions({
          width: entry.contentRect.width,
        });
      }
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [height]);

  // Update data when bars change
  React.useEffect(() => {
    if (!seriesRef.current || !bars.length) return;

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

    chartRef.current?.timeScale().fitContent();
  }, [bars]);

  if (bars.length === 0) {
    return (
      <div className={cn("flex flex-col gap-2", className)}>
        {/* Period buttons skeleton */}
        <div className="flex gap-1">
          {PERIODS.map((p) => (
            <Skeleton key={p.range} className="h-8 w-10" />
          ))}
        </div>
        <Skeleton className="w-full rounded-lg" style={{ height }} />
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {/* Period selector */}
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

      {/* Chart container */}
      <div
        ref={containerRef}
        className="w-full rounded-lg overflow-hidden border bg-card"
        style={{ height }}
        aria-label={`${symbol} candlestick chart`}
      />
    </div>
  );
}
