import type { Bar } from "@/lib/market-data/types";
import { getZonedPartsForTimeZone, XTSE_TIMEZONE } from "./xtse-calendar";
import type { TradeCandidateMarkerId, TradeCandidateSignal } from "./trade-candidate-markers";

export type MomentumSetup = "BREAKOUT" | "BULL_FLAG" | "MICRO_PULLBACK";

// These are the closest existing chart-detector analogues; unsupported Ross setups
// (including ORB, gap-and-go, VWAP reclaim, red-to-green, and 9-EMA pullback) are
// intentionally not synthesized from unrelated markers.
export const MOMENTUM_MARKER_SETUP: Partial<Record<TradeCandidateMarkerId, MomentumSetup>> = Object.freeze({
  liquidity_sweep_displacement_bullish: "BREAKOUT",
  liquidity_sweep_fvg_bullish: "BULL_FLAG",
  fvg_retrace_bullish: "MICRO_PULLBACK",
});

export type MomentumSetupGateReason =
  | "MOMENTUM_SETUP_UNSUPPORTED"
  | "MOMENTUM_HOD_UNAVAILABLE"
  | "MOMENTUM_NOT_FRONT_SIDE"
  | "MOMENTUM_HOD_TOO_OLD"
  | "MOMENTUM_VWAP_UNAVAILABLE"
  | "MOMENTUM_BELOW_VWAP"
  | "MOMENTUM_BREAKOUT_STATUS_UNAVAILABLE"
  | "MOMENTUM_FAILED_BREAKOUT"
  | "MOMENTUM_CHASE_TOO_FAR"
  | "MOMENTUM_SIGNAL_STALE"
  | "MOMENTUM_STRUCTURAL_STOP_UNAVAILABLE"
  | "MOMENTUM_STOP_BELOW_ATR"
  | "MOMENTUM_STOP_ABOVE_MAX_PCT";

export type MomentumSetupGateResult = {
  setup: MomentumSetup | null;
  reasons: MomentumSetupGateReason[];
  evidence: Record<string, number | string | boolean | null>;
};

function validEvidenceNumber(signal: TradeCandidateSignal, key: string): number | null {
  const value = signal.evidence[key];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function torontoDateKey(time: number): string {
  const parts = getZonedPartsForTimeZone(new Date(time * 1000), XTSE_TIMEZONE);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function evaluateMomentumSetupGates(input: {
  signal: TradeCandidateSignal;
  bars: readonly Bar[];
  bidPrice?: number | null;
  askPrice?: number | null;
  entryPrice: number;
  stopPrice: number;
  atr14: number | null;
  interval: "2m" | "5m";
  asOf: Date;
}): MomentumSetupGateResult {
  const reasons: MomentumSetupGateReason[] = [];
  const setup = MOMENTUM_MARKER_SETUP[input.signal.id] ?? null;
  if (!setup) reasons.push("MOMENTUM_SETUP_UNSUPPORTED");

  const dayKey = torontoDateKey(input.asOf.getTime() / 1000);
  const sessionBars = input.bars.filter((bar) => torontoDateKey(bar.time) === dayKey);
  const highBar = sessionBars.reduce<Bar | null>((highest, bar) => !highest || bar.high > highest.high ? bar : highest, null);
  const highAgeMs = highBar ? input.asOf.getTime() - highBar.time * 1000 : null;
  if (!highBar) reasons.push("MOMENTUM_HOD_UNAVAILABLE");
  else {
    if (input.entryPrice < highBar.high * 0.9) reasons.push("MOMENTUM_NOT_FRONT_SIDE");
    if (highAgeMs === null || highAgeMs < 0 || highAgeMs > 60 * 60_000) reasons.push("MOMENTUM_HOD_TOO_OLD");
  }

  const vwap = validEvidenceNumber(input.signal, "vwap");
  if (vwap === null) reasons.push("MOMENTUM_VWAP_UNAVAILABLE");
  else if (input.entryPrice < vwap) reasons.push("MOMENTUM_BELOW_VWAP");

  const failedBreakout = input.signal.evidence.failedBreakout;
  if (typeof failedBreakout !== "boolean") reasons.push("MOMENTUM_BREAKOUT_STATUS_UNAVAILABLE");
  else if (failedBreakout) reasons.push("MOMENTUM_FAILED_BREAKOUT");

  const signalPrice = validEvidenceNumber(input.signal, "signalPrice") ?? validEvidenceNumber(input.signal, "close");
  const askPrice = input.askPrice;
  if (signalPrice === null || askPrice == null || !Number.isFinite(askPrice) || askPrice <= 0 || askPrice > signalPrice * 1.02 + 1e-9) {
    reasons.push("MOMENTUM_CHASE_TOO_FAR");
  }

  const intervalMs = input.interval === "2m" ? 120_000 : 300_000;
  const candleCloseMs = input.signal.time * 1000 + intervalMs;
  const signalAgeMs = input.asOf.getTime() - candleCloseMs;
  const maxSignalAgeMs = input.interval === "2m" ? 60_000 : 90_000;
  if (!Number.isFinite(signalAgeMs) || signalAgeMs < 0 || signalAgeMs > maxSignalAgeMs) reasons.push("MOMENTUM_SIGNAL_STALE");

  const patternLow = validEvidenceNumber(input.signal, "patternLow") ?? validEvidenceNumber(input.signal, "low");
  const stopDistance = input.entryPrice - input.stopPrice;
  if (patternLow === null || Math.abs(input.stopPrice - patternLow) > 1e-9) reasons.push("MOMENTUM_STRUCTURAL_STOP_UNAVAILABLE");
  if (input.atr14 === null || !Number.isFinite(input.atr14) || input.atr14 <= 0 || stopDistance < input.atr14 - 1e-9) {
    reasons.push("MOMENTUM_STOP_BELOW_ATR");
  }
  if (!Number.isFinite(stopDistance) || stopDistance > input.entryPrice * 0.06 + 1e-9) reasons.push("MOMENTUM_STOP_ABOVE_MAX_PCT");

  return {
    setup,
    reasons: [...new Set(reasons)].sort(),
    evidence: {
      setup,
      highOfDay: highBar?.high ?? null,
      highOfDayAgeMs: highAgeMs,
      vwap,
      failedBreakout: typeof failedBreakout === "boolean" ? failedBreakout : null,
      signalPrice,
      askPrice: askPrice ?? null,
      signalAgeMs,
      maxSignalAgeMs,
      patternLow,
      stopDistance: Number.isFinite(stopDistance) ? stopDistance : null,
      atr14: input.atr14,
      interval: input.interval,
    },
  };
}
