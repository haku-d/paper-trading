import { Decimal } from "@prisma/client/runtime/library";
import { z } from "zod";
import { BacktestFillModelSchema, type BacktestFillModel } from "./backtesting";
import { evaluateContinuationGate } from "./continuation-gate";
import { nextBarBoundaryClose } from "./observation-window";
import { STRATEGY_CONTRACT_VERSION, type TradePlanContract } from "./pipeline-contracts";
import { evaluateRiskDecision } from "./risk-evaluation";
import {
  deriveDefaultEntryPlanner,
  generateRulesBasedStockAnalysisWithEvidence,
  QUALITY_REJECTION_REASONS,
  evaluateEarlyEntryOverride,
  type RulesBasedAnalysisInput,
  type RulesBasedDecisionEvidence,
} from "./rules-analysis";
import { buildDeterministicTradePlan } from "./trade-planning";
import { DEFAULT_TRADING_PROFILE, TradingProfileSnapshotSchema, type TradingProfileSnapshot } from "./trading-profile";
import type { Bar, Quote } from "@/lib/market-data/types";

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");
const decimalString = z.string().regex(/^-?\d+(?:\.\d+)?$/, "Expected a decimal string");
const positiveDecimalString = decimalString.refine((value) => Number(value) > 0, "Expected a positive decimal string");
const nonNegativeDecimalString = decimalString.refine((value) => Number(value) >= 0, "Expected a non-negative decimal string");
const REPLAY_SIGNAL_COOLDOWN_MS = 30 * 60 * 1000;

export const DayReplayIntervalSchema = z.enum(["1m", "5m", "15m", "30m", "1h"]);
export type DayReplayInterval = z.infer<typeof DayReplayIntervalSchema>;

export const DayReplayDecisionSchema = z.enum([
  "WAIT",
  "WATCH",
  "REJECT",
  "ENTER",
  "HOLD",
  "EXIT_STOP",
  "EXIT_TARGET",
  "EXIT_TIME",
  "EXIT_EOD",
]);
export type DayReplayDecision = z.infer<typeof DayReplayDecisionSchema>;

export const DayReplayBarSchema = z.object({
  time: z.number().int(),
  open: z.number().finite(),
  high: z.number().finite(),
  low: z.number().finite(),
  close: z.number().finite(),
  volume: z.number().finite().nonnegative(),
}).strict();

export const DayReplayInputSchema = z.object({
  profile: TradingProfileSnapshotSchema,
  symbol: z.string().min(1),
  date: dateString,
  interval: DayReplayIntervalSchema.default("5m"),
  initialBalance: positiveDecimalString,
  fillModel: BacktestFillModelSchema.default({}),
  intradayBars: z.array(DayReplayBarSchema).min(1),
  dailyBars: z.array(DayReplayBarSchema).default([]),
}).strict();
export type DayReplayInput = z.infer<typeof DayReplayInputSchema>;

export const DayReplayTimelineRowSchema = z.object({
  index: z.number().int().nonnegative(),
  barTime: z.string().datetime(),
  decision: DayReplayDecisionSchema,
  close: z.number().finite(),
  visibleBars: z.number().int().positive(),
  positionState: z.enum(["FLAT", "PENDING_ENTRY", "OPEN", "CLOSED"]),
  reasons: z.array(z.string()),
  scanner: z.unknown().nullable().default(null),
  setup: z.unknown().nullable().default(null),
  quality: z.unknown().nullable().default(null),
  order: z.unknown().nullable().default(null),
  trade: z.unknown().nullable().default(null),
  realizedPnl: decimalString,
  unrealizedPnl: decimalString,
  cash: nonNegativeDecimalString,
  equity: nonNegativeDecimalString,
}).strict();
export type DayReplayTimelineRow = z.infer<typeof DayReplayTimelineRowSchema>;

export const DayReplayTradeSchema = z.object({
  id: z.string().min(1),
  symbol: z.string().min(1),
  entryAt: z.string().datetime(),
  entryPrice: positiveDecimalString,
  quantity: positiveDecimalString,
  exitAt: z.string().datetime().nullable(),
  exitPrice: positiveDecimalString.nullable(),
  exitReason: z.enum(["stop", "target", "time", "eod", "open"]).nullable(),
  realizedPnl: decimalString,
  mae: decimalString,
  mfe: decimalString,
}).strict();
export type DayReplayTrade = z.infer<typeof DayReplayTradeSchema>;

export const DayReplaySummarySchema = z.object({
  barsProcessed: z.number().int().nonnegative(),
  trades: z.number().int().nonnegative(),
  wins: z.number().int().nonnegative(),
  losses: z.number().int().nonnegative(),
  realizedPnl: decimalString,
  unrealizedPnl: decimalString,
  endingCash: nonNegativeDecimalString,
  endingEquity: nonNegativeDecimalString,
  maxDrawdown: nonNegativeDecimalString,
  rejectedEntries: z.number().int().nonnegative(),
  verdict: z.enum(["GOOD_DAY", "BAD_DAY", "INCONCLUSIVE_SAMPLE"]),
}).strict();
export type DayReplaySummary = z.infer<typeof DayReplaySummarySchema>;

export const DayReplayResultSchema = z.object({
  run: z.object({
    profile: z.object({ id: z.string().min(1), versionId: z.string().min(1), name: z.string().min(1) }).strict(),
    symbol: z.string().min(1),
    date: dateString,
    interval: DayReplayIntervalSchema,
    initialBalance: positiveDecimalString,
    startedAt: z.string().datetime(),
    completedAt: z.string().datetime(),
  }).strict(),
  timeline: z.array(DayReplayTimelineRowSchema),
  trades: z.array(DayReplayTradeSchema),
  summary: DayReplaySummarySchema,
}).strict();
export type DayReplayResult = z.infer<typeof DayReplayResultSchema>;

interface SimulatedReplayTrade {
  id: string;
  symbol: string;
  entryAt: string;
  entryPrice: string;
  quantity: string;
  stopPrice: string;
  targetPrice: string;
  riskAmount: string;
  buyingPowerRequired: string;
  plan?: TradePlanContract;
  entrySignalAt?: string;
  entryExpiresAt?: string;
  entryFillAt?: string;
  entryFillPrice?: string;
  filledQty?: string;
  commission?: string;
  unrealizedPnl?: string;
  mae?: string;
  mfe?: string;
  stopDistance?: string;
  targetDistance?: string;
  exitAt?: string;
  exitPrice?: string;
  exitReason?: "stop" | "target" | "time" | "eod" | "open";
  exitDetail?: string;
  realizedPnl?: string;
  exitCommission?: string;
  observationDeadline?: string;
  continuationExtensionsUsed?: number;
}

export interface DayReplayDecisionClassification {
  decision: Extract<DayReplayDecision, "WAIT" | "WATCH" | "REJECT" | "ENTER">;
  reasons: string[];
  triggeredSetups: string[];
  watchingSetups: string[];
  scannerPassed: string[];
  qualityPassed: boolean;
  entryRiskMultiplier: number;
}

export type DayReplayRulesAnalyzer = (input: RulesBasedAnalysisInput) => ReturnType<typeof generateRulesBasedStockAnalysisWithEvidence>;

export interface PointInTimeBarContext {
  symbol: string;
  date: string;
  interval: DayReplayInterval;
  decisionIndex: number;
  decisionBar: Bar;
  decisionBarTime: string;
  visibleIntradayBars: Bar[];
  visibleDailyBars: Bar[];
}

function cloneBar(bar: Bar): Bar {
  return {
    time: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
  };
}

function sortedClonedBars(bars: ReadonlyArray<Bar>): Bar[] {
  return [...bars].sort((a, b) => a.time - b.time).map(cloneBar);
}

export function isoFromBar(bar: Pick<Bar, "time">): string {
  return new Date(bar.time * 1000).toISOString();
}

export function buildPointInTimeBarContext(input: {
  symbol: string;
  date: string;
  interval: DayReplayInterval;
  intradayBars: ReadonlyArray<Bar>;
  dailyBars?: ReadonlyArray<Bar>;
  decisionIndex: number;
}): PointInTimeBarContext {
  const date = dateString.parse(input.date);
  const interval = DayReplayIntervalSchema.parse(input.interval);
  const bars = sortedClonedBars(input.intradayBars);
  if (!Number.isInteger(input.decisionIndex) || input.decisionIndex < 0 || input.decisionIndex >= bars.length) {
    throw new RangeError(`decisionIndex ${input.decisionIndex} is outside intraday bar range 0..${Math.max(0, bars.length - 1)}`);
  }

  const decisionBar = cloneBar(bars[input.decisionIndex]);
  const visibleIntradayBars = bars.slice(0, input.decisionIndex + 1).map(cloneBar);
  const decisionBarTimeSeconds = decisionBar.time;
  const visibleDailyBars = sortedClonedBars(input.dailyBars ?? [])
    .filter((bar) => bar.time < decisionBarTimeSeconds)
    .map(cloneBar);

  return {
    symbol: input.symbol.toUpperCase(),
    date,
    interval,
    decisionIndex: input.decisionIndex,
    decisionBar,
    decisionBarTime: isoFromBar(decisionBar),
    visibleIntradayBars,
    visibleDailyBars,
  };
}

export function classifyRulesEvidenceForReplay(evidence: RulesBasedDecisionEvidence | null | undefined, profile: TradingProfileSnapshot = DEFAULT_TRADING_PROFILE): DayReplayDecisionClassification {
  if (!evidence) {
    return {
      decision: "WAIT",
      reasons: ["No rules evidence was produced for this bar"],
      triggeredSetups: [],
      watchingSetups: [],
      scannerPassed: [],
      qualityPassed: false,
      entryRiskMultiplier: 1,
    };
  }

  const triggeredSetups = evidence.setupSignals
    .filter((signal) => signal.state === "triggered")
    .map((signal) => signal.setup);
  const watchingSetups = evidence.setupSignals
    .filter((signal) => signal.state === "watching")
    .map((signal) => signal.setup);
  const scannerPassed = evidence.scannerHits
    .filter((hit) => hit.passed)
    .map((hit) => hit.scanner);
  const qualityPassed = Boolean(evidence.quality?.passed);

  if (qualityPassed && triggeredSetups.length > 0) {
    return {
      decision: "ENTER",
      reasons: ["Quality gate passed and at least one setup is triggered"],
      triggeredSetups,
      watchingSetups,
      scannerPassed,
      qualityPassed,
      entryRiskMultiplier: 1,
    };
  }

  const rejectedReasons = evidence.quality?.rejectedReasons ?? [];
  const earlyEntry = evaluateEarlyEntryOverride(evidence, profile);
  if (earlyEntry.allowed) {
    return {
      decision: "ENTER",
      reasons: [earlyEntry.reason ?? "Early-entry override passed"],
      triggeredSetups,
      watchingSetups,
      scannerPassed,
      qualityPassed,
      entryRiskMultiplier: earlyEntry.riskMultiplier,
    };
  }

  const passiveReasons = new Set<string>([
    QUALITY_REJECTION_REASONS.noTriggeredSetup,
    QUALITY_REJECTION_REASONS.noScannerPassed,
  ]);
  const activeRejectReasons = rejectedReasons.filter((reason) => !passiveReasons.has(reason));

  if (activeRejectReasons.length > 0 || triggeredSetups.length > 0) {
    return {
      decision: "REJECT",
      reasons: activeRejectReasons.length > 0 ? activeRejectReasons : rejectedReasons,
      triggeredSetups,
      watchingSetups,
      scannerPassed,
      qualityPassed,
      entryRiskMultiplier: 1,
    };
  }

  if (watchingSetups.length > 0 || scannerPassed.length > 0) {
    return {
      decision: "WATCH",
      reasons: rejectedReasons.length > 0 ? rejectedReasons : ["Scanner/setup evidence is developing but no entry is approved"],
      triggeredSetups,
      watchingSetups,
      scannerPassed,
      qualityPassed,
      entryRiskMultiplier: 1,
    };
  }

  return {
    decision: "WAIT",
    reasons: rejectedReasons.length > 0 ? rejectedReasons : ["No scanner or setup is actionable on this bar"],
    triggeredSetups,
    watchingSetups,
    scannerPassed,
    qualityPassed,
    entryRiskMultiplier: 1,
  };
}

function decimal(value: string | number): Decimal {
  return new Decimal(value);
}

function money(value: Decimal): string {
  return value.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

function qty(value: Decimal): string {
  return value.toDecimalPlaces(8, Decimal.ROUND_DOWN).toFixed(8);
}

function wholeQty(value: string): string {
  return decimal(value).toDecimalPlaces(8, Decimal.ROUND_DOWN).toFixed(8);
}

function commission(quantity: Decimal, model: BacktestFillModel): Decimal {
  return Decimal.max(quantity.mul(model.commissionPerShare), decimal(model.minimumCommission)).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
}

function buyFillPrice(midPrice: Decimal, model: BacktestFillModel): Decimal {
  const halfSpreadBps = decimal(model.spreadBps).div(2);
  return midPrice.mul(decimal(1).plus(halfSpreadBps.plus(model.slippageBps).div(10_000))).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
}

function sellFillPrice(midPrice: Decimal, model: BacktestFillModel): Decimal {
  const halfSpreadBps = decimal(model.spreadBps).div(2);
  return midPrice.mul(decimal(1).minus(halfSpreadBps.plus(model.slippageBps).div(10_000))).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
}

function sizeWithinModeledStopRisk(input: {
  maxQuantity: string;
  entryPrice: Decimal;
  stopPrice: Decimal;
  equity: string;
  riskPerTradePct: number;
  model: BacktestFillModel;
}): { quantity: Decimal; riskAmount: Decimal; buyingPowerRequired: Decimal } | null {
  const effectiveEntry = input.entryPrice;
  const effectiveStop = sellFillPrice(input.stopPrice, input.model);
  const lossPerShare = effectiveEntry.minus(effectiveStop);
  const riskBudget = decimal(input.equity).mul(input.riskPerTradePct).div(100);
  if (lossPerShare.lte(0) || riskBudget.lte(0)) return null;

  let low = decimal(0);
  let high = decimal(input.maxQuantity).toDecimalPlaces(0, Decimal.ROUND_DOWN);
  while (low.lt(high)) {
    const mid = low.plus(high).plus(1).div(2).floor();
    const modeledLoss = mid.mul(lossPerShare).plus(commission(mid, input.model).mul(2));
    if (modeledLoss.lte(riskBudget)) low = mid;
    else high = mid.minus(1);
  }
  if (low.lte(0)) return null;

  const fees = commission(low, input.model);
  return {
    quantity: low,
    riskAmount: low.mul(lossPerShare).plus(fees.mul(2)),
    buyingPowerRequired: low.mul(effectiveEntry).plus(fees),
  };
}

function isReplaySignalInCooldown(signalTimes: Set<number>, currentTimeMs: number): boolean {
  for (const signalTimeMs of signalTimes) {
    if (signalTimeMs !== currentTimeMs && signalTimeMs <= currentTimeMs && signalTimeMs >= currentTimeMs - REPLAY_SIGNAL_COOLDOWN_MS) {
      return true;
    }
  }
  return false;
}

function volumeConstrainedQty(plannedQty: Decimal, availableVolumeShares: number, model: BacktestFillModel): Decimal {
  const maxQty = decimal(availableVolumeShares).mul(model.maxParticipationPct).div(100).floor();
  return Decimal.min(plannedQty, Decimal.max(decimal(0), maxQty)).toDecimalPlaces(8, Decimal.ROUND_DOWN);
}

function markOpenTradeToMarket(trade: SimulatedReplayTrade, bar: Bar): { trade: SimulatedReplayTrade; unrealizedPnl: Decimal; marketValue: Decimal } {
  const basis = decimal(trade.entryFillPrice ?? trade.entryPrice);
  const quantity = decimal(trade.filledQty ?? trade.quantity);
  const close = decimal(bar.close);
  const low = decimal(bar.low);
  const high = decimal(bar.high);
  const unrealizedPnl = close.sub(basis).mul(quantity);
  const adverseExcursion = low.sub(basis).mul(quantity);
  const favorableExcursion = high.sub(basis).mul(quantity);
  const previousMae = trade.mae ? decimal(trade.mae) : decimal(0);
  const previousMfe = trade.mfe ? decimal(trade.mfe) : decimal(0);

  return {
    trade: {
      ...trade,
      unrealizedPnl: money(unrealizedPnl),
      mae: money(Decimal.min(previousMae, adverseExcursion)),
      mfe: money(Decimal.max(previousMfe, favorableExcursion)),
      stopDistance: money(close.sub(trade.stopPrice)),
      targetDistance: money(decimal(trade.targetPrice).sub(close)),
    },
    unrealizedPnl,
    marketValue: close.mul(quantity),
  };
}

function buildProfitProtectionExit(input: {
  trade: SimulatedReplayTrade;
  bar: Bar;
  profile: TradingProfileSnapshot;
}): { decision: "EXIT_TIME"; exitReason: "time"; priceBasis: Decimal; detail: string } | null {
  const config = input.profile.observation.profitProtection;
  if (!config?.enabled) return null;
  const extensionsUsed = input.trade.continuationExtensionsUsed ?? 0;
  if (config.requireContinuationExtension && extensionsUsed <= 0) return null;
  if (extensionsUsed < (config.minContinuationExtensions ?? (config.requireContinuationExtension ? 1 : 0))) return null;

  const entryFill = decimal(input.trade.entryFillPrice ?? input.trade.entryPrice);
  const quantity = decimal(input.trade.filledQty ?? input.trade.quantity);
  const mfe = decimal(input.trade.mfe ?? "0");
  const unrealized = decimal(input.trade.unrealizedPnl ?? "0");
  const basisValue = entryFill.mul(quantity);
  if (entryFill.lte(0) || quantity.lte(0) || basisValue.lte(0) || mfe.lte(0) || unrealized.lte(0)) return null;

  const mfeBps = mfe.div(basisValue).mul(10_000);
  if (mfeBps.lt(config.minMfeBps)) return null;

  const retracementPct = mfe.sub(unrealized).div(mfe).mul(100);
  if (retracementPct.lt(config.maxRetracementPct)) return null;

  return {
    decision: "EXIT_TIME",
    exitReason: "time",
    priceBasis: decimal(input.bar.close),
    detail: `Profit protection exit: MFE retraced ${retracementPct.toDecimalPlaces(1).toFixed(1)}% after ${mfeBps.toDecimalPlaces(0).toFixed(0)} bps favorable excursion`,
  };
}

function buildExitDecision(input: {
  trade: SimulatedReplayTrade;
  bar: Bar;
  barTime: string;
  visibleBars: Bar[];
  profile: TradingProfileSnapshot;
}): { decision: Extract<DayReplayDecision, "EXIT_STOP" | "EXIT_TARGET" | "EXIT_TIME" | "EXIT_EOD">; exitReason: "stop" | "target" | "time" | "eod"; priceBasis: Decimal; detail: string; trade?: SimulatedReplayTrade } | null {
  const stop = decimal(input.trade.stopPrice);
  const target = decimal(input.trade.targetPrice);

  // OHLC bars do not reveal intrabar order, so stop wins ties as the conservative replay rule.
  if (decimal(input.bar.low).lte(stop)) {
    return {
      decision: "EXIT_STOP",
      exitReason: "stop",
      priceBasis: stop,
      detail: decimal(input.bar.high).gte(target)
        ? "Stop and target touched in same bar; conservative replay exits at stop"
        : "Protective stop touched",
    };
  }

  if (decimal(input.bar.high).gte(target)) {
    return { decision: "EXIT_TARGET", exitReason: "target", priceBasis: target, detail: "Target touched" };
  }

  const barTimeMs = new Date(input.barTime).getTime();
  const timeExitAtMs = input.trade.plan?.timeExitAt ? new Date(input.trade.plan.timeExitAt).getTime() : Number.POSITIVE_INFINITY;
  if (barTimeMs >= timeExitAtMs) {
    return { decision: "EXIT_EOD", exitReason: "eod", priceBasis: decimal(input.bar.close), detail: "End-of-day forced exit time reached" };
  }

  const profitProtectionExit = buildProfitProtectionExit({
    trade: input.trade,
    bar: input.bar,
    profile: input.profile,
  });
  if (profitProtectionExit) return profitProtectionExit;

  const deadline = input.trade.observationDeadline ?? input.trade.plan?.observationDeadline;
  if (!deadline || barTimeMs < new Date(deadline).getTime()) return null;

  const gate = input.profile.observation.continuationGate;
  if (gate.enabled) {
    const gateDecision = evaluateContinuationGate({
      bars: input.visibleBars,
      entryFilledAtMs: new Date(input.trade.entryFillAt ?? input.trade.entryAt).getTime(),
      entryFillPrice: input.trade.entryFillPrice ?? input.trade.entryPrice,
      nowMs: barTimeMs,
      extensionsUsed: input.trade.continuationExtensionsUsed ?? 0,
      config: gate,
    });
    if (gateDecision.outcome === "HOLD") {
      return {
        trade: {
          ...input.trade,
          observationDeadline: new Date(
            nextBarBoundaryClose(new Date(input.barTime), input.profile.observation.barIntervalMinutes).getTime()
              + input.profile.observation.windowBars * input.profile.observation.barIntervalMinutes * 60_000,
          ).toISOString(),
          continuationExtensionsUsed: (input.trade.continuationExtensionsUsed ?? 0) + 1,
        },
        decision: "EXIT_TIME",
        exitReason: "time",
        priceBasis: decimal(input.bar.close),
        detail: "Continuation gate extended observation window",
      };
    }
    return {
      decision: "EXIT_TIME",
      exitReason: "time",
      priceBasis: decimal(input.bar.close),
      detail: `Observation window closed by continuation gate: ${gateDecision.reason}${"failedClause" in gateDecision && gateDecision.failedClause ? ` (${gateDecision.failedClause})` : ""}`,
    };
  }

  return { decision: "EXIT_TIME", exitReason: "time", priceBasis: decimal(input.bar.close), detail: "Observation window expired" };
}

function closeOpenTrade(input: {
  trade: SimulatedReplayTrade;
  exitAt: string;
  exitReason: "stop" | "target" | "time" | "eod";
  exitDetail: string;
  priceBasis: Decimal;
  model: BacktestFillModel;
}): { trade: SimulatedReplayTrade; cashCredit: Decimal; realizedPnl: Decimal; order: Record<string, string> } {
  const quantity = decimal(input.trade.filledQty ?? input.trade.quantity);
  const entryFill = decimal(input.trade.entryFillPrice ?? input.trade.entryPrice);
  const entryCommission = decimal(input.trade.commission ?? "0.0000");
  const exitFill = sellFillPrice(input.priceBasis, input.model);
  const exitCommission = commission(quantity, input.model);
  const realizedPnl = exitFill.sub(entryFill).mul(quantity).sub(entryCommission).sub(exitCommission);

  return {
    trade: {
      ...input.trade,
      exitAt: input.exitAt,
      exitPrice: money(exitFill),
      exitReason: input.exitReason,
      exitDetail: input.exitDetail,
      realizedPnl: money(realizedPnl),
      unrealizedPnl: "0.0000",
      exitCommission: money(exitCommission),
    },
    cashCredit: quantity.mul(exitFill).sub(exitCommission),
    realizedPnl,
    order: {
      role: input.exitReason === "target" ? "TARGET" : input.exitReason === "stop" ? "PROTECTIVE_STOP" : "TIME_EXIT",
      side: "SELL",
      orderType: input.exitReason === "stop" ? "STOP" : input.exitReason === "target" ? "LIMIT" : "MARKET",
      status: "FILLED",
      quantity: qty(quantity),
      fillPrice: money(exitFill),
      commission: money(exitCommission),
      reason: input.exitDetail,
    },
  };
}

function unfilledEntryOrder(input: {
  pendingEntry: SimulatedReplayTrade;
  fillBar: Bar;
  fillAt: string;
  model: BacktestFillModel;
  reason: "REPLAY_NO_VOLUME_AVAILABLE" | "REPLAY_LIMIT_PRICE_EXCEEDED";
}): Record<string, string> {
  return {
    role: "ENTRY",
    side: "BUY",
    orderType: "MARKETABLE_LIMIT",
    status: "UNFILLED",
    quantity: input.pendingEntry.quantity,
    attemptedFillPrice: money(buyFillPrice(decimal(input.fillBar.open), input.model)),
    availableVolume: String(input.fillBar.volume),
    maxParticipationPct: String(input.model.maxParticipationPct),
    reason: input.reason,
    attemptedAt: input.fillAt,
  };
}

function fillPendingEntry(input: {
  pendingEntry: SimulatedReplayTrade;
  fillBar: Bar;
  fillAt: string;
  model: BacktestFillModel;
}): { trade: SimulatedReplayTrade; cashDebit: Decimal; order: Record<string, string> } | { unfilledOrder: Record<string, string> } {
  const filledQty = volumeConstrainedQty(decimal(input.pendingEntry.quantity), input.fillBar.volume, input.model);
  if (filledQty.lte(0)) {
    return { unfilledOrder: unfilledEntryOrder({ ...input, reason: "REPLAY_NO_VOLUME_AVAILABLE" }) };
  }

  const entryFillPrice = buyFillPrice(decimal(input.fillBar.open), input.model);
  const entryLimit = decimal(input.pendingEntry.plan?.entry.limitPrice ?? input.pendingEntry.entryPrice);
  if (entryFillPrice.gt(entryLimit)) {
    return { unfilledOrder: unfilledEntryOrder({ ...input, reason: "REPLAY_LIMIT_PRICE_EXCEEDED" }) };
  }
  const entryCommission = commission(filledQty, input.model);

  return {
    trade: {
      ...input.pendingEntry,
      quantity: qty(filledQty),
      entryAt: input.fillAt,
      entrySignalAt: input.pendingEntry.entryAt,
      entryFillAt: input.fillAt,
      entryFillPrice: money(entryFillPrice),
      filledQty: qty(filledQty),
      commission: money(entryCommission),
    },
    cashDebit: filledQty.mul(entryFillPrice).plus(entryCommission),
    order: {
      role: "ENTRY",
      side: "BUY",
      orderType: "MARKETABLE_LIMIT",
      status: filledQty.lt(decimal(input.pendingEntry.quantity)) ? "PARTIALLY_FILLED" : "FILLED",
      quantity: input.pendingEntry.quantity,
      filledQty: qty(filledQty),
      fillPrice: money(entryFillPrice),
      commission: money(entryCommission),
      availableVolume: String(input.fillBar.volume),
      maxParticipationPct: String(input.model.maxParticipationPct),
    },
  };
}

function inferCurrency(symbol: string): string {
  return symbol.toUpperCase().endsWith(".TO") ? "CAD" : "USD";
}

function inferExchange(symbol: string): { exchange: string; exchangeName: string } {
  return symbol.toUpperCase().endsWith(".TO")
    ? { exchange: "TOR", exchangeName: "Toronto" }
    : { exchange: "", exchangeName: "" };
}

export function buildReplayQuoteFromContext(context: PointInTimeBarContext): Quote {
  const latest = context.decisionBar;
  const firstIntraday = context.visibleIntradayBars[0] ?? latest;
  const previousClose = context.visibleDailyBars.at(-1)?.close ?? firstIntraday.open;
  const high = Math.max(...context.visibleIntradayBars.map((bar) => bar.high));
  const low = Math.min(...context.visibleIntradayBars.map((bar) => bar.low));
  const volume = context.visibleIntradayBars.reduce((sum, bar) => sum + bar.volume, 0);
  const change = latest.close - previousClose;
  const exchange = inferExchange(context.symbol);

  return {
    symbol: context.symbol,
    shortName: context.symbol,
    longName: context.symbol,
    price: latest.close,
    previousClose,
    change,
    changePercent: previousClose > 0 ? (change / previousClose) * 100 : 0,
    open: firstIntraday.open,
    high,
    low,
    volume,
    bidPrice: null,
    askPrice: null,
    currency: inferCurrency(context.symbol),
    exchange: exchange.exchange,
    exchangeName: exchange.exchangeName,
    marketState: "REGULAR",
    instrumentType: "EQUITY",
    updatedAt: context.decisionBarTime,
  };
}

function setupContractName(setup: string): "BREAKOUT" | "BREAKOUT_RETEST" | "VWAP_RECLAIM" | "TREND_PULLBACK" | "RANGE_BREAK" {
  const setupNameMap: Record<string, "BREAKOUT" | "BREAKOUT_RETEST" | "VWAP_RECLAIM" | "TREND_PULLBACK" | "RANGE_BREAK"> = {
    breakout: "BREAKOUT",
    breakout_retest: "BREAKOUT_RETEST",
    vwap_reclaim: "VWAP_RECLAIM",
    pullback_in_trend: "TREND_PULLBACK",
    range_break_compression: "RANGE_BREAK",
  };
  return setupNameMap[setup] ?? "BREAKOUT";
}

function buildSimulatedEntryTrade(input: {
  replay: DayReplayInput;
  context: PointInTimeBarContext;
  decisionEvidence: RulesBasedDecisionEvidence;
  cashAvailable: Decimal;
  openPositionCount: number;
  entryRiskMultiplier?: number;
}): { trade: SimulatedReplayTrade } | { rejectedReasonCodes: string[] } {
  const triggered = input.decisionEvidence.setupSignals.find((signal) => signal.state === "triggered");
  if (!triggered) return { rejectedReasonCodes: ["REPLAY_NO_TRIGGERED_SETUP"] };

  const entry = decimal(Number(triggered.evidence.close ?? input.context.decisionBar.close));
  const atr = decimal(Number(triggered.evidence.atr14 ?? entry.mul(0.02).toNumber()));
  const minimumStopRisk = entry.mul(input.replay.profile.quality.minStopBps).div(10_000);
  const riskDistance = Decimal.max(atr, minimumStopRisk);
  const stop = Decimal.max(decimal("0.01"), entry.sub(riskDistance));
  const riskPerShare = entry.sub(stop);
  if (entry.lte(0) || riskPerShare.lte(0)) return { rejectedReasonCodes: ["REPLAY_INVALID_ENTRY_OR_STOP"] };
  const target = entry.plus(riskPerShare.mul(input.replay.profile.quality.minRewardRisk));
  const avgVolume = input.context.visibleIntradayBars.length > 0
    ? input.context.visibleIntradayBars.reduce((sum, bar) => sum + bar.volume, 0) / input.context.visibleIntradayBars.length
    : 0;
  const score = input.decisionEvidence.quality?.scoreCard?.total ?? 100;

  const riskProfile = input.entryRiskMultiplier && input.entryRiskMultiplier !== 1
    ? {
      ...input.replay.profile,
      risk: {
        ...input.replay.profile.risk,
        riskPerTradePct: input.replay.profile.risk.riskPerTradePct * input.entryRiskMultiplier,
      },
    }
    : input.replay.profile;

  const evaluatedRiskDecision = evaluateRiskDecision({
    candidate: {
      analysisId: `replay-analysis-${input.context.symbol}-${input.context.decisionBar.time}`,
      userId: "day-replay-user",
      accountId: "day-replay-account",
      symbol: input.context.symbol,
      strategyVersion: "rules-mvp-1",
      profileVersionId: input.replay.profile.profileVersionId,
      barTime: input.context.decisionBarTime,
      qualityPassed: true,
      score: Math.max(0, Math.min(100, score)),
    },
    account: {
      id: "day-replay-account",
      currency: "CAD",
      equity: input.replay.initialBalance,
      cashAvailable: money(input.cashAvailable),
    },
    proposedTrade: {
      symbol: input.context.symbol,
      direction: "long",
      entryPrice: money(entry),
      stopPrice: money(stop),
      targetPrice: money(target),
      latestPrice: money(entry),
      estimatedSlippageBps: input.replay.profile.risk.maxSlippageBps,
    },
    portfolio: {
      openPositionCount: input.openPositionCount,
      openRiskAmount: "0.0000",
      grossExposureAmount: "0.0000",
      symbolExposureAmount: "0.0000",
      sectorExposureAmount: "0.0000",
      dayRealizedPnl: "0.0000",
      currentDrawdownPct: 0,
      consecutiveLosses: 0,
    },
    liquidity: {
      averageDailyVolumeShares: avgVolume,
    },
    controls: {
      killSwitchActive: false,
      inputsStale: false,
    },
    profile: riskProfile,
    asOf: input.context.decisionBarTime,
  });

  if (evaluatedRiskDecision.outcome !== "APPROVE") return { rejectedReasonCodes: evaluatedRiskDecision.reasonCodes };

  const costAwareSizing = sizeWithinModeledStopRisk({
    maxQuantity: evaluatedRiskDecision.approvedQty,
    entryPrice: entry,
    stopPrice: stop,
    equity: input.replay.initialBalance,
    riskPerTradePct: riskProfile.risk.riskPerTradePct,
    model: input.replay.fillModel,
  });
  if (!costAwareSizing) return { rejectedReasonCodes: ["REPLAY_EXECUTION_COSTS_EXCEED_RISK_BUDGET"] };
  const riskDecision = {
    ...evaluatedRiskDecision,
    approvedQty: costAwareSizing.quantity.toFixed(0),
    riskAmount: money(costAwareSizing.riskAmount),
    buyingPowerRequired: money(costAwareSizing.buyingPowerRequired),
  };

  const setup = setupContractName(triggered.setup);
  const signalId = `replay-signal-${input.context.symbol}-${input.context.decisionBar.time}`;
  const signalExpiresAt = new Date(new Date(input.context.decisionBarTime).getTime() + 10 * 60 * 1000).toISOString();
  const qualityDecisionId = `replay-quality-${input.context.symbol}-${input.context.decisionBar.time}`;
  const planning = buildDeterministicTradePlan({
    signal: {
      contractVersion: STRATEGY_CONTRACT_VERSION,
      signalId,
      profileVersionId: input.replay.profile.profileVersionId,
      strategyVersionId: "rules-mvp-1",
      setup,
      direction: "LONG",
      symbol: input.context.symbol,
      barTime: input.context.decisionBarTime,
      state: "TRIGGERED",
      triggerPrice: money(entry),
      invalidationPrice: money(stop),
      targetPrice: money(target),
      expiresAt: signalExpiresAt,
      evidence: [{
        code: `SETUP_${setup}_TRIGGERED`,
        passed: true,
        message: triggered.reasons[0] ?? `${setup} triggered`,
        measured: triggered.evidence,
      }],
    },
    qualityDecisionId,
    riskDecision,
    profile: input.replay.profile,
    asOf: input.context.decisionBarTime,
    market: { currentPrice: money(decimal(input.context.decisionBar.close)) },
    execution: { tickSize: "0.01", lotSize: 1, entryLimitPrice: money(entry) },
  });

  if (planning.outcome !== "PLANNED") return { rejectedReasonCodes: planning.reasonCodes };

  return {
    trade: {
      id: `replay-trade-${input.context.symbol}-${input.context.decisionBar.time}`,
      symbol: input.context.symbol,
      entryAt: input.context.decisionBarTime,
      entryExpiresAt: planning.plan.timeExitAt,
      entryPrice: planning.plan.entry.limitPrice ?? money(entry),
      quantity: wholeQty(planning.plan.entry.quantity),
      stopPrice: planning.plan.protectiveStop.stopPrice ?? money(stop),
      targetPrice: planning.plan.target.limitPrice ?? money(target),
      riskAmount: riskDecision.riskAmount,
      buyingPowerRequired: riskDecision.buyingPowerRequired,
      plan: planning.plan,
      observationDeadline: planning.plan.observationDeadline,
      continuationExtensionsUsed: 0,
    },
  };
}

export function buildDayReplayTimelineFromRules(
  rawInput: DayReplayInput | unknown,
  deps: { analyze?: DayReplayRulesAnalyzer } = {},
): DayReplayTimelineRow[] {
  const input = DayReplayInputSchema.parse(rawInput);
  const analyze = deps.analyze ?? generateRulesBasedStockAnalysisWithEvidence;
  const contexts = buildPointInTimeBarContexts({
    symbol: input.symbol,
    date: input.date,
    interval: input.interval,
    intradayBars: input.intradayBars,
    dailyBars: input.dailyBars,
  });

  let positionState: DayReplayTimelineRow["positionState"] = "FLAT";
  let cashAvailable = decimal(input.initialBalance);
  let openPositionCount = 0;
  let pendingEntry: SimulatedReplayTrade | null = null;
  let openTrade: SimulatedReplayTrade | null = null;
  const qualityPassedSignalTimes = new Set<number>();

  return contexts.map((context) => {
    let filledEntryThisBar: SimulatedReplayTrade | null = null;
    let entryFillOrder: Record<string, string> | null = null;
    let unfilledEntryThisBar = false;
    let expiredEntryThisBar = false;
    if (pendingEntry) {
      const entryExpiresAt = pendingEntry.entryExpiresAt;
      if (entryExpiresAt && new Date(context.decisionBarTime).getTime() >= new Date(entryExpiresAt).getTime()) {
        entryFillOrder = {
          role: "ENTRY",
          side: "BUY",
          orderType: "LIMIT",
          status: "EXPIRED",
          quantity: pendingEntry.quantity,
          limitPrice: pendingEntry.plan?.entry.limitPrice ?? pendingEntry.entryPrice,
          reason: "PLAN_ENTRY_ORDER_EXPIRED",
          expiredAt: context.decisionBarTime,
        };
        pendingEntry = null;
        positionState = "FLAT";
        expiredEntryThisBar = true;
      } else {
        const fill = fillPendingEntry({
          pendingEntry,
          fillBar: context.decisionBar,
          fillAt: context.decisionBarTime,
          model: input.fillModel,
        });
        if ("unfilledOrder" in fill) {
          entryFillOrder = fill.unfilledOrder;
          unfilledEntryThisBar = true;
        } else {
          filledEntryThisBar = fill.trade;
          entryFillOrder = fill.order;
          openTrade = fill.trade;
          pendingEntry = null;
          positionState = "OPEN";
          openPositionCount = 1;
          cashAvailable = Decimal.max(decimal(0), cashAvailable.sub(fill.cashDebit));
        }
      }
    }

    const quote = buildReplayQuoteFromContext(context);
    const planner = deriveDefaultEntryPlanner(context.visibleIntradayBars, quote, input.profile);
    const hasOpenPosition = positionState === "OPEN" || positionState === "PENDING_ENTRY";
    const decisionTimeMs = new Date(context.decisionBarTime).getTime();
    const hasDuplicateSignal = qualityPassedSignalTimes.has(decisionTimeMs);
    const isInCooldown = isReplaySignalInCooldown(qualityPassedSignalTimes, decisionTimeMs);
    const { decisionEvidence } = analyze({
      symbol: context.symbol,
      quote,
      bars: context.visibleIntradayBars,
      dailyBars: context.visibleDailyBars,
      news: [],
      interval: input.interval,
      mandateInterval: input.interval,
      planner,
      hardGateContext: {
        isSandboxAccount: true,
        hasOpenPosition,
        hasActivePlanOrEntry: positionState === "PENDING_ENTRY",
        hasDuplicateSignal,
        isInCooldown,
      },
      tradingProfile: input.profile,
      now: new Date(context.decisionBarTime),
    });
    const classification = classifyRulesEvidenceForReplay(decisionEvidence, input.profile);
    if (classification.decision === "ENTER" && !hasOpenPosition && !hasDuplicateSignal && !isInCooldown) {
      qualityPassedSignalTimes.add(decisionTimeMs);
    }
    let rowDecision: DayReplayDecision = hasOpenPosition ? "HOLD" : expiredEntryThisBar ? "REJECT" : classification.decision;
    let rowPositionState: DayReplayTimelineRow["positionState"] = hasOpenPosition
      ? positionState
      : rowDecision === "ENTER"
        ? "PENDING_ENTRY"
        : "FLAT";
    let rowReasons = expiredEntryThisBar
      ? ["PLAN_ENTRY_ORDER_EXPIRED"]
      : hasOpenPosition
      ? [
        filledEntryThisBar
          ? "Pending entry filled on this bar; holding simulated position"
          : unfilledEntryThisBar
            ? "Pending entry was not filled on this bar; awaiting executable volume"
            : "Simulated position is already open; holding through this bar",
        ...classification.reasons,
      ]
      : classification.reasons;
    let simulatedTrade: SimulatedReplayTrade | null = filledEntryThisBar ?? openTrade ?? pendingEntry;
    let simulatedOrder: Record<string, string> | null = entryFillOrder;
    let rowUnrealizedPnl = decimal(0);
    let rowRealizedPnl = decimal(0);
    let rowEquity = cashAvailable;

    if (!hasOpenPosition && rowDecision === "ENTER") {
      const entry = buildSimulatedEntryTrade({
        replay: input,
        context,
        decisionEvidence,
        cashAvailable,
        openPositionCount,
        entryRiskMultiplier: classification.entryRiskMultiplier,
      });
      if ("rejectedReasonCodes" in entry) {
        rowDecision = "REJECT";
        rowPositionState = "FLAT";
        rowReasons = entry.rejectedReasonCodes;
        simulatedTrade = null;
      } else {
        pendingEntry = entry.trade;
        positionState = "PENDING_ENTRY";
        simulatedTrade = entry.trade;
        simulatedOrder = entry.trade.plan?.entry ?? {
          role: "ENTRY",
          side: "BUY",
          orderType: "LIMIT",
          quantity: entry.trade.quantity,
          limitPrice: entry.trade.entryPrice,
          stopPrice: entry.trade.stopPrice,
          targetPrice: entry.trade.targetPrice,
        };
      }
    }

    if (openTrade && rowPositionState === "OPEN") {
      const marked = markOpenTradeToMarket(openTrade, context.decisionBar);
      openTrade = marked.trade;
      simulatedTrade = marked.trade;
      rowUnrealizedPnl = marked.unrealizedPnl;
      rowEquity = cashAvailable.plus(marked.marketValue);

      const stopAlreadyBreachedAtFill = filledEntryThisBar
        && decimal(openTrade.stopPrice).gte(decimal(filledEntryThisBar.entryFillPrice ?? filledEntryThisBar.entryPrice));
      const exitDecision = stopAlreadyBreachedAtFill
        ? {
          decision: "EXIT_STOP" as const,
          exitReason: "stop" as const,
          priceBasis: decimal(context.decisionBar.open),
          detail: "Protective stop was already breached at entry fill; replay exits at bar open",
        }
        : !filledEntryThisBar
          ? buildExitDecision({
            trade: openTrade,
            bar: context.decisionBar,
            barTime: context.decisionBarTime,
            visibleBars: context.visibleIntradayBars,
            profile: input.profile,
          })
          : null;
      if (exitDecision?.trade) {
        openTrade = exitDecision.trade;
        simulatedTrade = exitDecision.trade;
        rowReasons = [exitDecision.detail, ...classification.reasons];
      } else if (exitDecision) {
        const closed = closeOpenTrade({
          trade: openTrade,
          exitAt: context.decisionBarTime,
          exitReason: exitDecision.exitReason,
          exitDetail: exitDecision.detail,
          priceBasis: exitDecision.priceBasis,
          model: input.fillModel,
        });
        cashAvailable = cashAvailable.plus(closed.cashCredit);
        openTrade = null;
        openPositionCount = 0;
        positionState = "CLOSED";
        rowDecision = exitDecision.decision;
        rowPositionState = "CLOSED";
        rowReasons = [exitDecision.detail, ...classification.reasons];
        simulatedTrade = closed.trade;
        simulatedOrder = closed.order;
        rowRealizedPnl = closed.realizedPnl;
        rowUnrealizedPnl = decimal(0);
        rowEquity = cashAvailable;
      }
    }

    return DayReplayTimelineRowSchema.parse({
      index: context.decisionIndex,
      barTime: context.decisionBarTime,
      decision: rowDecision,
      close: context.decisionBar.close,
      visibleBars: context.visibleIntradayBars.length,
      positionState: rowPositionState,
      reasons: rowReasons,
      scanner: decisionEvidence.scannerHits,
      setup: decisionEvidence.setupSignals,
      quality: decisionEvidence.quality,
      order: simulatedOrder,
      trade: simulatedTrade,
      realizedPnl: money(rowRealizedPnl),
      unrealizedPnl: money(rowUnrealizedPnl),
      cash: money(cashAvailable),
      equity: money(rowEquity),
    });
  });
}

export function buildPointInTimeBarContexts(input: {
  symbol: string;
  date: string;
  interval: DayReplayInterval;
  intradayBars: ReadonlyArray<Bar>;
  dailyBars?: ReadonlyArray<Bar>;
}): PointInTimeBarContext[] {
  const bars = sortedClonedBars(input.intradayBars);
  return bars.map((_, decisionIndex) => buildPointInTimeBarContext({
    ...input,
    intradayBars: bars,
    decisionIndex,
  }));
}

export function emptyDayReplayResult(input: {
  profile: TradingProfileSnapshot;
  symbol: string;
  date: string;
  interval: DayReplayInterval;
  initialBalance: string;
  startedAt: string;
  completedAt: string;
  timeline?: DayReplayTimelineRow[];
  trades?: DayReplayTrade[];
}): DayReplayResult {
  const timeline = input.timeline ?? [];
  const trades = input.trades ?? [];
  const wins = trades.filter((trade) => Number(trade.realizedPnl) > 0).length;
  const losses = trades.filter((trade) => Number(trade.realizedPnl) < 0).length;
  const realizedPnl = trades.reduce((sum, trade) => sum + Number(trade.realizedPnl), 0).toFixed(4);

  return DayReplayResultSchema.parse({
    run: {
      profile: {
        id: input.profile.profileId,
        versionId: input.profile.profileVersionId,
        name: input.profile.name,
      },
      symbol: input.symbol.toUpperCase(),
      date: input.date,
      interval: input.interval,
      initialBalance: input.initialBalance,
      startedAt: input.startedAt,
      completedAt: input.completedAt,
    },
    timeline,
    trades,
    summary: {
      barsProcessed: timeline.length,
      trades: trades.length,
      wins,
      losses,
      realizedPnl,
      unrealizedPnl: "0.0000",
      endingCash: input.initialBalance,
      endingEquity: (Number(input.initialBalance) + Number(realizedPnl)).toFixed(4),
      maxDrawdown: "0.0000",
      rejectedEntries: timeline.filter((row) => row.decision === "REJECT").length,
      verdict: "INCONCLUSIVE_SAMPLE",
    },
  });
}
