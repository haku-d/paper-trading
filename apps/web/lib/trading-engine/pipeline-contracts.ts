import { z } from "zod";
import { RISK_REJECTION_REASON_CODES, RiskDecisionSchema } from "./risk-policy";
import { TradingProfileSnapshotSchema } from "./trading-profile";

export const TRADING_ENGINE_CONTRACT_VERSION = "trading-engine-contracts.v2";
export const STRATEGY_CONTRACT_VERSION = "strategy-boundary.v2";
export const QUALITY_CONTRACT_VERSION = "quality-boundary.v2";
export const RISK_CONTRACT_VERSION = "risk-boundary.v1";
export const PLAN_CONTRACT_VERSION = "plan-boundary.v3";
export const EXECUTION_CONTRACT_VERSION = "execution-boundary.v1";

/**
 * Strategy v2 (TSX Short-Duration Momentum v2) identifiers.
 * Surfaced here so journal entries, trade plans, and quality decisions
 * can carry the same immutable identifiers regardless of which
 * downstream module persists them. See tasks/tsx-short-duration-momentum-strategy-v2.md.
 */
export const STRATEGY_V2_ID = "TSX_SHORT_DURATION_MOMENTUM.v2";
export const PROFILE_V2_ID = "DEFAULT_TSX_INTRADAY.v2";
export const RISK_POLICY_V2_ID = "risk-policy.v2";

export const V2_EXIT_MODELS = ["FIXED_2R", "PARTIAL_RUNNER"] as const;
export type V2ExitModel = (typeof V2_EXIT_MODELS)[number];

export const V2_GAP_BANDS = ["NORMAL", "ELEVATED", "EXCLUDED"] as const;
export type V2GapBand = (typeof V2_GAP_BANDS)[number];

export const V2_MARKET_REGIMES = ["SUPPORTIVE", "NEUTRAL", "HOSTILE"] as const;
export type V2MarketRegime = (typeof V2_MARKET_REGIMES)[number];

const positiveNumber = z.number().finite().positive();
const nonNegativeNumber = z.number().finite().nonnegative();
const decimalString = z.string().regex(/^-?\d+(?:\.\d+)?$/, "Expected a decimal string");
const positiveDecimalString = decimalString.refine((value) => Number(value) > 0, "Expected a positive decimal string");

export const ENGINE_EXCLUSION_REASON_CODES = {
  venueNotAllowed: "EXCLUSION_VENUE_NOT_ALLOWED",
  instrumentNotCommonShare: "EXCLUSION_INSTRUMENT_NOT_COMMON_SHARE",
  currencyNotCad: "EXCLUSION_CURRENCY_NOT_CAD",
  etfExcluded: "EXCLUSION_ETF_EXCLUDED",
  priceOutsideMandate: "EXCLUSION_PRICE_OUTSIDE_MANDATE",
  liquidityBelowAdv: "EXCLUSION_LIQUIDITY_BELOW_ADV",
  liquidityBelowDollarVolume: "EXCLUSION_LIQUIDITY_BELOW_DOLLAR_VOLUME",
  historyInsufficient: "EXCLUSION_HISTORY_INSUFFICIENT",
  tradingStateNotActive: "EXCLUSION_TRADING_STATE_NOT_ACTIVE",
  dataStaleOrInvalid: "EXCLUSION_DATA_STALE_OR_INVALID",
} as const;

export const QUALITY_REJECTION_REASON_CODES = {
  mandateUniverseEligibilityFailed: "QUALITY_MANDATE_UNIVERSE_ELIGIBILITY_FAILED",
  dataStaleMissingOrContradictory: "QUALITY_DATA_STALE_MISSING_OR_CONTRADICTORY",
  duplicateSignal: "QUALITY_DUPLICATE_SIGNAL",
  openPositionExists: "QUALITY_OPEN_POSITION_EXISTS",
  activeEntryOrPlanExists: "QUALITY_ACTIVE_ENTRY_OR_PLAN_EXISTS",
  signalCooldownActive: "QUALITY_SIGNAL_COOLDOWN_ACTIVE",
  noTriggeredSetup: "QUALITY_NO_TRIGGERED_SETUP",
  noScannerPassed: "QUALITY_NO_SCANNER_PASSED",
  scoreUnavailable: "QUALITY_SCORE_UNAVAILABLE",
  scoreBelowThreshold: "QUALITY_SCORE_BELOW_THRESHOLD",
  plannerContextMissing: "QUALITY_PLANNER_CONTEXT_MISSING",
} as const;

export const PLANNING_REJECTION_REASON_CODES = {
  qualityDecisionNotApproved: "PLAN_QUALITY_DECISION_NOT_APPROVED",
  riskDecisionNotApproved: "PLAN_RISK_DECISION_NOT_APPROVED",
  riskDecisionExpired: "PLAN_RISK_DECISION_EXPIRED",
  invalidEntryStopTarget: "PLAN_INVALID_ENTRY_STOP_TARGET",
  rewardRiskBelowMinimum: "PLAN_REWARD_RISK_BELOW_MINIMUM",
  rewardCentsBelowMinimum: "PLAN_REWARD_CENTS_BELOW_MINIMUM",
  stopCentsBelowMinimum: "PLAN_STOP_CENTS_BELOW_MINIMUM",
  gapThroughLimitEntry: "PLAN_GAP_THROUGH_LIMIT_ENTRY",
  quantityWouldIncrease: "PLAN_QUANTITY_WOULD_INCREASE",
  stopWouldWiden: "PLAN_STOP_WOULD_WIDEN",
  tickOrLotInvalid: "PLAN_TICK_OR_LOT_INVALID",
} as const;

export const EXECUTION_REJECTION_REASON_CODES = {
  planNotApproved: "EXECUTION_PLAN_NOT_APPROVED",
  planExpired: "EXECUTION_PLAN_EXPIRED",
  reservationMissing: "EXECUTION_RESERVATION_MISSING",
  reservationExpired: "EXECUTION_RESERVATION_EXPIRED",
  accountPaused: "EXECUTION_ACCOUNT_PAUSED",
  duplicateExecutionIntent: "EXECUTION_DUPLICATE_INTENT",
  unsupportedOrderCombination: "EXECUTION_UNSUPPORTED_ORDER_COMBINATION",
  staleExecutionData: "EXECUTION_STALE_DATA",
} as const;

export const ENGINE_FAULT_REASON_CODES = {
  providerUnavailable: "FAULT_PROVIDER_UNAVAILABLE",
  providerPayloadInvalid: "FAULT_PROVIDER_PAYLOAD_INVALID",
  databaseUnavailable: "FAULT_DATABASE_UNAVAILABLE",
  leaseLost: "FAULT_LEASE_LOST",
  unknownSubmissionOutcome: "FAULT_UNKNOWN_SUBMISSION_OUTCOME",
  reconciliationRequired: "FAULT_RECONCILIATION_REQUIRED",
} as const;

export const EngineReasonCodeSchema = z.union([
  z.nativeEnum(ENGINE_EXCLUSION_REASON_CODES),
  z.nativeEnum(QUALITY_REJECTION_REASON_CODES),
  z.nativeEnum(RISK_REJECTION_REASON_CODES),
  z.nativeEnum(PLANNING_REJECTION_REASON_CODES),
  z.nativeEnum(EXECUTION_REJECTION_REASON_CODES),
  z.nativeEnum(ENGINE_FAULT_REASON_CODES),
]);

export type EngineReasonCode = z.infer<typeof EngineReasonCodeSchema>;

export const RuleResultSchema = z.object({
  code: z.string().min(1),
  passed: z.boolean(),
  message: z.string().min(1),
  measured: z.record(z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
}).strict();

export const MarketSnapshotSchema = z.object({
  contractVersion: z.literal(TRADING_ENGINE_CONTRACT_VERSION),
  symbol: z.string().min(1),
  venue: z.literal("XTSE"),
  currency: z.literal("CAD"),
  asOf: z.string().datetime(),
  quote: z.object({
    bid: positiveNumber,
    ask: positiveNumber,
    last: positiveNumber,
    providerTs: z.string().datetime(),
    receivedAt: z.string().datetime(),
  }).strict(),
  tradingState: z.enum(["OPEN", "HALTED", "CLOSED", "UNKNOWN"]),
  source: z.string().min(1),
  dataVersion: z.string().min(1),
}).strict().superRefine((snapshot, ctx) => {
  if (snapshot.quote.ask < snapshot.quote.bid) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["quote", "ask"],
      message: "Ask cannot be below bid",
    });
  }
});

export type MarketSnapshot = z.infer<typeof MarketSnapshotSchema>;

export const ScannerHitContractSchema = z.object({
  contractVersion: z.literal(STRATEGY_CONTRACT_VERSION),
  profileVersionId: z.string().min(1),
  strategyVersionId: z.string().min(1),
  scanner: z.enum(["MOMENTUM", "BREAKOUT_CANDIDATE"]),
  symbol: z.string().min(1),
  barTime: z.string().datetime(),
  passed: z.boolean(),
  ruleResults: z.array(RuleResultSchema).min(1),
  measuredValues: z.record(z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
}).strict();

export type ScannerHitContract = z.infer<typeof ScannerHitContractSchema>;

export const SetupSignalContractSchema = z.object({
  contractVersion: z.literal(STRATEGY_CONTRACT_VERSION),
  signalId: z.string().min(1),
  profileVersionId: z.string().min(1),
  strategyVersionId: z.string().min(1),
  setup: z.enum(["BREAKOUT", "BREAKOUT_RETEST", "VWAP_RECLAIM", "TREND_PULLBACK", "RANGE_BREAK"]),
  direction: z.literal("LONG"),
  symbol: z.string().min(1),
  barTime: z.string().datetime(),
  state: z.enum(["WATCHING", "ARMED", "TRIGGERED", "EXPIRED", "INVALIDATED"]),
  triggerPrice: positiveDecimalString,
  invalidationPrice: positiveDecimalString,
  targetPrice: positiveDecimalString,
  expiresAt: z.string().datetime(),
  gapBand: z.enum(V2_GAP_BANDS).optional(),
  evidence: z.array(RuleResultSchema).min(1),
}).strict();

export type SetupSignalContract = z.infer<typeof SetupSignalContractSchema>;

export const ScoreCardContractSchema = z.object({
  contractVersion: z.literal(QUALITY_CONTRACT_VERSION),
  scoreCardId: z.string().min(1),
  profileVersionId: z.string().min(1),
  strategyVersionId: z.string().min(1),
  symbol: z.string().min(1),
  barTime: z.string().datetime(),
  total: z.number().int().min(0).max(100),
  factors: z.array(z.object({
    name: z.string().min(1),
    score: nonNegativeNumber,
    max: positiveNumber,
    reasonCodes: z.array(EngineReasonCodeSchema).default([]),
  }).strict()).min(1),
}).strict();

export type ScoreCardContract = z.infer<typeof ScoreCardContractSchema>;

export const QualityDecisionContractSchema = z.discriminatedUnion("outcome", [
  z.object({
    contractVersion: z.literal(QUALITY_CONTRACT_VERSION),
    outcome: z.literal("PASS"),
    qualityDecisionId: z.string().min(1),
    signalId: z.string().min(1),
    scoreCardId: z.string().min(1),
    profileVersionId: z.string().min(1),
    strategyVersionId: z.string().min(1),
    symbol: z.string().min(1),
    barTime: z.string().datetime(),
    decidedAt: z.string().datetime(),
    reasonCodes: z.array(z.never()).default([]),
  }).strict(),
  z.object({
    contractVersion: z.literal(QUALITY_CONTRACT_VERSION),
    outcome: z.literal("REJECT"),
    qualityDecisionId: z.string().min(1),
    signalId: z.string().min(1).optional(),
    profileVersionId: z.string().min(1),
    strategyVersionId: z.string().min(1),
    symbol: z.string().min(1),
    barTime: z.string().datetime(),
    decidedAt: z.string().datetime(),
    reasonCodes: z.array(z.nativeEnum(QUALITY_REJECTION_REASON_CODES)).min(1),
  }).strict(),
]);

export type QualityDecisionContract = z.infer<typeof QualityDecisionContractSchema>;

export const PlannedOrderSchema = z.object({
  role: z.enum(["ENTRY", "PROTECTIVE_STOP", "TARGET", "TIME_EXIT"]),
  side: z.enum(["BUY", "SELL"]),
  orderType: z.enum(["MARKET", "LIMIT", "STOP", "STOP_LIMIT"]),
  timeInForce: z.enum(["DAY", "GTC"]),
  quantity: positiveDecimalString,
  limitPrice: positiveDecimalString.optional(),
  stopPrice: positiveDecimalString.optional(),
  idempotencyKey: z.string().min(1),
}).strict();

/**
 * Bar state machine configuration snapshot, frozen into the trade plan so
 * the plan remains immutable per v2 §17 (no in-trade rules may be invented).
 *
 * Field units:
 *   baseWindowBars: number of completed post-entry bars in the base window
 *   maxExtensions:  number of additional single-bar extensions permitted
 *   bar1FailureRiskMultiple: close below entry - (this × R) ⇒ bar 1 failure
 *   bar2NoProgressMfeRMultiple: MFE < this × 1R AND close ≤ entry ⇒ bar 2 exit
 */
export const BarStateMachineConfigSchema = z.object({
  baseWindowBars: z.number().int().min(1).max(10),
  maxExtensions: z.number().int().min(0).max(5),
  bar1FailureRiskMultiple: z.number().min(0).max(2),
  bar2NoProgressMfeRMultiple: z.number().min(0).max(2),
}).strict();

export type BarStateMachineConfig = z.infer<typeof BarStateMachineConfigSchema>;

/**
 * Market regime classification at the moment of trade plan creation.
 * Immutable: the regime that was true at entry, not later snapshots.
 * See v2 §22.2 for the deterministic SUPPORTIVE/NET/HOSTILE rules.
 */
export const MarketRegimeContractSchema = z.object({
  contractVersion: z.literal(STRATEGY_CONTRACT_VERSION),
  regime: z.enum(V2_MARKET_REGIMES),
  proxySymbol: z.string().min(1),
  asOf: z.string().datetime(),
  score: z.number().finite(),
}).strict();

export type MarketRegimeContract = z.infer<typeof MarketRegimeContractSchema>;

export const TradePlanContractSchema = z.object({
  contractVersion: z.literal(PLAN_CONTRACT_VERSION),
  planId: z.string().min(1),
  signalId: z.string().min(1),
  qualityDecisionId: z.string().min(1),
  riskDecision: RiskDecisionSchema.refine((decision) => decision.outcome === "APPROVE", "Trade plans require an approved risk decision"),
  profileVersionId: z.string().min(1),
  policyVersionId: z.string().min(1),
  strategyVersionId: z.string().min(1),
  symbol: z.string().min(1),
  direction: z.literal("LONG"),
  entry: PlannedOrderSchema.refine((order) => order.role === "ENTRY", "Entry order role is required"),
  protectiveStop: PlannedOrderSchema.refine((order) => order.role === "PROTECTIVE_STOP", "Protective stop role is required"),
  target: PlannedOrderSchema.refine((order) => order.role === "TARGET", "Target order role is required"),
  /**
   * v2 §17 — exit model is selected before entry and never changed.
   * Model F (FIXED_2R) is the v2 default; Model P (PARTIAL_RUNNER) is opt-in.
   */
  exitModel: z.enum(V2_EXIT_MODELS),
  /** Structural level that, if broken, invalidates the setup. */
  invalidationLevel: positiveDecimalString,
  /** Reference / trigger level for the setup (e.g., breakout level, reclaim level). */
  triggerLevel: positiveDecimalString,
  /** Snapshot of bar-state-machine config (v2 §19.4 + §21). */
  barStateMachine: BarStateMachineConfigSchema,
  /** v2 §22 — regime classification at the moment the plan was created. */
  regime: MarketRegimeContractSchema,
  /** v2 §5.2 — gap band at trigger creation time. */
  gapBand: z.enum(V2_GAP_BANDS),
  /** Entry order auto-cancellation time (one bar after the trigger bar by default). */
  entryExpiryAt: z.string().datetime(),
  timeExitAt: z.string().datetime(),
  observationDeadline: z.string().datetime(),
  idempotencyKey: z.string().min(1),
  createdAt: z.string().datetime(),
}).strict();

export type TradePlanContract = z.infer<typeof TradePlanContractSchema>;

export const ExecutionIntentContractSchema = z.object({
  contractVersion: z.literal(EXECUTION_CONTRACT_VERSION),
  executionIntentId: z.string().min(1),
  planId: z.string().min(1),
  accountId: z.string().min(1),
  orderLeg: PlannedOrderSchema,
  idempotencyKey: z.string().min(1),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
}).strict();

export type ExecutionIntentContract = z.infer<typeof ExecutionIntentContractSchema>;

export const PipelineBoundarySnapshotSchema = z.object({
  contractVersion: z.literal(TRADING_ENGINE_CONTRACT_VERSION),
  profile: TradingProfileSnapshotSchema,
  market: MarketSnapshotSchema,
  scannerHits: z.array(ScannerHitContractSchema),
  setupSignals: z.array(SetupSignalContractSchema),
  scoreCards: z.array(ScoreCardContractSchema),
  qualityDecisions: z.array(QualityDecisionContractSchema),
  riskDecisions: z.array(RiskDecisionSchema),
  tradePlans: z.array(TradePlanContractSchema),
  executionIntents: z.array(ExecutionIntentContractSchema),
}).strict();

export type PipelineBoundarySnapshot = z.infer<typeof PipelineBoundarySnapshotSchema>;
