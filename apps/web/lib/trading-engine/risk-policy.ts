import { z } from "zod";
import { TradingProfileSnapshotSchema } from "./trading-profile";

const decimalString = z.string().regex(/^-?\d+(?:\.\d+)?$/, "Expected a decimal string");
const nonNegativeDecimalString = decimalString.refine((value) => !value.startsWith("-"), "Expected a non-negative decimal string");
const positiveDecimalString = decimalString.refine((value) => Number(value) > 0, "Expected a positive decimal string");

export const RISK_REJECTION_REASON_CODES = {
  accountCurrencyUnsupported: "RISK_ACCOUNT_CURRENCY_UNSUPPORTED",
  accountEquityUnavailable: "RISK_ACCOUNT_EQUITY_UNAVAILABLE",
  cashUnavailable: "RISK_CASH_UNAVAILABLE",
  proposedTradeInvalid: "RISK_PROPOSED_TRADE_INVALID",
  stopPriceInvalid: "RISK_STOP_PRICE_INVALID",
  targetPriceInvalid: "RISK_TARGET_PRICE_INVALID",
  riskPerShareInvalid: "RISK_PER_SHARE_INVALID",
  riskPerTradeExceeded: "RISK_PER_TRADE_EXCEEDED",
  openRiskLimitExceeded: "RISK_OPEN_RISK_LIMIT_EXCEEDED",
  dailyLossLimitExceeded: "RISK_DAILY_LOSS_LIMIT_EXCEEDED",
  drawdownLimitExceeded: "RISK_DRAWDOWN_LIMIT_EXCEEDED",
  consecutiveLossLimitExceeded: "RISK_CONSECUTIVE_LOSS_LIMIT_EXCEEDED",
  maxPositionsExceeded: "RISK_MAX_POSITIONS_EXCEEDED",
  symbolExposureLimitExceeded: "RISK_SYMBOL_EXPOSURE_LIMIT_EXCEEDED",
  grossExposureLimitExceeded: "RISK_GROSS_EXPOSURE_LIMIT_EXCEEDED",
  liquidityParticipationExceeded: "RISK_LIQUIDITY_PARTICIPATION_EXCEEDED",
  sectorExposureLimitExceeded: "RISK_SECTOR_EXPOSURE_LIMIT_EXCEEDED",
  gapLimitExceeded: "RISK_GAP_LIMIT_EXCEEDED",
  slippageLimitExceeded: "RISK_SLIPPAGE_LIMIT_EXCEEDED",
  staleInputs: "RISK_STALE_INPUTS",
  killSwitchActive: "RISK_KILL_SWITCH_ACTIVE",
  quantityRoundsToZero: "RISK_QUANTITY_ROUNDS_TO_ZERO",
  symbolStoppedForSession: "RISK_SYMBOL_STOPPED_FOR_SESSION",
} as const;

export type RiskRejectionReasonCode = typeof RISK_REJECTION_REASON_CODES[keyof typeof RISK_REJECTION_REASON_CODES];

export const QualityCandidateSchema = z.object({
  analysisId: z.string().min(1),
  userId: z.string().min(1),
  accountId: z.string().min(1),
  symbol: z.string().min(1),
  strategyVersion: z.string().min(1),
  profileVersionId: z.string().min(1),
  barTime: z.string().datetime(),
  qualityPassed: z.literal(true),
  score: z.number().int().min(0).max(100),
}).strict();

export type QualityCandidate = z.infer<typeof QualityCandidateSchema>;

export const RiskEvaluationInputSchema = z.object({
  candidate: QualityCandidateSchema,
  account: z.object({
    id: z.string().min(1),
    currency: z.literal("CAD"),
    equity: positiveDecimalString,
    cashAvailable: nonNegativeDecimalString,
  }).strict(),
  proposedTrade: z.object({
    symbol: z.string().min(1),
    direction: z.literal("long"),
    entryPrice: positiveDecimalString,
    stopPrice: positiveDecimalString,
    targetPrice: positiveDecimalString,
    latestPrice: positiveDecimalString.optional(),
    estimatedSlippageBps: z.number().finite().nonnegative().optional(),
  }).strict(),
  portfolio: z.object({
    openPositionCount: z.number().int().nonnegative(),
    openRiskAmount: nonNegativeDecimalString,
    grossExposureAmount: nonNegativeDecimalString,
    symbolExposureAmount: nonNegativeDecimalString,
    sectorExposureAmount: nonNegativeDecimalString.optional(),
    dayRealizedPnl: decimalString,
    currentDrawdownPct: z.number().finite().nonnegative(),
    consecutiveLosses: z.number().int().nonnegative(),
  }).strict(),
  liquidity: z.object({
    averageDailyVolumeShares: z.number().finite().nonnegative(),
  }).strict(),
  controls: z.object({
    killSwitchActive: z.boolean(),
    inputsStale: z.boolean(),
    stoppedSymbols: z.array(z.string().min(1)).optional(),
  }).strict(),
  profile: TradingProfileSnapshotSchema,
  asOf: z.string().datetime(),
}).strict();

export type RiskEvaluationInput = z.infer<typeof RiskEvaluationInputSchema>;

export const RiskDecisionSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("APPROVE"),
    approvedQty: positiveDecimalString,
    riskAmount: positiveDecimalString,
    buyingPowerRequired: positiveDecimalString,
    reasonCodes: z.array(z.never()).default([]),
    profileVersionId: z.string().min(1),
    policyVersionId: z.string().min(1),
    expiresAt: z.string().datetime(),
  }).strict(),
  z.object({
    outcome: z.literal("REJECT"),
    reasonCodes: z.array(z.nativeEnum(RISK_REJECTION_REASON_CODES)).min(1),
    profileVersionId: z.string().min(1),
    policyVersionId: z.string().min(1),
  }).strict(),
]);

export type RiskDecision = z.infer<typeof RiskDecisionSchema>;
