import { preparePaeResearchAdmission, preparePaeControlResearchAdmission } from "./pae-research-admission";
import { simulatePaeExecution, simulatePaeControlExecution } from "./pae-execution";
import type { PaeFrozenBase } from "./pae-contracts";
import type { PaeControlEntryInput, PaeControlSessionResult } from "./pae-control-contracts";
import type { PaeEntryInput } from "./pae-entry-contracts";
import type { PaeResearchInput } from "./pae-research-config";
import type { PaeResearchSessionResult } from "./pae-research-contracts";

/** Shared execution path for baseline/control selectors; caller derives the causal signal. */
export function replayPaeResearchOpportunity(input: PaeResearchInput, row: PaeResearchSessionResult,
  market: PaeResearchInput["markets"][number] | undefined): { sessionResult: PaeResearchSessionResult; entryInput: PaeEntryInput | null } {
  return replayOpportunity(input, row, row.baseDetection.base, market);
}

export function replayPaeControlOpportunity(input: PaeResearchInput, row: PaeControlSessionResult,
  market: PaeResearchInput["markets"][number] | undefined): { sessionResult: PaeControlSessionResult; entryInput: PaeEntryInput | null } {
  return replayOpportunity(input, row, row.control.levels, market, { researchOrigin: row.control.origin, controlVersion: row.control.version });
}

function replayOpportunity<T extends Omit<PaeResearchSessionResult, "baseDetection">>(input: PaeResearchInput, row: T,
  base: PaeFrozenBase | null, market: PaeResearchInput["markets"][number] | undefined,
  origin?: Pick<PaeControlEntryInput, "researchOrigin" | "controlVersion">): { sessionResult: T; entryInput: PaeEntryInput | null } {
  if (!base || !row.signal.signal) return { sessionResult: row, entryInput: null };
  if (!market) return { sessionResult: { ...row, stage: "MARKET_DATA_MISSING", reason: "QUOTE_STREAM_MISSING" }, entryInput: null };
  const signal = row.signal.signal;
  const entry: PaeEntryInput = { session: row.session, mode: input.candidate.mode, variant: input.candidate.variant, base, signal,
    quotes: [], asOf: row.asOf, config: { ...input.config, tickRule: market.tickRule },
    portfolio: { accountId: input.accountId, availableTime: signal.decisionTime, currency: "CAD",
      sessionStartEquity: input.initialCash, markedEquity: input.initialCash, equityHighWater: input.initialCash,
      cashAvailable: input.initialCash, openRisk: "0", grossExposure: "0", dayPnl: "0", openAndPendingPositions: 0,
      symbolAlreadyOpen: false, entryAttemptAlreadyUsed: false, killSwitchActive: false } };
  const admission = origin ? preparePaeControlResearchAdmission({ ...entry, ...origin }, market.quotes)
    : preparePaeResearchAdmission(entry, market.quotes);
  if (admission.dataError) return { sessionResult: { ...row, stage: "ADMISSION_DATA_ERROR", reason: admission.dataError }, entryInput: null };
  const admitted: T = { ...row, entry: admission.result, stage: "ADMISSION", reason: admission.result?.reason ?? null };
  if (!admission.result?.plan) return { sessionResult: admitted, entryInput: null };
  const executionInput = { version: "pae-execution.v1", entry: admission.entryInput,
    quotes: market.quotes, options: input.execution, asOf: row.asOf };
  const execution = origin ? simulatePaeControlExecution(executionInput) : simulatePaeExecution(executionInput);
  return { sessionResult: { ...admitted, stage: "EXECUTION", reason: execution.reason, execution }, entryInput: admission.entryInput };
}
