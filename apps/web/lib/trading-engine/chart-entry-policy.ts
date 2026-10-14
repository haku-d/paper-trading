import {
  type TradeCandidateMarkerId,
  type TradeCandidateSignal,
  type TradeCandidateStrength,
} from "./trade-candidate-markers";

export type EntryMarkerId = Exclude<
  TradeCandidateMarkerId,
  "liquidity_sweep_bearish" | "liquidity_sweep_displacement_bearish" | "liquidity_sweep_fvg_bearish" | "fvg_retrace_bearish"
>;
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
  liquidity_sweep_displacement_bullish: {
    priority: 0,
    minStrength: "confirmed",
    minConfidence: 72,
    standaloneEntryAllowed: true,
    setup: "BREAKOUT",
    qualityRules: { requireCompletedCandleVolume: true, volumeConfirmation: { minElevatedBars: 2 } },
  },
  liquidity_sweep_fvg_bullish: {
    priority: 1,
    minStrength: "strong",
    minConfidence: 82,
    standaloneEntryAllowed: true,
    setup: "BREAKOUT",
    qualityRules: { requireCompletedCandleVolume: true, volumeConfirmation: { minElevatedBars: 2 } },
  },
  fvg_retrace_bullish: {
    priority: 2,
    minStrength: "strong",
    minConfidence: 85,
    standaloneEntryAllowed: true,
    setup: "BREAKOUT_RETEST",
    qualityRules: { requireCompletedCandleVolume: true, volumeConfirmation: { minElevatedBars: 1 } },
  },
  liquidity_sweep_bullish: {
    priority: 3,
    minStrength: "confirmed",
    minConfidence: 60,
    standaloneEntryAllowed: false,
    setup: "TREND_PULLBACK",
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
