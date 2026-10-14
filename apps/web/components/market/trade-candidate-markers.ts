import { type SeriesMarker, type UTCTimestamp } from "lightweight-charts";
import { type TradeCandidateSignal, type TradeCandidateStrength } from "@/lib/trading-engine/trade-candidate-markers";

export type TradeCandidateChartMarker = SeriesMarker<UTCTimestamp>;

const IN_FULL_COLOR = "#22c55e";
const IN_FADED_COLOR = "#22c55e80";
const OUT_FULL_COLOR = "#ef4444";
const OUT_FADED_COLOR = "#ef444480";

/**
 * How many recent signals per direction the chart renders. The most recent
 * gets the full "IN" / "OUT" label and a full-size arrow; the rest are
 * demoted to small dots so the user can still see prior setups without the
 * chart becoming a wall of markers.
 */
const RECENT_PER_DIRECTION = 3;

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
  const collapsed = collapseSignalsByTime(candidateSignals);

  // Group by direction and keep the N most recent per direction. The most
  // recent one is rendered at full size with the "IN" / "OUT" label; older
  // ones are rendered as small dots so the user can see prior setups
  // without the chart becoming a wall of markers.
  const recentByDirection = new Map<"in" | "out", TradeCandidateSignal[]>();
  for (const signal of collapsed) {
    const list = recentByDirection.get(signal.direction) ?? [];
    list.push(signal);
    list.sort((a, b) => b.barIndex - a.barIndex);
    if (list.length > RECENT_PER_DIRECTION) list.length = RECENT_PER_DIRECTION;
    recentByDirection.set(signal.direction, list);
  }

  const rendered: TradeCandidateChartMarker[] = [];
  for (const list of recentByDirection.values()) {
    list.forEach((signal, indexInDirection) => {
      const prominent = indexInDirection === 0;
      const id = `${signal.id}:${signal.time}`;
      const time = signal.time as UTCTimestamp;
      const text = prominent ? getMarkerText(signal) : "";

      if (signal.direction === "in") {
        rendered.push({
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
        });
      } else {
        rendered.push({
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
        });
      }
    });
  }
  return rendered;
}
