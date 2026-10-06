import { Decimal } from "@prisma/client/runtime/library";
import { z } from "zod";
import {
  MarketRegimeContractSchema,
  PLAN_CONTRACT_VERSION,
  PLANNING_REJECTION_REASON_CODES,
  SetupSignalContractSchema,
  TradePlanContract,
  TradePlanContractSchema,
  V2_EXIT_MODELS,
  V2_GAP_BANDS,
} from "./pipeline-contracts";
import { RiskDecisionSchema } from "./risk-policy";
import { TradingProfileSnapshotSchema } from "./trading-profile";
import { getXtseSession } from "./xtse-calendar";
import { nextBarBoundaryClose } from "./observation-window";

const decimalString = z.string().regex(/^\d+(?:\.\d+)?$/, "Expected a non-negative decimal string");
const positiveDecimalString = decimalString.refine((value) => new Decimal(value).gt(0), "Expected a positive decimal string");

export type PlanningRejectionReasonCode = typeof PLANNING_REJECTION_REASON_CODES[keyof typeof PLANNING_REJECTION_REASON_CODES];

export const TradePlanningInputSchema = z.object({
  signal: SetupSignalContractSchema.refine((signal) => signal.state === "TRIGGERED", "Trade planning requires a triggered setup signal"),
  qualityDecisionId: z.string().min(1),
  riskDecision: RiskDecisionSchema,
  profile: TradingProfileSnapshotSchema,
  asOf: z.string().datetime(),
  /**
   * v2 strategy-version identifier (e.g., `TSX_SHORT_DURATION_MOMENTUM.v2`).
   * Required by the v2 trade plan contract. The caller (runner) supplies this
   * from the active StrategyVersion row.
   */
  strategyVersionId: z.string().min(1),
  /**
   * v2 market regime at plan creation time. If omitted, defaults to NEUTRAL
   * with a "REGIME_NOT_PROVIDED" note. Callers in v2 should always supply
   * the classified regime.
   */
  regime: MarketRegimeContractSchema.optional(),
  /**
   * v2 gap band at trigger time. If omitted, defaults to NORMAL.
   */
  gapBand: z.enum(V2_GAP_BANDS).default("NORMAL"),
  /**
   * v2 exit model. Defaults to FIXED_2R (the v2 baseline). Model P
   * (PARTIAL_RUNNER) requires explicit opt-in.
   */
  exitModel: z.enum(V2_EXIT_MODELS).default("FIXED_2R"),
  market: z.object({
    currentPrice: positiveDecimalString,
  }).strict(),
  execution: z.object({
    tickSize: positiveDecimalString.default("0.01"),
    lotSize: z.number().int().positive().default(1),
    entryLimitPrice: positiveDecimalString.optional(),
  }).strict().default({ tickSize: "0.01", lotSize: 1 }),
  existingPlan: z.object({
    quantity: positiveDecimalString,
    structuralStopPrice: positiveDecimalString,
  }).strict().optional(),
}).strict();

export type TradePlanningInput = z.infer<typeof TradePlanningInputSchema>;

export type TradePlanningResult =
  | { outcome: "PLANNED"; plan: TradePlanContract }
  | { outcome: "REJECTED"; reasonCodes: PlanningRejectionReasonCode[] };

function decimal(value: string | number): Decimal {
  return new Decimal(value);
}

function addReason(reasons: Set<PlanningRejectionReasonCode>, reason: PlanningRejectionReasonCode): void {
  reasons.add(reason);
}

function normalizePriceDown(price: Decimal, tickSize: Decimal): Decimal {
  return price.div(tickSize).floor().mul(tickSize);
}

function normalizePriceUp(price: Decimal, tickSize: Decimal): Decimal {
  return price.div(tickSize).ceil().mul(tickSize);
}

function normalizeQuantityDown(quantity: Decimal, lotSize: number): Decimal {
  return quantity.div(lotSize).floor().mul(lotSize);
}

function formatPrice(value: Decimal): string {
  return value.toDecimalPlaces(4, Decimal.ROUND_DOWN).toFixed(4);
}

function formatQuantity(value: Decimal): string {
  return value.toFixed(0);
}

function stablePart(value: string): string {
  return value.replace(/[^A-Za-z0-9_.:-]/g, "_");
}

function buildPlanId(input: {
  signalId: string;
  qualityDecisionId: string;
  policyVersionId: string;
  quantity: string;
  entryLimit: string;
  stop: string;
  target: string;
}): string {
  return [
    "plan",
    input.signalId,
    input.qualityDecisionId,
    input.policyVersionId,
    input.quantity,
    input.entryLimit,
    input.stop,
    input.target,
  ].map(stablePart).join(":");
}

function reject(reasonCodes: Set<PlanningRejectionReasonCode>): TradePlanningResult {
  return { outcome: "REJECTED", reasonCodes: [...reasonCodes].sort() };
}

export function buildDeterministicTradePlan(input: TradePlanningInput | unknown): TradePlanningResult {
  const parsed = TradePlanningInputSchema.safeParse(input);
  if (!parsed.success) {
    return { outcome: "REJECTED", reasonCodes: [PLANNING_REJECTION_REASON_CODES.invalidEntryStopTarget] };
  }

  const snapshot = parsed.data;
  const reasons = new Set<PlanningRejectionReasonCode>();
  const { signal, riskDecision, profile, execution } = snapshot;

  if (riskDecision.outcome !== "APPROVE") {
    addReason(reasons, PLANNING_REJECTION_REASON_CODES.riskDecisionNotApproved);
    return reject(reasons);
  }

  const asOf = new Date(snapshot.asOf);
  if (new Date(riskDecision.expiresAt).getTime() <= asOf.getTime()) {
    addReason(reasons, PLANNING_REJECTION_REASON_CODES.riskDecisionExpired);
  }

  if (signal.profileVersionId !== profile.profileVersionId || riskDecision.profileVersionId !== profile.profileVersionId) {
    addReason(reasons, PLANNING_REJECTION_REASON_CODES.invalidEntryStopTarget);
  }

  const tickSize = decimal(execution.tickSize);
  if (tickSize.lte(0)) {
    addReason(reasons, PLANNING_REJECTION_REASON_CODES.tickOrLotInvalid);
  }

  const rawEntryLimit = decimal(execution.entryLimitPrice ?? signal.triggerPrice);
  const rawStop = decimal(signal.invalidationPrice);
  const rawTarget = decimal(signal.targetPrice);
  const currentPrice = decimal(snapshot.market.currentPrice);

  const entryLimit = normalizePriceDown(rawEntryLimit, tickSize);
  const protectiveStop = normalizePriceUp(rawStop, tickSize);
  const target = normalizePriceDown(rawTarget, tickSize);
  const quantity = normalizeQuantityDown(decimal(riskDecision.approvedQty), execution.lotSize);

  if (execution.lotSize <= 0 || quantity.lte(0)) {
    addReason(reasons, PLANNING_REJECTION_REASON_CODES.tickOrLotInvalid);
  }

  if (entryLimit.lte(0) || protectiveStop.lte(0) || target.lte(0) || protectiveStop.gte(entryLimit) || target.lte(entryLimit)) {
    addReason(reasons, PLANNING_REJECTION_REASON_CODES.invalidEntryStopTarget);
  }

  if (currentPrice.gt(entryLimit)) {
    addReason(reasons, PLANNING_REJECTION_REASON_CODES.gapThroughLimitEntry);
  }

  if (snapshot.existingPlan) {
    if (quantity.gt(decimal(snapshot.existingPlan.quantity))) {
      addReason(reasons, PLANNING_REJECTION_REASON_CODES.quantityWouldIncrease);
    }
    if (protectiveStop.lt(decimal(snapshot.existingPlan.structuralStopPrice))) {
      addReason(reasons, PLANNING_REJECTION_REASON_CODES.stopWouldWiden);
    }
  }

  if (entryLimit.gt(0) && protectiveStop.lt(entryLimit) && target.gt(entryLimit)) {
    const rewardRisk = target.minus(entryLimit).div(entryLimit.minus(protectiveStop));
    const reward = target.minus(entryLimit);
    const risk = entryLimit.minus(protectiveStop);
    if (rewardRisk.lt(profile.quality.minRewardRisk)) {
      addReason(reasons, PLANNING_REJECTION_REASON_CODES.rewardRiskBelowMinimum);
    }
    // Absolute minimum in bps (relative to entry) guards against minimum-tick brackets
    // (e.g. 1-tick risk / 2-tick reward on tickSize=0.01) where the ratio gate above is
    // satisfied but the bracket is too tight to be tradeable.
    if (reward.lt(entryLimit.mul(profile.quality.minRewardBps).div(10_000))) {
      addReason(reasons, PLANNING_REJECTION_REASON_CODES.rewardCentsBelowMinimum);
    }
    if (risk.lt(entryLimit.mul(profile.quality.minStopBps).div(10_000))) {
      addReason(reasons, PLANNING_REJECTION_REASON_CODES.stopCentsBelowMinimum);
    }
  }

  const session = getXtseSession(asOf, { cutoffMinutes: profile.session.closeCutoffMinutes });
  if (!session.forcedExitAt) {
    addReason(reasons, PLANNING_REJECTION_REASON_CODES.invalidEntryStopTarget);
  }

  if (reasons.size > 0) return reject(reasons);

  const quantityString = formatQuantity(quantity);
  const entryLimitString = formatPrice(entryLimit);
  const stopString = formatPrice(protectiveStop);
  const targetString = formatPrice(target);
  const planId = buildPlanId({
    signalId: signal.signalId,
    qualityDecisionId: snapshot.qualityDecisionId,
    policyVersionId: riskDecision.policyVersionId,
    quantity: quantityString,
    entryLimit: entryLimitString,
    stop: stopString,
    target: targetString,
  });

  // ────────────────────────────────────────────────────────────────────────
  //  v2 plan fields (Phase 1 contract additions)
  // ────────────────────────────────────────────────────────────────────────

  // Bar state machine config snapshot, frozen into the plan per R-23.
  // Falls back to the v2 defaults if the profile doesn't carry an
  // observation.barStateMachine block (i.e., v1 profile).
  const barStateMachine = (profile.observation as { barStateMachine?: {
    baseWindowBars: number; maxExtensions: number;
    bar1FailureRiskMultiple: number; bar2NoProgressMfeRMultiple: number;
  } }).barStateMachine ?? {
    baseWindowBars: 3,
    maxExtensions: 2,
    bar1FailureRiskMultiple: 0.5,
    bar2NoProgressMfeRMultiple: 0.25,
  };

  // Regime is REQUIRED by the v2 plan contract. If the caller didn't
  // supply it, default to a safe NEUTRAL classification with a marker
  // so the journal can flag the omission.
  const regime = snapshot.regime ?? {
    contractVersion: "strategy-boundary.v2" as const,
    regime: "NEUTRAL" as const,
    proxySymbol: "XIU.TO",
    asOf: snapshot.asOf,
    score: 0.5,
  };

  // Entry expiry: one bar after the trigger bar's close (R-21).
  // Computed by aligning the trigger bar's close-time and adding one bar.
  const entryExpiryAt = new Date(
    nextBarBoundaryClose(asOf, profile.observation.barIntervalMinutes).getTime()
      + profile.observation.barIntervalMinutes * 60_000,
  ).toISOString();

  return {
    outcome: "PLANNED",
    plan: TradePlanContractSchema.parse({
      contractVersion: PLAN_CONTRACT_VERSION,
      planId,
      signalId: signal.signalId,
      qualityDecisionId: snapshot.qualityDecisionId,
      riskDecision,
      profileVersionId: profile.profileVersionId,
      policyVersionId: riskDecision.policyVersionId,
      strategyVersionId: snapshot.strategyVersionId,
      symbol: signal.symbol,
      direction: "LONG",
      entry: {
        role: "ENTRY",
        side: "BUY",
        orderType: "LIMIT",
        timeInForce: "DAY",
        quantity: quantityString,
        limitPrice: entryLimitString,
        idempotencyKey: `${planId}:entry`,
      },
      protectiveStop: {
        role: "PROTECTIVE_STOP",
        side: "SELL",
        orderType: "STOP",
        timeInForce: "DAY",
        quantity: quantityString,
        stopPrice: stopString,
        idempotencyKey: `${planId}:protective-stop`,
      },
      target: {
        role: "TARGET",
        side: "SELL",
        orderType: "LIMIT",
        timeInForce: "DAY",
        quantity: quantityString,
        limitPrice: targetString,
        idempotencyKey: `${planId}:target`,
      },
      exitModel: snapshot.exitModel,
      invalidationLevel: stopString,
      triggerLevel: signal.triggerPrice,
      barStateMachine: {
        baseWindowBars: barStateMachine.baseWindowBars,
        maxExtensions: barStateMachine.maxExtensions,
        bar1FailureRiskMultiple: barStateMachine.bar1FailureRiskMultiple,
        bar2NoProgressMfeRMultiple: barStateMachine.bar2NoProgressMfeRMultiple,
      },
      regime,
      gapBand: snapshot.gapBand,
      entryExpiryAt,
      timeExitAt: session.forcedExitAt?.toISOString(),
      observationDeadline: new Date(
        // Bar-aligned deadline: end of the entry bar + `windowBars` more bars.
        // This is the same anchor the observation sweep uses when extending,
        // so the initial deadline and any continuation-gate extension are
        // consistent. Without the bar-alignment a fill at 17:35:12 with
        // windowBars=1 lands the deadline at 17:40:12 — still inside the entry
        // bar — instead of the entry bar's close (17:40:00) plus one
        // observation bar (17:45:00).
        nextBarBoundaryClose(asOf, profile.observation.barIntervalMinutes).getTime()
          + profile.observation.windowBars
            * profile.observation.barIntervalMinutes
            * 60_000,
      ).toISOString(),
      idempotencyKey: planId,
      createdAt: snapshot.asOf,
    }),
  };
}
