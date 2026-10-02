import { createHash } from "node:crypto";
import { type Bar, type Quote } from "@/lib/market-data/types";
import { type EntryPlannerInput } from "@/lib/validations/analysis";
import { type EntrySignal } from "./chart-entry-policy";
import { calculateChartAtr14 } from "./chart-entry-volatility";
import {
  evaluateChartSignalQuality,
  type ChartSignalQualityDecision,
  type ChartSignalSpreadEvidence,
} from "./chart-signal-entry";
import { type CompletedCandleVolumeEvidence } from "./chart-volume-confirmation";
import { type AutonomousEntryInterval, type TradingProfileSnapshot } from "./trading-profile";
import { getXtseSession, isXtseEntryWindowOpen } from "./xtse-calendar";
import { type ChartDailyLiquidityEvidence } from "./chart-daily-liquidity";

export type ChartEntryProposalPrices = Readonly<{
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  plannerOverrideApplied: boolean;
}>;

export type ChartEntryProposalVolatility = Readonly<{
  atr14: number | null;
  riskDistance: number;
  rewardDistance: number;
  stopAtrMultiple: number | null;
  rewardRisk: number | null;
}>;

export type ChartEntryProposalSessionEvidence = Readonly<{
  sessionDate: string;
  status: string;
  openAt: string | null;
  closeAt: string | null;
  entryOpenAt: string | null;
  entryCloseAt: string | null;
  forcedExitAt: string | null;
  withinEntryWindow: boolean;
  beforeForcedExit: boolean;
}>;

export type BoundChartSignalQualityDecision = ChartSignalQualityDecision & { proposalId: string };

export type ChartEntryProposal = Readonly<{
  proposalId: string;
  accountId: string;
  symbol: string;
  strategyVersionId: string;
  profileVersionId: string;
  signalKey: string;
  signal: EntrySignal;
  latestCompletedBar: Bar;
  quote: Quote;
  quoteTimestamp: string;
  decisionTimestamp: string;
  entryInterval: AutonomousEntryInterval;
  prices: ChartEntryProposalPrices;
  volatility: ChartEntryProposalVolatility;
  spread: ChartSignalSpreadEvidence | null;
  liquidity: ChartDailyLiquidityEvidence | null;
  volume: CompletedCandleVolumeEvidence;
  session: ChartEntryProposalSessionEvidence;
  quality: BoundChartSignalQualityDecision;
}>;

export type BuildChartEntryProposalInput = {
  accountId: string;
  symbol: string;
  strategyVersionId: string;
  profile: TradingProfileSnapshot;
  signal: EntrySignal;
  signalKey: string;
  quote: Quote;
  bars: readonly Bar[];
  dailyBars?: readonly Bar[];
  volumeEvidence: CompletedCandleVolumeEvidence;
  liquidity?: ChartDailyLiquidityEvidence;
  entryInterval: AutonomousEntryInterval;
  executionContext: "SANDBOX" | "PAPER" | "LIVE";
  decisionTime: Date;
  planner?: ChartEntryPlannerOverride;
  minBars?: number;
};

export type ChartEntryPlannerOverride = {
  entryPrice?: number;
  stopLossPrice?: number;
  targetPrice?: number;
};

function toEntryPlannerInput(override: ChartEntryPlannerOverride | undefined): EntryPlannerInput | undefined {
  if (!override) return undefined;
  if (override.entryPrice === undefined && override.stopLossPrice === undefined && override.targetPrice === undefined) return undefined;
  const entryPrice = override.entryPrice ?? 0;
  const stopLossPrice = override.stopLossPrice ?? entryPrice;
  const reward = override.targetPrice !== undefined ? Math.max(0, override.targetPrice - entryPrice) : Math.max(0, entryPrice - stopLossPrice) * 2;
  const risk = Math.max(0.0001, entryPrice - stopLossPrice);
  return {
    direction: "long",
    entryPrice,
    targetPrice: override.targetPrice ?? entryPrice + reward,
    targetProfitPercent: reward / entryPrice * 100,
    maxLossPercent: risk / entryPrice * 100,
    stopLossPrice,
    riskRewardRatio: reward / risk,
  };
}

function finiteEvidenceNumber(signal: EntrySignal, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = signal.evidence[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  }
  return null;
}

export function deriveChartEntryPrices(input: {
  signal: EntrySignal;
  quote: Quote;
  bars: readonly Bar[];
  profile: TradingProfileSnapshot;
  planner?: ChartEntryPlannerOverride | EntryPlannerInput;
}): { prices: ChartEntryProposalPrices; volatility: ChartEntryProposalVolatility } {
  const latestBar = input.bars.at(-1);
  const atr14 = calculateChartAtr14(input.bars);
  const planner = toEntryPlannerInput(unwrapPlanner(input.planner));
  const entryPrice = planner?.entryPrice ?? (input.quote.price > 0 ? input.quote.price : latestBar?.close ?? 0);
  const minimumStopDistance = Math.max(
    entryPrice * input.profile.quality.minStopBps / 10_000,
    atr14 && atr14 > 0 ? atr14 * input.profile.quality.minStopAtrMultiple : 0,
  );
  const fallbackStopDistance = Math.max(entryPrice * 0.02, minimumStopDistance);
  const evidenceStop = finiteEvidenceNumber(input.signal, ["compressedLow", "support", "sma", "vwap", "low"]);
  const evidenceStopDistance = evidenceStop && evidenceStop < entryPrice ? entryPrice - evidenceStop : null;
  const stopDistance = Math.max(evidenceStopDistance ?? fallbackStopDistance, minimumStopDistance);
  const derivedStopPrice = Math.max(0.01, entryPrice - stopDistance);
  const stopPrice = planner?.stopLossPrice ?? derivedStopPrice;
  const targetPrice = planner?.targetPrice ?? (entryPrice + (entryPrice - stopPrice) * input.profile.quality.minRewardRisk);
  const riskDistance = entryPrice - stopPrice;
  const rewardDistance = targetPrice - entryPrice;
  const stopAtrMultiple = atr14 && atr14 > 0 && Number.isFinite(riskDistance / atr14) ? riskDistance / atr14 : null;
  const rewardRisk = riskDistance > 0 && Number.isFinite(rewardDistance / riskDistance) ? rewardDistance / riskDistance : null;

  return {
    prices: Object.freeze({
      entryPrice,
      stopPrice,
      targetPrice,
      plannerOverrideApplied: planner?.entryPrice !== undefined ||
        planner?.stopLossPrice !== undefined || planner?.targetPrice !== undefined,
    }),
    volatility: Object.freeze({ atr14, riskDistance, rewardDistance, stopAtrMultiple, rewardRisk }),
  };
}

function proposalId(input: BuildChartEntryProposalInput, prices: ChartEntryProposalPrices): string {
  return createHash("sha256").update(JSON.stringify([
    input.accountId,
    input.symbol.trim().toUpperCase(),
    input.strategyVersionId,
    input.profile.profileVersionId,
    input.signalKey,
    input.signal.id,
    input.signal.time,
    input.decisionTime.toISOString(),
    input.entryInterval,
    prices.entryPrice,
    prices.stopPrice,
    prices.targetPrice,
  ])).digest("hex");
}

function unwrapPlanner(value: ChartEntryPlannerOverride | EntryPlannerInput | undefined): ChartEntryPlannerOverride | undefined {
  if (!value) return undefined;
  if ("entryPrice" in value && "stopLossPrice" in value && "targetPrice" in value) {
    const anyValue = value as Record<string, unknown>;
    if (typeof anyValue.direction === "string" && typeof anyValue.targetProfitPercent === "number") {
      return {
        entryPrice: typeof anyValue.entryPrice === "number" ? anyValue.entryPrice : undefined,
        stopLossPrice: typeof anyValue.stopLossPrice === "number" ? anyValue.stopLossPrice : undefined,
        targetPrice: typeof anyValue.targetPrice === "number" ? anyValue.targetPrice : undefined,
      };
    }
  }
  return value as ChartEntryPlannerOverride;
}

function factorEvidence<T>(quality: ChartSignalQualityDecision, name: string): T | null {
  return (quality.factors.find((factor) => factor.name === name)?.evidence as T | undefined) ?? null;
}

export function buildChartEntryProposal(input: BuildChartEntryProposalInput): ChartEntryProposal {
  const latestCompletedBar = input.bars.at(-1);
  if (!latestCompletedBar || latestCompletedBar.time !== input.signal.time || input.signal.barIndex !== input.bars.length - 1) {
    throw new Error("Chart entry proposal requires the selected signal to match the latest completed bar");
  }
  const symbol = input.symbol.trim().toUpperCase();
  if (input.signalKey.length === 0 || symbol.length === 0 || input.accountId.length === 0) {
    throw new Error("Chart entry proposal identity is incomplete");
  }

  const { prices, volatility } = deriveChartEntryPrices(input);
  const id = proposalId(input, prices);
  const quality = evaluateChartSignalQuality({
    signal: input.signal,
    quote: input.quote,
    bars: input.bars,
    dailyBars: input.dailyBars,
    entryPrice: prices.entryPrice,
    stopPrice: prices.stopPrice,
    targetPrice: prices.targetPrice,
    atr14: volatility.atr14,
    volumeEvidence: input.volumeEvidence,
    requireVolumeConfirmation: true,
    asOf: input.decisionTime,
    profile: input.profile,
    minBars: input.minBars,
    entryInterval: input.entryInterval,
    executionContext: input.executionContext,
  });
  const boundQuality: BoundChartSignalQualityDecision = Object.freeze({ ...quality, proposalId: id });
  const session = getXtseSession(input.decisionTime, { cutoffMinutes: input.profile.session.closeCutoffMinutes });
  const sessionEvidence: ChartEntryProposalSessionEvidence = Object.freeze({
    sessionDate: session.sessionDate,
    status: session.status,
    openAt: session.openAt?.toISOString() ?? null,
    closeAt: session.closeAt?.toISOString() ?? null,
    entryOpenAt: session.entryOpenAt?.toISOString() ?? null,
    entryCloseAt: session.entryCloseAt?.toISOString() ?? null,
    forcedExitAt: session.forcedExitAt?.toISOString() ?? null,
    withinEntryWindow: isXtseEntryWindowOpen({ now: () => input.decisionTime }, input.profile.session),
    beforeForcedExit: Boolean(session.forcedExitAt && input.decisionTime.getTime() < session.forcedExitAt.getTime()),
  });
  const signal = Object.freeze({
    ...input.signal,
    reasons: Object.freeze([...input.signal.reasons]),
    evidence: Object.freeze({ ...input.signal.evidence }),
  }) as EntrySignal;

  return Object.freeze({
    proposalId: id,
    accountId: input.accountId,
    symbol,
    strategyVersionId: input.strategyVersionId,
    profileVersionId: input.profile.profileVersionId,
    signalKey: input.signalKey,
    signal,
    latestCompletedBar: Object.freeze({ ...latestCompletedBar }),
    quote: Object.freeze({ ...input.quote }),
    quoteTimestamp: input.quote.updatedAt,
    decisionTimestamp: input.decisionTime.toISOString(),
    entryInterval: input.entryInterval,
    prices,
    volatility,
    spread: factorEvidence<ChartSignalSpreadEvidence>(quality, "spread"),
    liquidity: input.liquidity ?? factorEvidence<ChartDailyLiquidityEvidence>(quality, "liquidity"),
    volume: Object.freeze({ ...input.volumeEvidence }),
    session: sessionEvidence,
    quality: boundQuality,
  });
}

export function isProposalQualityBound(proposal: ChartEntryProposal): boolean {
  return proposal.quality.proposalId === proposal.proposalId &&
    proposal.profileVersionId === proposal.profileVersionId;
}
