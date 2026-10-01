import type { Bar } from "@/lib/market-data/types";
import { areChartBarsValid } from "./chart-market-snapshot";

export const CHART_ATR_MIN_BARS = 15;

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
