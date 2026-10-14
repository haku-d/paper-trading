import type { PaeDetectorMode, PaeDetectorResult, PaeSession } from "./pae-contracts";
import type { PaeEntryResult } from "./pae-entry-contracts";
import type { PaeExecutionResult } from "./pae-execution-contracts";
import type { PaeHistoryAudit, PaeHistoryDataset } from "./pae-history";
import type { PaeResearchInput } from "./pae-research-config";
import type { PaeVariantSignalResult } from "./pae-signal-contracts";

export interface PaeResearchSessionResult {
  session: PaeSession;
  asOf: number;
  audit: PaeHistoryAudit;
  baseDetection: PaeDetectorResult;
  signal: PaeVariantSignalResult;
  stage: "NO_SIGNAL" | "MARKET_DATA_MISSING" | "ADMISSION_DATA_ERROR" | "ADMISSION" | "EXECUTION";
  reason: string | null;
  entry: PaeEntryResult | null;
  execution: PaeExecutionResult | null;
}

/** Descriptive independent opportunities; never a capital-constrained equity curve. */
export interface PaeResearchSummary {
  sessions: number;
  pressureEvents: number;
  qualifiedBases: number;
  selectedSignals: number;
  plannedEntries: number;
  executedTrades: number;
  completedTrades: number;
  unresolvedTrades: number;
  unfilledEntries: number;
  partialEntries: number;
  dataLimitedSessions: number;
  breachedTrades: number;
  completedSessionCount: number;
  wins: number;
  losses: number;
  breakevens: number;
  completedNetPnl: string;
  completedFees: string;
  winRate: string | null;
  meanWin: string | null;
  meanLoss: string | null;
  netExpectancyCad: string | null;
  profitFactor: string | null;
  profitFactorStatus: "DEFINED" | "NO_LOSSES" | "NO_TRADES";
  completedRTrades: number;
  missingRiskDenominators: number;
  netExpectancyR: string | null;
  meanHoldingSeconds: string | null;
  maxLosingStreak: number;
  rejections: Record<string, number>;
  bySymbol: Array<{ symbol: string; completedTrades: number; netPnl: string }>;
}

export interface PaeResearchReport {
  version: "pae-research-report.v1";
  status: "PROVISIONAL_INDEPENDENT_EVENT_STUDY";
  researchOnly: true;
  executionAuthorized: false;
  promotionEligible: false;
  portfolioReplayCompleted: false;
  controlsCompleted: false;
  finalTestEvaluated: false;
  stage: "DEVELOPMENT" | "VALIDATION";
  candidate: { mode: PaeDetectorMode; variant: "PAE-R" | "PAE-B" };
  manifest: PaeResearchInput["manifest"];
  historySource: PaeHistoryDataset["source"] | null;
  configuration: Pick<PaeResearchInput, "initialCash" | "accountId" | "config" | "execution">;
  manifestSha256: string;
  configurationSha256: string;
  warnings: string[];
  sessions: PaeResearchSessionResult[];
  summary: PaeResearchSummary;
}
