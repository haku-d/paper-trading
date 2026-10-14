import { describe, expect, it } from "vitest";
import type { PaeYahooReport } from "../pae-yahoo-contracts";
import { formatPaeYahooSummary, summarizePaeYahooReport } from "../pae-yahoo-summary";

function report(overrides: Partial<PaeYahooReport> = {}): PaeYahooReport {
  return {
    version: "pae-yahoo-report.v1",
    status: "PROVISIONAL_YAHOO_CANDLE_REPLAY",
    researchOnly: true,
    executionAuthorized: false,
    promotionEligible: false,
    manualAuditCompleted: false,
    request: { symbols: ["BB.TO"], days: 30, mode: "BOTH", asOf: 1_780_000_000, reconstructionDelaySeconds: 1 },
    warnings: [], snapshots: [], exclusions: [], history: null,
    replay: {
      status: "PROVISIONAL_DETECTOR_REPLAY",
      promotionEligible: false,
      manualAuditCompleted: false,
      schemaVersion: "pae-history.v1",
      datasetSha256: "a".repeat(64),
      specVersion: "pae-v1.2",
      source: {} as never,
      warnings: [],
      configuration: {} as never,
      sessions: [{
        session: { symbol: "BB.TO", sessionDate: "2026-08-17", openTime: 1, closeTime: 2, openingPrice: 10 },
        asOf: 2,
        audit: { issues: [{ code: "INVALID_OHLCV", barIndex: 0, endTime: 2 }] },
        results: {
          IMMEDIATE: { status: "CANCELLED" } as never,
          DELAYED: { status: "BASE_FROZEN" } as never,
        },
        signals: {
          IMMEDIATE: { range: { status: "BASE_UNAVAILABLE" }, breakout: { status: "BASE_UNAVAILABLE" } } as never,
          DELAYED: { range: { status: "SIGNAL_SELECTED" }, breakout: { status: "NO_SIGNAL" } } as never,
        },
      }],
    } as never,
    ...overrides,
  };
}

describe("summarizePaeYahooReport", () => {
  it("returns daily audit, detector and R/B outcomes without source snapshots", () => {
    const summary = summarizePaeYahooReport(report());

    expect(summary).toMatchObject({
      status: "PROVISIONAL_YAHOO_CANDLE_REPLAY",
      executionAuthorized: false,
      sessions: [{
        symbol: "BB.TO",
        sessionDate: "2026-08-17",
        auditStatus: "ISSUES",
        issueCodes: ["INVALID_OHLCV"],
        modes: {
          IMMEDIATE: { detector: "CANCELLED", action: "DATA_BLOCKED", range: "BASE_UNAVAILABLE", breakout: "BASE_UNAVAILABLE" },
          DELAYED: { detector: "BASE_FROZEN", action: "DATA_BLOCKED", range: "SIGNAL_SELECTED", breakout: "NO_SIGNAL" },
        },
      }],
    });
    expect(JSON.stringify(summary)).not.toContain("responseText");
    expect(JSON.stringify(summary)).not.toContain("snapshots");
    const formatted = formatPaeYahooSummary(summary);
    expect(formatted).toContain("PROVISIONAL SIGNALS ONLY; NO ORDERS, FILLS OR P&L");
    expect(formatted).toContain("Exits are NOT_SIMULATED");
    expect(formatted).toContain("2026-08-17 BB.TO ISSUES(1:INVALID_OHLCV)");
    expect(formatted).not.toContain("openingPrice");
  });

  it("reports an entry signal only when the session audit is clean", () => {
    const input = report();
    if (!input.replay) throw new Error("test replay fixture missing");
    input.replay.sessions[0].audit.issues = [];

    expect(summarizePaeYahooReport(input).sessions[0].modes.DELAYED.action).toBe("ENTER_SIGNAL");
  });

  it("summarizes a report with no replay sessions as empty rather than a pass", () => {
    const summary = summarizePaeYahooReport(report({ replay: null }));

    expect(summary.sessions).toEqual([]);
    expect(summary.totalSessions).toBe(0);
    expect(summary.auditIssueCount).toBe(0);
    expect(summary.executionAuthorized).toBe(false);
  });
});
