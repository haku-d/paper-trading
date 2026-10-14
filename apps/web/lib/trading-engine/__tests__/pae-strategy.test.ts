import { describe, expect, it } from "vitest";
import { detectPaeSetups, type PaeDetectorInput } from "@/lib/trading-engine/pae-strategy";

const sessionStart = Date.parse("2026-09-08T13:30:00.000Z") / 1000;

function bar(index: number, overrides: Partial<PaeDetectorInput["bars"][number]> = {}) {
  const close = 100;
  return {
    time: sessionStart + (index + 1) * 300,
    open: close,
    high: close + 0.1,
    low: close - 0.1,
    close,
    volume: 1_000,
    ...overrides,
  };
}

function input(bars: PaeDetectorInput["bars"]): PaeDetectorInput {
  return {
    bars,
    sessionOpen: 100,
    priorSameSlotVolumes: Object.fromEntries(
      bars.map((item) => [new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(item.time * 1000)), Array(20).fill(1_000)]),
    ),
  };
}

describe("PAE v1.2 detector", () => {
  it("returns all four independent variants and no signal when no pressure event exists", () => {
    const results = detectPaeSetups(input(Array.from({ length: 30 }, (_, i) => bar(i))));

    expect(results.map((result) => result.variant)).toEqual([
      "R/IMMEDIATE", "R/DELAYED", "B/IMMEDIATE", "B/DELAYED",
    ]);
    expect(results.every((result) => result.state === "NO_PRESSURE")).toBe(true);
  });

  it("uses the running session high, finds a contracted base, and selects the first support rejection", () => {
    const bars = Array.from({ length: 32 }, (_, i) => bar(i));
    bars[0] = bar(0, { high: 102, low: 101.8, close: 101.9, open: 101.9 });
    bars[15] = bar(15, { high: 100, low: 98.7, close: 98.7, open: 99 });
    for (let i = 16; i <= 21; i += 1) bars[i] = bar(i, { high: 99.3, low: 99.1, close: 99.2, open: 99.2, volume: 500 });
    for (let i = 22; i <= 27; i += 1) bars[i] = bar(i, { low: 99.05, close: i === 22 ? 99.2 : 99.2, high: 99.25, open: 99.2 });

    const results = detectPaeSetups(input(bars));
    const result = results.find((item) => item.variant === "R/IMMEDIATE");

    expect(result).toMatchObject({ state: "SIGNAL_SELECTED", pressureIndex: 15, baseEndIndex: 21, signalIndex: 22 });

    const futurePerturbed = bars.map((item) => ({ ...item }));
    futurePerturbed[31] = { ...futurePerturbed[31], time: futurePerturbed[31].time + 900, volume: 0 };
    const replayed = detectPaeSetups(input(futurePerturbed)).find((item) => item.variant === "R/IMMEDIATE");
    expect(replayed).toMatchObject({ state: "SIGNAL_SELECTED", pressureIndex: 15, baseEndIndex: 21, signalIndex: 22 });
  });

  it("finds the first delayed-only base after the immediate window fails", () => {
    const bars = Array.from({ length: 34 }, (_, i) => bar(i));
    bars[0] = bar(0, { high: 102, low: 101.8, close: 101.9, open: 101.9 });
    bars[15] = bar(15, { high: 100, low: 98.7, close: 98.7, open: 99 });
    bars[16] = bar(16, { high: 99.5, low: 99.2, close: 99.3, open: 99.3, volume: 10_000 });
    for (let i = 17; i <= 22; i += 1) bars[i] = bar(i, { high: 99.3, low: 99.1, close: 99.2, open: 99.2, volume: 500 });
    for (let i = 23; i <= 28; i += 1) bars[i] = bar(i, { high: 99.25, low: 99.05, close: 99.2, open: 99.2 });

    const results = detectPaeSetups(input(bars));

    expect(results.find((item) => item.variant === "R/IMMEDIATE")?.state).toBe("NO_BASE");
    expect(results.find((item) => item.variant === "R/DELAYED")).toMatchObject({
      state: "SIGNAL_SELECTED",
      pressureIndex: 15,
      baseEndIndex: 22,
      signalIndex: 23,
    });
  });

  it("invalidates a frozen base before evaluating a same-bar rejection signal", () => {
    const bars = Array.from({ length: 32 }, (_, i) => bar(i));
    bars[0] = bar(0, { high: 102, low: 101.8, close: 101.9, open: 101.9 });
    bars[15] = bar(15, { high: 100, low: 98.7, close: 98.7 });
    for (let i = 16; i <= 21; i += 1) bars[i] = bar(i, { high: 99.3, low: 99.1, close: 99.2, open: 99.2, volume: 500 });
    bars[22] = bar(22, { high: 99.25, low: 99.0, close: 99.0, open: 99.1 });

    const result = detectPaeSetups(input(bars)).find((item) => item.variant === "R/IMMEDIATE");

    expect(result).toMatchObject({ state: "INVALIDATED", baseEndIndex: 21 });
  });

  it("selects the first volume-confirmed breakout only with twenty prior same-slot observations", () => {
    const bars = Array.from({ length: 32 }, (_, i) => bar(i));
    bars[0] = bar(0, { high: 102, low: 101.8, close: 101.9, open: 101.9 });
    bars[15] = bar(15, { high: 100, low: 98.7, close: 98.7, open: 99 });
    for (let i = 16; i <= 21; i += 1) bars[i] = bar(i, { high: 99.3, low: 99.1, close: 99.2, open: 99.2, volume: 500 });
    bars[22] = bar(22, { high: 100, low: 99.1, close: 99.8, open: 99.2, volume: 5_000 });

    const result = detectPaeSetups(input(bars)).find((item) => item.variant === "B/IMMEDIATE");

    expect(result).toMatchObject({ state: "SIGNAL_SELECTED", pressureIndex: 15, baseEndIndex: 21, signalIndex: 22 });
  });

  it("does not qualify PAE-B without all twenty prior same-slot volume observations", () => {
    const bars = Array.from({ length: 32 }, (_, i) => bar(i));
    bars[0] = bar(0, { high: 102, low: 101.8, close: 101.9 });
    bars[15] = bar(15, { high: 100, low: 98.7, close: 98.7 });
    for (let i = 16; i <= 21; i += 1) bars[i] = bar(i, { high: 99.3, low: 99.1, close: 99.2, open: 99.2, volume: 500 });
    bars[22] = bar(22, { high: 100, low: 99.1, close: 99.8, open: 99.2, volume: 5_000 });
    const args = input(bars);
    args.priorSameSlotVolumes = {};

    const result = detectPaeSetups(args).find((item) => item.variant === "B/IMMEDIATE");

    expect(result?.state).not.toBe("SIGNAL_SELECTED");
  });
});
