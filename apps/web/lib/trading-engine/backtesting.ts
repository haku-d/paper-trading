import { Decimal } from "@prisma/client/runtime/library";
import { z } from "zod";
import { prisma } from "@/lib/db";
import {
  DEFAULT_FORWARD_HORIZONS_BARS,
  ForwardPerformanceTableSchema,
  sweepForwardPerformance,
  type ForwardPerformanceBar,
  type ForwardPerformanceTable,
} from "./forward-performance";
import { evaluateRiskDecision } from "./risk-evaluation";
import { RiskEvaluationInputSchema } from "./risk-policy";
import { buildDeterministicTradePlan, TradePlanningInputSchema } from "./trade-planning";
import { TradingProfileSnapshotSchema } from "./trading-profile";
import { DEFAULT_COMMISSION_PER_SHARE, DEFAULT_MIN_COMMISSION } from "@/lib/trading/fill-engine";

const decimalString = z.string().regex(/^-?\d+(?:\.\d+)?$/, "Expected a decimal string");
const positiveDecimalString = decimalString.refine((value) => new Decimal(value).gt(0), "Expected a positive decimal string");
const nonNegativeDecimalString = decimalString.refine((value) => new Decimal(value).gte(0), "Expected a non-negative decimal string");

export const BacktestFillModelSchema = z.object({
  spreadBps: z.number().finite().nonnegative().default(10),
  slippageBps: z.number().finite().nonnegative().default(5),
  latencyMs: z.number().int().nonnegative().default(0),
  maxParticipationPct: z.number().finite().positive().max(100).default(2),
  commissionPerShare: nonNegativeDecimalString.default(DEFAULT_COMMISSION_PER_SHARE.toString()),
  minimumCommission: nonNegativeDecimalString.default(DEFAULT_MIN_COMMISSION.toString()),
}).strict();

/**
 * Benchmark return computation for a backtest.
 * - `NONE` → always reports `0.0000` (back-compat default).
 * - `EQUAL_WEIGHT_UNIVERSE` → average per-symbol return from first to last bar
 *   in `barsBySymbol`, equally weighted across symbols. Skips symbols with
 *   fewer than two bars or a zero/negative starting price.
 */
export const BenchmarkModeSchema = z.enum(["NONE", "EQUAL_WEIGHT_UNIVERSE"]);
export type BenchmarkMode = z.infer<typeof BenchmarkModeSchema>;

export const ReplayDatasetConfigSchema = z.object({
  datasetVersion: z.string().min(1),
  engineVersion: z.string().min(1),
  randomSeed: z.string().min(1),
  fillModel: BacktestFillModelSchema.default({}),
  benchmark: BenchmarkModeSchema.default("NONE"),
}).strict();

export const ReplaySignalSchema = z.object({
  signalId: z.string().min(1),
  qualityDecisionId: z.string().min(1),
  symbol: z.string().min(1),
  sessionId: z.string().min(1),
  universeSnapshotAt: z.string().datetime(),
  barTime: z.string().datetime(),
  asOf: z.string().datetime(),
  universeIncluded: z.boolean(),
  risk: RiskEvaluationInputSchema,
  planning: TradePlanningInputSchema.omit({ riskDecision: true, profile: true, asOf: true }),
  outcome: z.object({
    entryPrice: positiveDecimalString,
    exitPrice: positiveDecimalString,
    exitAt: z.string().datetime(),
    exitReason: z.enum(["stop", "target", "time", "emergency", "reconciliation"]),
    availableVolumeShares: z.number().finite().nonnegative(),
  }).strict(),
}).strict();

export const ReplaySessionSchema = z.object({
  sessionId: z.string().min(1),
  sessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  signals: z.array(ReplaySignalSchema),
}).strict();

export const ReplayBacktestInputSchema = z.object({
  userId: z.string().min(1),
  accountId: z.string().min(1).optional(),
  profile: TradingProfileSnapshotSchema,
  strategyVersionId: z.string().min(1),
  config: ReplayDatasetConfigSchema,
  sessions: z.array(ReplaySessionSchema).min(1),
  /** Intraday bars per symbol, sorted ascending by `time`. Optional: when omitted, the forward-performance table returns zero-count rows for every horizon. */
  barsBySymbol: z.record(z.array(z.object({
    time: z.number().int(),
    open: z.number(),
    high: z.number(),
    low: z.number(),
    close: z.number(),
    volume: z.number(),
  }).strict())).optional(),
}).strict();

export type BacktestFillModel = z.infer<typeof BacktestFillModelSchema>;
export type ReplaySignal = z.infer<typeof ReplaySignalSchema>;
export type ReplaySession = z.infer<typeof ReplaySessionSchema>;
export type ReplayBacktestInput = z.infer<typeof ReplayBacktestInputSchema>;

export type BacktestTradeResult = {
  signalId: string;
  symbol: string;
  status: "COMPLETED" | "REJECTED";
  reasonCodes: string[];
  plannedEntryPrice?: string;
  plannedStopPrice?: string;
  plannedTargetPrice?: string;
  plannedQty?: string;
  filledQty?: string;
  entryFillPrice?: string;
  exitFillPrice?: string;
  commission?: string;
  realizedPnl?: string;
  rMultiple?: string;
  exitReason?: string;
  holdTimeSeconds?: number;
};

export type BacktestMetrics = {
  trades: number;
  closedTrades: number;
  rejectedSignals: number;
  wins: number;
  losses: number;
  expectancy: string;
  profitFactor: string;
  totalPnl: string;
  maxDrawdown: string;
  exposureSeconds: number;
  benchmarkReturnPct: string;
};

export type ReplayBacktestResult = {
  datasetVersion: string;
  engineVersion: string;
  randomSeed: string;
  trades: BacktestTradeResult[];
  metrics: BacktestMetrics;
  forwardPerformance: ForwardPerformanceTable;
};

type BacktestPrisma = Omit<typeof prisma, "backtestRun" | "engineMetric"> & {
  backtestRun: {
    create(args: unknown): Promise<{ id: string }>;
    update(args: unknown): Promise<{ id: string }>;
  };
  engineMetric: {
    createMany(args: unknown): Promise<{ count: number }>;
  };
};

function db(): BacktestPrisma {
  return prisma as unknown as BacktestPrisma;
}

function decimal(value: Decimal | string | number): Decimal {
  return new Decimal(value);
}

function money(value: Decimal): string {
  return value.toDecimalPlaces(4).toFixed(4);
}

function qty(value: Decimal): string {
  return value.toDecimalPlaces(8).toFixed(8);
}

function commission(quantity: Decimal, model: BacktestFillModel): Decimal {
  return Decimal.max(quantity.mul(model.commissionPerShare), decimal(model.minimumCommission)).toDecimalPlaces(4);
}

function buyFillPrice(midPrice: Decimal, model: BacktestFillModel): Decimal {
  const halfSpreadBps = decimal(model.spreadBps).div(2);
  return midPrice.mul(decimal(1).plus(halfSpreadBps.plus(model.slippageBps).div(10_000))).toDecimalPlaces(4);
}

function sellFillPrice(midPrice: Decimal, model: BacktestFillModel): Decimal {
  const halfSpreadBps = decimal(model.spreadBps).div(2);
  return midPrice.mul(decimal(1).minus(halfSpreadBps.plus(model.slippageBps).div(10_000))).toDecimalPlaces(4);
}

function volumeConstrainedQty(plannedQty: Decimal, availableVolumeShares: number, model: BacktestFillModel): Decimal {
  const maxQty = decimal(availableVolumeShares).mul(model.maxParticipationPct).div(100).floor();
  return Decimal.min(plannedQty, Decimal.max(new Decimal(0), maxQty)).toDecimalPlaces(8);
}

function reject(signal: ReplaySignal, reasonCodes: string[]): BacktestTradeResult {
  return {
    signalId: signal.signalId,
    symbol: signal.symbol,
    status: "REJECTED",
    reasonCodes,
  };
}

function validatePointInTime(signal: ReplaySignal): string[] {
  const reasons: string[] = [];
  const universeAt = new Date(signal.universeSnapshotAt).getTime();
  const barTime = new Date(signal.barTime).getTime();
  const asOf = new Date(signal.asOf).getTime();
  const exitAt = new Date(signal.outcome.exitAt).getTime();

  if (!signal.universeIncluded) reasons.push("REPLAY_UNIVERSE_MEMBERSHIP_REJECTED");
  if (universeAt > barTime || barTime > asOf) reasons.push("REPLAY_LOOKAHEAD_DETECTED");
  if (exitAt < asOf) reasons.push("REPLAY_LOOKAHEAD_DETECTED");
  if (signal.risk.asOf !== signal.asOf) reasons.push("REPLAY_INPUT_TIMESTAMP_MISMATCH");
  if (signal.risk.candidate.symbol !== signal.symbol || signal.planning.signal.symbol !== signal.symbol) {
    reasons.push("REPLAY_SYMBOL_MISMATCH");
  }
  return [...new Set(reasons)].sort();
}

export function replaySignal(signal: ReplaySignal, profile: ReplayBacktestInput["profile"], model: BacktestFillModel): BacktestTradeResult {
  const pointInTimeReasons = validatePointInTime(signal);
  if (pointInTimeReasons.length > 0) return reject(signal, pointInTimeReasons);

  const riskDecision = evaluateRiskDecision(signal.risk);
  if (riskDecision.outcome !== "APPROVE") return reject(signal, riskDecision.reasonCodes);

  const planningResult = buildDeterministicTradePlan({
    ...signal.planning,
    riskDecision,
    profile,
    asOf: signal.asOf,
  });
  if (planningResult.outcome !== "PLANNED") return reject(signal, planningResult.reasonCodes);

  const plan = planningResult.plan;
  const plannedQty = decimal(plan.entry.quantity);
  const filledQty = volumeConstrainedQty(plannedQty, signal.outcome.availableVolumeShares, model);
  if (filledQty.lte(0)) return reject(signal, ["REPLAY_NO_VOLUME_AVAILABLE"]);

  const plannedEntry = decimal(plan.entry.limitPrice ?? signal.outcome.entryPrice);
  const plannedStop = decimal(plan.protectiveStop.stopPrice ?? signal.risk.proposedTrade.stopPrice);
  const plannedTarget = decimal(plan.target.limitPrice ?? signal.risk.proposedTrade.targetPrice);
  const entryFillPrice = buyFillPrice(decimal(signal.outcome.entryPrice), model);
  const exitFillPrice = sellFillPrice(decimal(signal.outcome.exitPrice), model);
  const totalCommission = commission(filledQty, model).mul(2).toDecimalPlaces(4);
  const realizedPnl = exitFillPrice.sub(entryFillPrice).mul(filledQty).sub(totalCommission).toDecimalPlaces(4);
  const plannedRisk = plannedEntry.sub(plannedStop).mul(filledQty);
  const rMultiple = plannedRisk.gt(0) ? realizedPnl.div(plannedRisk).toDecimalPlaces(4) : new Decimal(0);
  const holdTimeSeconds = Math.max(0, Math.floor((new Date(signal.outcome.exitAt).getTime() - new Date(signal.asOf).getTime() - model.latencyMs) / 1000));

  return {
    signalId: signal.signalId,
    symbol: signal.symbol,
    status: "COMPLETED",
    reasonCodes: [],
    plannedEntryPrice: money(plannedEntry),
    plannedStopPrice: money(plannedStop),
    plannedTargetPrice: money(plannedTarget),
    plannedQty: qty(plannedQty),
    filledQty: qty(filledQty),
    entryFillPrice: money(entryFillPrice),
    exitFillPrice: money(exitFillPrice),
    commission: money(totalCommission),
    realizedPnl: money(realizedPnl),
    rMultiple: rMultiple.toFixed(4),
    exitReason: signal.outcome.exitReason,
    holdTimeSeconds,
  };
}

/**
 * Compute the benchmark return for the run window.
 *
 * Returns a 4dp decimal string representing the equal-weight average of
 * `(lastClose - firstClose) / firstClose` across all symbols with at least
 * two bars and a positive starting close. Returns `"0.0000"` when:
 * - `mode === "NONE"`,
 * - `barsBySymbol` is empty/undefined,
 * - no symbol contributes a valid return.
 *
 * Time ordering within each symbol is the caller's responsibility — callers
 * must hand over bars already sorted ascending by `time`.
 */
export function calculateBenchmarkReturnPct(
  barsBySymbol: ReplayBacktestInput["barsBySymbol"],
  mode: BenchmarkMode,
): string {
  if (mode === "NONE" || !barsBySymbol) return "0.0000";

  const symbols = Object.keys(barsBySymbol);
  if (symbols.length === 0) return "0.0000";

  let sumReturn = new Decimal(0);
  let contributors = 0;

  for (const symbol of symbols) {
    const bars = barsBySymbol[symbol];
    if (!bars || bars.length < 2) continue;
    const firstClose = new Decimal(bars[0].close);
    if (firstClose.lte(0)) continue;
    const lastClose = new Decimal(bars[bars.length - 1].close);
    sumReturn = sumReturn.plus(lastClose.sub(firstClose).div(firstClose).mul(100));
    contributors += 1;
  }

  if (contributors === 0) return "0.0000";
  return sumReturn.div(contributors).toDecimalPlaces(4).toFixed(4);
}

export function calculateBacktestMetrics(
  trades: BacktestTradeResult[],
  options?: { barsBySymbol?: ReplayBacktestInput["barsBySymbol"]; benchmark?: BenchmarkMode },
): BacktestMetrics {
  const completed = trades.filter((trade) => trade.status === "COMPLETED");
  const rejectedSignals = trades.length - completed.length;
  let totalPnl = new Decimal(0);
  let grossProfit = new Decimal(0);
  let grossLoss = new Decimal(0);
  let equity = new Decimal(0);
  let peakEquity = new Decimal(0);
  let maxDrawdown = new Decimal(0);
  let wins = 0;
  let losses = 0;
  let exposureSeconds = 0;

  for (const trade of completed) {
    const pnl = decimal(trade.realizedPnl ?? "0");
    totalPnl = totalPnl.plus(pnl);
    equity = equity.plus(pnl);
    peakEquity = Decimal.max(peakEquity, equity);
    maxDrawdown = Decimal.max(maxDrawdown, peakEquity.sub(equity));
    exposureSeconds += trade.holdTimeSeconds ?? 0;
    if (pnl.gt(0)) {
      wins += 1;
      grossProfit = grossProfit.plus(pnl);
    } else if (pnl.lt(0)) {
      losses += 1;
      grossLoss = grossLoss.plus(pnl.abs());
    }
  }

  const expectancy = completed.length > 0 ? totalPnl.div(completed.length).toDecimalPlaces(4) : new Decimal(0);
  const profitFactor = grossLoss.gt(0) ? grossProfit.div(grossLoss).toDecimalPlaces(4) : grossProfit.gt(0) ? new Decimal(9999) : new Decimal(0);

  return {
    trades: trades.length,
    closedTrades: completed.length,
    rejectedSignals,
    wins,
    losses,
    expectancy: money(expectancy),
    profitFactor: profitFactor.toFixed(4),
    totalPnl: money(totalPnl),
    maxDrawdown: money(maxDrawdown),
    exposureSeconds,
    benchmarkReturnPct: calculateBenchmarkReturnPct(options?.barsBySymbol, options?.benchmark ?? "NONE"),
  };
}

export function runReplayBacktest(input: ReplayBacktestInput | unknown): ReplayBacktestResult {
  const parsed = ReplayBacktestInputSchema.parse(input);
  const signals = parsed.sessions
    .flatMap((session) => session.signals)
    .sort((left, right) => `${left.asOf}:${left.signalId}`.localeCompare(`${right.asOf}:${right.signalId}`));
  const trades = signals.map((signal) => replaySignal(signal, parsed.profile, parsed.config.fillModel));

  const barsBySymbol = parsed.barsBySymbol ?? {};
  const sweepSignals = signals.map((signal) => ({
    signalId: signal.signalId,
    symbol: signal.symbol,
    barTime: new Date(signal.barTime).getTime(),
  }));
  const forwardPerformance = sweepForwardPerformance({
    signals: sweepSignals,
    barsBySymbol: barsBySymbol as Readonly<Record<string, ReadonlyArray<ForwardPerformanceBar>>>,
    horizons: DEFAULT_FORWARD_HORIZONS_BARS,
  });

  return {
    datasetVersion: parsed.config.datasetVersion,
    engineVersion: parsed.config.engineVersion,
    randomSeed: parsed.config.randomSeed,
    trades,
    metrics: calculateBacktestMetrics(trades, {
      barsBySymbol: parsed.barsBySymbol,
      benchmark: parsed.config.benchmark,
    }),
    forwardPerformance: ForwardPerformanceTableSchema.parse(forwardPerformance),
  };
}

export function splitWalkForwardSessions<T extends { sessionDate: string }>(sessions: T[], trainSessions: number): Array<{ train: T[]; test: T[] }> {
  const sorted = [...sessions].sort((left, right) => left.sessionDate.localeCompare(right.sessionDate));
  const windows: Array<{ train: T[]; test: T[] }> = [];
  for (let index = trainSessions; index < sorted.length; index += 1) {
    windows.push({ train: sorted.slice(index - trainSessions, index), test: [sorted[index]] });
  }
  return windows;
}

export async function persistBacktestRun(input: {
  userId: string;
  accountId?: string | null;
  profileVersionId: string;
  strategyVersionId: string;
  datasetVersion: string;
  config: unknown;
  randomSeed: string;
  result: ReplayBacktestResult;
  now?: Date;
}): Promise<{ id: string }> {
  const now = input.now ?? new Date();
  const run = await db().backtestRun.create({
    data: {
      userId: input.userId,
      accountId: input.accountId ?? null,
      profileVersionId: input.profileVersionId,
      strategyVersionId: input.strategyVersionId,
      status: "COMPLETED",
      datasetVersion: input.datasetVersion,
      config: input.config as never,
      randomSeed: input.randomSeed,
      metrics: input.result.metrics as never,
      startedAt: now,
      completedAt: now,
    },
    select: { id: true },
  } as never) as { id: string };

  await db().engineMetric.createMany({
    data: [
      ...Object.entries(input.result.metrics)
        .filter(([, value]) => typeof value === "number" || typeof value === "string")
        .map(([name, value]) => ({
          scope: "BACKTEST",
          scopeId: run.id,
          backtestId: run.id,
          name,
          value: new Decimal(value),
          unit: name.includes("Seconds") ? "seconds" : null,
          tags: { datasetVersion: input.datasetVersion, randomSeed: input.randomSeed },
          measuredAt: now,
        })),
      ...input.result.forwardPerformance.horizons.flatMap((row) => [
        { scope: "BACKTEST", scopeId: run.id, backtestId: run.id, name: `forward_return_${row.horizonBars}bars`, value: new Decimal(row.avgReturn), unit: "pct", tags: { datasetVersion: input.datasetVersion, randomSeed: input.randomSeed, horizonBars: row.horizonBars }, measuredAt: now },
        { scope: "BACKTEST", scopeId: run.id, backtestId: run.id, name: `forward_winrate_${row.horizonBars}bars`, value: new Decimal(row.winRate), unit: "pct", tags: { datasetVersion: input.datasetVersion, randomSeed: input.randomSeed, horizonBars: row.horizonBars }, measuredAt: now },
        { scope: "BACKTEST", scopeId: run.id, backtestId: run.id, name: `forward_mae_${row.horizonBars}bars`, value: new Decimal(row.mae), unit: "price", tags: { datasetVersion: input.datasetVersion, randomSeed: input.randomSeed, horizonBars: row.horizonBars }, measuredAt: now },
        { scope: "BACKTEST", scopeId: run.id, backtestId: run.id, name: `forward_mfe_${row.horizonBars}bars`, value: new Decimal(row.mfe), unit: "price", tags: { datasetVersion: input.datasetVersion, randomSeed: input.randomSeed, horizonBars: row.horizonBars }, measuredAt: now },
        { scope: "BACKTEST", scopeId: run.id, backtestId: run.id, name: `forward_tradecount_${row.horizonBars}bars`, value: new Decimal(row.tradeCount), unit: "count", tags: { datasetVersion: input.datasetVersion, randomSeed: input.randomSeed, horizonBars: row.horizonBars }, measuredAt: now },
      ]),
    ],
    skipDuplicates: true,
  } as never);

  return run;
}
