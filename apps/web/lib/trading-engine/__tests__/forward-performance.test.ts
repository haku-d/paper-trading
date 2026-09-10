import { describe, expect, it } from "vitest";
import {
  DEFAULT_FORWARD_HORIZONS_BARS,
  ForwardPerformanceTableSchema,
  sweepForwardPerformance,
  type ForwardPerformanceBar,
} from "@/lib/trading-engine/forward-performance";

/**
 * Build N consecutive 5-minute bars at a fixed cadence starting at the given epoch-second.
 * Prices follow a piecewise linear path so MAE/MFE are deterministic.
 */
function makeBars(
  startSeconds: number,
  closes: number[],
  opts: { lowOffset?: number; highOffset?: number; intervalSeconds?: number } = {},
): ForwardPerformanceBar[] {
  const interval = opts.intervalSeconds ?? 300;
  const lowOffset = opts.lowOffset ?? 0.05;
  const highOffset = opts.highOffset ?? 0.05;
  return closes.map((close, index) => {
    const time = startSeconds + index * interval;
    return {
      time,
      open: close,
      high: close + highOffset,
      low: close - lowOffset,
      close,
      volume: 1000,
    };
  });
}

function row(table: ReturnType<typeof sweepForwardPerformance>, horizon: number) {
  const found = table.horizons.find((row) => row.horizonBars === horizon);
  if (!found) throw new Error(`No row for horizon ${horizon}`);
  return found;
}

describe("sweepForwardPerformance", () => {
  it("returns an empty row per horizon for an empty signal list", () => {
    const table = sweepForwardPerformance({
      signals: [],
      barsBySymbol: { "SHOP.TO": [] },
    });

    expect(table.horizons.map((r) => r.horizonBars)).toEqual([...DEFAULT_FORWARD_HORIZONS_BARS]);
    for (const horizon of DEFAULT_FORWARD_HORIZONS_BARS) {
      expect(row(table, horizon)).toEqual({
        horizonBars: horizon,
        tradeCount: 0,
        avgReturn: "0.0000",
        winRate: "0.0000",
        mae: "0.0000",
        mfe: "0.0000",
      });
    }
  });

  it("computes return, win rate, MAE, and MFE at each horizon for a winning trade", () => {
    const bars = makeBars(1_700_000_000, [
      10.0, // entry bar (entry is the next bar)
      10.10, // +1
      10.20, // +2
      10.30, // +3
      10.40, // +4
      10.50, // +6 would be bars[entryIndex + 6]
      10.55,
      10.60,
      10.65,
      10.70,
      10.75,
      10.80,
      10.85,
      10.90,
    ]);

    const table = sweepForwardPerformance({
      signals: [{ signalId: "sig-1", symbol: "SHOP.TO", barTime: (bars[0].time * 1000) + 1 }],
      barsBySymbol: { "SHOP.TO": bars },
    });

    // Entry bar is bars[1] (10.10). +1 → bars[2] (10.20) = +0.99% return, etc.
    expect(row(table, 1)).toMatchObject({ horizonBars: 1, tradeCount: 1 });
    expect(Number(row(table, 1).avgReturn)).toBeCloseTo(0.9901, 3);
    expect(row(table, 1).winRate).toBe("1.0000");
    expect(Number(row(table, 1).mfe)).toBeGreaterThan(0);
    expect(Number(row(table, 1).mae)).toBeLessThanOrEqual(0);
    // MAE over +1 bar covers bars[entryIndex..entryIndex+1] = bars[1..2],
    // and entryClose = bars[1].close = 10.10. min low across both bars =
    // min(10.05, 10.15) = 10.05, so mae = 10.05 - 10.10 = -0.05.
    expect(row(table, 1).mae).toBe("-0.0500");
    // MFE over +1 bar: max high = max(10.15, 10.25) = 10.25, so mfe = 10.25 - 10.10 = 0.15.
    expect(row(table, 1).mfe).toBe("0.1500");
  });

  it("records MAE as negative or zero and MFE as positive or zero", () => {
    const bars = makeBars(1_700_000_000, [10.0, 10.0, 10.0, 10.0]);
    const table = sweepForwardPerformance({
      signals: [{ signalId: "sig-1", symbol: "SHOP.TO", barTime: bars[0].time * 1000 }],
      barsBySymbol: { "SHOP.TO": bars },
    });

    for (const horizon of DEFAULT_FORWARD_HORIZONS_BARS) {
      const r = row(table, horizon);
      expect(Number(r.mae)).toBeLessThanOrEqual(0);
      expect(Number(r.mfe)).toBeGreaterThanOrEqual(0);
    }
  });

  it("returns tradeCount=0 for horizons past the available bar data", () => {
    // 5 bars total. With barTime=bars[0], entryIndex=1 (bars[1]). The +1, +2, +3
    // horizons are bars[2], bars[3], bars[4]; everything past +3 is out of range.
    const bars = makeBars(1_700_000_000, [10.0, 10.10, 10.20, 10.30, 10.40]);
    const table = sweepForwardPerformance({
      signals: [{ signalId: "sig-1", symbol: "SHOP.TO", barTime: bars[0].time * 1000 }],
      barsBySymbol: { "SHOP.TO": bars },
    });

    expect(row(table, 1).tradeCount).toBe(1);
    expect(row(table, 2).tradeCount).toBe(1);
    expect(row(table, 3).tradeCount).toBe(1);
    expect(row(table, 4).tradeCount).toBe(0);
    expect(row(table, 6).tradeCount).toBe(0);
    expect(row(table, 9).tradeCount).toBe(0);
    expect(row(table, 12).tradeCount).toBe(0);
  });

  it("skips signals whose symbol has no bars loaded", () => {
    const table = sweepForwardPerformance({
      signals: [{ signalId: "sig-1", symbol: "MISSING.TO", barTime: 1_700_000_000_000 }],
      barsBySymbol: {},
    });

    for (const horizon of DEFAULT_FORWARD_HORIZONS_BARS) {
      expect(row(table, horizon).tradeCount).toBe(0);
    }
  });

  it("averages return, win rate, MAE, and MFE correctly across mixed winners and losers", () => {
    // Two signals. Signal A: winner (+1% at +1 bar). Signal B: loser (-1% at +1 bar).
    // Each symbol contributes 3 bars: pre-entry (10.0), entry (10.0), and +1 horizon.
    const startA = 1_700_000_000;
    const startB = 1_700_010_000; // non-overlapping so the slice logic is clean
    const barsA = makeBars(startA, [10.0, 10.0, 10.10]);
    const barsB = makeBars(startB, [10.0, 10.0, 9.90]);

    const table = sweepForwardPerformance({
      signals: [
        { signalId: "sig-A", symbol: "A.TO", barTime: startA * 1000 },
        { signalId: "sig-B", symbol: "B.TO", barTime: startB * 1000 },
      ],
      barsBySymbol: { "A.TO": barsA, "B.TO": barsB },
      horizons: [1],
    });

    expect(row(table, 1).tradeCount).toBe(2);
    expect(Number(row(table, 1).avgReturn)).toBeCloseTo(0, 3); // +1% and -1% average to 0
    expect(row(table, 1).winRate).toBe("0.5000");
    expect(Number(row(table, 1).mae)).toBeLessThan(0); // loser has MAE
    expect(Number(row(table, 1).mfe)).toBeGreaterThan(0); // winner has MFE
  });

  it("uses the next bar after barTime as the entry bar, not the bar with barTime", () => {
    // bars[0].time == signal.barTime, so entry must be bars[1].
    const start = 1_700_000_000;
    const bars = makeBars(start, [10.0, 10.5]); // entry at 10.5, +1 = out of range
    const table = sweepForwardPerformance({
      signals: [{ signalId: "sig-1", symbol: "X.TO", barTime: start * 1000 }],
      barsBySymbol: { "X.TO": bars },
      horizons: [1, 2],
    });

    expect(row(table, 1).tradeCount).toBe(0); // need bars[entryIndex + 1] = bars[2]; not present
    expect(row(table, 2).tradeCount).toBe(0);
  });

  it("accepts a custom horizon list and ignores non-positive or non-integer values", () => {
    const bars = makeBars(1_700_000_000, [10.0, 10.1, 10.2]);
    const table = sweepForwardPerformance({
      signals: [{ signalId: "sig-1", symbol: "X.TO", barTime: bars[0].time * 1000 }],
      barsBySymbol: { "X.TO": bars },
      horizons: [1, 2, 0, -3, 1.5, 3, 1],
    });

    expect(table.horizons.map((r) => r.horizonBars)).toEqual([1, 2, 3]);
  });

  it("output validates against ForwardPerformanceTableSchema", () => {
    const bars = makeBars(1_700_000_000, [10.0, 10.1, 10.2]);
    const table = sweepForwardPerformance({
      signals: [{ signalId: "sig-1", symbol: "X.TO", barTime: bars[0].time * 1000 }],
      barsBySymbol: { "X.TO": bars },
    });
    expect(() => ForwardPerformanceTableSchema.parse(table)).not.toThrow();
  });
});
