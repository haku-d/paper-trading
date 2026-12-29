import type { Bar } from "@/lib/market-data/types";
import { areChartBarsValid } from "./chart-market-snapshot";
import type { TradingProfileSnapshot } from "./trading-profile";
import { getZonedPartsForTimeZone, XTSE_TIMEZONE } from "./xtse-calendar";

export type ChartDailyLiquidityEvidence = ReturnType<typeof evaluateChartDailyLiquidity>["evidence"];

export type ChartDailyLiquidityReason =
  | "DAILY_HISTORY_UNAVAILABLE"
  | "INSUFFICIENT_DAILY_BARS"
  | "DAILY_BARS_INVALID"
  | "LIQUIDITY_BELOW_ADV"
  | "LIQUIDITY_BELOW_DOLLAR_VOLUME";

function torontoDateKey(date: Date): number {
  const parts = getZonedPartsForTimeZone(date, XTSE_TIMEZONE);
  return parts.year * 10_000 + parts.month * 100 + parts.day;
}

/** Daily timestamps identify the trading date in Toronto. Only prior dates are complete for entry. */
export function evaluateChartDailyLiquidity(input: {
  dailyBars?: readonly Bar[];
  asOf: Date;
  profile: TradingProfileSnapshot;
}) {
  const bars = input.dailyBars ?? [];
  const requiredCount = input.profile.mandate.requiredDailyBars;
  const structurallyValid = areChartBarsValid(bars) && Number.isFinite(input.asOf.getTime()) &&
    bars.every((bar) => Number.isFinite(new Date(bar.time * 1000).getTime()));
  const dailyDates = structurallyValid ? bars.map((bar) => torontoDateKey(new Date(bar.time * 1000))) : [];
  const valid = structurallyValid && dailyDates.every((date, index) => index === 0 || date > dailyDates[index - 1]);
  const decisionDate = valid ? torontoDateKey(input.asOf) : null;
  // Reject malformed history and duplicate trading dates instead of dropping or merging rows.
  const completedBars = decisionDate === null ? [] : bars.filter((_, index) => dailyDates[index] < decisionDate);
  const hasHistory = valid && completedBars.length >= requiredCount;
  const window = hasHistory ? completedBars.slice(-requiredCount) : [];
  const adv = hasHistory ? window.reduce((sum, bar) => sum + bar.volume / requiredCount, 0) : null;
  const dollarVolumes = window.map((bar) => bar.close * bar.volume).sort((left, right) => left - right);
  const middle = Math.floor(dollarVolumes.length / 2);
  const median = !hasHistory ? null : dollarVolumes.length % 2 === 0
    ? dollarVolumes[middle - 1] / 2 + dollarVolumes[middle] / 2
    : dollarVolumes[middle];
  const advShares = adv !== null && Number.isFinite(adv) ? adv : null;
  const medianDollarVolumeCad = median !== null && Number.isFinite(median) ? median : null;
  const reasons: ChartDailyLiquidityReason[] = [];
  if (!valid) reasons.push("DAILY_BARS_INVALID");
  else if (bars.length === 0) reasons.push("DAILY_HISTORY_UNAVAILABLE");
  else if (!hasHistory) reasons.push("INSUFFICIENT_DAILY_BARS");
  else {
    if (advShares === null || advShares < input.profile.mandate.minAdv20Shares) reasons.push("LIQUIDITY_BELOW_ADV");
    if (medianDollarVolumeCad === null || medianDollarVolumeCad < input.profile.mandate.minMedianDollarVolumeCad) reasons.push("LIQUIDITY_BELOW_DOLLAR_VOLUME");
  }
  return {
    passed: reasons.length === 0,
    reasons,
    completedBars,
    evidence: {
      historyCount: bars.length,
      completedHistoryCount: completedBars.length,
      requiredCount,
      windowCount: window.length,
      advShares,
      medianDollarVolumeCad,
      minAdvShares: input.profile.mandate.minAdv20Shares,
      minMedianDollarVolumeCad: input.profile.mandate.minMedianDollarVolumeCad,
    },
  };
}
