import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { V2ChartSignalDayReplayInput } from "../v2-chart-signal-day-replay";

const forbidden = vi.hoisted(() => vi.fn(() => { throw new Error("Frozen replay must not access DB or providers"); }));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get: forbidden }) }));
vi.mock("@/lib/market-data/market-data-service", () => ({ marketDataService: new Proxy({}, { get: forbidden }) }));
import { buildV2ChartSignalDayReplay, resolveV2ReplayProfile } from "../v2-chart-signal-day-replay";

const fixture = JSON.parse(readFileSync(resolve(__dirname, "fixtures/v2-replay/bto-2026-10-07-1310.json"), "utf8")) as Pick<
  V2ChartSignalDayReplayInput, "symbol" | "date" | "intradayBars" | "benchmarkBars" | "dailyBars" | "benchmarkDailyBars"
>;

describe("BTO.TO freshly archived completed 13:10 prefix", () => {
  it.each([
    ["v39-research-fixed-2r", 2],
    ["v39-research-fixed-2_25r", 2.25],
  ] as const)("explains the actual rejection without bypasses under %s", (variant, targetR) => {
    const profile = resolveV2ReplayProfile(resolve(__dirname, "../../../trading-profile", `${variant}.json`));
    const result = buildV2ChartSignalDayReplay({ ...structuredClone(fixture), profile, initialBalance: "100000", targetR });
    const row = result.timeline.at(-1)!;
    expect(row.asOf).toBe("2026-10-07T17:10:00.000Z");
    expect(row.signal).toBe("breakout_candidate");
    expect(row.regime?.regime).toBe("NEUTRAL");
    expect(row.decision).toBe("REJECTED");
    expect(row.reasons).toEqual(["SCORE_INELIGIBLE"]);
    expect(row.evidence?.scoreAtrPctPoints).toBeCloseTo(0.1822650139, 10);
    expect(row.evidence?.atrPrice).toBeCloseTo(0.0132142135, 10);
    expect(row.evidence?.referencePrice).toBe(7.25);
    expect(row.evidence?.rewardRisk).toBeGreaterThanOrEqual(targetR);
    expect(row.evidence?.stopBps).toBe(50);
    expect(row.evidence?.regimeGate).toBe("NOT_EVALUATED");
    expect(result.trades).toHaveLength(0);
    expect(result.summary.pendingEntry).toBe(false);
    expect(forbidden).not.toHaveBeenCalled();
  });
});
