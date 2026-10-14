import type { PaeBar, PaeDetectorInput, PaeDetectorResult, PaeDataRejection, PaeSession } from "./pae-contracts";

export interface PaeReferenceSession {
  session: PaeSession;
  bars: readonly PaeBar[];
}

export interface PaeSignalInput extends PaeDetectorInput {
  history: readonly PaeReferenceSession[];
  /** Exactly 20 ascending prior trading dates supplied by an audited calendar, never inferred from available bars. */
  priorSessionDates?: readonly string[];
}

export type PaeVolumeUnavailableReason =
  | "CALENDAR_UNAVAILABLE"
  | "HISTORY_SESSION_MISSING"
  | "HISTORY_SLOT_MISSING"
  | "DUPLICATE_REFERENCE_SESSION"
  | "DUPLICATE_REFERENCE_SLOT"
  | "INVALID_REFERENCE_BAR"
  | "REFERENCE_UNAVAILABLE_AT_DECISION";

export interface PaeVolumeBaseline {
  status: "AVAILABLE" | "UNAVAILABLE";
  reason: PaeVolumeUnavailableReason | null;
  sampleCount: number;
  sessionDates: string[];
  /** Numeric display value only; never use this rounded representation for selection. */
  meanVolume: number | null;
  meanVolumeExact: string | null;
}

export interface PaeVolumeBaselineInput {
  session: PaeSession;
  bar: PaeBar;
  decisionTime: number;
  history: readonly PaeReferenceSession[];
  priorSessionDates?: readonly string[];
}

export type PaeSignalRejection =
  | "SUPPORT_NOT_TESTED"
  | "RECOVERY_TOO_WEAK"
  | "BREAKOUT_NOT_ABOVE_BUFFER"
  | "ZERO_SIGNAL_RANGE"
  | "WEAK_CLOSE_LOCATION"
  | "VOLUME_BELOW_THRESHOLD"
  | "VOLUME_BASELINE_UNAVAILABLE";

export interface PaeSignalEvaluation {
  barEndTime: number;
  decisionTime: number;
  rejections: PaeSignalRejection[];
  volumeBaseline: PaeVolumeBaseline | null;
}

export interface PaeSelectedSignal {
  barEndTime: number;
  decisionTime: number;
  close: number;
  volume: number;
  /** Unrounded strategy ceiling only; not an executable order plan or risk approval. */
  entryCeiling: number;
  volumeBaseline: PaeVolumeBaseline | null;
}

export interface PaeVariantSignalResult {
  variant: "PAE-R" | "PAE-B";
  status: "BASE_UNAVAILABLE" | "WAITING_FOR_SIGNAL" | "SIGNAL_SELECTED" | "NO_SIGNAL" | "INVALIDATED" | "CANCELLED";
  signal: PaeSelectedSignal | null;
  evaluations: PaeSignalEvaluation[];
  termination: { reason: "CLOSE_BELOW_BASE" | PaeDataRejection; barEndTime: number; decisionTime: number } | null;
}

export interface PaeSignalResult {
  baseDetection: PaeDetectorResult;
  range: PaeVariantSignalResult;
  breakout: PaeVariantSignalResult;
}
