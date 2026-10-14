import type { PaeFrozenBase, PaeSession } from "./pae-contracts";
import type { PaeEntryInput } from "./pae-entry-contracts";
import type { PaeResearchSessionResult, PaeResearchSummary } from "./pae-research-contracts";
import type { PaeVariantSignalResult } from "./pae-signal-contracts";

export type PaeResearchControlOrigin = "NO_PRESSURE_SUPPORT" | "ORDINARY_BREAKOUT";
export const PAE_CONTROL_VERSION = "pae-research-controls.v1";

/** Independent research selection, never a fabricated pressure-detector result. */
export interface PaeResearchControlResult {
  version: typeof PAE_CONTROL_VERSION;
  origin: PaeResearchControlOrigin;
  session: PaeSession;
  levels: PaeFrozenBase | null;
  candidates: Array<{ startTime: number; endTime: number; decisionTime: number; precedingBarCount: number; rejections: string[] }>;
  signal: PaeVariantSignalResult;
}

export interface PaeControlEntryInput extends PaeEntryInput {
  researchOrigin: PaeResearchControlOrigin;
  controlVersion: typeof PAE_CONTROL_VERSION;
}

export interface PaeControlSessionResult extends Omit<PaeResearchSessionResult, "baseDetection"> {
  control: PaeResearchControlResult;
}

export type PaeControlSummary = Omit<PaeResearchSummary, "pressureEvents" | "qualifiedBases"> & { qualifiedLevelWindows: number };
export interface PaeControlComparison {
  bothExecuted: number;
  baselineOnlyExecuted: number;
  controlOnlyExecuted: number;
  neitherExecuted: number;
}
export interface PaeControlGroup {
  origin: PaeResearchControlOrigin;
  applicableVariant: "PAE-R" | "PAE-B";
  status: "EVALUATED" | "NOT_APPLICABLE";
  sessions: PaeControlSessionResult[];
  summary: PaeControlSummary | null;
  comparison: PaeControlComparison | null;
}
