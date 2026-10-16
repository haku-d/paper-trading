import { Decimal } from "@prisma/client/runtime/library";

export type MomentumExitDecision =
  | { action: "HOLD" }
  | { action: "MOVE_STOP"; stopPrice: string; reason: "profit_lock" }
  | { action: "EXIT"; reason: "spike_sell" };

export function evaluateMomentumExit(input: {
  entryPrice: Decimal | string | number;
  initialStopPrice: Decimal | string | number;
  currentStopPrice: Decimal | string | number;
  bidPrice: Decimal | string | number;
  bidPrice60SecondsAgo: Decimal | string | number;
}): MomentumExitDecision {
  const entry = new Decimal(input.entryPrice);
  const risk = entry.sub(input.initialStopPrice);
  if (risk.lte(0)) return { action: "HOLD" };

  const bid = new Decimal(input.bidPrice);
  const priorBid = new Decimal(input.bidPrice60SecondsAgo);
  if (
    bid.gte(entry.plus(risk)) &&
    bid.sub(priorBid).gte(risk.mul("0.75"))
  ) {
    return { action: "EXIT", reason: "spike_sell" };
  }

  const lockedStop = entry.plus(risk.mul("0.5"));
  if (bid.gte(entry.plus(risk.mul("1.5"))) && new Decimal(input.currentStopPrice).lt(lockedStop)) {
    return {
      action: "MOVE_STOP",
      stopPrice: lockedStop.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4),
      reason: "profit_lock",
    };
  }

  return { action: "HOLD" };
}
