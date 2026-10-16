import type { TradingProfileSnapshot } from "./trading-profile";

export type ReplayCostModel = {
  spreadCapBps: number;
  slippageBpsPerSide: number;
  commissionPerShare: number;
  commissionMinimum: number;
  assumption: "PROFILE_SPREAD_CAP_AND_MAX_SLIPPAGE_EACH_SIDE";
};

export type ReplayTradeCosts = {
  grossPnl: number;
  spreadCost: number;
  slippageCost: number;
  commissionCost: number;
  netPnl: number;
};

export function createReplayCostModel(profile: TradingProfileSnapshot): ReplayCostModel {
  return {
    spreadCapBps: profile.quality.maxCurrentSpreadBps,
    slippageBpsPerSide: profile.risk.maxSlippageBps ?? 0,
    commissionPerShare: profile.risk.commissionPerShare ?? 0,
    commissionMinimum: profile.risk.commissionMin ?? 0,
    assumption: "PROFILE_SPREAD_CAP_AND_MAX_SLIPPAGE_EACH_SIDE",
  };
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be finite and positive`);
}

function adverseCostBps(model: ReplayCostModel): number {
  return model.spreadCapBps / 2 + model.slippageBpsPerSide;
}

export function calculateReplayFillPrice(referencePrice: number, side: "BUY" | "SELL", model: ReplayCostModel): number {
  assertPositive(referencePrice, "referencePrice");
  const adjustment = adverseCostBps(model) / 10_000;
  return referencePrice * (side === "BUY" ? 1 + adjustment : 1 - adjustment);
}

export function calculateReplayCommission(quantity: number, model: ReplayCostModel): number {
  assertPositive(quantity, "quantity");
  return Math.max(model.commissionMinimum, quantity * model.commissionPerShare);
}

export function calculateReplayTradeCosts(input: {
  entryReferencePrice: number;
  exitReferencePrice: number;
  quantity: number;
  model: ReplayCostModel;
}): ReplayTradeCosts {
  assertPositive(input.entryReferencePrice, "entryReferencePrice");
  assertPositive(input.exitReferencePrice, "exitReferencePrice");
  assertPositive(input.quantity, "quantity");


  const entrySpreadCost = input.entryReferencePrice * (input.model.spreadCapBps / 2 / 10_000) * input.quantity;
  const exitSpreadCost = input.exitReferencePrice * (input.model.spreadCapBps / 2 / 10_000) * input.quantity;
  const entrySlippageCost = input.entryReferencePrice * (input.model.slippageBpsPerSide / 10_000) * input.quantity;
  const exitSlippageCost = input.exitReferencePrice * (input.model.slippageBpsPerSide / 10_000) * input.quantity;
  const spreadCost = entrySpreadCost + exitSpreadCost;
  const slippageCost = entrySlippageCost + exitSlippageCost;
  const commissionCost = 2 * calculateReplayCommission(input.quantity, input.model);
  const grossPnl = (input.exitReferencePrice - input.entryReferencePrice) * input.quantity;
  const netPnl = grossPnl - spreadCost - slippageCost - commissionCost;

  if (!Number.isFinite(netPnl)) throw new RangeError("Replay trade costs are not finite");
  return { grossPnl, spreadCost, slippageCost, commissionCost, netPnl };
}
