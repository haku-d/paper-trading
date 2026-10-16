import { describe, expect, it } from "vitest";
import type { Bar } from "@/lib/market-data/types";
import type { TradeCandidateSignal } from "../trade-candidate-markers";
import { evaluateMomentumSetupGates, MOMENTUM_MARKER_SETUP } from "../momentum-setup-policy";

const asOf = new Date("2026-01-15T16:00:30.000Z");
const baseTime = Math.floor(asOf.getTime() / 1000) - 600;
const bars: Bar[] = Array.from({ length: 20 }, (_, index) => ({
  time: baseTime + index * 30,
  open: 9.8,
  high: index === 19 ? 10.5 : 10,
  low: 9.5,
  close: 10,
  volume: 10_000,
}));

function signal(overrides: Partial<TradeCandidateSignal> = {}): TradeCandidateSignal {
  return {
    id: "liquidity_sweep_displacement_bullish",
    direction: "in",
    // For a 5m candle, its close is 30 seconds before the decision time.
    time: (asOf.getTime() - 330_000) / 1000,
    barIndex: 19,
    strength: "strong",
    confidence: 90,
    reasons: [],
    evidence: { low: 9.5, vwap: 9.8, failedBreakout: false, signalPrice: 9.9 },
    ...overrides,
  };
}

function evaluate(overrides: Partial<Parameters<typeof evaluateMomentumSetupGates>[0]> = {}) {
  return evaluateMomentumSetupGates({
    signal: signal(),
    bars,
    bidPrice: 9.99,
    askPrice: 10,
    entryPrice: 10,
    stopPrice: 9.5,
    atr14: 0.5,
    interval: "5m",
    asOf,
    ...overrides,
  });
}

describe("momentum setup policy", () => {
  it("maps only explicit detector analogues and leaves unsupported patterns unmapped", () => {
    expect(MOMENTUM_MARKER_SETUP).toEqual({
      liquidity_sweep_displacement_bullish: "BREAKOUT",
      liquidity_sweep_fvg_bullish: "BULL_FLAG",
      fvg_retrace_bullish: "MICRO_PULLBACK",
    });
  });

  it("passes inclusive front-side, age, chase, ATR, and 6% stop boundaries with complete evidence", () => {
    const result = evaluate({
      signal: signal({ evidence: { low: 9.4, vwap: 10, failedBreakout: false, signalPrice: 9.80392156862745 } }),
      bars: bars.map((item) => item.time === bars.at(-1)!.time ? { ...item, high: 10 / 0.9 } : item),
      stopPrice: 9.4,
      atr14: 0.6,
    });
    expect(result.setup).toBe("BREAKOUT");
    expect(result.reasons).toEqual([]);
  });

  it("rejects unsupported setups and missing VWAP/breakout evidence fail-closed", () => {
    const result = evaluate({
      signal: signal({ id: "liquidity_sweep_bullish", evidence: { low: 9.5, signalPrice: 10 } }),
    });
    expect(result.reasons).toEqual(expect.arrayContaining([
      "MOMENTUM_SETUP_UNSUPPORTED",
      "MOMENTUM_VWAP_UNAVAILABLE",
      "MOMENTUM_BREAKOUT_STATUS_UNAVAILABLE",
    ]));
  });

  it("rejects below VWAP, failed breakouts, chasing, stale signals, and oversized stops", () => {
    const result = evaluate({
      signal: signal({ evidence: { low: 9.5, vwap: 10.1, failedBreakout: true, signalPrice: 9 } }),
      stopPrice: 9,
      atr14: 0.5,
    });
    expect(result.reasons).toEqual(expect.arrayContaining([
      "MOMENTUM_BELOW_VWAP",
      "MOMENTUM_FAILED_BREAKOUT",
      "MOMENTUM_CHASE_TOO_FAR",
      "MOMENTUM_STRUCTURAL_STOP_UNAVAILABLE",
      "MOMENTUM_STOP_ABOVE_MAX_PCT",
    ]));
  });

  it.each(["2m", "5m"] as const)("uses the configured %s interval for signal freshness", (interval) => {
    const tooOldSignal = signal({ time: (asOf.getTime() - (interval === "2m" ? 120_000 : 300_000) - 91_000) / 1000 });
    expect(evaluate({ signal: tooOldSignal, interval }).reasons).toContain("MOMENTUM_SIGNAL_STALE");
  });
});
