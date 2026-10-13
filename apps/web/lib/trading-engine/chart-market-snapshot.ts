import type { Bar, Quote } from "@/lib/market-data/types";
import type { RuntimeTradingProfileSnapshot } from "./trading-profile";

// Providers can timestamp a response just after the caller captured its decision clock.
export const CHART_QUOTE_FUTURE_TOLERANCE_MS = 5_000;

export type ChartMarketDataReason =
  | "QUOTE_INVALID" | "QUOTE_STALE" | "QUOTE_FUTURE"
  | "BARS_INVALID" | "BARS_INCOMPLETE" | "BARS_STALE"
  | "DAILY_BARS_INVALID" | "QUOTE_BAR_DIVERGENCE";

/** Preserve indices: reject unordered/duplicate input rather than sorting signal-bearing bars. */
export function areChartBarsValid(bars: readonly Bar[]): boolean {
  return bars.every((bar, index) =>
    [bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume].every(Number.isFinite) &&
    bar.time > 0 && bar.open > 0 && bar.high > 0 && bar.low > 0 && bar.close > 0 && bar.volume >= 0 &&
    bar.high >= Math.max(bar.open, bar.close, bar.low) &&
    bar.low <= Math.min(bar.open, bar.close, bar.high) &&
    (index === 0 || bar.time > bars[index - 1].time));
}

export function validateChartMarketSnapshot(input: {
  quote: Quote;
  bars: readonly Bar[];
  dailyBars?: readonly Bar[];
  intervalMs: number;
  asOf: Date;
  profile: RuntimeTradingProfileSnapshot;
}) {
  const reasons: ChartMarketDataReason[] = [];
  const asOfMs = input.asOf.getTime();
  const updatedAtMs = Date.parse(input.quote.updatedAt);
  const quoteAgeMs = Number.isFinite(updatedAtMs) && Number.isFinite(asOfMs) ? asOfMs - updatedAtMs : null;
  const quoteValid = Number.isFinite(input.quote.price) && input.quote.price > 0 && quoteAgeMs !== null;
  if (!quoteValid) reasons.push("QUOTE_INVALID");
  else if (quoteAgeMs! < -CHART_QUOTE_FUTURE_TOLERANCE_MS) reasons.push("QUOTE_FUTURE");
  else if (quoteAgeMs! > input.profile.dataQuality.maxQuoteAgeMs) reasons.push("QUOTE_STALE");

  const barsValid = areChartBarsValid(input.bars) && Number.isFinite(input.intervalMs) && input.intervalMs > 0;
  const latest = barsValid ? input.bars.at(-1) : undefined;
  const barAgeMs = latest && Number.isFinite(asOfMs) ? asOfMs - latest.time * 1000 : null;
  const maxBarAgeMs = input.intervalMs * input.profile.dataQuality.barStaleMultiplier;
  if (!barsValid) reasons.push("BARS_INVALID");
  else if (barAgeMs === null || barAgeMs < input.intervalMs) reasons.push("BARS_INCOMPLETE");
  else if (barAgeMs > maxBarAgeMs) reasons.push("BARS_STALE");
  if (input.dailyBars && !areChartBarsValid(input.dailyBars)) reasons.push("DAILY_BARS_INVALID");

  const divergencePct = latest && quoteValid ? Math.abs(input.quote.price - latest.close) / latest.close * 100 : null;
  if (divergencePct !== null && divergencePct > input.profile.dataQuality.maxQuoteLatestCloseDivergencePct + 1e-9) {
    reasons.push("QUOTE_BAR_DIVERGENCE");
  }
  return {
    passed: reasons.length === 0,
    reasons,
    evidence: {
      quoteAgeMs, maxQuoteAgeMs: input.profile.dataQuality.maxQuoteAgeMs,
      quoteFutureToleranceMs: CHART_QUOTE_FUTURE_TOLERANCE_MS,
      barAgeMs, maxBarAgeMs, intervalMs: input.intervalMs,
      latestClose: latest?.close ?? null, quotePrice: input.quote.price,
      divergencePct, maxDivergencePct: input.profile.dataQuality.maxQuoteLatestCloseDivergencePct,
    },
  };
}
