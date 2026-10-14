import type { PaeYahooReport } from "./pae-yahoo-contracts";
import type { PaeDetectorMode, PaeDetectorResult } from "./pae-contracts";
import type { PaeReplayReport } from "./pae-replay-cli";

type ReplaySession = PaeReplayReport["sessions"][number];

export type PaeReplayAction = "ENTER_SIGNAL" | "NO_ENTRY_SIGNAL" | "DATA_BLOCKED" | "INCOMPLETE";

export interface PaeYahooDailySummary {
  symbol: string;
  sessionDate: string;
  auditStatus: "CLEAN" | "ISSUES";
  issueCount: number;
  issueCodes: string[];
  modes: Record<PaeDetectorMode, {
    detector: PaeDetectorResult["status"] | "MISSING";
    action: PaeReplayAction;
    range: string;
    breakout: string;
  }>;
}

export interface PaeYahooReportSummary {
  status: PaeYahooReport["status"];
  executionAuthorized: false;
  promotionEligible: false;
  requestedSymbols: string[];
  requestedDays: number;
  sessionCount: number;
  totalSessions: number;
  auditIssueCount: number;
  exclusionsByReason: Record<string, number>;
  sessions: PaeYahooDailySummary[];
}

function summarizeSession(session: ReplaySession): PaeYahooDailySummary {
  const issues: ReadonlyArray<{ code: string }> = session.audit.issues;
  const summarizeMode = (mode: PaeDetectorMode) => {
    const detector = session.results[mode]?.status ?? "MISSING" as const;
    const range = session.signals[mode]?.range.status ?? "MISSING";
    const breakout = session.signals[mode]?.breakout.status ?? "MISSING";
    const action: PaeReplayAction = issues.length > 0 || detector === "CANCELLED"
      ? "DATA_BLOCKED"
      : range === "SIGNAL_SELECTED" || breakout === "SIGNAL_SELECTED"
        ? "ENTER_SIGNAL"
        : range === "NO_SIGNAL" && breakout === "NO_SIGNAL" || detector === "NO_PRESSURE" || detector === "NO_BASE"
          ? "NO_ENTRY_SIGNAL"
          : "INCOMPLETE";
    return { detector, action, range, breakout };
  };
  return {
    symbol: session.session.symbol,
    sessionDate: session.session.sessionDate,
    auditStatus: issues.length === 0 ? "CLEAN" : "ISSUES",
    issueCount: issues.length,
    issueCodes: [...new Set(issues.map(({ code }) => code))].sort(),
    modes: { IMMEDIATE: summarizeMode("IMMEDIATE"), DELAYED: summarizeMode("DELAYED") },
  };
}

/** Safe, compact diagnostic projection; intentionally omits snapshots, bars, and prices. */
export function summarizePaeYahooReport(report: PaeYahooReport): PaeYahooReportSummary {
  const sessions = (report.replay?.sessions ?? []).map(summarizeSession);
  const exclusionsByReason: Record<string, number> = {};
  for (const { reason } of report.exclusions) {
    exclusionsByReason[reason] = (exclusionsByReason[reason] ?? 0) + 1;
  }
  return {
    status: report.status,
    executionAuthorized: false,
    promotionEligible: false,
    requestedSymbols: [...report.request.symbols],
    requestedDays: report.request.days,
    sessionCount: sessions.length,
    totalSessions: sessions.length,
    auditIssueCount: sessions.reduce((total, session) => total + session.issueCount, 0),
    exclusionsByReason,
    sessions,
  };
}

/** Human-readable session table; never emits candle values or Yahoo payload fields. */
export function formatPaeYahooSummary(summary: PaeYahooReportSummary): string {
  const safe = (value: string) => value.replace(/[^A-Z0-9_.:-]/g, "?");
  const counts = (mode: PaeDetectorMode, field: "detector" | "range" | "breakout") => {
    const values = new Map<string, number>();
    for (const session of summary.sessions) {
      const value = session.modes[mode][field];
      values.set(value, (values.get(value) ?? 0) + 1);
    }
    return [...values].sort(([left], [right]) => left.localeCompare(right))
      .map(([value, count]) => `${safe(value)}=${count}`).join(",") || "none";
  };
  const lines = [
    "PAE YAHOO REPLAY — PROVISIONAL SIGNALS ONLY; NO ORDERS, FILLS OR P&L",
    "ENTER_SIGNAL is a candle signal only. Exits are NOT_SIMULATED without a quote-backed entry/fill stream.",
    `Symbols: ${summary.requestedSymbols.map(safe).join(", ")} | Requested days: ${summary.requestedDays} | Sessions: ${summary.sessionCount} | Audit issues: ${summary.auditIssueCount}`,
    `Exclusions: ${Object.entries(summary.exclusionsByReason).map(([reason, count]) => `${safe(reason)}=${count}`).join(", ") || "none"}`,
    `Detector statuses: IMMEDIATE ${counts("IMMEDIATE", "detector")} | DELAYED ${counts("DELAYED", "detector")}`,
    `Selected signals: IMMEDIATE R=${summary.sessions.filter((s) => s.modes.IMMEDIATE.range === "SIGNAL_SELECTED").length}, B=${summary.sessions.filter((s) => s.modes.IMMEDIATE.breakout === "SIGNAL_SELECTED").length} | DELAYED R=${summary.sessions.filter((s) => s.modes.DELAYED.range === "SIGNAL_SELECTED").length}, B=${summary.sessions.filter((s) => s.modes.DELAYED.breakout === "SIGNAL_SELECTED").length}`,
    "DATE       SYMBOL  AUDIT/ISSUES        IMMEDIATE: ACTION / DETECTOR / R / B    DELAYED: ACTION / DETECTOR / R / B",
  ];
  for (const session of summary.sessions) {
    const issues = session.issueCodes.map((code) => code.replace(/[^A-Z0-9_]/g, "?")).join(",") || "-";
    const immediate = session.modes.IMMEDIATE;
    const delayed = session.modes.DELAYED;
    lines.push(
      `${safe(session.sessionDate)} ${safe(session.symbol)} ${session.auditStatus}(${session.issueCount}:${issues}) ` +
      `${immediate.action} / ${immediate.detector} / ${immediate.range} / ${immediate.breakout} ` +
      `${delayed.action} / ${delayed.detector} / ${delayed.range} / ${delayed.breakout}`,
    );
  }
  return `${lines.join("\n")}\n`;
}
