import { createHash } from "node:crypto";
import { preparePaeResearchHistory } from "./pae-research-history";
import { detectPaeSignals } from "./pae-signals";
import { replayPaeResearchOpportunity } from "./pae-research-opportunity";
import { PaeResearchInputSchema, type PaeResearchInput } from "./pae-research-config";
import { summarizePaeResearch } from "./pae-research-summary";
import type { PaeEntryInput } from "./pae-entry-contracts";
import type { PaeResearchReport, PaeResearchSessionResult } from "./pae-research-contracts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const identity = (symbol: string, date: string) => JSON.stringify([symbol, date]);


/** Independent opportunities only: capital is reset, never compounded or shared across symbols. */
export function replayPaeResearch(raw: unknown): PaeResearchReport {
  const parsed = PaeResearchInputSchema.safeParse(raw);
  if (!parsed.success) throw new Error("Invalid PAE research input");
  return buildPaeResearchReplay(parsed.data).report;
}

/** Trusted parsed input; retain exact prepared snapshots for frozen-intent diagnostics. */
export function buildPaeResearchReplay(input: PaeResearchInput) {
  const preparedEntries = new Map<string, PaeEntryInput>();
  const { dataset, selected, asOf } = preparePaeResearchHistory(input);
  const markets = new Map(input.markets.map(market => [identity(market.symbol, market.sessionDate), market]));
  const sessions: PaeResearchSessionResult[] = selected.map(({ session, bars, audit, priorSessionDates }) => {
    const signals = detectPaeSignals({ session, bars, mode: input.candidate.mode, asOf, history: dataset!.sessions,
      ...(priorSessionDates === undefined ? {} : { priorSessionDates }) });
    const signal = input.candidate.variant === "PAE-R" ? signals.range : signals.breakout;
    const row: PaeResearchSessionResult = { session, asOf, audit, baseDetection: signals.baseDetection,
      signal, stage: "NO_SIGNAL", reason: signal.signal === null ? signal.termination?.reason ?? signal.status : null,
      entry: null, execution: null };
    const id = identity(session.symbol, session.sessionDate);
    const opportunity = replayPaeResearchOpportunity(input, row, markets.get(id));
    if (opportunity.entryInput) preparedEntries.set(id, opportunity.entryInput);
    return opportunity.sessionResult;
  });
  const configuration = { initialCash: input.initialCash, accountId: input.accountId, config: input.config, execution: input.execution };
  const tickRules = selected.map(row => { const market = markets.get(identity(row.session.symbol, row.session.sessionDate));
    return { symbol: row.session.symbol, sessionDate: row.session.sessionDate, tickRule: market?.tickRule ?? null }; });
  const report: PaeResearchReport = { version: "pae-research-report.v1", status: "PROVISIONAL_INDEPENDENT_EVENT_STUDY", researchOnly: true,
    executionAuthorized: false, promotionEligible: false, portfolioReplayCompleted: false, controlsCompleted: false, finalTestEvaluated: false,
    stage: input.stage, candidate: input.candidate, manifest: input.manifest, historySource: dataset?.source ?? null, configuration,
    manifestSha256: hash(input.manifest), configurationSha256: hash({ ...configuration, stage: input.stage, candidate: input.candidate, tickRules }),
    warnings: [...(dataset?.warnings ?? ["NO_HISTORY_BEFORE_EVALUATION_END"]), "INDEPENDENT_CAPITAL_RESET_PER_OPPORTUNITY",
      "DECLARED_MANIFEST_HASHES_AND_REGISTRATION_NOT_VERIFIED", "FINAL_TEST_WITHHELD", "RESEARCH_CONTROLS_NOT_IMPLEMENTED",
      "PORTFOLIO_ARBITRATION_AND_SETTLEMENT_NOT_IMPLEMENTED", "TOP_OF_BOOK_EXECUTION_PROXY",
      "CONSERVATIVE_UTC_SPLIT_CUTOFF", ...(input.manifest.latencyEvidence === "ASSUMED" ? ["UNMEASURED_EXECUTION_LATENCY"] : [])],
    sessions, summary: summarizePaeResearch(sessions) };
  return { report, preparedEntries, history: { dataset, selected, asOf } };
}
