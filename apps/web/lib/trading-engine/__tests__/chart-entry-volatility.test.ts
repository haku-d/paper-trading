import { describe, expect, it } from "vitest";
import type { Bar } from "@/lib/market-data/types";
import { calculateChartAtr14, CHART_ATR_MIN_BARS } from "../chart-entry-volatility";

function bars(count = 15): Bar[] {
  return Array.from({ length: count }, (_, index) => ({
    time: 1_700_000_000 + index * 300,
    open: 100,
    high: 102,
    low: 98,
    close: 100,
    volume: 100_000,
  }));
}

describe("calculateChartAtr14", () => {
  it("requires 15 bars for 14 true ranges", () => {
    expect(CHART_ATR_MIN_BARS).toBe(15);
    expect(calculateChartAtr14([])).toBeNull();
    expect(calculateChartAtr14(bars(14))).toBeNull();
    expect(calculateChartAtr14(bars(15))).toBe(4);
  });

  it("includes upward and downward gaps from the previous close", () => {
    const input = bars();
    input[1] = { ...input[1], open: 110, high: 112, low: 108, close: 110 };
    // True ranges: 12 upward, 12 downward, then twelve ranges of 4.
    expect(calculateChartAtr14(input)).toBeCloseTo((12 + 12 + 12 * 4) / 14);
  });

  it("averages only the latest 14 true ranges without Wilder smoothing", () => {
    const input = bars(17);
    input[1] = { ...input[1], high: 150, low: 50 };
    input[16] = { ...input[16], high: 110 };
    expect(calculateChartAtr14(input)).toBeCloseTo((13 * 4 + 12) / 14);
  });

  it.each([
    ["duplicate time", { time: 1_700_000_000 }],
    ["descending time", { time: 1_699_999_999 }],
    ["non-finite time", { time: NaN }],
    ["non-positive time", { time: 0 }],
    ["non-finite open", { open: Infinity }],
    ["non-finite high", { high: NaN }],
    ["non-finite low", { low: -Infinity }],
    ["non-finite close", { close: NaN }],
    ["non-finite volume", { volume: Infinity }],
    ["non-positive price", { low: 0 }],
    ["negative volume", { volume: -1 }],
    ["high below open", { high: 99 }],
    ["low above close", { low: 101 }],
  ] satisfies [string, Partial<Bar>][])("rejects %s", (_, invalid) => {
    const input = bars();
    input[1] = { ...input[1], ...invalid };
    expect(calculateChartAtr14(input)).toBeNull();
  });

  it("validates older bars outside the ATR window", () => {
    const input = bars(30);
    input[0].volume = -1;
    expect(calculateChartAtr14(input)).toBeNull();
  });

  it("returns null for zero ATR", () => {
    const input = bars().map((bar) => ({ ...bar, high: 100, low: 100, volume: 0 }));
    expect(calculateChartAtr14(input)).toBeNull();
  });

  it("returns null if summing finite true ranges overflows", () => {
    const input = bars().map((bar) => ({ ...bar, high: Number.MAX_VALUE, low: 1 }));
    expect(calculateChartAtr14(input)).toBeNull();
  });

  it("accepts readonly bars without mutating them", () => {
    const input = Object.freeze(bars().map((bar) => Object.freeze(bar)));
    expect(calculateChartAtr14(input)).toBe(4);
  });
});
