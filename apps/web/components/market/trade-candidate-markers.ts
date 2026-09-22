import { type SeriesMarker, type UTCTimestamp } from "lightweight-charts";
import { type TradeCandidateSignal, type TradeCandidateStrength } from "@/lib/trading-engine/trade-candidate-markers";

export type TradeCandidateChartMarker = SeriesMarker<UTCTimestamp>;

const IN_FULL_COLOR = "#22c55e";
const IN_FADED_COLOR = "#22c55e80";
const OUT_FULL_COLOR = "#ef4444";
const OUT_FADED_COLOR = "#ef444480";

function getSignalPriority(signal: TradeCandidateSignal): number {
  const strengthPriority: Record<TradeCandidateStrength, number> = { strong: 3, confirmed: 2, watch: 1 };
  const directionPriority = signal.direction === "out" ? 2 : 1;

  return strengthPriority[signal.strength] * 10_000 + directionPriority * 1_000 + signal.confidence;
}

function compareSignals(left: TradeCandidateSignal, right: TradeCandidateSignal): number {
  return getSignalPriority(right) - getSignalPriority(left) || left.id.localeCompare(right.id);
}

function collapseSignalsByTime(signals: TradeCandidateSignal[]): TradeCandidateSignal[] {
  const strongestByTime = new Map<number, TradeCandidateSignal>();

  signals.forEach((signal) => {
    const existing = strongestByTime.get(signal.time);
    if (!existing || compareSignals(signal, existing) < 0) {
      strongestByTime.set(signal.time, signal);
    }
  });

  return Array.from(strongestByTime.values()).sort((left, right) =>
    left.time - right.time || compareSignals(left, right)
  );
}

function getMarkerText(signal: TradeCandidateSignal): string {
  if (signal.direction === "in") return "IN";
  if (signal.direction === "out") return "OUT";
  return "";
}

/**
 * Returns true for the most recent IN signal and the most recent OUT signal in
 * the list. Older markers should be rendered as small dots so the chart stays
 * readable when many signals fire on consecutive bars.
 */
function isMostRecentByDirection(
  signal: TradeCandidateSignal,
  signals: TradeCandidateSignal[],
): boolean {
  for (let index = signals.length - 1; index >= 0; index -= 1) {
    const candidate = signals[index];
    if (candidate.direction === signal.direction) {
      return candidate === signal;
    }
  }
  return false;
}

export function createTradeCandidateChartMarkers(
  signals: readonly TradeCandidateSignal[],
): TradeCandidateChartMarker[] {
  const candidateSignals = signals.filter((signal) => signal.strength !== "watch");
  const collapsed = collapseSignalsByTime(candidateSignals);

  return collapsed.map((signal) => {
    const id = `${signal.id}:${signal.time}`;
    const time = signal.time as UTCTimestamp;
    const prominent = isMostRecentByDirection(signal, collapsed);
    const text = prominent ? getMarkerText(signal) : "";

    if (signal.direction === "in") {
      return {
        id,
        time,
        position: "belowBar",
        shape: "arrowUp",
        color: prominent ? IN_FULL_COLOR : IN_FADED_COLOR,
        text,
        size: !prominent
          ? 0.6
          : signal.strength === "strong"
            ? 1.25
            : 1,
      };
    }

    return {
      id,
      time,
      position: "aboveBar",
      shape: "arrowDown",
      color: prominent ? OUT_FULL_COLOR : OUT_FADED_COLOR,
      text,
      size: !prominent
        ? 0.6
        : signal.strength === "strong"
          ? 1.25
          : 1,
    };
  });
}
