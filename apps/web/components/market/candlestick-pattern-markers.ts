import { type SeriesMarker, type UTCTimestamp } from "lightweight-charts";
import { type CandlePatternId, type CandlePatternSignal } from "@/lib/trading-engine/candlestick-patterns";

export type CandlestickPatternMarker = SeriesMarker<UTCTimestamp>;

export const REVERSAL_CANDLE_PATTERN_MARKER_OPTIONS: Array<{ id: CandlePatternId; label: string }> = [
  { id: "hammer", label: "Hammer" },
  { id: "inverted_hammer", label: "Inverted hammer" },
  { id: "shooting_star", label: "Shooting star" },
  { id: "hanging_man", label: "Hanging man" },
  { id: "bullish_engulfing", label: "Bullish engulfing" },
  { id: "bearish_engulfing", label: "Bearish engulfing" },
  { id: "piercing_line", label: "Piercing line" },
  { id: "dark_cloud_cover", label: "Dark cloud cover" },
  { id: "morning_star", label: "Morning star" },
  { id: "evening_star", label: "Evening star" },
  { id: "three_white_soldiers", label: "Three white soldiers" },
  { id: "three_black_crows", label: "Three black crows" },
  { id: "three_inside_up", label: "Three inside up" },
  { id: "three_inside_down", label: "Three inside down" },
  { id: "three_outside_up", label: "Three outside up" },
  { id: "three_outside_down", label: "Three outside down" },
  { id: "doji_star", label: "Doji star" },
];

export const CONTINUATION_CANDLE_PATTERN_MARKER_OPTIONS: Array<{ id: CandlePatternId; label: string }> = [
  { id: "rising_three_methods", label: "Rising three methods" },
  { id: "falling_three_methods", label: "Falling three methods" },
  { id: "mat_hold", label: "Mat hold" },
  { id: "upside_tasuki_gap", label: "Upside Tasuki gap" },
  { id: "downside_tasuki_gap", label: "Downside Tasuki gap" },
  { id: "upside_gap_three_methods", label: "Upside gap three methods" },
  { id: "downside_gap_three_methods", label: "Downside gap three methods" },
  { id: "on_neck_line", label: "On Neck line" },
  { id: "in_neck_line", label: "In Neck line" },
  { id: "thrusting_line", label: "Thrusting line" },
];

export const CANDLE_PATTERN_MARKER_OPTIONS = [
  ...REVERSAL_CANDLE_PATTERN_MARKER_OPTIONS,
  ...CONTINUATION_CANDLE_PATTERN_MARKER_OPTIONS,
];

export const DEFAULT_REVERSAL_CANDLE_PATTERN_MARKER_IDS = REVERSAL_CANDLE_PATTERN_MARKER_OPTIONS.map((option) => option.id);
export const DEFAULT_CONTINUATION_CANDLE_PATTERN_MARKER_IDS = CONTINUATION_CANDLE_PATTERN_MARKER_OPTIONS.map((option) => option.id);
export const DEFAULT_CANDLE_PATTERN_MARKER_IDS = CANDLE_PATTERN_MARKER_OPTIONS.map((option) => option.id);

function isTradeCandidateSignal(signal: CandlePatternSignal): boolean {
  return signal.strength !== "watch" && (signal.role === "entry" || signal.role === "exit");
}

function getSignalPriority(signal: CandlePatternSignal): number {
  const strengthPriority = signal.strength === "strong" ? 3 : signal.strength === "confirmed" ? 2 : 1;
  const rolePriority = signal.role === "entry" || signal.role === "exit" ? 2 : 1;
  const directionPriority = signal.direction === "neutral" ? 0 : 1;

  return strengthPriority * 10_000 + rolePriority * 1_000 + directionPriority * 100 + signal.confidence;
}

function compareSignals(left: CandlePatternSignal, right: CandlePatternSignal): number {
  return getSignalPriority(right) - getSignalPriority(left) || left.id.localeCompare(right.id);
}

function collapseSignalsByTime(signals: CandlePatternSignal[]): CandlePatternSignal[] {
  const strongestByTime = new Map<number, CandlePatternSignal>();

  signals.forEach((signal) => {
    const existing = strongestByTime.get(signal.time);
    if (!existing || compareSignals(signal, existing) < 0) {
      strongestByTime.set(signal.time, signal);
    }
  });

  return Array.from(strongestByTime.values()).sort((left, right) => left.time - right.time || compareSignals(left, right));
}

function getMarkerText(signal: CandlePatternSignal): string {
  if (signal.direction === "bullish" && signal.role === "entry") return "IN";
  if (signal.direction === "bearish" && signal.role === "exit") return "OUT";
  return "";
}

export function normalizeCandlePatternMarkerIds(ids: readonly CandlePatternId[]): CandlePatternId[] {
  const validIds = new Set(DEFAULT_CANDLE_PATTERN_MARKER_IDS);
  return Array.from(new Set(ids.filter((id) => validIds.has(id))));
}

export function createCandlestickPatternMarkers(
  signals: CandlePatternSignal[],
  enabledPatternIds: readonly CandlePatternId[] = DEFAULT_CANDLE_PATTERN_MARKER_IDS,
): CandlestickPatternMarker[] {
  const enabled = new Set(normalizeCandlePatternMarkerIds(enabledPatternIds));
  return collapseSignalsByTime(signals.filter((signal) => enabled.has(signal.id) && isTradeCandidateSignal(signal))).map((signal) => {
    const id = `${signal.id}:${signal.time}`;
    const time = signal.time as UTCTimestamp;
    const text = getMarkerText(signal);

    if (signal.direction === "bullish") {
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

    if (signal.direction === "bearish") {
      return {
        id,
        time,
        position: "aboveBar",
        shape: "arrowDown",
        color: "#ef4444",
        text,
        size: signal.strength === "strong" ? 1.25 : 1,
      };
    }

    return {
      id,
      time,
      position: "inBar",
      shape: "circle",
      color: "#94a3b8",
      text,
      size: 0.85,
    };
  });
}
