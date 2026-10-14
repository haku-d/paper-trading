import { describe, expect, it } from "vitest";
import { type Bar } from "@/lib/market-data/types";
import {
  evaluateCompletedCandleVolume,
  resolveCompletedCandleVolumePolicy,
  type CompletedCandleVolumePolicy,
} from "../chart-volume-confirmation";

const sessionOpen = Date.parse("2026-09-15T13:30:00.000Z") / 1000;

function bar(index: number, volume: number, dayOffset = 0): Bar {
  return {
    time: sessionOpen + dayOffset * 86_400 + index * 300,
    open: 10,
    high: 10.2,
    low: 9.9,
    close: 10.1,
    volume,
  };
}

const policy: CompletedCandleVolumePolicy = {
  interval: "5m",
  rollingLookback: 3,
  minExpansionRatio: 1.5,
  timeOfDayBaselineSessions: 3,
  multiCandleWindow: 3,
  minElevatedBars: 2,
  requireIncreasingVolume: false,
};

function priorSessionSlot(index: number, volumes = [100, 100, 100]): Bar[] {
  return volumes.map((volume, offset) => bar(index, volume, -(offset + 1)));
}

describe("evaluateCompletedCandleVolume", () => {
  it("uses interval-specific thresholds and marker-specific participation rules", () => {
    expect(resolveCompletedCandleVolumePolicy("liquidity_sweep_displacement_bullish", "2m")).toMatchObject({
      interval: "2m", minExpansionRatio: 1.6, minElevatedBars: 2,
    });
    expect(resolveCompletedCandleVolumePolicy("fvg_retrace_bullish", "5m")).toMatchObject({
      interval: "5m", minExpansionRatio: 1.5, minElevatedBars: 1,
    });
  });
  it.each([
    [149, false],
    [150, true],
    [151, true],
  ])("applies the inclusive expansion threshold at %s", (latestVolume, ratioPassed) => {
    const currentBars = [bar(0, 100), bar(1, 100), bar(2, 100), bar(3, latestVolume)];
    const evidence = evaluateCompletedCandleVolume({
      completedBars: currentBars,
      evaluatedBarIndex: 3,
      historicalBars: priorSessionSlot(3),
      policy,
    });

    expect(evidence.rawRollingVolumeRatio).toBeCloseTo(latestVolume / 100);
    expect(evidence.rollingExpansionPassed).toBe(ratioPassed);
    expect(evidence.latestCompletedBarVolume).toBe(latestVolume);
    expect(evidence.rollingBaselineSampleCount).toBe(3);
  });

  it("keeps confirmation unavailable until the full rolling baseline exists", () => {
    const evidence = evaluateCompletedCandleVolume({
      completedBars: [bar(0, 100), bar(1, 200)],
      evaluatedBarIndex: 1,
      historicalBars: priorSessionSlot(1),
      policy,
    });

    expect(evidence.status).toBe("UNAVAILABLE");
    expect(evidence.reasonCode).toBe("VOLUME_ROLLING_BASELINE_INCOMPLETE");
    expect(evidence.rollingBaselineSampleCount).toBe(1);
    expect(evidence.rawRollingVolumeRatio).toBeNull();
  });

  it("becomes eligible on the first candle after a complete rolling baseline", () => {
    const evidence = evaluateCompletedCandleVolume({
      completedBars: [bar(0, 100), bar(1, 100), bar(2, 100), bar(3, 200)],
      evaluatedBarIndex: 3,
      historicalBars: priorSessionSlot(3),
      policy: { ...policy, minElevatedBars: 1 },
    });

    expect(evidence.status).toBe("CONFIRMED");
    expect(evidence.rawRollingVolumeRatio).toBe(2);
  });

  it.each([
    [0, "opening"],
    [30, "midday"],
  ])("compares the %s candle with the same prior-session interval slot", (index) => {
    const currentBars = Array.from({ length: index + 1 }, (_, current) => bar(current, current === index ? 250 : 100));
    const evidence = evaluateCompletedCandleVolume({
      completedBars: currentBars,
      evaluatedBarIndex: index,
      historicalBars: priorSessionSlot(index, [100, 125, 150]),
      policy: { ...policy, rollingLookback: Math.min(3, Math.max(1, index)), minElevatedBars: 1 },
    });

    expect(evidence.timeOfDayBaselineSampleCount).toBe(3);
    expect(evidence.timeOfDayExpectedVolume).toBe(125);
    expect(evidence.timeOfDayRelativeVolume).toBe(2);
  });

  it("distinguishes sustained participation from one isolated spike", () => {
    const sustained = [bar(0, 100), bar(1, 100), bar(2, 100), bar(3, 180), bar(4, 220)];
    const isolated = [bar(0, 100), bar(1, 100), bar(2, 100), bar(3, 300), bar(4, 100)];
    const historicalBars = [...priorSessionSlot(3), ...priorSessionSlot(4)];

    const sustainedEvidence = evaluateCompletedCandleVolume({ completedBars: sustained, evaluatedBarIndex: 4, historicalBars, policy });
    const isolatedEvidence = evaluateCompletedCandleVolume({ completedBars: isolated, evaluatedBarIndex: 4, historicalBars, policy });

    expect(sustainedEvidence.elevatedVolumeCount).toBeGreaterThanOrEqual(2);
    expect(sustainedEvidence.status).toBe("CONFIRMED");
    expect(isolatedEvidence.elevatedVolumeCount).toBe(1);
    expect(isolatedEvidence.status).toBe("NOT_CONFIRMED");
  });

  it("fails closed for zero-volume and sparse time-of-day baselines", () => {
    const completedBars = [bar(0, 100), bar(1, 100), bar(2, 100), bar(3, 200)];

    expect(evaluateCompletedCandleVolume({
      completedBars,
      evaluatedBarIndex: 3,
      historicalBars: priorSessionSlot(3, [0, 0, 0]),
      policy,
    })).toMatchObject({ status: "UNAVAILABLE", reasonCode: "VOLUME_TIME_OF_DAY_BASELINE_INVALID" });

    expect(evaluateCompletedCandleVolume({
      completedBars,
      evaluatedBarIndex: 3,
      historicalBars: priorSessionSlot(3, [100, 100]),
      policy,
    })).toMatchObject({ status: "UNAVAILABLE", reasonCode: "VOLUME_TIME_OF_DAY_BASELINE_INCOMPLETE" });
  });

  it("does not inspect bars after the evaluated completed candle", () => {
    const completedBars = [bar(0, 100), bar(1, 100), bar(2, 100), bar(3, 200), bar(4, 10_000_000)];
    const historicalBars = priorSessionSlot(3);

    const withFuture = evaluateCompletedCandleVolume({ completedBars, evaluatedBarIndex: 3, historicalBars, policy });
    const withoutFuture = evaluateCompletedCandleVolume({ completedBars: completedBars.slice(0, 4), evaluatedBarIndex: 3, historicalBars, policy });

    expect(withFuture).toEqual(withoutFuture);
  });
});
