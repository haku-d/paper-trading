"use client";

import * as React from "react";
import { type ChartRange } from "@/components/market/CandlestickChart";
import { type CandlePatternId } from "@/lib/trading-engine/candlestick-patterns";
import { DEFAULT_CANDLE_PATTERN_MARKER_IDS } from "@/components/market/candlestick-pattern-markers";

/**
 * Settings for a single chart page (analysis or markets symbol detail).
 *
 * Persisted to localStorage so the user's chosen interval, period, and
 * indicators follow them across symbol switches within the same page.
 *
 * `RangeT` lets a consumer narrow the persisted range type to the union
 * it actually supports (e.g. `AnalysisChartRange`), keeping the rest of
 * the page's types intact.
 */
export interface ChartSettings<RangeT extends ChartRange = ChartRange> {
  selectedRange: RangeT;
  selectedInterval: string;
  showVolume: boolean;
  showMovingAverage: boolean;
  showCandlePatterns: boolean;
  showContinuationCandlePatterns: boolean;
  enabledCandlePatternIds: CandlePatternId[];
  movingAveragePeriods: number[];
}

const STORAGE_VERSION = 1;

interface PersistedChartSettings {
  v: number;
  settings: ChartSettings;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ALL_PERIODS: readonly ChartRange[] = [
  "1h",
  "1d",
  "5d",
  "1mo",
  "3mo",
  "ytd",
  "6mo",
  "1y",
  "2y",
];

const MOVING_AVERAGE_PERIOD_OPTIONS = [10, 20, 50, 100, 200] as const;

function isChartRange(value: unknown): value is ChartRange {
  return typeof value === "string" && (ALL_PERIODS as readonly string[]).includes(value);
}

function isCandlePatternId(value: unknown): value is CandlePatternId {
  return (
    typeof value === "string" &&
    (DEFAULT_CANDLE_PATTERN_MARKER_IDS as readonly string[]).includes(value)
  );
}

function normalizeMovingAveragePeriod(period: number): number {
  return Math.max(1, Math.floor(period));
}

function normalizeMovingAveragePeriods(periods: number[]): number[] {
  return Array.from(
    new Set(
      periods
        .filter((period) => Number.isFinite(period) && period > 0)
        .map(normalizeMovingAveragePeriod),
    ),
  ).sort((a, b) => a - b);
}

function normalizePersistedSettings(raw: unknown): ChartSettings | null {
  if (!isRecord(raw)) return null;

  const selectedRange = raw.selectedRange;
  const selectedInterval = raw.selectedInterval;
  const showVolume = raw.showVolume;
  const showMovingAverage = raw.showMovingAverage;
  const showCandlePatterns = raw.showCandlePatterns;
  const showContinuationCandlePatterns = raw.showContinuationCandlePatterns;
  const enabledCandlePatternIds = raw.enabledCandlePatternIds;
  const movingAveragePeriods = raw.movingAveragePeriods;

  if (!isChartRange(selectedRange)) return null;
  if (typeof selectedInterval !== "string" || selectedInterval.length === 0) return null;
  if (typeof showVolume !== "boolean") return null;
  if (typeof showMovingAverage !== "boolean") return null;
  if (typeof showCandlePatterns !== "boolean") return null;
  if (typeof showContinuationCandlePatterns !== "boolean") return null;

  if (
    !Array.isArray(enabledCandlePatternIds) ||
    !enabledCandlePatternIds.every(isCandlePatternId)
  ) {
    return null;
  }

  if (
    !Array.isArray(movingAveragePeriods) ||
    !movingAveragePeriods.every(
      (period) => typeof period === "number" && Number.isFinite(period) && period > 0,
    )
  ) {
    return null;
  }

  return {
    selectedRange,
    selectedInterval,
    showVolume,
    showMovingAverage,
    showCandlePatterns,
    showContinuationCandlePatterns,
    enabledCandlePatternIds: Array.from(
      new Set(enabledCandlePatternIds as CandlePatternId[]),
    ),
    movingAveragePeriods: normalizeMovingAveragePeriods(
      movingAveragePeriods as number[],
    ),
  };
}

function readPersistedSettings(storageKey: string): ChartSettings | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;

    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.v !== STORAGE_VERSION) return null;
    if (!("settings" in parsed)) return null;

    return normalizePersistedSettings(parsed.settings);
  } catch {
    return null;
  }
}

function writePersistedSettings(storageKey: string, settings: ChartSettings): void {
  if (typeof window === "undefined") return;

  try {
    const payload: PersistedChartSettings = { v: STORAGE_VERSION, settings };
    window.localStorage.setItem(storageKey, JSON.stringify(payload));
  } catch {
    // localStorage may be unavailable (private mode, quota, etc.) — best-effort.
  }
}

export interface UseChartSettingsOptions<RangeT extends ChartRange> {
  /** Defaults used on first render and as a fallback if persisted data is missing/invalid. */
  defaults: ChartSettings<RangeT>;
  /**
   * Valid interval values for the active page. Persisted intervals that are
   * not in this list are dropped and the default is used.
   */
  availableIntervals: readonly string[];
  /**
   * Valid period (range) values for the active page. Persisted periods that
   * are not in this list are dropped and the default is used.
   */
  availableRanges: readonly RangeT[];
  /** localStorage key — must be unique per chart page. */
  storageKey: string;
}

export interface UseChartSettingsResult<RangeT extends ChartRange> {
  settings: ChartSettings<RangeT>;
  updateSettings: (partial: Partial<ChartSettings<RangeT>>) => void;
}

export function useChartSettings<RangeT extends ChartRange>({
  defaults,
  availableIntervals,
  availableRanges,
  storageKey,
}: UseChartSettingsOptions<RangeT>): UseChartSettingsResult<RangeT> {
  const [settings, setSettings] = React.useState<ChartSettings<RangeT>>(defaults);
  // Both effects run after the first commit. The hydration effect schedules
  // a state update that flushes before the next render, so the persist
  // effect's first run sees the default-initialized state and would
  // clobber the previously-persisted value in localStorage. We skip that
  // first write; the persist effect's subsequent run, after hydration has
  // applied, writes the correct value.
  const hasMountedRef = React.useRef(false);

  // Hydrate from localStorage on mount (client only).
  React.useEffect(() => {
    const persisted = readPersistedSettings(storageKey);
    if (!persisted) return;

    setSettings((current) => {
      // Pick each field individually so we preserve RangeT rather than
      // widening to the broad ChartRange union while spreading persisted data.
      const candidateRange = persisted.selectedRange as RangeT;
      const selectedRange = availableRanges.includes(candidateRange)
        ? candidateRange
        : current.selectedRange;

      const selectedInterval = availableIntervals.includes(persisted.selectedInterval)
        ? persisted.selectedInterval
        : current.selectedInterval;

      const movingAveragePeriods = normalizeMovingAveragePeriods(
        persisted.movingAveragePeriods.filter((period) =>
          (MOVING_AVERAGE_PERIOD_OPTIONS as readonly number[]).includes(period),
        ),
      );

      return {
        selectedRange,
        selectedInterval,
        showVolume: persisted.showVolume,
        showMovingAverage: persisted.showMovingAverage,
        showCandlePatterns: persisted.showCandlePatterns,
        showContinuationCandlePatterns: persisted.showContinuationCandlePatterns,
        enabledCandlePatternIds: persisted.enabledCandlePatternIds,
        movingAveragePeriods,
      };
    });
    // We intentionally read once per storageKey/page lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  // Persist any subsequent changes. RangeT is a subset of ChartRange, so the
  // stored value is always a valid ChartSettings payload. Skip the first
  // write so defaults don't clobber previously-persisted settings before
  // hydration has applied.
  React.useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }
    writePersistedSettings(storageKey, settings as unknown as ChartSettings);
  }, [storageKey, settings]);

  const updateSettings = React.useCallback(
    (partial: Partial<ChartSettings<RangeT>>) => {
      setSettings((current) => ({ ...current, ...partial }));
    },
    [],
  );

  return { settings, updateSettings };
}