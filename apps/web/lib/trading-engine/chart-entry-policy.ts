import {
  type TradeCandidateMarkerId,
  type TradeCandidateSignal,
  type TradeCandidateStrength,
} from "./trade-candidate-markers";

export type EntryMarkerId = Exclude<TradeCandidateMarkerId, "candle_pattern_exit">;
export type EntrySignal = TradeCandidateSignal & { id: EntryMarkerId; direction: "in" };
export type AutonomousEntrySetup = "BREAKOUT" | "BREAKOUT_RETEST" | "VWAP_RECLAIM" | "TREND_PULLBACK" | "RANGE_BREAK";

export type EntryMarkerPolicy = {
  priority: number;
  minStrength: Exclude<TradeCandidateStrength, "watch">;
  minConfidence: number;
  standaloneEntryAllowed: boolean;
  setup: AutonomousEntrySetup;
  qualityRules?: {
    requireCompletedCandleVolume: boolean;
    volumeConfirmation?: {
      minElevatedBars?: number;
      requireIncreasingVolume?: boolean;
    };
  };
};

export const ENTRY_MARKER_POLICIES = {
  momentum_breakout: {
    priority: 0,
    minStrength: "confirmed",
    minConfidence: 68,
    standaloneEntryAllowed: true,
    setup: "BREAKOUT",
    qualityRules: { requireCompletedCandleVolume: true, volumeConfirmation: { minElevatedBars: 2 } },
  },
  breakout_candidate: {
    priority: 1,
    minStrength: "confirmed",
    minConfidence: 70,
    standaloneEntryAllowed: true,
    setup: "BREAKOUT",
    qualityRules: { requireCompletedCandleVolume: true, volumeConfirmation: { minElevatedBars: 2 } },
  },
  range_expansion: {
    priority: 2,
    minStrength: "confirmed",
    minConfidence: 66,
    standaloneEntryAllowed: true,
    setup: "RANGE_BREAK",
    qualityRules: { requireCompletedCandleVolume: true, volumeConfirmation: { minElevatedBars: 2 } },
  },
  vwap_reclaim: {
    priority: 3,
    minStrength: "confirmed",
    minConfidence: 66,
    standaloneEntryAllowed: true,
    setup: "VWAP_RECLAIM",
    qualityRules: { requireCompletedCandleVolume: true, volumeConfirmation: { minElevatedBars: 1 } },
  },
  sma_reclaim: {
    priority: 4,
    minStrength: "confirmed",
    minConfidence: 64,
    standaloneEntryAllowed: true,
    setup: "TREND_PULLBACK",
    qualityRules: { requireCompletedCandleVolume: true, volumeConfirmation: { minElevatedBars: 1 } },
  },
  candle_pattern_entry: {
    priority: 5,
    minStrength: "confirmed",
    minConfidence: 60,
    standaloneEntryAllowed: true,
    setup: "BREAKOUT_RETEST",
    qualityRules: { requireCompletedCandleVolume: true, volumeConfirmation: { minElevatedBars: 1 } },
  },
  volume_expansion: {
    priority: 6,
    minStrength: "strong",
    minConfidence: 90,
    standaloneEntryAllowed: false,
    setup: "BREAKOUT",
  },
} as const satisfies Record<EntryMarkerId, EntryMarkerPolicy>;

export const ENTRY_MARKER_IDS = Object.freeze(Object.keys(ENTRY_MARKER_POLICIES) as EntryMarkerId[]);

export function isEntryMarkerId(id: TradeCandidateMarkerId): id is EntryMarkerId {
  return id in ENTRY_MARKER_POLICIES;
}

export function isEntrySignal(signal: TradeCandidateSignal): signal is EntrySignal {
  return signal.direction === "in" && isEntryMarkerId(signal.id);
}

export function getEntryMarkerPolicy(id: EntryMarkerId): EntryMarkerPolicy {
  return ENTRY_MARKER_POLICIES[id];
}
