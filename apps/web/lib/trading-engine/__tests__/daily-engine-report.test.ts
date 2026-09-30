import { describe, expect, it } from "vitest";
import { buildDailyEngineReport } from "../daily-engine-report";

function journal(eventType: string, overrides: Record<string, unknown> = {}) {
  return {
    eventType,
    symbol: null,
    reasonCodes: [],
    payload: {},
    ...overrides,
  };
}

describe("buildDailyEngineReport", () => {
  it("classifies a scanned day with no chart signals as a bad market", () => {
    const report = buildDailyEngineReport({
      sessionDate: "2026-09-30",
      journals: [journal("UNIVERSE_SCANNED", { payload: { count: 10, symbols: ["A.TO", "B.TO"] } })],
      trades: [],
    });

    expect(report.diagnosis).toMatchObject({
      verdict: "BAD_MARKET",
      reasonCodes: ["NO_ACTIONABLE_SIGNALS"],
    });
    expect(report.funnel).toMatchObject({ universeRefreshes: 1, maxRankedCandidates: 10, signalsTriggered: 0, completedTrades: 0 });
  });

  it("classifies missing discovery evidence as an engine or configuration problem", () => {
    const report = buildDailyEngineReport({ sessionDate: "2026-09-30", journals: [], trades: [] });

    expect(report.diagnosis).toMatchObject({
      verdict: "ENGINE_OR_CONFIG_PROBLEM",
      reasonCodes: ["NO_UNIVERSE_SCAN_RECORDED"],
    });
  });

  it("classifies submitted orders without fills as an engine or configuration problem", () => {
    const report = buildDailyEngineReport({
      sessionDate: "2026-09-30",
      journals: [
        journal("UNIVERSE_SCANNED", { payload: { count: 8, symbols: ["A.TO"] } }),
        journal("SIGNAL_TRIGGERED", { symbol: "A.TO" }),
        journal("TRADE_PLANNED", { symbol: "A.TO" }),
        journal("ORDER_SUBMITTED", { symbol: "A.TO" }),
      ],
      trades: [],
    });

    expect(report.diagnosis.reasonCodes).toContain("ORDERS_SUBMITTED_WITHOUT_FILLS");
    expect(report.diagnosis.verdict).toBe("ENGINE_OR_CONFIG_PROBLEM");
  });

  it("classifies mixed legitimate rejections with no plans as a bad market", () => {
    const report = buildDailyEngineReport({
      sessionDate: "2026-09-30",
      journals: [
        journal("UNIVERSE_SCANNED", { payload: { count: 10, symbols: ["A.TO", "B.TO"] } }),
        journal("SIGNAL_TRIGGERED", { symbol: "A.TO" }),
        journal("SIGNAL_TRIGGERED", { symbol: "B.TO" }),
        journal("TRADE_REJECTED", { symbol: "A.TO", reasonCodes: ["PLAN_REWARD_RISK_BELOW_MINIMUM"] }),
        journal("TRADE_REJECTED", { symbol: "B.TO", reasonCodes: ["RISK_OPEN_RISK_LIMIT_EXCEEDED"] }),
      ],
      trades: [],
    });

    expect(report.diagnosis.verdict).toBe("BAD_MARKET");
    expect(report.diagnosis.reasonCodes).toContain("ALL_SIGNALS_REJECTED");
  });

  it("reports active trading and realized P&L when trades completed", () => {
    const report = buildDailyEngineReport({
      sessionDate: "2026-09-30",
      journals: [
        journal("UNIVERSE_SCANNED", { payload: { count: 10, symbols: ["A.TO"] } }),
        journal("SIGNAL_TRIGGERED", { symbol: "A.TO" }),
        journal("TRADE_COMPLETED", { symbol: "A.TO" }),
      ],
      trades: [
        { symbol: "A.TO", realizedPnl: "2.5000" },
        { symbol: "B.TO", realizedPnl: "-1.0000" },
      ],
    });

    expect(report.diagnosis.verdict).toBe("ACTIVE_TRADING_DAY");
    expect(report.performance).toEqual({ completedTrades: 2, winners: 1, losers: 1, realizedPnl: "1.5000" });
  });
});
