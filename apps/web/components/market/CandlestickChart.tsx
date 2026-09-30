"use client";

import * as React from "react";
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type MouseEventParams,
  TickMarkType,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { ChevronDownIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Select, SelectItem } from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useMarketStream } from "@/hooks/use-market-stream";
import { type Bar, type Quote } from "@/lib/market-data/types";
import { detectCandlestickPatterns, type CandlePatternId } from "@/lib/trading-engine/candlestick-patterns";
import { detectTradeCandidateSignals } from "@/lib/trading-engine/trade-candidate-markers";
import {
  DEFAULT_CANDLE_PATTERN_MARKER_IDS,
  DEFAULT_CONTINUATION_CANDLE_PATTERN_MARKER_IDS,
  DEFAULT_REVERSAL_CANDLE_PATTERN_MARKER_IDS,
  createCandlestickPatternMarkers,
  normalizeCandlePatternMarkerIds,
} from "./candlestick-pattern-markers";
import { createTradeCandidateChartMarkers } from "./trade-candidate-markers";

const PERIODS = [
  { label: "1H", range: "1h" },
  { label: "1D", range: "1d" },
  { label: "1W", range: "5d" },
  { label: "1M", range: "1mo" },
  { label: "3M", range: "3mo" },
  { label: "YTD", range: "ytd" },
  { label: "6M", range: "6mo" },
  { label: "1Y", range: "1y" },
  { label: "2Y", range: "2y" },
] as const;

const DEFAULT_SHOW_VOLUME = true;
const DEFAULT_INTERVAL_OPTIONS = [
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
const DEFAULT_SHOW_MOVING_AVERAGE = true;
const DEFAULT_SHOW_VWAP = true;
const DEFAULT_SHOW_CANDLE_PATTERNS = false;
const DEFAULT_MOVING_AVERAGE_PERIODS = [20];
const MOVING_AVERAGE_PERIOD_OPTIONS = [10, 20, 50, 100, 200];
const MOVING_AVERAGE_COLORS = ["#38bdf8", "#f59e0b", "#a78bfa", "#f472b6", "#eab308"];
const VWAP_COLOR = "#fb7185";

export type ChartRange = (typeof PERIODS)[number]["range"];

const DEFAULT_RANGE_TO_INTERVAL: Record<ChartRange, string> = {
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

function sortBars(bars: Bar[]) {
  return [...bars].sort((a, b) => a.time - b.time);
}

function normalizeBarsForInterval(bars: Bar[], interval?: string): Bar[] {
  const intervalSeconds = interval ? getIntervalSeconds(interval) : null;
  if (!intervalSeconds) return sortBars(bars);

  const normalized = new Map<number, Bar>();
  for (const bar of sortBars(bars)) {
    const time = Math.floor(bar.time / intervalSeconds) * intervalSeconds;
    const existing = normalized.get(time);

    if (!existing) {
      normalized.set(time, { ...bar, time });
      continue;
    }

    normalized.set(time, {
      time,
      open: existing.open,
      high: Math.max(existing.high, bar.high),
      low: Math.min(existing.low, bar.low),
      close: bar.close,
      volume: Math.max(existing.volume, bar.volume),
    });
  }

  return [...normalized.values()].sort((a, b) => a.time - b.time);
}

/**
 * Replace or append a bar based on its `time`.
 *
 * - When `update.bar.time` matches the trailing bar, replace in place —
 *   this is the steady-state case where the server keeps emitting updates
 *   for the open interval.
 * - When `update.bar.time` is later than the trailing bar, append the new
 *   bar (interval rolled over).
 * - When the update is older than the trailing bar, ignore it.
 */
function reconcileRestBarsWithRealtime(restBars: Bar[], realtimeBars: Bar[]): Bar[] {
  const realtimeByTime = new Map(realtimeBars.map((bar) => [bar.time, bar]));

  return restBars.map((restBar, index) => {
    const realtimeBar = realtimeByTime.get(restBar.time);
    if (!realtimeBar || index !== restBars.length - 1) return restBar;

    return {
      ...restBar,
      high: Math.max(restBar.high, realtimeBar.high),
      low: Math.min(restBar.low, realtimeBar.low),
      close: realtimeBar.close,
      volume: Math.max(restBar.volume, realtimeBar.volume),
    };
  });
}

function applyBarUpdate(bars: Bar[], updateBar: Bar, interval?: string): Bar[] {
  const intervalSeconds = interval ? getIntervalSeconds(interval) : null;
  const normalizedUpdateBar = intervalSeconds
    ? {
        ...updateBar,
        time: Math.floor(updateBar.time / intervalSeconds) * intervalSeconds,
      }
    : updateBar;
  const sortedBars = normalizeBarsForInterval(bars, interval);
  const lastBar = sortedBars[sortedBars.length - 1];

  if (!lastBar) {
    return [...sortedBars, normalizedUpdateBar];
  }

  if (normalizedUpdateBar.time === lastBar.time) {
    return [
      ...sortedBars.slice(0, -1),
      {
        ...lastBar,
        high: Math.max(lastBar.high, normalizedUpdateBar.high),
        low: Math.min(lastBar.low, normalizedUpdateBar.low),
        close: normalizedUpdateBar.close,
        volume: Math.max(lastBar.volume, normalizedUpdateBar.volume),
      },
    ];
  }

  if (normalizedUpdateBar.time > lastBar.time) {
    return [...sortedBars, normalizedUpdateBar];
  }

  return sortedBars;
}

/**
 * Fallback for chart intervals the server aggregator doesn't support
 * (e.g. `1wk`). We can't roll interval boundaries client-side without
 * duplicating the server's aggregation logic, so we only keep the trailing
 * bar's close/high/low in sync with each quote tick. `quote.volume` is
 * cumulative day volume, not interval volume, so it must not replace the
 * bar's volume.
 */
function updateLastBarFromQuote(bars: Bar[], quote: Quote): Bar[] {
  if (bars.length === 0 || !Number.isFinite(quote.price)) return bars;

  const sortedBars = sortBars(bars);
  return sortedBars.map((bar, index) =>
    index === sortedBars.length - 1
      ? {
          ...bar,
          high: Math.max(bar.high, quote.price),
          low: Math.min(bar.low, quote.price),
          close: quote.price,
        }
      : bar,
  );
}

function getIntervalSeconds(interval: string): number | null {
  switch (interval) {
    case "1m":
      return 60;
    case "2m":
      return 120;
    case "5m":
      return 300;
    case "15m":
      return 900;
    case "30m":
      return 1800;
    case "60m":
    case "1h":
      return 3600;
    case "90m":
      return 5400;
    case "1d":
      return 86400;
    default:
      return null;
  }
}

function getHoveredBar(
  param: MouseEventParams,
  candleSeries: ISeriesApi<"Candlestick">,
  barsByTime: Map<number, Bar>,
): Bar | null {
  if (!param.time) return null;

  const seriesData = param.seriesData.get(candleSeries);
  if (!seriesData || !("open" in seriesData)) return null;

  return barsByTime.get(Number(param.time)) ?? null;
}

const MONTH_LABELS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

type ZonedParts = {
  year: number;
  monthIndex: number; // 0-based
  day: number;
};

function getUtcParts(timestampMs: number): ZonedParts | null {
  if (!Number.isFinite(timestampMs)) return null;
  const date = new Date(timestampMs);
  return {
    year: date.getUTCFullYear(),
    monthIndex: date.getUTCMonth(),
    day: date.getUTCDate(),
  };
}

function formatTickMark(time: Time, tickMarkType: TickMarkType): string {
  if (tickMarkType === TickMarkType.Time || tickMarkType === TickMarkType.TimeWithSeconds) {
    const timestampMs = typeof time === "number" ? time * 1000 : Date.parse(String(time));
    if (!Number.isFinite(timestampMs)) return "";
    const date = new Date(timestampMs);
    const base = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
    return tickMarkType === TickMarkType.TimeWithSeconds
      ? `${base}:${pad2(date.getSeconds())}`
      : base;
  }

  if (typeof time === "number") {
    const parts = getUtcParts(time * 1000);
    if (!parts) return "";
    switch (tickMarkType) {
      case TickMarkType.Year:
        return String(parts.year);
      case TickMarkType.Month:
        return `${MONTH_LABELS[parts.monthIndex]} ${parts.year}`;
      case TickMarkType.DayOfMonth:
        return `${MONTH_LABELS[parts.monthIndex]} ${parts.day}`;
      default:
        return "";
    }
  }

  if (typeof time === "object" && time !== null) {
    const day = (time as { day: number }).day;
    const month = (time as { month: number }).month;
    const year = (time as { year: number }).year;
    switch (tickMarkType) {
      case TickMarkType.Year:
        return String(year);
      case TickMarkType.Month:
        return `${MONTH_LABELS[month - 1]} ${year}`;
      case TickMarkType.DayOfMonth:
        return `${MONTH_LABELS[month - 1]} ${day}`;
      default:
        return "";
    }
  }

  const parsed = Date.parse(String(time));
  const parts = getUtcParts(parsed);
  if (!parts) return "";
  return `${MONTH_LABELS[parts.monthIndex]} ${parts.day}`;
}

function formatHoverTime(time: Time): string {
  const timestampMs = typeof time === "number" ? time * 1000 : Date.parse(String(time));
  if (!Number.isFinite(timestampMs)) return "";
  const date = new Date(timestampMs);
  const monthLabel = MONTH_LABELS[date.getMonth()];
  const day = date.getDate();
  const year = date.getFullYear();
  const hours = pad2(date.getHours());
  const minutes = pad2(date.getMinutes());
  // Compact for the current year: "Sep 21 09:00"; include the year otherwise.
  return year === new Date().getFullYear()
    ? `${monthLabel} ${day} ${hours}:${minutes}`
    : `${monthLabel} ${day}, ${year} ${hours}:${minutes}`;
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

function calculateVwap(bars: Bar[]) {
  const result: Array<{ time: UTCTimestamp; value: number }> = [];
  let volumeTotal = 0;
  let weightedTotal = 0;

  bars.forEach((bar) => {
    if (bar.volume <= 0) return;

    const typicalPrice = (bar.high + bar.low + bar.close) / 3;
    volumeTotal += bar.volume;
    weightedTotal += typicalPrice * bar.volume;

    result.push({
      time: bar.time as UTCTimestamp,
      value: weightedTotal / volumeTotal,
    });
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
  interval?: string;
  currency?: string;
  className?: string;
  height?: number;
  autoSize?: boolean;
  showVolume?: boolean;
  showMovingAverage?: boolean;
  showVwap?: boolean;
  showCandlePatterns?: boolean;
  showContinuationCandlePatterns?: boolean;
  enabledCandlePatternIds?: readonly CandlePatternId[];
  movingAveragePeriod?: number;
  movingAveragePeriods?: number[];
  showIndicatorControls?: boolean;
  showIntervalControls?: boolean;
  selectedRange?: ChartRange;
  availableRanges?: readonly ChartRange[];
  selectedInterval?: string;
  availableIntervals?: readonly string[];
  onRangeChange?: (range: ChartRange) => void;
  onIntervalChange?: (interval: string) => void;
  onShowVolumeChange?: (showVolume: boolean) => void;
  onShowMovingAverageChange?: (showMovingAverage: boolean) => void;
  onShowVwapChange?: (showVwap: boolean) => void;
  onShowCandlePatternsChange?: (show: boolean) => void;
  onShowContinuationCandlePatternsChange?: (show: boolean) => void;
  onEnabledCandlePatternIdsChange?: (ids: CandlePatternId[]) => void;
  onMovingAveragePeriodChange?: (period: number) => void;
  onMovingAveragePeriodsChange?: (periods: number[]) => void;
  onHoverBarChange?: (bar: Bar | null) => void;
  onRealtimeQuote?: (quote: Quote) => void;
  enableRealtime?: boolean;
}

export function CandlestickChart({
  bars,
  symbol,
  interval,
  currency = "USD",
  className,
  height = 400,
  autoSize = false,
  showVolume,
  showMovingAverage,
  showVwap,
  showCandlePatterns,
  showContinuationCandlePatterns,
  enabledCandlePatternIds,
  movingAveragePeriod,
  movingAveragePeriods,
  showIndicatorControls = true,
  showIntervalControls = false,
  selectedRange = "1y",
  availableRanges,
  selectedInterval,
  availableIntervals,
  onRangeChange,
  onIntervalChange,
  onShowVolumeChange,
  onShowMovingAverageChange,
  onShowVwapChange,
  onShowCandlePatternsChange,
  onShowContinuationCandlePatternsChange,
  onEnabledCandlePatternIdsChange,
  onMovingAveragePeriodChange,
  onMovingAveragePeriodsChange,
  onHoverBarChange,
  onRealtimeQuote,
  enableRealtime = true,
}: CandlestickChartProps) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const chartRef = React.useRef<IChartApi | null>(null);
  const seriesRef = React.useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeSeriesRef = React.useRef<ISeriesApi<"Histogram"> | null>(null);
  const vwapSeriesRef = React.useRef<ISeriesApi<"Line"> | null>(null);
  const candlePatternMarkersRef = React.useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const movingAverageSeriesRefs = React.useRef<Map<number, ISeriesApi<"Line">>>(new Map());
  const [internalShowVolume, setInternalShowVolume] = React.useState(showVolume ?? DEFAULT_SHOW_VOLUME);
  const [internalShowMovingAverage, setInternalShowMovingAverage] = React.useState(
    showMovingAverage ?? DEFAULT_SHOW_MOVING_AVERAGE
  );
  const [internalShowVwap, setInternalShowVwap] = React.useState(showVwap ?? DEFAULT_SHOW_VWAP);
  const [internalShowCandlePatterns, setInternalShowCandlePatterns] = React.useState(
    showCandlePatterns ?? DEFAULT_SHOW_CANDLE_PATTERNS
  );
  const [internalShowContinuationCandlePatterns, setInternalShowContinuationCandlePatterns] = React.useState(
    showContinuationCandlePatterns ?? DEFAULT_SHOW_CANDLE_PATTERNS
  );
  const [internalEnabledCandlePatternIds, setInternalEnabledCandlePatternIds] = React.useState<CandlePatternId[]>(() =>
    normalizeCandlePatternMarkerIds(enabledCandlePatternIds ?? DEFAULT_CANDLE_PATTERN_MARKER_IDS)
  );
  const [internalMovingAveragePeriods, setInternalMovingAveragePeriods] = React.useState(() =>
    normalizeMovingAveragePeriods(
      movingAveragePeriods ?? (movingAveragePeriod === undefined ? DEFAULT_MOVING_AVERAGE_PERIODS : [movingAveragePeriod])
    )
  );
  const dimensionsRef = React.useRef({ autoSize, height });
  const lastAutoFitKeyRef = React.useRef<string | null>(null);
  const chartInterval = interval ?? selectedInterval ?? DEFAULT_RANGE_TO_INTERVAL[selectedRange];
  const symbolKey = symbol.toUpperCase();
  const realtimeKey = `${symbol}:${chartInterval}`;
  const autoFitKey = `${symbol}:${selectedRange}:${chartInterval}`;
  const sortedBars = React.useMemo(() => normalizeBarsForInterval(bars, chartInterval), [bars, chartInterval]);
  const realtimeBarsRef = React.useRef(sortedBars);
  const onHoverBarChangeRef = React.useRef(onHoverBarChange);
  const [realtimeBarsState, setRealtimeBarsState] = React.useState(() => ({
    key: realtimeKey,
    bars: sortedBars,
  }));
  const realtimeBars =
    realtimeBarsState.key === realtimeKey ? realtimeBarsState.bars : sortedBars;
  const hasBars = realtimeBars.length > 0;
  const isIntervalSupported =
    typeof chartInterval === "string" && getIntervalSeconds(chartInterval) !== null;
  const latestRestBar = sortedBars[sortedBars.length - 1];
  const barSeeds = React.useMemo(
    () =>
      chartInterval && isIntervalSupported && latestRestBar
        ? { [chartInterval]: latestRestBar }
        : undefined,
    [chartInterval, isIntervalSupported, latestRestBar],
  );
  // Once the chart has initial bars from the REST fetch, flip the market
  // stream into "direct" mode: the hook connects to the upstream Yahoo
  // streamer and aggregates ticks in the browser for true tick-by-tick
  // updates, instead of waiting for the server's 15 s quote poll.
  const [hasInitialBars, setHasInitialBars] = React.useState(false);
  const wasSymbolChangeRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (wasSymbolChangeRef.current !== symbol) {
      wasSymbolChangeRef.current = symbol;
      setHasInitialBars(false);
      return;
    }
    if (!hasInitialBars && sortedBars.length > 0) {
      setHasInitialBars(true);
    }
  }, [symbol, sortedBars.length, hasInitialBars]);
  const marketStream = useMarketStream({
    symbols: symbol ? [symbol] : [],
    intervals:
      symbol && chartInterval && isIntervalSupported ? [chartInterval] : [],
    direct: hasInitialBars,
    enabled: enableRealtime && Boolean(symbol),
    barSeeds,
    onBar: isIntervalSupported
      ? (update) => {
          if (update.symbol.toUpperCase() !== symbolKey || update.interval !== chartInterval) return;

          setRealtimeBarsState((current) => ({
            key: realtimeKey,
            bars: applyBarUpdate(
              current.key === realtimeKey ? current.bars : sortedBars,
              update.bar,
              chartInterval,
            ),
          }));
        }
      : undefined,
    onQuote: onRealtimeQuote || !isIntervalSupported
      ? (quote) => {
          if (quote.symbol.toUpperCase() !== symbolKey) return;

          onRealtimeQuote?.(quote);

          if (!isIntervalSupported) {
            setRealtimeBarsState((current) => ({
              key: realtimeKey,
              bars: updateLastBarFromQuote(
                current.key === realtimeKey ? current.bars : sortedBars,
                quote,
              ),
            }));
          }
        }
      : undefined,
  });
  const controlledEnabledCandlePatternIds = React.useMemo(
    () => enabledCandlePatternIds === undefined ? undefined : normalizeCandlePatternMarkerIds(enabledCandlePatternIds),
    [enabledCandlePatternIds]
  );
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
  const effectiveShowVwap = showVwap ?? internalShowVwap;
  const effectiveShowCandlePatterns = showCandlePatterns ?? internalShowCandlePatterns;
  const effectiveShowContinuationCandlePatterns = showContinuationCandlePatterns ?? internalShowContinuationCandlePatterns;
  const effectiveEnabledCandlePatternIds = controlledEnabledCandlePatternIds ?? internalEnabledCandlePatternIds;
  const effectiveReversalCandlePatternIds = effectiveEnabledCandlePatternIds.filter((id) =>
    DEFAULT_REVERSAL_CANDLE_PATTERN_MARKER_IDS.includes(id)
  );
  const effectiveContinuationCandlePatternIds = effectiveEnabledCandlePatternIds.filter((id) =>
    DEFAULT_CONTINUATION_CANDLE_PATTERN_MARKER_IDS.includes(id)
  );
  const effectiveVisibleCandlePatternIds = [
    ...(effectiveShowCandlePatterns ? effectiveReversalCandlePatternIds : []),
    ...(effectiveShowContinuationCandlePatterns ? effectiveContinuationCandlePatternIds : []),
  ];
  const effectiveShowAnyCandlePatterns = effectiveVisibleCandlePatternIds.length > 0;
  const effectiveMovingAveragePeriods = controlledMovingAveragePeriods ?? internalMovingAveragePeriods;
  const movingAveragePeriodOptions = React.useMemo(
    () => normalizeMovingAveragePeriods([...MOVING_AVERAGE_PERIOD_OPTIONS, ...effectiveMovingAveragePeriods]),
    [effectiveMovingAveragePeriods]
  );
  const candlePatternSignals = React.useMemo(
    () =>
      effectiveShowAnyCandlePatterns
        ? detectCandlestickPatterns(realtimeBars, { activeLastBar: enableRealtime })
        : [],
    [effectiveShowAnyCandlePatterns, enableRealtime, realtimeBars]
  );
  const candlePatternMarkers = React.useMemo(
    () => createCandlestickPatternMarkers(candlePatternSignals, effectiveVisibleCandlePatternIds),
    [candlePatternSignals, effectiveVisibleCandlePatternIds]
  );
  const tradeCandidateSignals = React.useMemo(
    () => (effectiveShowAnyCandlePatterns ? detectTradeCandidateSignals(realtimeBars, { activeLastBar: enableRealtime }) : []),
    [effectiveShowAnyCandlePatterns, enableRealtime, realtimeBars]
  );
  const tradeCandidateMarkers = React.useMemo(
    () => createTradeCandidateChartMarkers(tradeCandidateSignals),
    [tradeCandidateSignals]
  );
  const chartContainerStyle = autoSize ? { minHeight: height } : { height };
  const realtimeStatus = !enableRealtime
    ? null
    : marketStream.transport === "websocket" && marketStream.status === "open"
      ? "WebSocket"
      : marketStream.status === "connecting"
        ? "Connecting"
        : marketStream.transport === "sse" && marketStream.status === "open"
          ? "SSE fallback"
          : "Live";

  React.useEffect(() => {
    realtimeBarsRef.current = realtimeBars;
  }, [realtimeBars]);

  React.useEffect(() => {
    onHoverBarChangeRef.current = onHoverBarChange;
  }, [onHoverBarChange]);

  React.useEffect(() => {
    setRealtimeBarsState((current) => ({
      key: realtimeKey,
      bars:
        current.key === realtimeKey
          ? reconcileRestBarsWithRealtime(sortedBars, current.bars)
          : sortedBars,
    }));
    onHoverBarChange?.(null);
  }, [onHoverBarChange, realtimeKey, sortedBars]);

  React.useEffect(() => {
    dimensionsRef.current = { autoSize, height };

    if (!containerRef.current || !chartRef.current) return;

    chartRef.current.applyOptions(getChartDimensions(containerRef.current, autoSize, height));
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
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) =>
          formatTickMark(time, tickMarkType),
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
      localization: {
        locale: navigator.language,
        timeFormatter: (time: Time) => formatHoverTime(time),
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

    const vwapSeries = chart.addSeries(LineSeries, {
      color: VWAP_COLOR,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
      title: "VWAP",
    });

    chartRef.current = chart;
    seriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;
    vwapSeriesRef.current = vwapSeries;
    candlePatternMarkersRef.current = createSeriesMarkers(candleSeries, [], { zOrder: "top" });

    const handleCrosshairMove = (param: MouseEventParams) => {
      const barsByTime = new Map(realtimeBarsRef.current.map((bar) => [bar.time, bar]));
      onHoverBarChangeRef.current?.(getHoveredBar(param, candleSeries, barsByTime));
    };
    chart.subscribeCrosshairMove(handleCrosshairMove);

    // ResizeObserver for responsive dimensions
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry && chartRef.current && containerRef.current) {
        chartRef.current.applyOptions(
          getChartDimensions(containerRef.current, dimensionsRef.current.autoSize, dimensionsRef.current.height)
        );
      }
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      onHoverBarChangeRef.current?.(null);
      candlePatternMarkersRef.current?.setMarkers([]);
      candlePatternMarkersRef.current?.detach();
      candlePatternMarkersRef.current = null;
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      volumeSeriesRef.current = null;
      vwapSeriesRef.current = null;
      movingAverageSeriesRefs.current.clear();
      lastAutoFitKeyRef.current = null;
    };
  }, [hasBars]);

  // Update data when bars change
  React.useEffect(() => {
    if (!chartRef.current || !seriesRef.current || !volumeSeriesRef.current || !vwapSeriesRef.current || !realtimeBars.length) return;

    const sorted = realtimeBars;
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

    vwapSeriesRef.current.setData(effectiveShowVwap ? calculateVwap(sorted) : []);

    const activeMovingAveragePeriods = effectiveShowMovingAverage ? effectiveMovingAveragePeriods : [];
    syncMovingAverageSeries(chartRef.current, movingAverageSeriesRefs.current, activeMovingAveragePeriods);
    activeMovingAveragePeriods.forEach((period) => {
      movingAverageSeriesRefs.current.get(period)?.setData(calculateSimpleMovingAverage(sorted, period));
    });

    if (lastAutoFitKeyRef.current !== autoFitKey) {
      chartRef.current.priceScale("right").applyOptions({ autoScale: true });
      chartRef.current.timeScale().fitContent();
      lastAutoFitKeyRef.current = autoFitKey;
    }
  }, [realtimeBars, effectiveMovingAveragePeriods, effectiveShowMovingAverage, effectiveShowVolume, effectiveShowVwap, autoFitKey]);

  React.useEffect(() => {
    candlePatternMarkersRef.current?.setMarkers(effectiveShowAnyCandlePatterns ? tradeCandidateMarkers : []);
  }, [tradeCandidateMarkers, effectiveShowAnyCandlePatterns]);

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

  const updateShowVwap = (nextShowVwap: boolean) => {
    if (showVwap === undefined) {
      setInternalShowVwap(nextShowVwap);
    }

    onShowVwapChange?.(nextShowVwap);
  };

  const updateShowCandlePatterns = (nextShowCandlePatterns: boolean) => {
    if (showCandlePatterns === undefined) {
      setInternalShowCandlePatterns(nextShowCandlePatterns);
    }

    if (nextShowCandlePatterns && effectiveReversalCandlePatternIds.length === 0) {
      updateEnabledCandlePatternIds([...effectiveEnabledCandlePatternIds, ...DEFAULT_REVERSAL_CANDLE_PATTERN_MARKER_IDS]);
    }

    onShowCandlePatternsChange?.(nextShowCandlePatterns);
  };

  const updateShowContinuationCandlePatterns = (nextShowContinuationCandlePatterns: boolean) => {
    if (showContinuationCandlePatterns === undefined) {
      setInternalShowContinuationCandlePatterns(nextShowContinuationCandlePatterns);
    }

    if (nextShowContinuationCandlePatterns && effectiveContinuationCandlePatternIds.length === 0) {
      updateEnabledCandlePatternIds([...effectiveEnabledCandlePatternIds, ...DEFAULT_CONTINUATION_CANDLE_PATTERN_MARKER_IDS]);
    }

    onShowContinuationCandlePatternsChange?.(nextShowContinuationCandlePatterns);
  };

  const updateEnabledCandlePatternIds = (ids: readonly CandlePatternId[]) => {
    const nextIds = normalizeCandlePatternMarkerIds(ids);

    if (controlledEnabledCandlePatternIds === undefined) {
      setInternalEnabledCandlePatternIds(nextIds);
    }

    onEnabledCandlePatternIdsChange?.(nextIds);
  };

  const updateShowCandleTradeCandidates = (nextShowCandidates: boolean) => {
    updateShowCandlePatterns(nextShowCandidates);
    updateShowContinuationCandlePatterns(nextShowCandidates);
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

  const periodOptions = availableRanges
    ? PERIODS.filter((period) => availableRanges.includes(period.range))
    : PERIODS;

  const periodSelector = (
    <div className="flex items-center gap-1">
      {periodOptions.map((p) => (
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

  const intervalOptions = DEFAULT_INTERVAL_OPTIONS.filter((option) =>
    availableIntervals ? availableIntervals.includes(option.value) : true,
  );
  const intervalSelector = showIntervalControls ? (
    <label className="flex items-center gap-1 text-xs text-muted-foreground">
      Interval
      <Select
        aria-label={`${symbol} chart interval`}
        value={selectedInterval ?? chartInterval}
        onChange={(event) => onIntervalChange?.(event.target.value)}
        className="h-7 w-20 text-xs"
      >
        {intervalOptions.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </Select>
    </label>
  ) : null;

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
        <DropdownMenuCheckboxItem
          checked={effectiveShowVwap}
          onCheckedChange={(checked) => updateShowVwap(checked === true)}
          onSelect={(event) => event.preventDefault()}
          className="py-2.5 pl-3 pr-10 text-sm [&>span:first-child]:left-auto [&>span:first-child]:right-3 [&>span:first-child]:size-5 [&>span:first-child]:rounded-sm [&>span:first-child]:border [&>span:first-child]:border-muted-foreground"
        >
          <span className="h-0.5 w-4 rounded" style={{ backgroundColor: VWAP_COLOR }} />
          VWAP
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={effectiveShowAnyCandlePatterns}
          onCheckedChange={(checked) => updateShowCandleTradeCandidates(checked === true)}
          onSelect={(event) => event.preventDefault()}
          className="py-2.5 pl-3 pr-10 text-sm [&>span:first-child]:left-auto [&>span:first-child]:right-3 [&>span:first-child]:size-5 [&>span:first-child]:rounded-sm [&>span:first-child]:border [&>span:first-child]:border-muted-foreground"
        >
          <span className="inline-flex items-center gap-1 text-[10px] font-semibold" aria-hidden="true">
            <span className="text-emerald-500">IN</span>
            <span className="text-red-500">OUT</span>
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span>Trade candidates</span>
            <span className="text-xs text-muted-foreground">Show only high-level IN/OUT markers</span>
          </span>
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
      {effectiveShowVwap && (
        <span className="inline-flex items-center gap-1">
          <span className="h-0.5 w-4 rounded" style={{ backgroundColor: VWAP_COLOR }} />
          VWAP
        </span>
      )}
      {effectiveShowAnyCandlePatterns && (
        <span className="inline-flex items-center gap-1">
          <span className="text-[10px] font-semibold text-emerald-500">IN</span>
          <span className="text-[10px] font-semibold text-red-500">OUT</span>
          Candle candidates
        </span>
      )}
    </div>
  );

  const controls = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {periodSelector}
        {intervalSelector}
      </div>
      <div className="flex items-center gap-2">
        {realtimeStatus && (
          <span
            aria-live="polite"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground"
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                marketStream.status === "open"
                  ? "bg-emerald-500"
                  : "bg-muted-foreground",
                marketStream.status === "connecting" && "animate-pulse",
              )}
            />
            {realtimeStatus}
          </span>
        )}
        {indicatorControls}
      </div>
    </div>
  );

  if (!hasBars) {
    return (
      <div className={cn("flex min-h-0 flex-col gap-2", className)}>
        {controls}
        <div
          className={cn(
            "flex w-full items-center justify-center rounded-lg border border-dashed bg-card p-6 text-center text-sm text-muted-foreground",
            autoSize && "flex-1",
          )}
          style={chartContainerStyle}
          role="status"
        >
          No chart bars returned for {symbol}.
        </div>
      </div>
    );
  }

  return (
    <div className={cn("flex min-h-0 flex-col gap-2", className)}>
      {controls}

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
