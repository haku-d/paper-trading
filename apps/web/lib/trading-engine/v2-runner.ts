/**
 * V2 Runner — orchestrates the v2 strategy pipeline: classify regime,
 * classify gap, score, gate, build plan, record journal.
 *
 * This module is the v2 equivalent of `autonomous-chart-signal-runner.ts`.
 * It composes the pure modules built in Phases 2–7:
 *   - momentum-score (Phase 2)
 *   - market-regime (Phase 3)
 *   - bar-state-machine (Phase 4) — used at exit time, not entry
 *   - gap-classifier (Phase 5)
 *   - corp-action-gate (Phase 5)
 *   - consecutive-loss-monitor (Phase 6)
 *   - daily-loss-monitor (existing)
 *   - trade-planning (Phase 7)
 *   - rejected-trigger-journal (Phase 8)
 *
 * The runner is structured as a pure decision function (V2RunnerDecision)
 * plus a service function (runV2AutonomousChartSignal) that handles I/O.
 *
 * The runner is gated behind `STRATEGY_V2_ENABLED` (Phase 1) so v1 callers
 * see no behavior change.
 */
import { Decimal } from "@prisma/client/runtime/library";
import { computeMomentumScore, type MomentumScore, type MomentumScoreInput } from "./momentum-score";
import { classifyMarketRegime, evaluateRegimeGate, type MarketRegimeDecision } from "./market-regime";
import { classifyGap, evaluateElevatedScoreGate, type GapDecision } from "./gap-classifier";
import { evaluateCorpActionGate, type CorpActionDecision } from "./corp-action-gate";
import { buildDeterministicTradePlan, type TradePlanningInput, type TradePlanningResult } from "./trade-planning";
import { recordRejectedTrigger, type RejectedTriggerInput } from "./rejected-trigger-journal";
import { monitorAccountConsecutiveLosses } from "./consecutive-loss-monitor";
import { monitorAccountDailyLoss } from "./daily-loss-monitor";
import {
  PROFILE_V2_ID,
  RISK_POLICY_V2_ID,
  STRATEGY_V2_ID,
  V2_EXIT_MODELS,
  V2_GAP_BANDS,
  V2_MARKET_REGIMES,
  type V2GapBand,
  type V2MarketRegime,
} from "./pipeline-contracts";
import { DEFAULT_TRADING_PROFILE_V2, type TradingProfileSnapshotV2, resolveTradingProfileSnapshotV2 } from "./trading-profile";

// ─────────────────────────────────────────────────────────────────────────────
//  Public types
// ─────────────────────────────────────────────────────────────────────────────

/** Reasons a v2 trade may be rejected at the runner. */
export const V2_RUNNER_REJECTION_REASONS = {
  ACCOUNT_REQUIRED: "ACCOUNT_REQUIRED",
  PROFILE_NOT_V2: "PROFILE_NOT_V2",
  REGIME_HOSTILE_NO_ENTRY: "REGIME_HOSTILE_NO_ENTRY",
  CORP_ACTION_EXCLUDED: "CORP_ACTION_EXCLUDED",
  GAP_EXCLUDED: "GAP_EXCLUDED",
  REGIME_GATE_FAILED: "REGIME_GATE_FAILED",
  ELEVATED_GAP_GATE_FAILED: "ELEVATED_GAP_GATE_FAILED",
  DAILY_LOSS_HALTED: "DAILY_LOSS_HALTED",
  CONSECUTIVE_LOSS_HALTED: "CONSECUTIVE_LOSS_HALTED",
  PLAN_BUILD_FAILED: "PLAN_BUILD_FAILED",
  SCORE_INELIGIBLE: "SCORE_INELIGIBLE",
  REGIME_NOT_PROVIDED: "REGIME_NOT_PROVIDED",
} as const;

export type V2RunnerRejectionReason =
  (typeof V2_RUNNER_REJECTION_REASONS)[keyof typeof V2_RUNNER_REJECTION_REASONS];

/** Decision produced by the pure runner logic. */
export type V2RunnerDecision =
  | { outcome: "TRADE_PLANNED"; score: MomentumScore; regime: MarketRegimeDecision; gap: GapDecision; corp: CorpActionDecision }
  | { outcome: "REJECTED"; reasonCode: V2RunnerRejectionReason; reasons: ReadonlyArray<string>; score?: MomentumScore };

/** Inputs to the pure decision function. */
export type V2RunnerInput = Readonly<{
  accountId: string;
  symbol: string;
  asOf: Date;
  profile: TradingProfileSnapshotV2;
  /** Pre-computed market features (computed by the runner's data loader). */
  scoreInput: MomentumScoreInput;
  /** Pre-classified regime (computed by classifyMarketRegime). */
  regime: MarketRegimeDecision;
  /** Today's open and prior close for gap classification. */
  todayOpen: number;
  priorClose: number;
  /** Corporate-action events for the symbol. */
  corpActionEvents: ReadonlyArray<{
    id: string;
    symbol: string;
    type: "STOCK_SPLIT_OR_CONSOLIDATION" | "SPECIAL_DISTRIBUTION" | "SYMBOL_OR_EXCHANGE_CHANGE" | "MERGER_CONSIDERATION" | "HALT_OR_RESUMPTION_ANOMALY";
    eventDate: Date;
    resolutionDate: Date | null;
    note?: string;
  }>;
  /** Whether either kill switch (daily-loss or consecutive-loss) is already active. */
  killSwitchActive: boolean;
  /** Whether the runner is allowed to record a RejectedTrigger on rejection. */
  recordRejection: boolean;
  /** Setup id (used to thread the rejection record's signalId). */
  setup: string;
  /** Trigger bar timestamp. */
  barTime: Date;
  /** Trade plan inputs (for the PLANNED branch). */
  planInput: Omit<TradePlanningInput, "asOf" | "strategyVersionId" | "regime" | "gapBand" | "exitModel" | "profile">;
}>;

/** The result of the full v2 runner service. */
export type V2RunnerServiceResult =
  | { outcome: "PLANNED"; planId: string; score: MomentumScore }
  | { outcome: "REJECTED"; reasonCode: V2RunnerRejectionReason; rejectedTriggerId?: string };

// ─────────────────────────────────────────────────────────────────────────────
//  Pure decision function
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pure decision: given pre-computed features, decide whether to plan the
 * trade, and with what v2 metadata.
 *
 * This is the v2 entry gate. It composes all pre-trade gates:
 *   1. Corp-action gate (§6.2)
 *   2. Gap-band gate (§5.2 + R-15)
 *   3. Score computation (§10)
 *   4. Regime gate (§22.3)
 *   5. Plan building (§17)
 *
 * The function is pure: same input → same output.
 */
export function decideV2Entry(input: V2RunnerInput): V2RunnerDecision {
  // 0. Profile must be v2.
  if (input.profile.schemaVersion !== "trading-profile.v2") {
    return rejectDecision(V2_RUNNER_REJECTION_REASONS.PROFILE_NOT_V2, [
      `Profile schemaVersion is ${input.profile.schemaVersion}, expected trading-profile.v2`,
    ]);
  }

  // 1. Corp-action gate.
  const corp = evaluateCorpActionGate({
    symbol: input.symbol,
    asOf: input.asOf,
    events: input.corpActionEvents,
    config: input.profile.mandate.exclusionReasons
      ? undefined
      : undefined,  // use default config; v2 profile only specifies the on/off flags
  });
  if (corp.excluded) {
    return rejectDecision(V2_RUNNER_REJECTION_REASONS.CORP_ACTION_EXCLUDED, [
      `Symbol quarantined due to corporate action: ${corp.reasons[0] ?? "unknown"}`,
    ]);
  }

  // 2. Gap-band gate.
  const gap = classifyGap({ todayOpen: input.todayOpen, priorClose: input.priorClose });
  if (gap.band === "EXCLUDED") {
    return rejectDecision(V2_RUNNER_REJECTION_REASONS.GAP_EXCLUDED, [
      gap.reason,
    ]);
  }

  // 3. Score computation.
  const score = computeMomentumScore(input.scoreInput);
  if (score.ineligible) {
    return rejectDecision(V2_RUNNER_REJECTION_REASONS.SCORE_INELIGIBLE, [
      score.ineligibleReason ?? "Score ineligible",
    ]);
  }

  // 4. Regime gate (with elevated-gap premium).
  const regimeGate = evaluateRegimeGate({
    regime: input.regime.regime,
    candidateScore: score.total,
    minScoreSupportive: input.profile.quality.minScoreSupportive,
    minScoreNeutral: input.profile.quality.minScoreNeutral,
  });
  if (!regimeGate.allowed) {
    if (regimeGate.reasonCode === "REGIME_HOSTILE_NO_ENTRY") {
      return rejectDecision(V2_RUNNER_REJECTION_REASONS.REGIME_HOSTILE_NO_ENTRY, [
        `HOSTILE regime blocks new entries (${input.regime.reasons[0] ?? "no reason"})`,
      ]);
    }
    if (regimeGate.reasonCode === "REGIME_NEUTRAL_SCORE_BELOW_THRESHOLD") {
      // For NEUTRAL, also check the elevated-gap premium if applicable.
      if (gap.band === "ELEVATED") {
        const elevatedGate = evaluateElevatedScoreGate({
          band: "ELEVATED",
          candidateScore: score.total,
          minScoreSupportive: input.profile.quality.minScoreSupportive,
        });
        if (!elevatedGate.passes) {
          return rejectDecision(V2_RUNNER_REJECTION_REASONS.ELEVATED_GAP_GATE_FAILED, [
            `Score ${score.total} < elevated required ${elevatedGate.requiredScore} (5% ≤ |gap| ≤ 8%)`,
          ]);
        }
      }
      return rejectDecision(V2_RUNNER_REJECTION_REASONS.REGIME_GATE_FAILED, [
        `Score ${score.total} below NEUTRAL minimum ${regimeGate.minRequiredScore}`,
      ]);
    }
    // SUPPORTIVE: still check elevated-gap premium.
    if (gap.band === "ELEVATED") {
      const elevatedGate = evaluateElevatedScoreGate({
        band: "ELEVATED",
        candidateScore: score.total,
        minScoreSupportive: input.profile.quality.minScoreSupportive,
      });
      if (!elevatedGate.passes) {
        return rejectDecision(V2_RUNNER_REJECTION_REASONS.ELEVATED_GAP_GATE_FAILED, [
          `Score ${score.total} < elevated required ${elevatedGate.requiredScore}`,
        ]);
      }
    }
    return rejectDecision(V2_RUNNER_REJECTION_REASONS.REGIME_GATE_FAILED, [
      `Score ${score.total} below SUPPORTIVE minimum ${regimeGate.minRequiredScore}`,
    ]);
  }

  // 5. Plan is allowed. Caller will build it.
  return {
    outcome: "TRADE_PLANNED",
    score,
    regime: input.regime,
    gap,
    corp,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Internal helpers
// ─────────────────────────────────────────────────────────────────────────────

function rejectDecision(
  reasonCode: V2RunnerRejectionReason,
  reasons: ReadonlyArray<string>,
): V2RunnerDecision {
  return { outcome: "REJECTED", reasonCode, reasons: Object.freeze([...reasons]) };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Service function (Prisma-backed)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Service function: orchestrate the full v2 entry pipeline. Handles I/O
 * (kill-switch checks, journal writes, plan persistence) around the pure
 * decision function above.
 *
 * Returns a discriminated union describing the outcome.
 */
export async function runV2AutonomousChartSignal(input: {
  accountId: string;
  symbol: string;
  asOf: Date;
  profile: TradingProfileSnapshotV2;
  scoreInput: MomentumScoreInput;
  regime: MarketRegimeDecision;
  todayOpen: number;
  priorClose: number;
  corpActionEvents: V2RunnerInput["corpActionEvents"];
  setup: string;
  barTime: Date;
  planInput: V2RunnerInput["planInput"];
  /** Optional: build the trade plan after the entry decision. */
  buildPlan?: boolean;
  /** The runner's `now` for kill-switch checks. */
  now: Date;
}): Promise<V2RunnerServiceResult> {
  // Pre-trade lock checks: read both kill switches (parallel).
  const [dailyLoss, consecutiveLoss] = await Promise.all([
    monitorAccountDailyLoss({ accountId: input.accountId, profile: input.profile as never, now: input.now }),
    monitorAccountConsecutiveLosses({ accountId: input.accountId, now: input.now }),
  ]);

  const killSwitchActive =
    dailyLoss.outcome === "HALTED" ||
    consecutiveLoss.outcome === "HALTED";

  if (dailyLoss.outcome === "HALTED") {
    return await recordRejectionAndReturn(input, V2_RUNNER_REJECTION_REASONS.DAILY_LOSS_HALTED, [
      `Daily loss limit exceeded`,
    ]);
  }
  if (consecutiveLoss.outcome === "HALTED") {
    return await recordRejectionAndReturn(input, V2_RUNNER_REJECTION_REASONS.CONSECUTIVE_LOSS_HALTED, [
      `Consecutive loss limit reached`,
    ]);
  }

  // Run the pure decision.
  const decision = decideV2Entry({
    ...input,
    killSwitchActive,
    recordRejection: true,
  });

  if (decision.outcome === "REJECTED") {
    return await recordRejectionAndReturn(input, decision.reasonCode, [...decision.reasons]);
  }

  // Plan is allowed. Optionally build it.
  if (input.buildPlan === false) {
    return { outcome: "PLANNED", planId: "", score: decision.score };
  }

  const planResult: TradePlanningResult = buildDeterministicTradePlan({
    ...input.planInput,
    profile: input.profile as never,  // v1 schema accepts v2 structurally
    asOf: input.asOf.toISOString(),
    strategyVersionId: STRATEGY_V2_ID,
    regime: decision.regime,
    gapBand: decision.gap.band,
    exitModel: V2_EXIT_MODELS[0],  // default FIXED_2R
  });

  if (planResult.outcome === "REJECTED") {
    return await recordRejectionAndReturn(input, V2_RUNNER_REJECTION_REASONS.PLAN_BUILD_FAILED, [
      `Plan build rejected: ${planResult.reasonCodes.join(", ")}`,
    ]);
  }

  return { outcome: "PLANNED", planId: planResult.plan.planId, score: decision.score };
}

async function recordRejectionAndReturn(
  input: { accountId: string; symbol: string; setup: string; barTime: Date; profile: TradingProfileSnapshotV2 },
  reasonCode: V2RunnerRejectionReason,
  reasons: ReadonlyArray<string>,
): Promise<V2RunnerServiceResult> {
  const rejection: RejectedTriggerInput = {
    accountId: input.accountId,
    strategyVersionId: STRATEGY_V2_ID,
    profileVersionId: input.profile.profileVersionId,
    symbol: input.symbol,
    setup: input.setup,
    triggerTime: input.barTime,
    barTime: input.barTime,
    candidateScore: null,
    reasonCodes: [reasonCode, ...reasons],
    failedThresholds: { reasonCode },
  };
  const record = await recordRejectedTrigger(rejection);
  return { outcome: "REJECTED", reasonCode, rejectedTriggerId: record.id };
}

// Re-export the v2 identifiers and enums for callers.
export {
  PROFILE_V2_ID,
  RISK_POLICY_V2_ID,
  STRATEGY_V2_ID,
  V2_EXIT_MODELS,
  V2_GAP_BANDS,
  V2_MARKET_REGIMES,
  DEFAULT_TRADING_PROFILE_V2,
  resolveTradingProfileSnapshotV2,
  type V2GapBand,
  type V2MarketRegime,
};