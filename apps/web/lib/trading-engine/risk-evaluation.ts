import { Decimal } from "@prisma/client/runtime/library";
import {
  RISK_REJECTION_REASON_CODES,
  RiskDecision,
  RiskDecisionSchema,
  RiskEvaluationInput,
  RiskEvaluationInputSchema,
  RiskRejectionReasonCode,
} from "./risk-policy";
import { DEFAULT_TRADING_PROFILE_VERSION_ID, TRADING_PROFILE_V2_SCHEMA_VERSION } from "./trading-profile";

export const RISK_POLICY_VERSION_ID = "risk-policy.v1";

const APPROVAL_TTL_MS = 5 * 60 * 1000;
const DEFAULT_MAX_SECTOR_EXPOSURE_PCT = 50;
const DEFAULT_MAX_ENTRY_GAP_BPS = 75;
const DEFAULT_MAX_SLIPPAGE_BPS = 50;

function decimal(value: string | number): Decimal {
  return new Decimal(value);
}

function pctOf(amount: Decimal, pct: number): Decimal {
  return amount.mul(decimal(pct)).div(100);
}

function addReason(reasons: Set<RiskRejectionReasonCode>, reason: RiskRejectionReasonCode): void {
  reasons.add(reason);
}

function toDecimalString(value: Decimal, places = 4): string {
  return value.toDecimalPlaces(places, Decimal.ROUND_DOWN).toFixed(places);
}

function toWholeShareString(value: Decimal): string {
  return value.floor().toFixed(0);
}

// Reservation-time validation must reject lost capacity, not resize an approval
// whose quantity is already persisted and used in deterministic order identities.
export function evaluateRiskDecision(input: RiskEvaluationInput | unknown, fixedApprovedQty?: string): RiskDecision {
  const parsed = RiskEvaluationInputSchema.safeParse(input);
  if (!parsed.success) {
    return RiskDecisionSchema.parse({
      outcome: "REJECT",
      reasonCodes: [RISK_REJECTION_REASON_CODES.proposedTradeInvalid],
      profileVersionId: DEFAULT_TRADING_PROFILE_VERSION_ID,
      policyVersionId: RISK_POLICY_VERSION_ID,
    });
  }

  const snapshot = parsed.data;
  const reasons = new Set<RiskRejectionReasonCode>();
  const { account, candidate, proposedTrade, portfolio, liquidity, controls, profile } = snapshot;

  if (account.id !== candidate.accountId) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.proposedTradeInvalid);
  }

  if (proposedTrade.symbol !== candidate.symbol) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.proposedTradeInvalid);
  }

  if (account.currency !== "CAD") {
    addReason(reasons, RISK_REJECTION_REASON_CODES.accountCurrencyUnsupported);
  }

  if (controls.killSwitchActive) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.killSwitchActive);
  }

  if (controls.inputsStale) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.staleInputs);
  }

  const equity = decimal(account.equity);
  const cashAvailable = decimal(account.cashAvailable);
  const entryPrice = decimal(proposedTrade.entryPrice);
  const stopPrice = decimal(proposedTrade.stopPrice);
  const targetPrice = decimal(proposedTrade.targetPrice);
  const openRiskAmount = decimal(portfolio.openRiskAmount);
  const grossExposureAmount = decimal(portfolio.grossExposureAmount);
  const symbolExposureAmount = decimal(portfolio.symbolExposureAmount);
  const sectorExposureAmount = portfolio.sectorExposureAmount ? decimal(portfolio.sectorExposureAmount) : decimal(0);
  const dayRealizedPnl = decimal(portfolio.dayRealizedPnl);

  if (entryPrice.lte(0) || stopPrice.lte(0) || targetPrice.lte(0)) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.proposedTradeInvalid);
  }

  if (stopPrice.gte(entryPrice)) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.stopPriceInvalid);
  }

  if (targetPrice.lte(entryPrice)) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.targetPriceInvalid);
  }

  const riskPerShare = entryPrice.minus(stopPrice);
  if (riskPerShare.lte(0)) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.riskPerShareInvalid);
  }

  if (portfolio.openPositionCount >= profile.risk.maxPositions) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.maxPositionsExceeded);
  }

  const maxDailyLossAmount = pctOf(equity, profile.risk.maxDailyLossPct);
  if (dayRealizedPnl.lt(0) && dayRealizedPnl.abs().gte(maxDailyLossAmount)) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.dailyLossLimitExceeded);
  }

  if (portfolio.currentDrawdownPct >= profile.risk.maxDrawdownPct) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.drawdownLimitExceeded);
  }

  if (portfolio.consecutiveLosses >= 3) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.consecutiveLossLimitExceeded);
  }

  const percentRiskBudget = pctOf(equity, profile.risk.riskPerTradePct);
  const riskBudget = profile.schemaVersion === TRADING_PROFILE_V2_SCHEMA_VERSION
    ? Decimal.min(percentRiskBudget, decimal(profile.risk.absoluteRiskPerTradeCad))
    : percentRiskBudget;
  const maxOpenRiskAmount = pctOf(equity, profile.risk.maxOpenRiskPct);
  const maxGrossExposureAmount = pctOf(equity, profile.risk.maxGrossExposurePct);
  const maxSymbolExposureAmount = pctOf(equity, profile.risk.maxSymbolExposurePct);
  const maxSectorExposureAmount = pctOf(equity, profile.risk.maxSectorExposurePct ?? DEFAULT_MAX_SECTOR_EXPOSURE_PCT);

  let approvedQty = riskPerShare.gt(0) ? riskBudget.div(riskPerShare).floor() : decimal(0);
  if (approvedQty.lte(0)) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.quantityRoundsToZero);
  }

  const remainingGrossExposure = maxGrossExposureAmount.minus(grossExposureAmount);
  const remainingSymbolExposure = maxSymbolExposureAmount.minus(symbolExposureAmount);
  const remainingSectorExposure = maxSectorExposureAmount.minus(sectorExposureAmount);
  const maxLiquidityQty = decimal(liquidity.averageDailyVolumeShares)
    .mul(profile.risk.maxLiquidityParticipationPct)
    .div(100)
    .floor();
  const quantityCaps = [
    entryPrice.gt(0) ? cashAvailable.div(entryPrice).floor() : decimal(0),
    entryPrice.gt(0) ? Decimal.max(remainingGrossExposure, 0).div(entryPrice).floor() : decimal(0),
    entryPrice.gt(0) ? Decimal.max(remainingSymbolExposure, 0).div(entryPrice).floor() : decimal(0),
    entryPrice.gt(0) ? Decimal.max(remainingSectorExposure, 0).div(entryPrice).floor() : decimal(0),
    maxLiquidityQty,
  ];
  if (fixedApprovedQty !== undefined) {
    const fixedQty = decimal(fixedApprovedQty);
    if (!fixedQty.isFinite() || fixedQty.lte(0) || !fixedQty.isInteger()) {
      addReason(reasons, RISK_REJECTION_REASON_CODES.proposedTradeInvalid);
    }
    approvedQty = fixedQty;
    const requiredCash = approvedQty.mul(entryPrice);
    if (requiredCash.gt(cashAvailable)) addReason(reasons, RISK_REJECTION_REASON_CODES.cashUnavailable);
    if (requiredCash.gt(remainingGrossExposure)) addReason(reasons, RISK_REJECTION_REASON_CODES.grossExposureLimitExceeded);
    if (requiredCash.gt(remainingSymbolExposure)) addReason(reasons, RISK_REJECTION_REASON_CODES.symbolExposureLimitExceeded);
    if (requiredCash.gt(remainingSectorExposure)) addReason(reasons, RISK_REJECTION_REASON_CODES.sectorExposureLimitExceeded);
    if (approvedQty.gt(maxLiquidityQty)) addReason(reasons, RISK_REJECTION_REASON_CODES.liquidityParticipationExceeded);
  } else {
    approvedQty = quantityCaps.reduce((smallest, cap) => Decimal.min(smallest, cap), approvedQty);
  }

  if (approvedQty.lte(0)) {
    if (cashAvailable.lt(entryPrice)) addReason(reasons, RISK_REJECTION_REASON_CODES.cashUnavailable);
    if (remainingGrossExposure.lt(entryPrice)) addReason(reasons, RISK_REJECTION_REASON_CODES.grossExposureLimitExceeded);
    if (remainingSymbolExposure.lt(entryPrice)) addReason(reasons, RISK_REJECTION_REASON_CODES.symbolExposureLimitExceeded);
    if (remainingSectorExposure.lt(entryPrice)) addReason(reasons, RISK_REJECTION_REASON_CODES.sectorExposureLimitExceeded);
    if (maxLiquidityQty.lte(0)) addReason(reasons, RISK_REJECTION_REASON_CODES.liquidityParticipationExceeded);
  }

  const riskAmount = approvedQty.mul(riskPerShare);
  const buyingPowerRequired = approvedQty.mul(entryPrice);

  if (riskAmount.gt(riskBudget)) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.riskPerTradeExceeded);
  }

  if (openRiskAmount.plus(riskAmount).gt(maxOpenRiskAmount)) {
    addReason(reasons, RISK_REJECTION_REASON_CODES.openRiskLimitExceeded);
  }


  if (proposedTrade.latestPrice) {
    const latestPrice = decimal(proposedTrade.latestPrice);
    const gapBps = latestPrice.minus(entryPrice).abs().div(entryPrice).mul(10_000);
    if (gapBps.gt(profile.risk.maxEntryGapBps ?? DEFAULT_MAX_ENTRY_GAP_BPS)) {
      addReason(reasons, RISK_REJECTION_REASON_CODES.gapLimitExceeded);
    }
  }

  if (typeof proposedTrade.estimatedSlippageBps === "number") {
    const maxSlippageBps = profile.risk.maxSlippageBps ?? DEFAULT_MAX_SLIPPAGE_BPS;
    if (proposedTrade.estimatedSlippageBps > maxSlippageBps) {
      addReason(reasons, RISK_REJECTION_REASON_CODES.slippageLimitExceeded);
    }
  }

  if (reasons.size > 0) {
    return RiskDecisionSchema.parse({
      outcome: "REJECT",
      reasonCodes: [...reasons].sort(),
      profileVersionId: profile.profileVersionId,
      policyVersionId: RISK_POLICY_VERSION_ID,
    });
  }

  return RiskDecisionSchema.parse({
    outcome: "APPROVE",
    approvedQty: toWholeShareString(approvedQty),
    riskAmount: toDecimalString(riskAmount),
    buyingPowerRequired: toDecimalString(buyingPowerRequired),
    reasonCodes: [],
    profileVersionId: profile.profileVersionId,
    policyVersionId: RISK_POLICY_VERSION_ID,
    expiresAt: new Date(new Date(snapshot.asOf).getTime() + APPROVAL_TTL_MS).toISOString(),
  });
}
