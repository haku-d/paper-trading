import type { PaeDetectorResult, PaeSession } from "./pae-contracts";
import type { PaeEntryInput } from "./pae-entry-contracts";
import type { PaeExecutionOptions } from "./pae-execution-contracts";
import type { PaeResearchReport, PaeResearchSessionResult, PaeResearchSummary } from "./pae-research-contracts";
import type { PaeVariantSignalResult } from "./pae-signal-contracts";
import type { PaeControlGroup } from "./pae-control-contracts";

export interface PaeRandomOffsetDraw {
  algorithm: "SHA256_REJECTION_BYTES_V1";
  offset: number;
  decisionTime: number;
  selectedBarEndTime: number;
  digestSha256: string;
  block: number;
  byteIndex: number;
}
export interface PaeRandomOffsetResult {
  baseDetection: PaeDetectorResult;
  signal: PaeVariantSignalResult;
  draw: PaeRandomOffsetDraw | null;
  limitation: string | null;
}
export interface PaeStressOpportunity {
  entry: PaeEntryInput;
  baseline: PaeResearchSessionResult;
  quotes: readonly unknown[];
  asOf: number;
}
export type PaeStressScenario = "ENTRY_ZERO_TICKS" | "ENTRY_ONE_TICK" | "ENTRY_TWO_TICKS" | "EXIT_TWO_TICKS";
export interface PaeStressReport {
  scenario: PaeStressScenario;
  entrySlippageTicks: number;
  exitSlippageTicks: number;
  admittedIntents: number;
  executedSessionCount: number;
  status: "NO_EXECUTION" | "INCONCLUSIVE_EXECUTION" | "INCONCLUSIVE_DATA" | "DESCRIPTIVE_EXECUTION";
  frozenIntentsVerified: true;
  sessions: PaeResearchSessionResult[];
  summary: PaeResearchSummary;
}
export interface PaeExperimentReport {
  version: "pae-experiments-report.v1";
  status: "PROVISIONAL_INDEPENDENT_CONTROL_AND_STRESS";
  researchOnly: true;
  executionAuthorized: false;
  promotionEligible: false;
  finalTestEvaluated: false;
  controlsCompleted: false;
  controlSoftwareCompleted: true;
  controls: PaeControlGroup[];
  portfolioStressCompleted: false;
  configurationSha256: string;
  registration: { id: string; registeredAt: number; randomOffsetSeed: string };
  warnings: string[];
  baseline: PaeResearchReport;
  randomOffset: { sessions: Array<{ result: PaeRandomOffsetResult; replay: PaeResearchSessionResult }>; summary: PaeResearchSummary };
  comparison: { bothExecuted: number; baselineOnlyExecuted: number; controlOnlyExecuted: number; neitherExecuted: number };
  cohorts: Array<{ session: PaeSession; cohort: "IMMEDIATE_QUALIFIED" | "DELAYED_ONLY" | "NEITHER_QUALIFIED" | "PENDING" | "DATA_UNAVAILABLE" }>;
  stresses: PaeStressReport[];
}

export type PaeStressOptions = Pick<PaeExecutionOptions, "entrySlippageTicks" | "exitSlippageTicks">;
