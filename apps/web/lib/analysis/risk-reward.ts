import {
  EntryPlannerCalculationSchema,
  type EntryPlannerCalculationInput,
  type EntryPlannerDirection,
} from "@/lib/validations/analysis";

export interface RiskRewardCalculation {
  direction: EntryPlannerDirection;
  entryPrice: number;
  targetProfitPercent: number;
  maxLossPercent: number;
  targetPrice: number;
  stopLossPrice: number;
  riskPerShare: number;
  rewardPerShare: number;
  riskRewardRatio: number;
}

export interface RiskRewardDisplayValues {
  entryPrice: number;
  targetPrice: number;
  stopLossPrice: number;
  riskPerShare: number;
  rewardPerShare: number;
  riskRewardRatio: number;
}

export interface AtrRiskRewardInput {
  direction: EntryPlannerDirection;
  entryPrice: number;
  atr14: number | null;
  riskAtrMultiple?: number;
  rewardRiskRatio?: number;
}

export function calculateRiskReward(
  input: EntryPlannerCalculationInput,
): RiskRewardCalculation | null {
  const parsed = EntryPlannerCalculationSchema.safeParse(input);
  if (!parsed.success) return null;

  const {
    direction,
    entryPrice,
    targetProfitPercent,
    maxLossPercent,
  } = parsed.data;

  const targetMove = entryPrice * (targetProfitPercent / 100);
  const stopMove = entryPrice * (maxLossPercent / 100);

  const targetPrice =
    direction === "long" ? entryPrice + targetMove : entryPrice - targetMove;
  const stopLossPrice =
    direction === "long" ? entryPrice - stopMove : entryPrice + stopMove;

  if (targetPrice <= 0 || stopLossPrice <= 0) return null;

  const riskPerShare = Math.abs(entryPrice - stopLossPrice);
  const rewardPerShare = Math.abs(targetPrice - entryPrice);
  if (riskPerShare <= 0 || rewardPerShare <= 0) return null;

  return {
    direction,
    entryPrice,
    targetProfitPercent,
    maxLossPercent,
    targetPrice,
    stopLossPrice,
    riskPerShare,
    rewardPerShare,
    riskRewardRatio: rewardPerShare / riskPerShare,
  };
}

export function roundTo(value: number, decimals: number): number {
  const multiplier = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * multiplier) / multiplier;
}

export function calculateAtrRiskReward(input: AtrRiskRewardInput): RiskRewardCalculation | null {
  const riskAtrMultiple = input.riskAtrMultiple ?? 1;
  const rewardRiskRatio = input.rewardRiskRatio ?? 2;

  if (!Number.isFinite(input.entryPrice) || input.entryPrice <= 0) return null;
  if (input.atr14 === null || !Number.isFinite(input.atr14) || input.atr14 <= 0) return null;
  if (!Number.isFinite(riskAtrMultiple) || riskAtrMultiple <= 0) return null;
  if (!Number.isFinite(rewardRiskRatio) || rewardRiskRatio <= 0) return null;

  const riskPerShare = input.atr14 * riskAtrMultiple;
  const rewardPerShare = riskPerShare * rewardRiskRatio;
  const maxLossPercent = (riskPerShare / input.entryPrice) * 100;
  const targetProfitPercent = (rewardPerShare / input.entryPrice) * 100;

  return calculateRiskReward({
    direction: input.direction,
    entryPrice: input.entryPrice,
    targetProfitPercent,
    maxLossPercent,
  });
}

export function toRiskRewardDisplayValues(
  calculation: RiskRewardCalculation,
): RiskRewardDisplayValues {
  return {
    entryPrice: roundTo(calculation.entryPrice, 2),
    targetPrice: roundTo(calculation.targetPrice, 2),
    stopLossPrice: roundTo(calculation.stopLossPrice, 2),
    riskPerShare: roundTo(calculation.riskPerShare, 2),
    rewardPerShare: roundTo(calculation.rewardPerShare, 2),
    riskRewardRatio: roundTo(calculation.riskRewardRatio, 2),
  };
}
