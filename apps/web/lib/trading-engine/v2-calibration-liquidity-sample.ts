import type { Bar, BarMeta } from "../market-data/types";
import type { TradingProfileSnapshotV2 } from "./trading-profile";
import { normalizeTsxSymbol, replaySession } from "./v2-replay-data-contracts";
import { getXtseSession, getZonedParts } from "./xtse-calendar";
import { areChartBarsValid } from "./chart-market-snapshot";
import { evaluateChartDailyLiquidity, type ChartDailyLiquidityReason } from "./chart-daily-liquidity";

export interface V2CalibrationLiquidityCandidate {
  symbol: string;
  dailyBars: Bar[];
  meta: BarMeta;
}

export type V2CalibrationLiquiditySampleReason = ChartDailyLiquidityReason
  | "INVALID_METADATA" | "UNCLASSIFIABLE_DAILY_TIME" | "NON_SESSION_DAILY_BAR"
  | "DAILY_SESSION_GAP" | "STALE_DAILY_HISTORY" | "PRICE_OUTSIDE_MANDATE";

export interface V2CalibrationLiquidityEvidence {
  symbol: string;
  eligible: boolean;
  reasons: V2CalibrationLiquiditySampleReason[];
  completedHistoryCount: number;
  windowSessionDates: string[];
  latestCompletedSessionDate: string | null;
  latestCompletedCloseCad: number | null;
  pricePassed: boolean;
  liquidity: ReturnType<typeof evaluateChartDailyLiquidity>["evidence"] | null;
}

export interface V2CalibrationLiquidityRanking {
  rank: number;
  symbol: string;
  medianDailyDollarVolumeCad: number;
  advShares: number;
}

const BASELINE = {
  minPriceCad: 1, maxPriceCad: 50, minAdv20Shares: 300_000,
  minMedianDollarVolumeCad: 2_000_000, requiredDailyBars: 20,
} as const;

const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
function torontoDate(time: number): string | null {
  if (typeof time !== "number" || !Number.isFinite(time)) return null;
  const at = new Date(time * 1000);
  if (!Number.isFinite(at.getTime())) return null;
  const p = getZonedParts(at);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
function previousSessions(date: string, count: number): string[] {
  const dates: string[] = [];
  const cursor = new Date(`${date}T16:00:00Z`);
  while (dates.length < count) {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
    const session = getXtseSession(cursor);
    if (session.isMarketDay) dates.unshift(session.sessionDate);
  }
  return dates;
}

/** Freeze the daily-only sample at the XTSE open, before any calibration bar. */
export function selectV2CalibrationLiquiditySample(input: {
  date: string;
  profile: TradingProfileSnapshotV2;
  candidates: V2CalibrationLiquidityCandidate[];
}) {
  for (const key of Object.keys(BASELINE) as Array<keyof typeof BASELINE>) {
    if (input.profile.mandate[key] !== BASELINE[key]) throw new Error(`Calibration baseline mandate mismatch: ${key}`);
  }
  const session = replaySession(input.date, input.profile);
  const freezeAt = session.openAt!;
  const expectedSessionDates = previousSessions(input.date, BASELINE.requiredDailyBars);
  const normalized = input.candidates.map(candidate => ({ candidate, symbol: normalizeTsxSymbol(candidate.symbol) }));
  if (new Set(normalized.map(c => c.symbol)).size !== normalized.length) throw new Error("Duplicate calibration symbol identity");
  normalized.sort((a, b) => lexical(a.symbol, b.symbol));

  const evidence: V2CalibrationLiquidityEvidence[] = normalized.map(({ candidate, symbol }) => {
    const reasons: V2CalibrationLiquiditySampleReason[] = [];
    let metaValid = false;
    try {
      metaValid = candidate.meta?.currency === "CAD" && ["TOR", "TSX", "XTSE"].includes(candidate.meta.exchange) &&
        candidate.meta.interval === "1d" && normalizeTsxSymbol(candidate.meta.symbol) === symbol;
    } catch { /* Invalid metadata is candidate evidence, not an input identity error. */ }
    if (!metaValid) reasons.push("INVALID_METADATA");

    const prior: Bar[] = [];
    const dates: string[] = [];
    for (const bar of candidate.dailyBars) {
      const date = torontoDate(bar?.time);
      if (date === null) reasons.push("UNCLASSIFIABLE_DAILY_TIME");
      else if (date < input.date) { prior.push(bar); dates.push(date); }
    }
    // Only timestamps of excluded rows are inspected; their OHLCV/order cannot affect the freeze.
    const valid = areChartBarsValid(prior) && dates.every((date, i) => i === 0 || date > dates[i - 1]);
    if (!valid) reasons.push("DAILY_BARS_INVALID");
    if (valid) {
      if (dates.some(date => !getXtseSession(new Date(`${date}T16:00:00Z`)).isMarketDay)) reasons.push("NON_SESSION_DAILY_BAR");
      if (dates.some((date, i) => i > 0 && previousSessions(date, 1)[0] !== dates[i - 1])) reasons.push("DAILY_SESSION_GAP");
      if (dates.length && dates.at(-1) !== expectedSessionDates.at(-1)) reasons.push("STALE_DAILY_HISTORY");
    }
    const liquidity = evaluateChartDailyLiquidity({ dailyBars: prior, asOf: freezeAt, profile: input.profile });
    reasons.push(...liquidity.reasons);
    const latestCompletedCloseCad = valid && prior.length ? prior.at(-1)!.close : null;
    const pricePassed = latestCompletedCloseCad !== null && latestCompletedCloseCad >= input.profile.mandate.minPriceCad &&
      latestCompletedCloseCad <= input.profile.mandate.maxPriceCad;
    if (latestCompletedCloseCad !== null && !pricePassed) reasons.push("PRICE_OUTSIDE_MANDATE");
    const uniqueReasons = [...new Set(reasons)];
    return {
      symbol, eligible: uniqueReasons.length === 0 && pricePassed, reasons: uniqueReasons,
      completedHistoryCount: prior.length,
      windowSessionDates: valid ? dates.slice(-BASELINE.requiredDailyBars) : [],
      latestCompletedSessionDate: valid ? dates.at(-1) ?? null : null,
      latestCompletedCloseCad, pricePassed, liquidity: liquidity.evidence,
    };
  });
  const eligibleRanking: V2CalibrationLiquidityRanking[] = evidence.filter(e => e.eligible)
    .map(e => ({ rank: 0, symbol: e.symbol, medianDailyDollarVolumeCad: e.liquidity!.medianDollarVolumeCad!, advShares: e.liquidity!.advShares! }))
    .sort((a, b) => b.medianDailyDollarVolumeCad - a.medianDailyDollarVolumeCad || b.advShares - a.advShares || lexical(a.symbol, b.symbol))
    .map((e, i) => ({ ...e, rank: i + 1 }));
  const status = eligibleRanking.length >= 20 ? "SELECTED" as const : "INSUFFICIENT_ELIGIBLE_SYMBOLS" as const;
  return {
    policy: {
      schemaVersion: "v2-calibration-liquidity-sample.v1" as const,
      date: input.date, freezeAt: freezeAt.toISOString(), venue: "XTSE" as const, timezone: "America/Toronto" as const,
      originalUniverseSize: 96, candidateCount: input.candidates.length, sampleSize: 20,
      ...BASELINE, expectedSessionDates,
      ranking: ["MEDIAN_DAILY_DOLLAR_VOLUME_DESC", "ADV_DESC", "NORMALIZED_SYMBOL_ASC"] as const,
      selectionInputs: "PRIOR_COMPLETED_DAILY_OHLCV_ONLY" as const,
    },
    evidence, eligibleRanking,
    selectedSymbols: status === "SELECTED" ? eligibleRanking.slice(0, 20).map(e => e.symbol) : [],
    status,
  };
}

export type V2CalibrationLiquiditySample = ReturnType<typeof selectV2CalibrationLiquiditySample>;
