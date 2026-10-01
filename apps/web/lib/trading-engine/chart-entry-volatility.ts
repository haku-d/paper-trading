import type { Bar } from "@/lib/market-data/types";
import { areChartBarsValid } from "./chart-market-snapshot";

export const CHART_ATR_MIN_BARS = 15;

/**
 * Session-start-to-current-bar ATR.
 * Available from bar 1 (session open), unlike ATR14 which needs 15 bars.
 * Represents today's actual range so far — better suited for intraday stop placement.
 */
export function calculateSessionAtr(bars: readonly Bar[]): number | null {
  if (bars.length < 1 || !areChartBarsValid(bars)) return null;
  const sessionHigh = Math.max(...bars.map((b) => b.high));
  const sessionLow = Math.min(...bars.map((b) => b.low));
  const latestClose = bars.at(-1)?.close ?? 0;
  if (!Number.isFinite(sessionHigh) || !Number.isFinite(sessionLow) || !Number.isFinite(latestClose)) return null;
  if (sessionHigh <= sessionLow || latestClose <= 0) return null;
  const atr = sessionHigh - sessionLow;
  return Number.isFinite(atr) && atr > 0 ? atr : null;
}

export function calculateChartAtr14(bars: readonly Bar[]): number | null {
  if (bars.length < CHART_ATR_MIN_BARS || !areChartBarsValid(bars)) return null;
  const trueRanges = bars.slice(1).map((bar, index) => {
    const previousClose = bars[index].close;
    return Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - previousClose),
      Math.abs(bar.low - previousClose),
    );
  });
  const recent = trueRanges.slice(-14);
  const atr = recent.reduce((sum, value) => sum + value, 0) / recent.length;
  return Number.isFinite(atr) && atr > 0 ? atr : null;
}
