import { describe, expect, it } from "vitest";
import type { Bar } from "@/lib/market-data/types";
import { evaluateIntradayVolumeSurge } from "../intraday-volume-surge";

const interval: "5m" = "5m";
const sessionStart = Date.parse("2026-02-02T14:30:00.000Z") / 1000;

function bar(index: number, volume: number, overrides: Partial<Bar> = {}): Bar {
  return {
    time: sessionStart + index * 5 * 60,
    open: 10,
    high: 10.2,
    low: 9.8,
    close: 10,
    volume,
    ...overrides,
  };
}

describe("evaluateIntradayVolumeSurge", () => {
  it("confirms the inclusive 4.5x threshold against the median of 12 prior session bars", () => {
    const result = evaluateIntradayVolumeSurge({
      currentBar: bar(12, 450),
      priorBars: Array.from({ length: 12 }, (_, index) => bar(index, 100)),
      asOf: new Date("2026-02-02T15:35:00.000Z"),
      interval,
    });

    expect(result).toMatchObject({
      status: "CONFIRMED",
      reasonCode: null,
      sampleCount: 12,
      medianVolume: 100,
      relativeVolume: 4.5,
      requiredBars: 12,
    });
  });

  it("does not confirm a ratio below 4.5x", () => {
    const result = evaluateIntradayVolumeSurge({
      currentBar: bar(12, 449),
      priorBars: Array.from({ length: 12 }, (_, index) => bar(index, 100)),
      asOf: new Date("2026-02-02T15:35:00.000Z"),
      interval,
    });
    expect(result).toMatchObject({ status: "NOT_CONFIRMED", reasonCode: "INTRADAY_VOLUME_SURGE_BELOW_THRESHOLD" });
  });

  it("uses only the 12 most recent completed bars from the current session", () => {
    const priorBars = [
      ...Array.from({ length: 12 }, (_, index) => bar(index, 100)),
      bar(12, 10_000),
      bar(13, 10_000),
    ];
    const result = evaluateIntradayVolumeSurge({
      currentBar: bar(14, 450),
      priorBars,
      asOf: new Date("2026-02-02T15:45:00.000Z"),
      interval,
    });
    expect(result).toMatchObject({ sampleCount: 12, medianVolume: 100, relativeVolume: 4.5, status: "CONFIRMED" });
  });

  it("uses the configured 2-minute bar interval for candle completion", () => {
    const currentBar = { ...bar(12, 450), time: sessionStart + 12 * 2 * 60 };
    const priorBars = Array.from({ length: 12 }, (_, index) => ({
      ...bar(index, 100),
      time: sessionStart + index * 2 * 60,
    }));
    const result = evaluateIntradayVolumeSurge({
      currentBar,
      priorBars,
      asOf: new Date((currentBar.time + 2 * 60) * 1000),
      interval: "2m",
    });
    expect(result).toMatchObject({ status: "CONFIRMED", sampleCount: 12, relativeVolume: 4.5, interval: "2m" });
  });

  it("fails closed until 12 prior session bars are available", () => {
    const result = evaluateIntradayVolumeSurge({
      currentBar: bar(5, 10_000),
      priorBars: Array.from({ length: 5 }, (_, index) => bar(index, 100)),
      asOf: new Date("2026-02-02T15:00:00.000Z"),
      interval,
    });
    expect(result).toMatchObject({
      status: "UNAVAILABLE",
      reasonCode: "INTRADAY_VOLUME_SURGE_HISTORY_INCOMPLETE",
      sampleCount: 5,
      requiredBars: 12,
    });
  });

  it("excludes prior-session and future bars from the baseline", () => {
    const previousSession = { ...bar(0, 100_000), time: sessionStart - 24 * 60 * 60 };
    const future = bar(13, 100_000);
    const currentBar = bar(12, 450);
    const result = evaluateIntradayVolumeSurge({
      currentBar,
      priorBars: [previousSession, ...Array.from({ length: 11 }, (_, index) => bar(index, 100)), future],
      asOf: new Date("2026-02-02T15:35:00.000Z"),
      interval,
    });
    expect(result).toMatchObject({ status: "UNAVAILABLE", reasonCode: "INTRADAY_VOLUME_SURGE_HISTORY_INCOMPLETE", sampleCount: 11 });
  });

  it("requires a complete valid current bar and valid baseline bars", () => {
    const priorBars = Array.from({ length: 12 }, (_, index) => bar(index, 100));
    expect(evaluateIntradayVolumeSurge({
      currentBar: bar(12, 450), priorBars, asOf: new Date("2026-02-02T15:34:59.999Z"), interval,
    })).toMatchObject({ status: "UNAVAILABLE", reasonCode: "INTRADAY_VOLUME_SURGE_CURRENT_CANDLE_INCOMPLETE" });

    const invalidHistory = [...priorBars];
    invalidHistory[0] = bar(0, 0);
    expect(evaluateIntradayVolumeSurge({
      currentBar: bar(12, 450), priorBars: invalidHistory, asOf: new Date("2026-02-02T15:35:00.000Z"), interval,
    })).toMatchObject({ status: "UNAVAILABLE", reasonCode: "INTRADAY_VOLUME_SURGE_HISTORY_INVALID" });
  });
});
