import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/market-data/market-data-service", () => ({
  marketDataService: {
    getQuote: vi.fn(),
    getBars: vi.fn(),
    getNews: vi.fn(),
  },
}));

vi.mock("@/lib/trading-engine/persistence", () => ({
  buildTradingEngineHardGateContext: vi.fn(),
  getLatestBarTime: vi.fn(),
  persistTradingEngineAnalysis: vi.fn(),
}));

import { getCompletedDailyBarsForMandate } from "@/lib/trading-engine/shadow-analysis";

function makeDailyBar(date: string, volume = 1_000_000) {
  return {
    time: Date.parse(date) / 1000,
    open: 10,
    high: 11,
    low: 9,
    close: 10,
    volume,
  };
}

describe("shadow analysis daily mandate bars", () => {
  it("excludes the current in-progress daily bar during the regular session", () => {
    const now = new Date("2026-08-31T14:00:00.000Z");
    const bars = Array.from({ length: 20 }, (_, index) =>
      makeDailyBar(`2026-08-${String(index + 11).padStart(2, "0")}T20:00:00.000Z`),
    ).concat(makeDailyBar("2026-08-31T14:00:00.000Z", 25_000));

    const completedBars = getCompletedDailyBarsForMandate(bars, "REGULAR", now);

    expect(completedBars).toHaveLength(20);
    expect(completedBars.at(-1)?.time).toBe(Date.parse("2026-08-30T20:00:00.000Z") / 1000);
  });

  it("also excludes a current daily bar timestamped at UTC midnight", () => {
    const now = new Date("2026-08-31T14:00:00.000Z");
    const bars = [
      makeDailyBar("2026-08-29T20:00:00.000Z"),
      makeDailyBar("2026-08-30T20:00:00.000Z"),
      makeDailyBar("2026-08-31T00:00:00.000Z", 25_000),
    ];

    const completedBars = getCompletedDailyBarsForMandate(bars, "REGULAR", now);

    expect(completedBars.map((bar) => bar.time)).toEqual([
      Date.parse("2026-08-29T20:00:00.000Z") / 1000,
      Date.parse("2026-08-30T20:00:00.000Z") / 1000,
    ]);
  });

  it("keeps the latest daily bar after the active session has ended", () => {
    const now = new Date("2026-08-31T21:00:00.000Z");
    const bars = [makeDailyBar("2026-08-30T20:00:00.000Z"), makeDailyBar("2026-08-31T20:00:00.000Z")];

    const completedBars = getCompletedDailyBarsForMandate(bars, "CLOSED", now);

    expect(completedBars.at(-1)?.time).toBe(Date.parse("2026-08-31T20:00:00.000Z") / 1000);
  });
});
