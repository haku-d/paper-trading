export type MomentumRiskLane = "MAIN" | "TEST";

export function resolveMomentumRiskPerTradePct(input: {
  baseRiskPct: number;
  realizedPnl: number;
  lane: MomentumRiskLane;
}): number | null {
  if (!Number.isFinite(input.baseRiskPct) || input.baseRiskPct <= 0 || input.baseRiskPct > 2) return null;
  if (!Number.isFinite(input.realizedPnl)) return null;

  const cushionMultiplier = input.realizedPnl > 0 ? 1 : 0.25;
  const laneMultiplier = input.lane === "TEST" ? 0.5 : 1;
  const riskPct = input.baseRiskPct * cushionMultiplier * laneMultiplier;
  return Number.isFinite(riskPct) && riskPct > 0 && riskPct <= 2 ? riskPct : null;
}
