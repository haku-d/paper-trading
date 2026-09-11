import { describe, expect, it } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";
import {
  DEFAULT_CONTINUATION_GATE_CONFIG,
  evaluateContinuationGate,
  ema,
  lastCloseAt,
  mean,
  vwapSinceEntry,
  type ContinuationGateConfig,
  type GateBar,
} from "@/lib/trading-engine/continuation-gate";

const ENTRY_MS = new Date("2026-09-10T14:00:00.000Z").getTime();

function makeBar(
  timeSeconds: number,
  o: number,
  h: number,
  l: number,
  c: number,
  v: number,
): GateBar {
  return { time: timeSeconds, open: o, high: h, low: l, close: c, volume: v };
}

/**
 * Build a synthetic 5-min bar series around ENTRY_MS:
 *   bars 0..2  → "prior window" (before entry)
 *   bars 3..   → "since entry"
 *
 * Returns helper accessors for legibility in tests.
 */
function makeSeries(opts: {
  priorBars?: number;
  sinceEntryBars?: number;
  priorClose?: number;
  sinceEntryCloses?: number[];
  sinceEntryVolumes?: number[];
  priorVolumes?: number[];
  priorLows?: number[];
  sinceEntryLows?: number[];
}): {
  bars: GateBar[];
  lastBarTime: number;
} {
  const {
    priorBars = 5,
    sinceEntryBars = 3,
    priorClose = 10.0,
    sinceEntryCloses = [10.1, 10.2, 10.3],
    sinceEntryVolumes = [1000, 1000, 1000],
    priorVolumes = [1000, 1000, 1000, 1000, 1000],
    priorLows = [9.9, 9.95, 9.92, 9.97, 9.93],
    sinceEntryLows = [10.05, 10.1, 10.2],
  } = opts;

  const intervalSec = 300;
  const entrySec = Math.floor(ENTRY_MS / 1000);

  const bars: GateBar[] = [];
  for (let i = priorBars; i > 0; i -= 1) {
    const t = entrySec - i * intervalSec;
    bars.push(makeBar(t, priorClose, priorClose + 0.1, priorLows[priorBars - i] ?? priorClose - 0.1, priorClose, priorVolumes[priorBars - i] ?? 1000));
  }
  for (let i = 0; i < sinceEntryBars; i += 1) {
    const t = entrySec + i * intervalSec;
    const close = sinceEntryCloses[i] ?? sinceEntryCloses[sinceEntryCloses.length - 1] ?? 10.0;
    const low = sinceEntryLows[i] ?? close - 0.05;
    bars.push(makeBar(t, close, close + 0.05, low, close, sinceEntryVolumes[i] ?? 1000));
  }

  return { bars, lastBarTime: bars[bars.length - 1].time };
}

const defaultConfig: ContinuationGateConfig = {
  ...DEFAULT_CONTINUATION_GATE_CONFIG,
  enabled: true,
};

describe("math helpers", () => {
  it("mean returns 0 for empty input", () => {
    expect(mean([])).toBe(0);
  });
  it("mean averages correctly", () => {
    expect(mean([2, 4, 6])).toBe(4);
  });
  it("ema seeds with first value for length-1 input", () => {
    expect(ema([5], 20)).toBe(5);
  });
  it("ema returns 0 for empty input", () => {
    expect(ema([], 20)).toBe(0);
  });
  it("ema favors recent values per alpha formula", () => {
    // Period 3 → alpha = 0.5. Series [10, 12, 14]:
    //   e1 = 10
    //   e2 = 0.5*12 + 0.5*10 = 11
    //   e3 = 0.5*14 + 0.5*11 = 12.5
    expect(ema([10, 12, 14], 3)).toBeCloseTo(12.5, 6);
  });
  it("vwapSinceEntry returns null when no bars since entry", () => {
    expect(vwapSinceEntry([], ENTRY_MS, ENTRY_MS + 60_000)).toBeNull();
  });
  it("vwapSinceEntry weights by typical price × volume", () => {
    const { bars } = makeSeries({
      priorBars: 2,
      sinceEntryBars: 2,
      sinceEntryCloses: [10, 10],
      priorClose: 10,
      priorLows: [9.9, 9.9],
      priorVolumes: [1000, 1000],
      sinceEntryVolumes: [1000, 1000],
      sinceEntryLows: [10, 10],
    });
    const v = vwapSinceEntry(bars, ENTRY_MS, ENTRY_MS + 60_000);
    expect(v).not.toBeNull();
    expect(v!).toBeGreaterThan(0);
  });
  it("lastCloseAt returns the close of the bar at or before now", () => {
    const { bars, lastBarTime } = makeSeries({});
    const nowMs = lastBarTime * 1000;
    expect(lastCloseAt(bars, nowMs)).toBe(10.3);
    // Way before the earliest bar in the series → null.
    expect(lastCloseAt(bars, nowMs - 2 * 60 * 60_000)).toBeNull();
  });
});

describe("evaluateContinuationGate", () => {
  it("returns CLOSE/disabled when gate.enabled is false", () => {
    const { bars } = makeSeries({});
    const decision = evaluateContinuationGate({
      bars,
      entryFilledAtMs: ENTRY_MS,
      entryFillPrice: new Decimal("10.0"),
      nowMs: ENTRY_MS + 600_000,
      extensionsUsed: 0,
      config: { ...defaultConfig, enabled: false },
    });
    expect(decision).toEqual({ outcome: "CLOSE", reason: "gate_disabled" });
  });

  it("returns CLOSE/max_extensions when caller has already extended maxExtensions times", () => {
    const { bars } = makeSeries({});
    const decision = evaluateContinuationGate({
      bars,
      entryFilledAtMs: ENTRY_MS,
      entryFillPrice: new Decimal("10.0"),
      nowMs: ENTRY_MS + 600_000,
      extensionsUsed: 1,
      config: { ...defaultConfig, maxExtensions: 1 },
    });
    expect(decision).toEqual({ outcome: "CLOSE", reason: "gate_max_extensions" });
  });

  it("returns CLOSE/data_unavailable when no bars fall between entry and now", () => {
    const decision = evaluateContinuationGate({
      bars: [],
      entryFilledAtMs: ENTRY_MS,
      entryFillPrice: new Decimal("10.0"),
      nowMs: ENTRY_MS + 60_000,
      extensionsUsed: 0,
      config: defaultConfig,
    });
    expect(decision).toEqual({ outcome: "CLOSE", reason: "gate_data_unavailable" });
  });

  it("HOLDs when all five clauses pass", () => {
    const { bars, lastBarTime } = makeSeries({});
    const decision = evaluateContinuationGate({
      bars,
      entryFilledAtMs: ENTRY_MS,
      entryFillPrice: new Decimal("10.0"), // closes go 10.1, 10.2, 10.3 → all above entry
      nowMs: lastBarTime * 1000,
      extensionsUsed: 0,
      config: defaultConfig,
    });
    expect(decision).toEqual({ outcome: "HOLD", reason: "all_clauses_pass", extensionsUsed: 0 });
  });

  it("CLOSEs on priceAboveVwap failure (price below VWAP)", () => {
    // First since-entry bar prints a huge-volume spike at 10.5, dragging VWAP
    // up; subsequent bars settle back to ~10.0. Last close 10.00 < VWAP ~10.17.
    const { bars, lastBarTime } = makeSeries({
      priorBars: 3,
      sinceEntryBars: 3,
      priorClose: 10,
      sinceEntryCloses: [10.5, 10.05, 10.0],
      sinceEntryVolumes: [100_000, 1_000, 1_000],
      priorVolumes: [1000, 1000, 1000],
      priorLows: [9.95, 9.95, 9.95],
      sinceEntryLows: [10.4, 10.0, 9.95],
    });
    const decision = evaluateContinuationGate({
      bars,
      entryFilledAtMs: ENTRY_MS,
      entryFillPrice: new Decimal("10.0"),
      nowMs: lastBarTime * 1000,
      extensionsUsed: 0,
      config: defaultConfig,
    });
    expect(decision).toEqual({
      outcome: "CLOSE",
      reason: "gate_failed_clauses",
      failedClause: "priceAboveVwap",
    });
  });

  it("CLOSEs on priceAboveEma20 failure (last close ≤ EMA)", () => {
    // VWAP and volume clauses disabled so we isolate the EMA clause.
    // Steady decline since entry → EMA stays above the last close.
    const { bars, lastBarTime } = makeSeries({
      priorBars: 5,
      sinceEntryBars: 6,
      priorClose: 10,
      sinceEntryCloses: [10.5, 10.4, 10.3, 10.2, 10.1, 10.05],
      sinceEntryVolumes: [1000, 1000, 1000, 1000, 1000, 1000],
      priorVolumes: [1000, 1000, 1000, 1000, 1000],
      priorLows: [9.95, 9.95, 9.95, 9.95, 9.95],
      sinceEntryLows: [10.45, 10.35, 10.25, 10.15, 10.05, 10.0],
    });
    const decision = evaluateContinuationGate({
      bars,
      entryFilledAtMs: ENTRY_MS,
      entryFillPrice: new Decimal("10.0"),
      nowMs: lastBarTime * 1000,
      extensionsUsed: 0,
      config: {
        ...defaultConfig,
        clauses: {
          ...defaultConfig.clauses,
          priceAboveVwap: false,
          healthyVolume: false,
        },
      },
    });
    expect(decision.outcome).toBe("CLOSE");
    expect(decision.reason).toBe("gate_failed_clauses");
    if (decision.outcome === "CLOSE") {
      expect(decision.failedClause).toBe("priceAboveEma20");
    }
  });

  it("CLOSEs on noLowerLow failure (lower low since entry vs prior)", () => {
    // Since-entry low dips below prior-window low.
    const { bars, lastBarTime } = makeSeries({
      priorBars: 3,
      sinceEntryBars: 3,
      priorClose: 10,
      sinceEntryCloses: [10.1, 10.2, 10.3],
      sinceEntryVolumes: [1000, 1000, 1000],
      priorVolumes: [1000, 1000, 1000],
      priorLows: [10.0, 10.0, 10.0],
      sinceEntryLows: [9.5, 10.0, 10.2], // first since-entry bar dips below prior min
    });
    const decision = evaluateContinuationGate({
      bars,
      entryFilledAtMs: ENTRY_MS,
      entryFillPrice: new Decimal("10.0"),
      nowMs: lastBarTime * 1000,
      extensionsUsed: 0,
      config: defaultConfig,
    });
    expect(decision.outcome).toBe("CLOSE");
    if (decision.outcome === "CLOSE") {
      expect(decision.failedClause).toBe("noLowerLow");
    }
  });

  it("noLowerLow passes when no prior bars exist (no reference to violate)", () => {
    const intervalSec = 300;
    const entrySec = Math.floor(ENTRY_MS / 1000);
    const bars: GateBar[] = [
      makeBar(entrySec, 10.0, 10.1, 10.0, 10.0, 1000),
      makeBar(entrySec + intervalSec, 10.1, 10.2, 10.0, 10.15, 1000),
    ];
    const decision = evaluateContinuationGate({
      bars,
      entryFilledAtMs: ENTRY_MS,
      entryFillPrice: new Decimal("10.0"),
      nowMs: (entrySec + intervalSec) * 1000,
      extensionsUsed: 0,
      config: defaultConfig,
    });
    expect(decision.outcome).toBe("HOLD");
  });

  it("CLOSEs on healthyVolume failure (since-entry volume below baseline)", () => {
    const { bars, lastBarTime } = makeSeries({
      priorBars: 3,
      sinceEntryBars: 3,
      priorClose: 10,
      sinceEntryCloses: [10.1, 10.2, 10.3],
      sinceEntryVolumes: [500, 500, 500], // half of baseline
      priorVolumes: [1000, 1000, 1000],
      priorLows: [9.95, 9.95, 9.95],
      sinceEntryLows: [10.05, 10.1, 10.2],
    });
    const decision = evaluateContinuationGate({
      bars,
      entryFilledAtMs: ENTRY_MS,
      entryFillPrice: new Decimal("10.0"),
      nowMs: lastBarTime * 1000,
      extensionsUsed: 0,
      config: defaultConfig,
    });
    expect(decision.outcome).toBe("CLOSE");
    if (decision.outcome === "CLOSE") {
      expect(decision.failedClause).toBe("healthyVolume");
    }
  });

  it("CLOSEs on profitThreshold failure (gain below threshold)", () => {
    // Set profitThresholdBps very high so even a healthy run fails.
    const { bars, lastBarTime } = makeSeries({});
    const decision = evaluateContinuationGate({
      bars,
      entryFilledAtMs: ENTRY_MS,
      entryFillPrice: new Decimal("10.0"),
      nowMs: lastBarTime * 1000,
      extensionsUsed: 0,
      config: {
        ...defaultConfig,
        clauses: { ...defaultConfig.clauses, profitThresholdBps: 500 }, // 5% required
      },
    });
    expect(decision.outcome).toBe("CLOSE");
    if (decision.outcome === "CLOSE") {
      expect(decision.failedClause).toBe("profitThresholdBps");
    }
  });

  it("skips clauses individually when their flag is false", () => {
    const { bars, lastBarTime } = makeSeries({});
    const decision = evaluateContinuationGate({
      bars,
      entryFilledAtMs: ENTRY_MS,
      entryFillPrice: new Decimal("10.0"),
      nowMs: lastBarTime * 1000,
      extensionsUsed: 0,
      config: {
        ...defaultConfig,
        clauses: {
          priceAboveVwap: false,
          priceAboveEma20: false,
          noLowerLow: false,
          healthyVolume: false,
          profitThresholdBps: 0, // disables the profit check
        },
      },
    });
    expect(decision.outcome).toBe("HOLD");
  });
});