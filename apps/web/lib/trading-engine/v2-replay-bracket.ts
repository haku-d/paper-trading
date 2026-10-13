import { Decimal } from "@prisma/client/runtime/library";

/** Research arithmetic precision only; this is not an exchange/broker tick-size policy. */
export function buildV2ReplayBracket(input: {
  entryPrice: number;
  atrPrice: number | null;
  minStopBps: number;
  targetR: 2 | 2.25;
}) {
  if (!Number.isFinite(input.entryPrice) || input.entryPrice <= 0 ||
    input.atrPrice === null || !Number.isFinite(input.atrPrice) || input.atrPrice <= 0 ||
    !Number.isFinite(input.minStopBps) || input.minStopBps < 0) return null;
  const entry = new Decimal(String(input.entryPrice));
  const atr = new Decimal(String(input.atrPrice));
  const minimumDistance = entry.mul(String(input.minStopBps)).div(10_000);
  const rawDistance = Decimal.max(atr, minimumDistance);
  const rawStop = entry.minus(rawDistance);
  // A long stop rounds down, never toward entry; risk/upper limits are rechecked by quality.
  const stop = rawStop.toDecimalPlaces(8, Decimal.ROUND_FLOOR);
  if (stop.lte(0)) return null;
  const risk = entry.minus(stop);
  // Derive reward from the actual rounded stop, not the original unrounded distance.
  const target = entry.plus(risk.mul(String(input.targetR))).toDecimalPlaces(8, Decimal.ROUND_CEIL);
  return {
    entryPrice: entry.toNumber(), atrPrice: atr.toNumber(),
    rawStopPrice: rawStop.toNumber(), stopPrice: stop.toNumber(), targetPrice: target.toNumber(),
    rawRiskDistance: rawDistance.toNumber(), riskDistance: risk.toNumber(),
    minimumDistance: minimumDistance.toNumber(), roundingDelta: risk.minus(rawDistance).toNumber(),
    stopBps: risk.div(entry).mul(10_000).toNumber(), stopAtrMultiple: risk.div(atr).toNumber(),
    rewardRisk: target.minus(entry).div(risk).toNumber(),
  };
}
