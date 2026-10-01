import { describe, expect, it } from "vitest";
import type { Bar } from "@/lib/market-data/types";
import { DEFAULT_TRADING_PROFILE } from "../trading-profile";
import { evaluateChartDailyLiquidity } from "../chart-daily-liquidity";

const asOf = new Date("2026-01-15T15:05:00Z");
function dailyBars(count = 20, volume = 1_000_000): Bar[] {
  return Array.from({ length: count }, (_, index) => ({ time: asOf.getTime() / 1000 - (count - index) * 86_400, open: 10, high: 11, low: 9, close: 10, volume }));
}
const input = { asOf, profile: DEFAULT_TRADING_PROFILE };

describe("evaluateChartDailyLiquidity", () => {
  it.each([{ dailyBars: undefined }, { dailyBars: [] as Bar[] }])("rejects missing daily history %j", ({ dailyBars }) => {
    expect(evaluateChartDailyLiquidity({ ...input, dailyBars }).reasons).toEqual(["DAILY_HISTORY_UNAVAILABLE"]);
  });
  it("does not calculate liquidity from an insufficient window or one huge bar", () => {
    const result = evaluateChartDailyLiquidity({ ...input, dailyBars: dailyBars(1, 100_000_000) });
    expect(result).toMatchObject({ passed: false, reasons: ["INSUFFICIENT_DAILY_BARS"], evidence: { advShares: null, medianDollarVolumeCad: null, requiredCount: 20, windowCount: 0 } });
  });
  it("requires history even with zero thresholds", () => {
    const profile = { ...input.profile, mandate: { ...input.profile.mandate, minAdv20Shares: 0, minMedianDollarVolumeCad: 0 } };
    expect(evaluateChartDailyLiquidity({ ...input, profile }).passed).toBe(false);
  });
  it("uses only the latest configured window", () => {
    const bars = [...dailyBars(22)].map((bar, index) => ({ ...bar, volume: index < 20 ? 1 : 1_000_000 }));
    const result = evaluateChartDailyLiquidity({ ...input, dailyBars: bars, profile: { ...input.profile, mandate: { ...input.profile.mandate, requiredDailyBars: 2 } } });
    expect(result).toMatchObject({ passed: true, evidence: { historyCount: 22, completedHistoryCount: 22, windowCount: 2, advShares: 1_000_000, medianDollarVolumeCad: 10_000_000 } });
  });
  it.each([[500_000 - 1, false], [500_000, true], [500_000 + 1, true]])("enforces the median dollar-volume boundary at %i shares", (volume, passed) => {
    expect(evaluateChartDailyLiquidity({ ...input, dailyBars: dailyBars(20, volume) }).passed).toBe(passed);
  });
  it.each([[300_000 - 1, false], [300_000, true], [300_000 + 1, true]])("enforces ADV boundary at %i shares", (volume, passed) => {
    const profile = { ...input.profile, mandate: { ...input.profile.mandate, minMedianDollarVolumeCad: 0 } };
    expect(evaluateChartDailyLiquidity({ ...input, profile, dailyBars: dailyBars(20, volume) }).passed).toBe(passed);
  });
  it("calculates even and odd medians, not average dollars", () => {
    for (const [volumes, median] of [[[1, 2, 8], 20], [[1, 2, 8, 100], 50]] as const) {
      const profile = { ...input.profile, mandate: { ...input.profile.mandate, requiredDailyBars: volumes.length } };
      const bars = dailyBars(volumes.length).map((bar, index) => ({ ...bar, volume: volumes[index] }));
      expect(evaluateChartDailyLiquidity({ ...input, profile, dailyBars: bars }).evidence.medianDollarVolumeCad).toBe(median);
    }
  });
  it("does not let one high-volume day rescue a low median", () => {
    const bars = dailyBars(20, 1);
    bars[19].volume = 100_000_000;
    const result = evaluateChartDailyLiquidity({ ...input, dailyBars: bars });
    expect(result.reasons).toEqual(["LIQUIDITY_BELOW_DOLLAR_VOLUME"]);
    expect(result.evidence.advShares).toBeGreaterThan(300_000);
  });
  it("excludes unfinished/current and future trading dates", () => {
    const bars = [...dailyBars(19), ...[0, 1].map((offset) => ({ ...dailyBars(1)[0], time: asOf.getTime() / 1000 + offset * 86_400, volume: 100_000_000 }))];
    expect(evaluateChartDailyLiquidity({ ...input, dailyBars: bars })).toMatchObject({ passed: false, evidence: { historyCount: 21, completedHistoryCount: 19, advShares: null } });
  });
  it("interprets session dates in Toronto rather than UTC", () => {
    const profile = { ...input.profile, mandate: { ...input.profile.mandate, requiredDailyBars: 1 } };
    const bar = { ...dailyBars(1)[0], time: Date.parse("2026-01-15T01:00:00Z") / 1000 }; // January 14 Toronto
    expect(evaluateChartDailyLiquidity({ ...input, profile, dailyBars: [bar] }).passed).toBe(true);
  });
  it("rejects multiple timestamps on one Toronto date instead of counting them as daily history", () => {
    const bars = dailyBars().map((bar, index) => ({ ...bar, time: asOf.getTime() / 1000 - 86_400 + index * 120 }));
    expect(evaluateChartDailyLiquidity({ ...input, dailyBars: bars })).toMatchObject({ passed: false, reasons: ["DAILY_BARS_INVALID"], evidence: { completedHistoryCount: 0, advShares: null } });
  });

  it("rejects duplicate, unordered, malformed, and unrepresentable timestamps", () => {
    const bars = dailyBars();
    for (const history of [[...bars, bars[19]], [...bars].reverse(), bars.map((bar, index) => index === 0 ? { ...bar, volume: -1 } : bar), bars.map((bar, index) => index === 19 ? { ...bar, time: Number.MAX_VALUE } : bar)]) {
      expect(evaluateChartDailyLiquidity({ ...input, dailyBars: history }).reasons).toEqual(["DAILY_BARS_INVALID"]);
    }
  });
  it("fails closed on non-finite dollar-volume calculations", () => {
    const bars = dailyBars().map((bar) => ({ ...bar, open: Number.MAX_VALUE, high: Number.MAX_VALUE, low: Number.MAX_VALUE, close: Number.MAX_VALUE }));
    expect(evaluateChartDailyLiquidity({ ...input, dailyBars: bars })).toMatchObject({ passed: false, reasons: ["LIQUIDITY_BELOW_DOLLAR_VOLUME"], evidence: { medianDollarVolumeCad: null } });
  });
});
