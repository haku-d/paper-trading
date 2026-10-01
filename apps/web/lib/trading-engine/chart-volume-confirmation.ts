import { type Bar } from "@/lib/market-data/types";
import { getZonedPartsForTimeZone, XTSE_TIMEZONE } from "./xtse-calendar";
import { type AutonomousEntryInterval } from "./trading-profile";
import { getEntryMarkerPolicy, type EntryMarkerId, type EntrySignal } from "./chart-entry-policy";

export type CompletedCandleVolumePolicy = {
  interval: AutonomousEntryInterval;
  rollingLookback: number;
  minExpansionRatio: number;
  timeOfDayBaselineSessions: number;
  multiCandleWindow: number;
  minElevatedBars: number;
  requireIncreasingVolume: boolean;
};

export type CompletedCandleVolumeReason =
  | "VOLUME_BAR_INVALID"
  | "VOLUME_ROLLING_BASELINE_INCOMPLETE"
  | "VOLUME_ROLLING_BASELINE_INVALID"
  | "VOLUME_TIME_OF_DAY_BASELINE_INCOMPLETE"
  | "VOLUME_TIME_OF_DAY_BASELINE_INVALID"
  | "VOLUME_EXPANSION_BELOW_THRESHOLD"
  | "VOLUME_PARTICIPATION_NOT_SUSTAINED"
  | "VOLUME_NOT_INCREASING";

export type CompletedCandleVolumeEvidence = {
  status: "CONFIRMED" | "NOT_CONFIRMED" | "UNAVAILABLE";
  reasonCode: CompletedCandleVolumeReason | null;
  latestCompletedBarVolume: number | null;
  rollingBaselineSampleCount: number;
  rollingBaselineAverageVolume: number | null;
  rawRollingVolumeRatio: number | null;
  rollingExpansionPassed: boolean;
  timeOfDayBaselineSampleCount: number;
  timeOfDayExpectedVolume: number | null;
  timeOfDayRelativeVolume: number | null;
  timeOfDayExpansionPassed: boolean;
  elevatedVolumeCount: number;
  multiCandleWindow: number;
  volumeIncreasing: boolean;
  followsZeroVolumeBar: boolean;
  interval: AutonomousEntryInterval;
  rollingLookback: number;
  minExpansionRatio: number;
  requiredTimeOfDayBaselineSessions: number;
  minElevatedBars: number;
  requireIncreasingVolume: boolean;
};

export const COMPLETED_CANDLE_VOLUME_POLICIES: Readonly<Record<AutonomousEntryInterval, CompletedCandleVolumePolicy>> = {
  "2m": {
    interval: "2m",
    rollingLookback: 8,
    minExpansionRatio: 1.6,
    timeOfDayBaselineSessions: 3,
    multiCandleWindow: 4,
    minElevatedBars: 2,
    requireIncreasingVolume: false,
  },
  "5m": {
    interval: "5m",
    rollingLookback: 8,
    minExpansionRatio: 1.5,
    timeOfDayBaselineSessions: 3,
    multiCandleWindow: 4,
    minElevatedBars: 2,
    requireIncreasingVolume: false,
  },
};

export function resolveCompletedCandleVolumePolicy(
  markerId: EntryMarkerId,
  interval: AutonomousEntryInterval,
): CompletedCandleVolumePolicy {
  const base = COMPLETED_CANDLE_VOLUME_POLICIES[interval];
  const marker = getEntryMarkerPolicy(markerId).qualityRules?.volumeConfirmation;
  return { ...base, ...marker, interval };
}

function dateAndSlot(time: number): { date: string; slot: number } {
  const parts = getZonedPartsForTimeZone(new Date(time * 1000), XTSE_TIMEZONE);
  return {
    date: `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`,
    slot: parts.hour * 60 + parts.minute,
  };
}

function average(values: readonly number[]): number | null {
  if (values.length === 0 || values.some((value) => !Number.isFinite(value) || value <= 0)) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function rollingRatioAt(bars: readonly Bar[], index: number, lookback: number): {
  count: number;
  average: number | null;
  ratio: number | null;
} {
  const baseline = bars.slice(Math.max(0, index - lookback), index);
  if (baseline.length !== lookback) return { count: baseline.length, average: null, ratio: null };
  const baselineAverage = average(baseline.map((bar) => bar.volume));
  const latest = bars[index];
  return {
    count: baseline.length,
    average: baselineAverage,
    ratio: baselineAverage && latest && Number.isFinite(latest.volume) && latest.volume >= 0
      ? latest.volume / baselineAverage
      : null,
  };
}

function timeOfDayBaseline(input: {
  evaluatedBar: Bar;
  historicalBars: readonly Bar[];
  requiredSessions: number;
}): { count: number; average: number | null } {
  const evaluated = dateAndSlot(input.evaluatedBar.time);
  const volumesByDate = new Map<string, number>();
  for (const bar of [...input.historicalBars].sort((left, right) => right.time - left.time)) {
    const candidate = dateAndSlot(bar.time);
    if (candidate.date >= evaluated.date || candidate.slot !== evaluated.slot || volumesByDate.has(candidate.date)) continue;
    volumesByDate.set(candidate.date, bar.volume);
    if (volumesByDate.size === input.requiredSessions) break;
  }
  const volumes = [...volumesByDate.values()];
  return { count: volumes.length, average: volumes.length === input.requiredSessions ? average(volumes) : null };
}

export function attachCompletedCandleVolumeEvidence(
  signal: EntrySignal,
  evidence: CompletedCandleVolumeEvidence,
): EntrySignal {
  return {
    ...signal,
    evidence: {
      ...signal.evidence,
      completedCandleVolumeStatus: evidence.status,
      completedCandleVolumeReasonCode: evidence.reasonCode,
      latestCompletedBarVolume: evidence.latestCompletedBarVolume,
      volumeBaselineSampleCount: evidence.rollingBaselineSampleCount,
      volumeBaselineAverage: evidence.rollingBaselineAverageVolume,
      rawRollingVolumeRatio: evidence.rawRollingVolumeRatio,
      timeOfDayBaselineSampleCount: evidence.timeOfDayBaselineSampleCount,
      timeOfDayExpectedVolume: evidence.timeOfDayExpectedVolume,
      timeOfDayRelativeVolume: evidence.timeOfDayRelativeVolume,
      elevatedVolumeCount: evidence.elevatedVolumeCount,
      volumeIncreasing: evidence.volumeIncreasing,
      volumeInterval: evidence.interval,
      volumeLookback: evidence.rollingLookback,
      minVolumeExpansionRatio: evidence.minExpansionRatio,
    },
  };
}

export function evaluateCompletedCandleVolume(input: {
  completedBars: readonly Bar[];
  evaluatedBarIndex: number;
  historicalBars?: readonly Bar[];
  policy: CompletedCandleVolumePolicy;
}): CompletedCandleVolumeEvidence {
  const bars = input.completedBars.slice(0, input.evaluatedBarIndex + 1);
  const latest = bars[input.evaluatedBarIndex];
  const rolling = rollingRatioAt(bars, input.evaluatedBarIndex, input.policy.rollingLookback);
  const timeOfDay = latest
    ? timeOfDayBaseline({
      evaluatedBar: latest,
      historicalBars: input.historicalBars ?? [],
      requiredSessions: input.policy.timeOfDayBaselineSessions,
    })
    : { count: 0, average: null };
  const timeOfDayRatio = latest && timeOfDay.average
    ? latest.volume / timeOfDay.average
    : null;
  const windowStart = Math.max(input.policy.rollingLookback, input.evaluatedBarIndex - input.policy.multiCandleWindow + 1);
  const windowBars = bars.slice(Math.max(0, input.evaluatedBarIndex - input.policy.multiCandleWindow + 1));
  const elevatedVolumeCount = latest
    ? Array.from({ length: Math.max(0, input.evaluatedBarIndex - windowStart + 1) }, (_, offset) => windowStart + offset)
      .filter((index) => {
        const ratio = rollingRatioAt(bars, index, input.policy.rollingLookback).ratio;
        return ratio !== null && ratio >= input.policy.minExpansionRatio;
      }).length
    : 0;
  const volumeIncreasing = windowBars.length > 1 && windowBars.every((bar, index) => index === 0 || bar.volume >= windowBars[index - 1].volume);
  const followsZeroVolumeBar = bars.slice(Math.max(0, input.evaluatedBarIndex - input.policy.rollingLookback), input.evaluatedBarIndex)
    .some((bar) => bar.volume === 0);
  const rollingExpansionPassed = rolling.ratio !== null && rolling.ratio >= input.policy.minExpansionRatio;
  const timeOfDayExpansionPassed = timeOfDayRatio !== null && timeOfDayRatio >= input.policy.minExpansionRatio;

  let status: CompletedCandleVolumeEvidence["status"] = "CONFIRMED";
  let reasonCode: CompletedCandleVolumeReason | null = null;
  if (!latest || !Number.isFinite(latest.volume) || latest.volume < 0) {
    status = "UNAVAILABLE";
    reasonCode = "VOLUME_BAR_INVALID";
  } else if (rolling.count < input.policy.rollingLookback) {
    status = "UNAVAILABLE";
    reasonCode = "VOLUME_ROLLING_BASELINE_INCOMPLETE";
  } else if (rolling.average === null || followsZeroVolumeBar) {
    status = "UNAVAILABLE";
    reasonCode = "VOLUME_ROLLING_BASELINE_INVALID";
  } else if (timeOfDay.count < input.policy.timeOfDayBaselineSessions) {
    status = "UNAVAILABLE";
    reasonCode = "VOLUME_TIME_OF_DAY_BASELINE_INCOMPLETE";
  } else if (timeOfDay.average === null) {
    status = "UNAVAILABLE";
    reasonCode = "VOLUME_TIME_OF_DAY_BASELINE_INVALID";
  } else if (!rollingExpansionPassed || !timeOfDayExpansionPassed) {
    status = "NOT_CONFIRMED";
    reasonCode = "VOLUME_EXPANSION_BELOW_THRESHOLD";
  } else if (elevatedVolumeCount < input.policy.minElevatedBars) {
    status = "NOT_CONFIRMED";
    reasonCode = "VOLUME_PARTICIPATION_NOT_SUSTAINED";
  } else if (input.policy.requireIncreasingVolume && !volumeIncreasing) {
    status = "NOT_CONFIRMED";
    reasonCode = "VOLUME_NOT_INCREASING";
  }

  return {
    status,
    reasonCode,
    latestCompletedBarVolume: latest && Number.isFinite(latest.volume) ? latest.volume : null,
    rollingBaselineSampleCount: rolling.count,
    rollingBaselineAverageVolume: rolling.average,
    rawRollingVolumeRatio: rolling.ratio,
    rollingExpansionPassed,
    timeOfDayBaselineSampleCount: timeOfDay.count,
    timeOfDayExpectedVolume: timeOfDay.average,
    timeOfDayRelativeVolume: timeOfDayRatio,
    timeOfDayExpansionPassed,
    elevatedVolumeCount,
    multiCandleWindow: input.policy.multiCandleWindow,
    volumeIncreasing,
    followsZeroVolumeBar,
    interval: input.policy.interval,
    rollingLookback: input.policy.rollingLookback,
    minExpansionRatio: input.policy.minExpansionRatio,
    requiredTimeOfDayBaselineSessions: input.policy.timeOfDayBaselineSessions,
    minElevatedBars: input.policy.minElevatedBars,
    requireIncreasingVolume: input.policy.requireIncreasingVolume,
  };
}
