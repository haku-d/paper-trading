import { isDeepStrictEqual } from "node:util";
import { PaeExecutionInputSchema, simulatePaeExecution } from "./pae-execution";
import { planPaeEntry } from "./pae-entry-planning";
import { preparePaeResearchAdmission } from "./pae-research-admission";
import { summarizePaeResearch } from "./pae-research-summary";
import type { PaeExecutionOptions } from "./pae-execution-contracts";
import type { PaeStressOpportunity, PaeStressReport, PaeStressScenario } from "./pae-experiment-contracts";

const scenarios: readonly [PaeStressScenario, number, number][] = [
  ["ENTRY_ZERO_TICKS", 0, 1], ["ENTRY_ONE_TICK", 1, 1], ["ENTRY_TWO_TICKS", 2, 1], ["EXIT_TWO_TICKS", 1, 2],
];

/** Frozen independent intents only; neither portfolio reoptimization nor a promotion verdict. */
export function runPaeExecutionStresses(
  opportunities: readonly PaeStressOpportunity[], baselineOptions: PaeExecutionOptions,
): PaeStressReport[] {
  if (opportunities.length > 200) throw new RangeError("PAE execution stress is limited to 200 opportunities");
  const options = PaeExecutionInputSchema.shape.options.parse(baselineOptions);
  if (options.entrySlippageTicks !== 1 || options.exitSlippageTicks !== 1) {
    throw new Error("PAE execution stress requires baseline entry and exit slippage of one tick");
  }

  // Validate the entire sample before running any stress; a forged or repeated
  // intent cannot earn verification or inflate execution sample counts.
  const seen = new Set<string>();
  const seenMarkets = new Set<string>();
  let sampleCandidate: string | null = null;
  for (const opportunity of opportunities) {
    const { entry, baseline, quotes, asOf } = opportunity;
    const envelope = PaeExecutionInputSchema.safeParse({ version: "pae-execution.v1", entry, options, quotes, asOf });
    if (!envelope.success || baseline.asOf !== asOf || entry.asOf > asOf || baseline.entry?.status !== "PLANNED" || !baseline.entry.plan ||
      !isDeepStrictEqual(entry.session, baseline.session) || !isDeepStrictEqual(entry.base, baseline.baseDetection.base) ||
      !isDeepStrictEqual(entry.signal, baseline.signal.signal) || entry.mode !== baseline.baseDetection.mode || entry.variant !== baseline.signal.variant) {
      throw new Error("Invalid or mismatched PAE stress intent");
    }
    const candidate = JSON.stringify([entry.mode, entry.variant]);
    if (sampleCandidate !== null && candidate !== sampleCandidate) throw new Error("Mixed PAE stress candidates are unsupported");
    sampleCandidate = candidate;
    // Account labels and alternate signal boundaries do not create independent
    // observations of the same symbol/session/strategy opportunity.
    const market = JSON.stringify([entry.session.symbol, entry.session.sessionDate, entry.mode, entry.variant]);
    if (seenMarkets.has(market)) throw new Error("Duplicate PAE stress market opportunity");
    seenMarkets.add(market);
    if (seen.has(baseline.entry.plan.attemptKey)) throw new Error("Duplicate PAE stress intent");
    seen.add(baseline.entry.plan.attemptKey);
    const preparation = preparePaeResearchAdmission({ ...entry, quotes: [], asOf }, quotes);
    const regenerated = planPaeEntry(entry);
    if (preparation.dataError || preparation.result?.status !== "PLANNED" || !preparation.result.plan ||
      !isDeepStrictEqual(preparation.entryInput, entry) || !isDeepStrictEqual(preparation.result.plan, baseline.entry.plan) ||
      !isDeepStrictEqual(regenerated.plan, baseline.entry.plan)) {
      throw new Error("PAE stress intent does not match the first-quote prepared baseline plan");
    }
  }

  return scenarios.map(([scenario, entrySlippageTicks, exitSlippageTicks]) => {
    const sessions = opportunities.map(({ entry, baseline, quotes, asOf }) => {
      const execution = simulatePaeExecution({ version: "pae-execution.v1", entry, quotes, asOf,
        options: { ...options, entrySlippageTicks, exitSlippageTicks } });
      if (!isDeepStrictEqual(execution.plan, baseline.entry!.plan)) {
        throw new Error("PAE execution stress changed the frozen intent plan");
      }
      const row = structuredClone(baseline);
      Object.freeze(row.entry!.plan);
      return { ...row, execution, reason: execution.reason };
    });
    const summary = summarizePaeResearch(sessions);
    const executedSessionCount = new Set(sessions.filter(row => (row.execution!.ledger?.entryQuantity ?? 0) > 0)
      .map(row => row.session.sessionDate)).size;
    // Sparse execution precedes data flags: absence of capacity is not positive evidence.
    const status: PaeStressReport["status"] = summary.executedTrades === 0 ? "NO_EXECUTION"
      : summary.executedTrades < 30 || executedSessionCount < 20 ? "INCONCLUSIVE_EXECUTION"
      : summary.unresolvedTrades > 0 || summary.dataLimitedSessions > 0 || summary.missingRiskDenominators > 0 ? "INCONCLUSIVE_DATA"
      : "DESCRIPTIVE_EXECUTION";
    return { scenario, entrySlippageTicks, exitSlippageTicks, admittedIntents: opportunities.length,
      executedSessionCount, status, frozenIntentsVerified: true, sessions, summary };
  });
}
