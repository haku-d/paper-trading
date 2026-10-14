import type { PaeEntryPortfolio, PaeEntryPolicy } from "./pae-entry-contracts";
import type { PaeExecutionResult } from "./pae-execution-contracts";
import type { PaeResearchReport, PaeResearchSessionResult, PaeResearchSummary } from "./pae-research-contracts";

export interface PaePortfolioSettlement {
  mode: "IMMEDIATE_REUSE" | "DECLARED_RELEASES";
  releases: Array<{ saleSessionDate: string; availableTime: number }>;
}
export interface PaePortfolioSnapshot {
  time: number;
  sessionDate: string | null;
  initialCash: string;
  cash: string;
  cashReserved: string;
  unsettledCash: string;
  cashAvailable: string;
  equity: string | null;
  marksUsable: boolean;
  sessionStartEquity: string | null;
  dayPnl: string | null;
  equityHighWater: string;
  drawdownFraction: string | null;
  maxObservedDrawdownFraction: string;
  openRisk: string;
  grossExposure: string | null;
  openAndPendingPositions: number;
  entriesBlocked: boolean;
  emergencyFlatten: boolean;
  suspended: boolean;
  breaches: string[];
}
export interface PaePortfolioLedgerInput {
  initialCash: string;
  accountId: string;
  policy: PaeEntryPolicy;
  settlement: PaePortfolioSettlement;
}
export interface PaePortfolioLedger {
  updateTrade(id: string, symbol: string, result: PaeExecutionResult): void;
  startSession(sessionDate: string, time: number): void;
  settle(time: number): void;
  suspend(reason: string): void;
  snapshot(time: number): PaePortfolioSnapshot;
  entryPortfolio(symbol: string, time: number, attemptAlreadyUsed: boolean): PaeEntryPortfolio | null;
}
export interface PaePortfolioReport {
  version: "pae-portfolio-report.v1";
  status: "PROVISIONAL_SHARED_ACCOUNT_REPLAY";
  researchOnly: true;
  executionAuthorized: false;
  promotionEligible: false;
  finalTestEvaluated: false;
  controlsCompleted: false;
  stage: PaeResearchReport["stage"];
  candidate: PaeResearchReport["candidate"];
  manifest: PaeResearchReport["manifest"];
  manifestSha256: string;
  configurationSha256: string;
  historySource: PaeResearchReport["historySource"];
  configuration: PaeResearchReport["configuration"];
  settlement: PaePortfolioSettlement;
  warnings: string[];
  sessions: PaeResearchSessionResult[];
  summary: PaeResearchSummary;
  account: PaePortfolioSnapshot;
  equitySeries: PaePortfolioSnapshot[];
  actions: Array<{ type: string; time: number; reason: string; symbol: string | null }>;
}
