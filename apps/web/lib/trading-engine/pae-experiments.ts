import { createHash } from "node:crypto";
import { PAE_DECISION_DELAY_SECONDS, type PaeBar, type PaeDetectorResult } from "./pae-contracts";
import { parsePaeExperimentInput } from "./pae-experiment-config";
import { buildPaeResearchReplay } from "./pae-research";
import { replayPaeResearchOpportunity, replayPaeControlOpportunity } from "./pae-research-opportunity";
import { selectPaeSupportControl } from "./pae-support-control";
import { selectPaeOrdinaryBreakout } from "./pae-breakout-control";
import { PAE_CONTROL_VERSION, type PaeControlGroup, type PaeControlSessionResult, type PaeControlComparison } from "./pae-control-contracts";
import { selectPaeRandomOffset } from "./pae-random-offset";
import { detectPaeBase } from "./pae-detector";
import { runPaeExecutionStresses } from "./pae-execution-stress";
import { summarizePaeResearch, summarizePaeControlResearch } from "./pae-research-summary";
import type { PaeExperimentReport, PaeStressOpportunity } from "./pae-experiment-contracts";
import type { PaeResearchSessionResult } from "./pae-research-contracts";

const id = (symbol: string, date: string) => JSON.stringify([symbol, date]);
const executed = (row: Pick<PaeResearchSessionResult, "execution">) => (row.execution?.ledger?.entryQuantity ?? 0) > 0;

function compareExecutions(baseline: readonly PaeResearchSessionResult[], control: readonly Pick<PaeResearchSessionResult, "execution">[]): PaeControlComparison {
  const comparison = { bothExecuted: 0, baselineOnlyExecuted: 0, controlOnlyExecuted: 0, neitherExecuted: 0 };
  for (const [index, row] of baseline.entries()) {
    const baselineFilled = executed(row), controlFilled = executed(control[index]);
    if (baselineFilled && controlFilled) comparison.bothExecuted++;
    else if (baselineFilled) comparison.baselineOnlyExecuted++;
    else if (controlFilled) comparison.controlOnlyExecuted++;
    else comparison.neitherExecuted++;
  }
  return comparison;
}

function detectorDecisionTime(result: PaeDetectorResult, bars: readonly PaeBar[], pressureEnd: number, asOf: number): number {
  if (result.base) return result.base.decisionTime;
  if (result.candidates.length > 0) return result.candidates[result.candidates.length - 1].decisionTime;
  if (result.status === "NO_PRESSURE") {
    const closure = bars.find(bar => bar.endTime === pressureEnd && Math.max(bar.endTime + PAE_DECISION_DELAY_SECONDS, bar.receivedTime) <= asOf);
    if (closure) return Math.max(closure.endTime + PAE_DECISION_DELAY_SECONDS, closure.receivedTime);
  }
  return asOf;
}

/** Independent causal controls and fixed-intent stresses; no final-test or superiority/promotion verdict. */
export function replayPaeExperiments(raw: unknown): PaeExperimentReport {
  const { baseline: input, registration } = parsePaeExperimentInput(raw);
  const built = buildPaeResearchReplay(input);
  const { dataset, selected, asOf } = built.history;
  const markets = new Map(input.markets.map(market => [id(market.symbol, market.sessionDate), market]));
  const randomSessions = selected.map(({ session, bars, audit, priorSessionDates }) => {
    const result = selectPaeRandomOffset({ session, bars, mode: input.candidate.mode, asOf, history: dataset!.sessions,
      ...(priorSessionDates === undefined ? {} : { priorSessionDates }) }, input.candidate.variant, registration.randomOffsetSeed);
    const row: PaeResearchSessionResult = { session, asOf, audit, baseDetection: result.baseDetection, signal: result.signal,
      stage: "NO_SIGNAL", reason: result.signal.signal === null ? result.limitation ?? result.signal.termination?.reason ?? result.signal.status : null,
      entry: null, execution: null };
    return { result, replay: replayPaeResearchOpportunity(input, row, markets.get(id(session.symbol, session.sessionDate))).sessionResult };
  });
  const comparison = compareExecutions(built.report.sessions, randomSessions.map(row => row.replay));
  const definitions = [
    { origin: "NO_PRESSURE_SUPPORT" as const, applicableVariant: "PAE-R" as const, select: selectPaeSupportControl },
    { origin: "ORDINARY_BREAKOUT" as const, applicableVariant: "PAE-B" as const, select: selectPaeOrdinaryBreakout },
  ];
  const controls: PaeControlGroup[] = definitions.map(({ origin, applicableVariant, select }) => {
    if (input.candidate.variant !== applicableVariant) return { origin, applicableVariant, status: "NOT_APPLICABLE", sessions: [], summary: null, comparison: null };
    const sessions = selected.map(({ session, bars, audit, priorSessionDates }) => {
      const control = select({ session, bars, mode: input.candidate.mode, asOf, history: dataset!.sessions,
        ...(priorSessionDates === undefined ? {} : { priorSessionDates }) });
      const row: PaeControlSessionResult = { session, asOf, audit, control, signal: control.signal, stage: "NO_SIGNAL",
        reason: control.signal.signal === null ? control.signal.termination?.reason ?? control.signal.status : null, entry: null, execution: null };
      return replayPaeControlOpportunity(input, row, markets.get(id(session.symbol, session.sessionDate))).sessionResult;
    });
    return { origin, applicableVariant, status: "EVALUATED", sessions, summary: summarizePaeControlResearch(sessions),
      comparison: compareExecutions(built.report.sessions, sessions) };
  });
  const cohorts: PaeExperimentReport["cohorts"] = selected.map(({ session, bars, audit }) => {
    const immediate = detectPaeBase({ session, bars, mode: "IMMEDIATE", asOf });
    const delayed = detectPaeBase({ session, bars, mode: "DELAYED", asOf });
    const pending = [immediate, delayed].some(result => result.status === "WAITING_FOR_PRESSURE" || result.status === "SEARCHING_BASE");
    const horizon = Math.max(...[immediate, delayed].map(result => detectorDecisionTime(result, bars, session.openTime + 120 * 60, asOf)));
    const relevantAudit = audit.issues.some(issue => {
      const bar = issue.barIndex === null ? undefined : bars[issue.barIndex];
      const available = bar ? Math.max(bar.endTime + PAE_DECISION_DELAY_SECONDS, bar.receivedTime)
        : issue.endTime === null ? asOf : issue.endTime + PAE_DECISION_DELAY_SECONDS;
      return available <= horizon;
    });
    return { session, cohort: relevantAudit ? "DATA_UNAVAILABLE" : immediate.base ? "IMMEDIATE_QUALIFIED" : delayed.base ? "DELAYED_ONLY"
      : [immediate, delayed].some(result => result.status === "CANCELLED") ? "DATA_UNAVAILABLE" : pending ? "PENDING" : "NEITHER_QUALIFIED" };
  });
  const opportunities: PaeStressOpportunity[] = built.report.sessions.flatMap(row => {
    const entry = built.preparedEntries.get(id(row.session.symbol, row.session.sessionDate));
    if (!entry) return [];
    return [{ entry, baseline: row, quotes: markets.get(id(row.session.symbol, row.session.sessionDate))!.quotes, asOf }];
  });
  return { version: "pae-experiments-report.v1", status: "PROVISIONAL_INDEPENDENT_CONTROL_AND_STRESS", researchOnly: true,
    executionAuthorized: false, promotionEligible: false, finalTestEvaluated: false, controlsCompleted: false, controlSoftwareCompleted: true, controls, portfolioStressCompleted: false,
    configurationSha256: createHash("sha256").update(JSON.stringify({ model: "pae-independent-experiments.v1", registration,
      baselineConfigurationSha256: built.report.configurationSha256, baselineManifestSha256: built.report.manifestSha256,
      controlVersion: PAE_CONTROL_VERSION, controls: ["RANDOM_OFFSET", ...definitions.map(({ origin, applicableVariant }) => ({ origin, applicableVariant }))], scenarios: ["ENTRY_ZERO_TICKS", "ENTRY_ONE_TICK", "ENTRY_TWO_TICKS", "EXIT_TWO_TICKS"] })).digest("hex"),
    registration, baseline: built.report, randomOffset: { sessions: randomSessions, summary: summarizePaeResearch(randomSessions.map(row => row.replay)) },
    comparison, cohorts, stresses: runPaeExecutionStresses(opportunities, input.execution),
    warnings: [...built.report.warnings.filter(warning => warning !== "RESEARCH_CONTROLS_NOT_IMPLEMENTED"), "CONTROL_SOFTWARE_COMPLETE_COMPARATIVE_RESEARCH_NOT_VALIDATED", "EXPERIMENT_PREREGISTRATION_DECLARATIONS_NOT_VERIFIED", "RANDOM_OFFSET_IS_A_TIMING_CONTROL_NOT_A_BASE_EXISTENCE_TEST",
      "UNMATCHED_FEASIBILITY_NOT_EVIDENCE_OF_SUPERIORITY",
      "FROZEN_INTENT_STRESSES_ARE_NOT_CAPITAL_CONSTRAINED_PORTFOLIO_CURVES", "STRATIFICATION_BOOTSTRAP_AND_PROMOTION_GATES_NOT_IMPLEMENTED"] };
}
