import type { Bar } from "@/lib/market-data/types";
import { getZonedPartsForTimeZone, XTSE_TIMEZONE } from "./xtse-calendar";
import type { AutonomousEntryInterval } from "./trading-profile";

export type IntradayVolumeSurgeStatus = "CONFIRMED" | "NOT_CONFIRMED" | "UNAVAILABLE";
export type IntradayVolumeSurgeReason =
  | "INTRADAY_VOLUME_SURGE_CURRENT_BAR_INVALID"
  | "INTRADAY_VOLUME_SURGE_CURRENT_CANDLE_INCOMPLETE"
  | "INTRADAY_VOLUME_SURGE_HISTORY_INCOMPLETE"
  | "INTRADAY_VOLUME_SURGE_HISTORY_INVALID"
  | "INTRADAY_VOLUME_SURGE_BELOW_THRESHOLD";

export type IntradayVolumeSurgeEvidence = {
  status: IntradayVolumeSurgeStatus;
  reasonCode: IntradayVolumeSurgeReason | null;
  currentVolume: number | null;
  sampleCount: number;
  medianVolume: number | null;
  relativeVolume: number | null;
  requiredBars: number;
  minimumRelativeVolume: number;
  interval: AutonomousEntryInterval;
};

export const INTRADAY_VOLUME_SURGE_REQUIRED_BARS = 12;
export const INTRADAY_VOLUME_SURGE_MINIMUM = 4.5;

const INTERVAL_MS: Record<AutonomousEntryInterval, number> = {
  "2m": 2 * 60_000,
  "5m": 5 * 60_000,
};

function isValidVolumeBar(bar: Bar): boolean {
  return [bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume].every(Number.isFinite)
    && bar.time > 0
    && bar.high >= Math.max(bar.open, bar.close)
    && bar.low <= Math.min(bar.open, bar.close)
    && bar.high >= bar.low
    && bar.volume > 0;
}

function torontoSessionDate(timeSeconds: number): { date: string; weekday: number } | null {
  if (!Number.isFinite(timeSeconds) || timeSeconds <= 0) return null;
  const parts = getZonedPartsForTimeZone(new Date(timeSeconds * 1000), XTSE_TIMEZONE);
  return {
    date: `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`,
    weekday: parts.weekday,
  };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

export function evaluateIntradayVolumeSurge(input: {
  currentBar: Bar;
  priorBars: readonly Bar[];
  asOf: Date;
  interval: AutonomousEntryInterval;
  requiredBars?: number;
  minimumRelativeVolume?: number;
}): IntradayVolumeSurgeEvidence {
  const requiredBars = input.requiredBars ?? INTRADAY_VOLUME_SURGE_REQUIRED_BARS;
  const minimumRelativeVolume = input.minimumRelativeVolume ?? INTRADAY_VOLUME_SURGE_MINIMUM;
  const base = {
    currentVolume: Number.isFinite(input.currentBar.volume) ? input.currentBar.volume : null,
    sampleCount: 0,
    medianVolume: null,
    relativeVolume: null,
    requiredBars,
    minimumRelativeVolume,
    interval: input.interval,
  } as const;
  const currentSession = torontoSessionDate(input.currentBar.time);

  if (!currentSession || !isValidVolumeBar(input.currentBar) || !Number.isFinite(input.asOf.getTime())) {
    return { ...base, status: "UNAVAILABLE", reasonCode: "INTRADAY_VOLUME_SURGE_CURRENT_BAR_INVALID" };
  }
  if (currentSession.weekday === 0 || currentSession.weekday === 6) {
    return { ...base, status: "UNAVAILABLE", reasonCode: "INTRADAY_VOLUME_SURGE_CURRENT_BAR_INVALID" };
  }
  if (input.currentBar.time * 1000 + INTERVAL_MS[input.interval] > input.asOf.getTime()) {
    return { ...base, status: "UNAVAILABLE", reasonCode: "INTRADAY_VOLUME_SURGE_CURRENT_CANDLE_INCOMPLETE" };
  }

  const priorSessionBars = [...input.priorBars]
    .filter((bar) => {
      const session = torontoSessionDate(bar.time);
      return session?.date === currentSession.date && bar.time < input.currentBar.time;
    })
    .sort((left, right) => right.time - left.time)
    .slice(0, requiredBars);

  if (priorSessionBars.length < requiredBars) {
    return {
      ...base,
      status: "UNAVAILABLE",
      reasonCode: "INTRADAY_VOLUME_SURGE_HISTORY_INCOMPLETE",
      sampleCount: priorSessionBars.length,
    };
  }
  if (priorSessionBars.some((bar) => !isValidVolumeBar(bar))) {
    return {
      ...base,
      status: "UNAVAILABLE",
      reasonCode: "INTRADAY_VOLUME_SURGE_HISTORY_INVALID",
      sampleCount: priorSessionBars.length,
    };
  }

  const medianVolume = median(priorSessionBars.map((bar) => bar.volume));
  const relativeVolume = input.currentBar.volume / medianVolume;
  const passed = relativeVolume >= minimumRelativeVolume;
  return {
    ...base,
    status: passed ? "CONFIRMED" : "NOT_CONFIRMED",
    reasonCode: passed ? null : "INTRADAY_VOLUME_SURGE_BELOW_THRESHOLD",
    sampleCount: priorSessionBars.length,
    medianVolume,
    relativeVolume,
  };
}
