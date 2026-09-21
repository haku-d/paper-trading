import { type SeriesMarker, type UTCTimestamp } from "lightweight-charts";
import { type TradeCandidateSignal, type TradeCandidateStrength } from "@/lib/trading-engine/trade-candidate-markers";

export type TradeCandidateChartMarker = SeriesMarker<UTCTimestamp>;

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

export function createTradeCandidateChartMarkers(
  signals: readonly TradeCandidateSignal[],
): TradeCandidateChartMarker[] {
  const candidateSignals = signals.filter((signal) => signal.strength !== "watch");
  return collapseSignalsByTime(candidateSignals).map((signal) => {
    const id = `${signal.id}:${signal.time}`;
    const time = signal.time as UTCTimestamp;
    const text = getMarkerText(signal);

    if (signal.direction === "in") {
      return {
        id,
        time,
        position: "belowBar",
        shape: "arrowUp",
        color: "#22c55e",
        text,
        size: signal.strength === "strong" ? 1.25 : 1,
      };
    }

    return {
      id,
      time,
      position: "aboveBar",
      shape: "arrowDown",
      color: "#ef4444",
      text,
      size: signal.strength === "strong" ? 1.25 : 1,
    };
  });
}
