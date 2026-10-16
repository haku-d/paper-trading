import { Decimal } from "@prisma/client/runtime/library";
import type { RiskDecision, RiskEvaluationInput } from "./risk-policy";

export function buildRiskSizingAudit(input: RiskEvaluationInput, decision: RiskDecision) {
  const equity = new Decimal(input.account.equity);
  const entry = new Decimal(input.proposedTrade.entryPrice);
  const stop = new Decimal(input.proposedTrade.stopPrice);
  const riskPerShare = entry.minus(stop);
  const riskBudget = equity.mul(input.profile.risk.riskPerTradePct).div(100);
  const riskBasedQty = riskPerShare.gt(0) ? riskBudget.div(riskPerShare).floor() : new Decimal(0);
  const symbolCapacity = equity
    .mul(input.profile.risk.maxSymbolExposurePct)
    .div(100)
    .minus(input.portfolio.symbolExposureAmount);
  const symbolCapQty = entry.gt(0) ? Decimal.max(symbolCapacity, 0).div(entry).floor() : new Decimal(0);
  const approvedQty = decision.outcome === "APPROVE" ? new Decimal(decision.approvedQty) : null;
  const capBinding = approvedQty !== null
    ? symbolCapQty.lt(riskBasedQty) && symbolCapQty.eq(approvedQty)
    : null;
  const effectiveRiskPct = decision.outcome === "APPROVE" && equity.gt(0)
    ? new Decimal(decision.riskAmount).div(equity).mul(100).toNumber()
    : null;

  return {
    riskBudgetPct: input.profile.risk.riskPerTradePct,
    riskBudgetAmount: riskBudget.toFixed(4),
    riskPerShare: riskPerShare.toFixed(4),
    riskBasedQty: riskBasedQty.toFixed(0),
    symbolCapQty: symbolCapQty.toFixed(0),
    approvedQty: approvedQty?.toFixed(0) ?? null,
    effectiveRiskPct,
    capBinding,
    capBindingStatus: capBinding === null ? "NOT_APPROVED" : capBinding ? "SYMBOL_NOTIONAL_CAP" : "NO_SYMBOL_CAP_BINDING",
    maxAllowedRiskPct: 2,
  };
}
