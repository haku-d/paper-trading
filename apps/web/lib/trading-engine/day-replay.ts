import { Decimal } from "@prisma/client/runtime/library";
import { z } from "zod";
import { BacktestFillModelSchema, type BacktestFillModel } from "./backtesting";
import { evaluateRiskDecision } from "./risk-evaluation";
import {
  deriveDefaultEntryPlanner,
  generateRulesBasedStockAnalysisWithEvidence,
  QUALITY_REJECTION_REASONS,
  type RulesBasedAnalysisInput,
  type RulesBasedDecisionEvidence,
} from "./rules-analysis";
import { TradingProfileSnapshotSchema, type TradingProfileSnapshot } from "./trading-profile";
import type { Bar, Quote } from "@/lib/market-data/types";

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");
const decimalString = z.string().regex(/^-?\d+(?:\.\d+)?$/, "Expected a decimal string");
const positiveDecimalString = decimalString.refine((value) => Number(value) > 0, "Expected a positive decimal string");
const nonNegativeDecimalString = decimalString.refine((value) => Number(value) >= 0, "Expected a non-negative decimal string");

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
  entrySignalAt?: string;
  entryFillAt?: string;
  entryFillPrice?: string;
  filledQty?: string;
  commission?: string;
}

export interface DayReplayDecisionClassification {
  decision: Extract<DayReplayDecision, "WAIT" | "WATCH" | "REJECT" | "ENTER">;
  reasons: string[];
  triggeredSetups: string[];
  watchingSetups: string[];
  scannerPassed: string[];
  qualityPassed: boolean;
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

export function classifyRulesEvidenceForReplay(evidence: RulesBasedDecisionEvidence | null | undefined): DayReplayDecisionClassification {
  if (!evidence) {
    return {
      decision: "WAIT",
      reasons: ["No rules evidence was produced for this bar"],
      triggeredSetups: [],
      watchingSetups: [],
      scannerPassed: [],
      qualityPassed: false,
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
    };
  }

  const rejectedReasons = evidence.quality?.rejectedReasons ?? [];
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
    };
  }

  return {
    decision: "WAIT",
    reasons: rejectedReasons.length > 0 ? rejectedReasons : ["No scanner or setup is actionable on this bar"],
    triggeredSetups,
    watchingSetups,
    scannerPassed,
    qualityPassed,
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

function fillPendingEntry(input: {
  pendingEntry: SimulatedReplayTrade;
  fillBar: Bar;
  fillAt: string;
  model: BacktestFillModel;
}): { trade: SimulatedReplayTrade; cashDebit: Decimal } {
  const filledQty = decimal(input.pendingEntry.quantity);
  const entryFillPrice = buyFillPrice(decimal(input.fillBar.open), input.model);
  const entryCommission = commission(filledQty, input.model);

  return {
    trade: {
      ...input.pendingEntry,
      entryAt: input.fillAt,
      entrySignalAt: input.pendingEntry.entryAt,
      entryFillAt: input.fillAt,
      entryFillPrice: money(entryFillPrice),
      filledQty: qty(filledQty),
      commission: money(entryCommission),
    },
    cashDebit: filledQty.mul(entryFillPrice).plus(entryCommission),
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

function buildSimulatedEntryTrade(input: {
  replay: DayReplayInput;
  context: PointInTimeBarContext;
  decisionEvidence: RulesBasedDecisionEvidence;
  cashAvailable: Decimal;
  openPositionCount: number;
}): { trade: SimulatedReplayTrade } | { rejectedReasonCodes: string[] } {
  const triggered = input.decisionEvidence.setupSignals.find((signal) => signal.state === "triggered");
  if (!triggered) return { rejectedReasonCodes: ["REPLAY_NO_TRIGGERED_SETUP"] };

  const entry = decimal(Number(triggered.evidence.close ?? input.context.decisionBar.close));
  const atr = decimal(Number(triggered.evidence.atr14 ?? entry.mul(0.02).toNumber()));
  const stop = Decimal.max(decimal("0.01"), entry.sub(atr));
  const riskPerShare = entry.sub(stop);
  if (entry.lte(0) || riskPerShare.lte(0)) return { rejectedReasonCodes: ["REPLAY_INVALID_ENTRY_OR_STOP"] };
  const target = entry.plus(riskPerShare.mul(input.replay.profile.quality.minRewardRisk));
  const avgVolume = input.context.visibleIntradayBars.length > 0
    ? input.context.visibleIntradayBars.reduce((sum, bar) => sum + bar.volume, 0) / input.context.visibleIntradayBars.length
    : 0;
  const score = input.decisionEvidence.quality?.scoreCard?.total ?? 100;

  const riskDecision = evaluateRiskDecision({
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
    profile: input.replay.profile,
    asOf: input.context.decisionBarTime,
  });

  if (riskDecision.outcome !== "APPROVE") return { rejectedReasonCodes: riskDecision.reasonCodes };

  return {
    trade: {
      id: `replay-trade-${input.context.symbol}-${input.context.decisionBar.time}`,
      symbol: input.context.symbol,
      entryAt: input.context.decisionBarTime,
      entryPrice: money(entry),
      quantity: wholeQty(riskDecision.approvedQty),
      stopPrice: money(stop),
      targetPrice: money(target),
      riskAmount: riskDecision.riskAmount,
      buyingPowerRequired: riskDecision.buyingPowerRequired,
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

  return contexts.map((context) => {
    let filledEntryThisBar: SimulatedReplayTrade | null = null;
    if (pendingEntry) {
      const fill = fillPendingEntry({
        pendingEntry,
        fillBar: context.decisionBar,
        fillAt: context.decisionBarTime,
        model: input.fillModel,
      });
      filledEntryThisBar = fill.trade;
      openTrade = fill.trade;
      pendingEntry = null;
      positionState = "OPEN";
      openPositionCount = 1;
      cashAvailable = Decimal.max(decimal(0), cashAvailable.sub(fill.cashDebit));
    }

    const quote = buildReplayQuoteFromContext(context);
    const planner = deriveDefaultEntryPlanner(context.visibleIntradayBars, quote);
    const hasOpenPosition = positionState === "OPEN" || positionState === "PENDING_ENTRY";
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
      },
      tradingProfile: input.profile,
      now: new Date(context.decisionBarTime),
    });
    const classification = classifyRulesEvidenceForReplay(decisionEvidence);
    let rowDecision: DayReplayDecision = hasOpenPosition ? "HOLD" : classification.decision;
    let rowPositionState: DayReplayTimelineRow["positionState"] = hasOpenPosition
      ? positionState
      : rowDecision === "ENTER"
        ? "PENDING_ENTRY"
        : "FLAT";
    let rowReasons = hasOpenPosition
      ? [
        filledEntryThisBar
          ? "Pending entry filled on this bar; holding simulated position"
          : "Simulated position is already open; holding through this bar",
        ...classification.reasons,
      ]
      : classification.reasons;
    let simulatedTrade: SimulatedReplayTrade | null = filledEntryThisBar ?? openTrade;
    let simulatedOrder: Record<string, string> | null = filledEntryThisBar
      ? {
        role: "ENTRY",
        side: "BUY",
        orderType: "MARKETABLE_LIMIT",
        quantity: filledEntryThisBar.filledQty ?? filledEntryThisBar.quantity,
        fillPrice: filledEntryThisBar.entryFillPrice ?? filledEntryThisBar.entryPrice,
        commission: filledEntryThisBar.commission ?? "0.0000",
      }
      : null;

    if (!hasOpenPosition && rowDecision === "ENTER") {
      const entry = buildSimulatedEntryTrade({
        replay: input,
        context,
        decisionEvidence,
        cashAvailable,
        openPositionCount,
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
        simulatedOrder = {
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
      realizedPnl: "0.0000",
      unrealizedPnl: "0.0000",
      cash: money(cashAvailable),
      equity: input.initialBalance,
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
