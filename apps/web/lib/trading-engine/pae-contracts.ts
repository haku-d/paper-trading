import type { Bar } from "@/lib/market-data/types";

export const PAE_SPEC_VERSION = "pae-v1.2";
export const PAE_BAR_SECONDS = 300;
export const PAE_DECISION_DELAY_SECONDS = 1;

export type PaeDetectorMode = "IMMEDIATE" | "DELAYED";

/** Calendar bounds and first continuous-session trade are supplied by an audited adapter. */
export interface PaeSession {
  symbol: string;
  sessionDate: string;
  openTime: number;
  closeTime: number;
  openingPrice: number;
}

/** Unix seconds; unlike generic Bar.time, endTime always labels the completed bar end. */
export interface PaeBar extends Omit<Bar, "time"> {
  endTime: number;
  receivedTime: number;
  quality: "CONTINUOUS" | "AUCTION_CONTAMINATED" | "SYNTHETIC" | "HALTED";
}

export interface PaeDetectorInput {
  mode: PaeDetectorMode;
  session: PaeSession;
  bars: readonly PaeBar[];
  asOf: number;
}

export type PaeBaseRejection =
  | "REFERENCE_INCOMPLETE"
  | "ZERO_WIDTH"
  | "BASE_TOO_WIDE"
  | "VOLUME_NOT_CONTRACTED"
  | "LOW_EXTENSION_EXCEEDED";

export interface PaePressureEvent {
  barEndTime: number;
  decisionTime: number;
  runningHigh: number;
  close: number;
  drawdown: number;
}

export interface PaeBaseCandidate {
  /** End label of the first constituent bar, not the open of the six-bar interval. */
  startTime: number;
  endTime: number;
  decisionTime: number;
  precedingBarCount: number;
  rejections: PaeBaseRejection[];
}

export interface PaeFrozenBase {
  /** End label of the first constituent bar, matching PaeBaseCandidate.startTime. */
  startTime: number;
  endTime: number;
  decisionTime: number;
  high: number;
  low: number;
  width: number;
}

export type PaeDataRejection =
  | "INVALID_TIMESTAMP"
  | "BAR_OUTSIDE_SESSION"
  | "MISALIGNED_BAR"
  | "OUT_OF_ORDER_BAR"
  | "MISSING_BAR"
  | "INVALID_OHLCV"
  | "NON_CONTINUOUS_BAR";

export interface PaeDetectorResult {
  specVersion: typeof PAE_SPEC_VERSION;
  mode: PaeDetectorMode;
  symbol: string;
  sessionDate: string;
  status: "WAITING_FOR_PRESSURE" | "SEARCHING_BASE" | "BASE_FROZEN" | "NO_PRESSURE" | "NO_BASE" | "CANCELLED";
  pressure: PaePressureEvent | null;
  base: PaeFrozenBase | null;
  candidates: PaeBaseCandidate[];
  cancellation: { reason: PaeDataRejection; barEndTime: number; decisionTime: number } | null;
}
