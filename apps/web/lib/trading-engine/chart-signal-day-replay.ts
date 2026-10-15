import { Decimal } from "@prisma/client/runtime/library";
import { existsSync, readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { z } from "zod";
import { type Bar, type Quote } from "@/lib/market-data/types";
import { AUTONOMOUS_ENTRY_INTERVAL, DEFAULT_MIN_AUTONOMOUS_ENTRY_BARS, resolveAutonomousEntryInterval } from "./autonomous-chart-signal-runner";
import { buildDeterministicTradePlan } from "./trade-planning";
import { filterBarsToTorontoSession } from "./day-replay-cli";
import { STRATEGY_CONTRACT_VERSION } from "./pipeline-contracts";
import { evaluateRiskDecision } from "./risk-evaluation";
import {
  evaluateChartSignalQuality,
  selectChartEntrySignal,
  type ChartEntrySequenceState,
} from "./chart-signal-entry";
import {
  detectTradeCandidateSignals,
  type TradeCandidateSignal,
} from "./trade-candidate-markers";
import {
  DEFAULT_TRADING_PROFILE,
  TradingProfileSnapshotSchema,
  type TradingProfileSnapshot,
} from "./trading-profile";
import { getXtseSession } from "./xtse-calendar";
import { calculateChartAtr14 as calculateAtr14 } from "./chart-entry-volatility";
import { evaluateChartDailyLiquidity } from "./chart-daily-liquidity";

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");
const positiveBalance = z.number().finite().positive();
const decimalString = z.string().regex(/^-?\d+(?:\.\d+)?$/, "Expected a decimal string");

export const CHART_SIGNAL_REPLAY_INTERVAL = AUTONOMOUS_ENTRY_INTERVAL;
export const CHART_SIGNAL_REPLAY_INTRADAY_RANGE = "5d";
export const CHART_SIGNAL_REPLAY_DAILY_RANGE = "3mo";

function normalizeCliSymbols(value: string | readonly string[]): string[] {
  const raw = Array.isArray(value) ? value : [value];
  return [...new Set(raw.flatMap((item) => item.split(",")).map((item) => item.trim().toUpperCase()).filter(Boolean))];
}

export const ChartSignalReplayCliArgsSchema = z.object({
  profile: z.string().min(1).default("DEFAULT"),
  symbol: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)])
    .transform((value, ctx) => {
      const symbols = normalizeCliSymbols(value);
      if (symbols.length === 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Expected at least one non-empty symbol" });
        return z.NEVER;
      }
      return symbols;
    }),
  date: dateString.optional(),
  dateFrom: dateString.optional(),
  dateTo: dateString.optional(),
  balance: positiveBalance,
  json: z.boolean().default(false),
  help: z.boolean().default(false),
  /** When true (default), an in-signal on the same bar as any out-signal is vetoed. */
  vetoSameBarOutSignal: z.boolean().default(true),
  /**
   * Maximum number of bars ahead of an in-signal at which a coherent out-signal
   * will still veto entry. Default Infinity (current behavior: any future out
   * vetoes). Set to 0 to disable future-bar veto; same-bar still subject to
   * vetoSameBarOutSignal.
   */
  vetoOutSignalBarsAhead: z.coerce.number().int().min(0).optional(),
}).strict().superRefine((value, ctx) => {
  const hasSingleDate = Boolean(value.date);
  const hasRangeStart = Boolean(value.dateFrom);
  const hasRangeEnd = Boolean(value.dateTo);
  if (hasSingleDate && (hasRangeStart || hasRangeEnd)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["date"], message: "Use either --date or --dateFrom/--dateTo, not both" });
  }
  if (!hasSingleDate && (!hasRangeStart || !hasRangeEnd)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["date"], message: "Expected --date or both --dateFrom and --dateTo" });
  }
  if (value.dateFrom && value.dateTo && value.dateFrom > value.dateTo) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["dateFrom"], message: "--dateFrom must be on or before --dateTo" });
  }
});

export type ChartSignalReplayCliArgs = z.infer<typeof ChartSignalReplayCliArgsSchema>;

export type ParsedChartSignalReplayCli =
  | { kind: "args"; args: ChartSignalReplayCliArgs }
  | { kind: "help" }
  | { kind: "error"; message: string };

export interface ChartSignalReplayMarketDataService {
  getBars(symbol: string, interval: string, range: string): Promise<{ bars: Bar[]; meta?: unknown }>;
  getBarsForPeriod?(symbol: string, interval: string, period1: number, period2: number): Promise<{ bars: Bar[]; meta?: unknown }>;
}

export interface ChartSignalReplayDeps {
  marketDataService: ChartSignalReplayMarketDataService;
  now?: Date;
  cwd?: string;
  detectSignals?: typeof detectTradeCandidateSignals;
  vetoSameBarOutSignal?: boolean;
  vetoOutSignalBarsAhead?: number;
}

export type ChartSignalReplayDecision =
  | "WAIT"
  | "WATCH"
  | "REJECT"
  | "ENTER"
  | "HOLD"
  | "EXIT_STOP"
  | "EXIT_TARGET"
  | "EXIT_TIME";

export interface ChartSignalReplayTimelineRow {
  index: number;
  barTime: string;
  decision: ChartSignalReplayDecision;
  close: number;
  visibleBars: number;
  positionState: "FLAT" | "OPEN" | "CLOSED";
  reasons: string[];
  signal: TradeCandidateSignal | null;
  quality: unknown | null;
  allocationPreview: unknown | null;
  trade: ChartSignalReplayTrade | null;
  realizedPnl: string;
  unrealizedPnl: string;
  cash: string;
  equity: string;
}

export interface ChartSignalReplayTrade {
  id: string;
  symbol: string;
  entryAt: string;
  entryPrice: string;
  quantity: string;
  stopPrice: string;
  targetPrice: string;
  exitAt: string | null;
  exitPrice: string | null;
  exitReason: "stop" | "target" | "time" | "open" | null;
  realizedPnl: string;
  mae: string;
  mfe: string;
}

export interface ChartSignalReplayResult {
  run: {
    mode: "chart-signal";
    profile: { id: string; versionId: string; name: string };
    symbol: string;
    date: string;
    interval: string;
    initialBalance: string;
    startedAt: string;
    completedAt: string;
  };
  timeline: ChartSignalReplayTimelineRow[];
  trades: ChartSignalReplayTrade[];
  summary: {
    barsProcessed: number;
    trades: number;
    wins: number;
    losses: number;
    realizedPnl: string;
    unrealizedPnl: string;
    endingCash: string;
    endingEquity: string;
    rejectedEntries: number;
    verdict: "GOOD_DAY" | "BAD_DAY" | "INCONCLUSIVE_SAMPLE";
  };
}

export interface ChartSignalReplayError {
  outcome: "ERROR";
  message: string;
  stack?: string;
}

export interface ChartSignalReplaySymbolError extends ChartSignalReplayError {
  symbol: string;
}

export interface ChartSignalReplayBatchResult {
  run: {
    mode: "chart-signal-batch";
    profile: { id: string; versionId: string; name: string };
    symbols: string[];
    date: string;
    interval: string;
    initialBalance: string;
    startedAt: string;
    completedAt: string;
  };
  results: ChartSignalReplayResult[];
  errors: ChartSignalReplaySymbolError[];
  summary: {
    symbols: number;
    succeeded: number;
    failed: number;
    trades: number;
    wins: number;
    losses: number;
    realizedPnl: string;
    unrealizedPnl: string;
    endingEquity: string;
    verdict: "GOOD_DAY" | "BAD_DAY" | "INCONCLUSIVE_SAMPLE" | "PARTIAL_FAILURE" | "FAILED";
  };
}

export type ChartSignalReplaySingleDayRunResult = ChartSignalReplayResult | ChartSignalReplayBatchResult;

export interface ChartSignalReplayDateRangeDay {
  date: string;
  initialBalance: string;
  endingEquity: string;
  result: ChartSignalReplaySingleDayRunResult;
}

export interface ChartSignalReplayDateRangeResult {
  run: {
    mode: "chart-signal-date-range";
    profile: { id: string; versionId: string; name: string };
    symbols: string[];
    dateFrom: string;
    dateTo: string;
    dates: string[];
    interval: string;
    initialBalance: string;
    startedAt: string;
    completedAt: string;
  };
  days: ChartSignalReplayDateRangeDay[];
  summary: {
    days: number;
    symbols: number;
    trades: number;
    wins: number;
    losses: number;
    realizedPnl: string;
    unrealizedPnl: string;
    endingEquity: string;
    verdict: "GOOD_DAY" | "BAD_DAY" | "INCONCLUSIVE_SAMPLE" | "PARTIAL_FAILURE" | "FAILED";
  };
}

export type ChartSignalReplayCliRunResult = ChartSignalReplaySingleDayRunResult | ChartSignalReplayDateRangeResult;

function addUtcDays(date: string, days: number): string {
  const next = new Date(`${date}T00:00:00.000Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

export function getChartSignalReplayDates(args: ChartSignalReplayCliArgs): string[] {
  if (args.date) return [args.date];
  if (!args.dateFrom || !args.dateTo) return [];
  const dates: string[] = [];
  for (let date = args.dateFrom; date <= args.dateTo; date = addUtcDays(date, 1)) dates.push(date);
  return dates;
}

function parseArgs(argv: readonly string[]): ParsedChartSignalReplayCli {
  const out: Record<string, unknown> = {};
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") return { kind: "help" };
    if (!arg.startsWith("--")) return { kind: "error", message: `Unexpected positional argument: ${arg}` };
    const eq = arg.indexOf("=");
    if (eq === -1) {
      out[arg.slice(2)] = true;
      continue;
    }
    const key = arg.slice(2, eq);
    const raw = arg.slice(eq + 1);
    if (key === "balance") {
      const balance = Number(raw);
      if (!Number.isFinite(balance) || balance <= 0) return { kind: "error", message: `--balance must be a positive number, got: ${raw}` };
      out.balance = balance;
      continue;
    }
    if (key === "json") {
      out.json = raw === "true" || raw === "1";
      continue;
    }
    if (key === "symbol") {
      const existing = out.symbol;
      out.symbol = typeof existing === "string" ? [existing, raw] : Array.isArray(existing) ? [...existing, raw] : raw;
      continue;
    }
    if (key === "vetoSameBarOutSignal") {
      if (raw !== "true" && raw !== "false" && raw !== "1" && raw !== "0") {
        return { kind: "error", message: `--vetoSameBarOutSignal must be true or false, got: ${raw}` };
      }
      out.vetoSameBarOutSignal = raw === "true" || raw === "1";
      continue;
    }
    if (key === "vetoOutSignalBarsAhead") {
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 0) {
        return { kind: "error", message: `--vetoOutSignalBarsAhead must be a non-negative integer, got: ${raw}` };
      }
      out.vetoOutSignalBarsAhead = parsed;
      continue;
    }
    out[key] = raw;
  }

  const parsed = ChartSignalReplayCliArgsSchema.safeParse(out);
  if (!parsed.success) {
    return { kind: "error", message: parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("\n") };
  }
  return { kind: "args", args: parsed.data };
}

export function parseChartSignalReplayCliArgs(argv: readonly string[]): ParsedChartSignalReplayCli {
  return parseArgs(argv);
}

export function resolveChartSignalReplayProfile(profileRef: string, cwd: string = process.cwd()): TradingProfileSnapshot {
  if (profileRef === "DEFAULT") return DEFAULT_TRADING_PROFILE;
  const path = resolvePath(cwd, profileRef);
  const workspacePath = resolvePath(cwd, "../..", profileRef);
  const profilePath = existsSync(path) ? path : existsSync(workspacePath) ? workspacePath : path;
  if (!existsSync(profilePath)) throw new Error(`Profile file not found: ${profileRef}`);
  const raw = readFileSync(profilePath, "utf8");
  const parsed = JSON.parse(raw) as unknown;
  const candidate = typeof parsed === "object" && parsed !== null && "profile" in parsed
    ? (parsed as { profile: unknown }).profile
    : parsed;
  const profile = TradingProfileSnapshotSchema.safeParse(candidate);
  if (!profile.success) {
    throw new Error(`Profile file is invalid: ${profile.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ")}`);
  }
  return profile.data;
}

function decimal(value: string | number | Decimal): Decimal {
  return new Decimal(value);
}

function money(value: string | number | Decimal): string {
  return decimal(value).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

function wholeQty(value: string | number | Decimal): string {
  return decimal(value).floor().toFixed(0);
}

function iso(bar: Pick<Bar, "time">): string {
  return new Date(bar.time * 1000).toISOString();
}

function buildReplayQuote(input: { symbol: string; bars: readonly Bar[]; dailyBars: readonly Bar[] }): Quote {
  const latest = input.bars.at(-1);
  if (!latest) throw new Error("Cannot build replay quote without bars");
  const first = input.bars[0] ?? latest;
  const previousClose = input.dailyBars.at(-1)?.close ?? first.open;
  const high = Math.max(...input.bars.map((bar) => bar.high));
  const low = Math.min(...input.bars.map((bar) => bar.low));
  const volume = input.bars.reduce((sum, bar) => sum + bar.volume, 0);
  return {
    symbol: input.symbol,
    shortName: input.symbol,
    longName: input.symbol,
    price: latest.close,
    previousClose,
    change: latest.close - previousClose,
    changePercent: previousClose > 0 ? ((latest.close - previousClose) / previousClose) * 100 : 0,
    open: first.open,
    high,
    low,
    volume,
    bidPrice: null,
    askPrice: null,
    currency: input.symbol.endsWith(".TO") ? "CAD" : "USD",
    exchange: input.symbol.endsWith(".TO") ? "TOR" : "NASDAQ",
    exchangeName: input.symbol.endsWith(".TO") ? "Toronto" : "Nasdaq",
    marketState: "REGULAR",
    instrumentType: "EQUITY",
    updatedAt: iso(latest),
  };
}

function finiteEvidenceNumber(signal: TradeCandidateSignal, keys: string[]): number | null {
  for (const key of keys) {
    const value = signal.evidence[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  }
  return null;
}


function derivePrices(input: { signal: TradeCandidateSignal; quote: Quote; bars: readonly Bar[]; profile: TradingProfileSnapshot }) {
  const entryPrice = input.quote.price > 0 ? input.quote.price : input.bars.at(-1)?.close ?? 0;
  const atr14 = calculateAtr14(input.bars);
  // Use 14-period ATR only for the stop floor. Session ATR (full intraday high-low)
  // was previously preferred but inflated the floor on choppy days to 5–10× the
  // realized per-bar volatility, causing most signals to be rejected as
  // STOP_DISTANCE_ABOVE_MAX_ATR even when their per-bar wicks were well within range.
  const atrForFloor = atr14;
  const minimumStopDistance = Math.max(
    entryPrice * input.profile.quality.minStopBps / 10_000,
    atrForFloor && atrForFloor > 0 ? atrForFloor * input.profile.quality.minStopAtrMultiple : 0,
  );
  const fallbackStopDistance = Math.max(entryPrice * 0.02, minimumStopDistance);
  const evidenceStop = finiteEvidenceNumber(input.signal, ["compressedLow", "support", "sma", "vwap", "low"]);
  const evidenceStopDistance = evidenceStop && evidenceStop < entryPrice ? entryPrice - evidenceStop : null;
  const stopDistance = Math.max(evidenceStopDistance ?? fallbackStopDistance, minimumStopDistance);
  const stopPrice = Math.max(0.01, entryPrice - stopDistance);
  const targetPrice = entryPrice + stopDistance * input.profile.quality.minRewardRisk;
  return { entryPrice, stopPrice, targetPrice };
}

function setupForMarker(signal: TradeCandidateSignal): "BREAKOUT" | "BREAKOUT_RETEST" | "VWAP_RECLAIM" | "TREND_PULLBACK" | "RANGE_BREAK" {
  switch (signal.id) {
    case "fvg_retrace_bullish": return "BREAKOUT_RETEST";
    case "liquidity_sweep_bullish": return "TREND_PULLBACK";
    default: return "BREAKOUT";
  }
}


function buildEntryTrade(input: {
  symbol: string;
  profile: TradingProfileSnapshot;
  initialBalance: string;
  cashAvailable: Decimal;
  openPositionCount: number;
  signal: TradeCandidateSignal;
  qualityScore: number;
  prices: { entryPrice: number; stopPrice: number; targetPrice: number };
  quote: Quote;
  dailyBars: readonly Bar[];
  asOf: string;
}): { trade: ChartSignalReplayTrade; allocationPreview: Record<string, unknown> } | { rejectedReasonCodes: string[]; allocationPreview: Record<string, unknown> | null } {
  const dailyLiquidity = evaluateChartDailyLiquidity({
    dailyBars: input.dailyBars,
    asOf: new Date(input.asOf),
    profile: input.profile,
  });
  if (!dailyLiquidity.passed || dailyLiquidity.evidence.advShares === null) {
    return { rejectedReasonCodes: dailyLiquidity.reasons, allocationPreview: null };
  }
  const riskInput = {
    candidate: {
      analysisId: `chart-signal-replay-${input.symbol}-${input.signal.time}`,
      userId: "chart-signal-replay-user",
      accountId: "chart-signal-replay-account",
      symbol: input.symbol,
      strategyVersion: "chart-signal-v1",
      profileVersionId: input.profile.profileVersionId,
      barTime: input.asOf,
      qualityPassed: true as const,
      score: Math.max(0, Math.min(100, Math.round(input.qualityScore))),
    },
    account: {
      id: "chart-signal-replay-account",
      currency: "CAD" as const,
      equity: input.initialBalance,
      cashAvailable: money(input.cashAvailable),
    },
    proposedTrade: {
      symbol: input.symbol,
      direction: "long" as const,
      entryPrice: money(input.prices.entryPrice),
      stopPrice: money(input.prices.stopPrice),
      targetPrice: money(input.prices.targetPrice),
      latestPrice: money(input.quote.price),
      estimatedSlippageBps: input.profile.risk.maxSlippageBps,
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
    liquidity: { averageDailyVolumeShares: Math.max(1, Math.round(dailyLiquidity.evidence.advShares)) },
    controls: { killSwitchActive: false, inputsStale: false },
    profile: input.profile,
    asOf: input.asOf,
  };
  const riskDecision = evaluateRiskDecision(riskInput);
  const allocationPreview = riskDecision.outcome === "APPROVE"
    ? {
      outcome: "APPROVED",
      approvedQty: riskDecision.approvedQty,
      riskAmount: riskDecision.riskAmount,
      buyingPowerRequired: riskDecision.buyingPowerRequired,
      reasonCodes: [],
    }
    : { outcome: "REJECTED", approvedQty: null, riskAmount: null, buyingPowerRequired: null, reasonCodes: riskDecision.reasonCodes };
  if (riskDecision.outcome !== "APPROVE") return { rejectedReasonCodes: riskDecision.reasonCodes, allocationPreview };

  const setup = setupForMarker(input.signal);
  const planning = buildDeterministicTradePlan({
    signal: {
      contractVersion: STRATEGY_CONTRACT_VERSION,
      signalId: `chart-signal-replay-signal-${input.symbol}-${input.signal.time}`,
      profileVersionId: input.profile.profileVersionId,
      strategyVersionId: "chart-signal-v1",
      setup,
      direction: "LONG",
      symbol: input.symbol,
      barTime: input.asOf,
      state: "TRIGGERED",
      triggerPrice: money(input.prices.entryPrice),
      invalidationPrice: money(input.prices.stopPrice),
      targetPrice: money(input.prices.targetPrice),
      expiresAt: new Date(new Date(input.asOf).getTime() + 10 * 60_000).toISOString(),
      evidence: [{
        code: `SETUP_${setup}_TRIGGERED`,
        passed: true,
        message: input.signal.reasons[0] ?? `${input.signal.id} triggered`,
        measured: input.signal.evidence,
      }],
    },
    qualityDecisionId: `chart-signal-replay-quality-${input.symbol}-${input.signal.time}`,
    riskDecision,
    profile: input.profile,
    asOf: input.asOf,
    market: { currentPrice: money(input.quote.price) },
    execution: { tickSize: "0.01", lotSize: 1, entryLimitPrice: money(input.prices.entryPrice) },
  });
  if (planning.outcome !== "PLANNED") return { rejectedReasonCodes: planning.reasonCodes, allocationPreview };

  return {
    allocationPreview,
    trade: {
      id: `chart-signal-replay-trade-${input.symbol}-${input.signal.time}`,
      symbol: input.symbol,
      entryAt: input.asOf,
      entryPrice: planning.plan.entry.limitPrice ?? money(input.prices.entryPrice),
      quantity: wholeQty(planning.plan.entry.quantity),
      stopPrice: planning.plan.protectiveStop.stopPrice ?? money(input.prices.stopPrice),
      targetPrice: planning.plan.target.limitPrice ?? money(input.prices.targetPrice),
      exitAt: null,
      exitPrice: null,
      exitReason: null,
      realizedPnl: "0.0000",
      mae: "0.0000",
      mfe: "0.0000",
    },
  };
}

function markToMarket(trade: ChartSignalReplayTrade, bar: Bar): { unrealizedPnl: Decimal; mae: string; mfe: string } {
  const entry = decimal(trade.entryPrice);
  const qty = decimal(trade.quantity);
  const close = decimal(bar.close);
  const low = decimal(bar.low);
  const high = decimal(bar.high);
  const unrealizedPnl = close.sub(entry).mul(qty);
  const mae = Decimal.min(decimal(trade.mae), low.sub(entry).mul(qty));
  const mfe = Decimal.max(decimal(trade.mfe), high.sub(entry).mul(qty));
  return { unrealizedPnl, mae: money(mae), mfe: money(mfe) };
}

function maybeExitTrade(input: { trade: ChartSignalReplayTrade; bar: Bar; barTime: string; forcedExitAt: Date | null }): ChartSignalReplayTrade | null {
  const stop = Number(input.trade.stopPrice);
  const target = Number(input.trade.targetPrice);
  let exitPrice: number | null = null;
  let exitReason: ChartSignalReplayTrade["exitReason"] = null;

  if (input.bar.low <= stop) {
    exitPrice = stop;
    exitReason = "stop";
  } else if (input.bar.high >= target) {
    exitPrice = target;
    exitReason = "target";
  } else if (input.forcedExitAt && new Date(input.barTime).getTime() >= input.forcedExitAt.getTime()) {
    exitPrice = input.bar.close;
    exitReason = "time";
  }

  if (exitPrice === null || exitReason === null) return null;
  const qty = decimal(input.trade.quantity);
  const realizedPnl = decimal(exitPrice).sub(input.trade.entryPrice).mul(qty);
  return {
    ...input.trade,
    exitAt: input.barTime,
    exitPrice: money(exitPrice),
    exitReason,
    realizedPnl: money(realizedPnl),
  };
}

export function buildChartSignalDayReplay(input: {
  profile: TradingProfileSnapshot;
  symbol: string;
  date: string;
  initialBalance: string;
  intradayBars: readonly Bar[];
  dailyBars?: readonly Bar[];
  startedAt?: Date;
  detectSignals?: typeof detectTradeCandidateSignals;
  entryInterval?: string;
  /** Override the default chart-signal veto behavior. Default true (defensive). */
  vetoSameBarOutSignal?: boolean;
  /** Override the future out-signal ahead-window (bars). Default Infinity. */
  vetoOutSignalBarsAhead?: number;
}): ChartSignalReplayResult {
  const symbol = input.symbol.toUpperCase();
  const date = dateString.parse(input.date);
  const entryInterval = input.entryInterval ?? input.profile.autonomous.entryInterval;
  if (entryInterval !== "2m" && entryInterval !== "5m") throw new Error(`Unsupported chart entry interval: ${entryInterval}`);
  const entryIntervalMs = entryInterval === "2m" ? 120_000 : 300_000;
  const detectorBars = [...input.intradayBars]
    .filter((bar) => Number.isFinite(bar.time))
    .sort((a, b) => a.time - b.time);
  const bars = filterBarsToTorontoSession(detectorBars, date);
  const replayEnd = bars.at(-1)?.time;
  const signalHistoryBars = replayEnd === undefined
    ? []
    : detectorBars.filter((bar) => bar.time <= replayEnd);
  const dailyBars = evaluateChartDailyLiquidity({
    dailyBars: input.dailyBars,
    asOf: new Date(`${date}T16:00:00.000Z`),
    profile: input.profile,
  }).completedBars;
  const session = getXtseSession(new Date(`${date}T16:00:00.000Z`));
  const startedAt = input.startedAt ?? new Date();
  const detectSignals = input.detectSignals ?? detectTradeCandidateSignals;
  const vetoSameBarOutSignal = input.vetoSameBarOutSignal ?? true;
  const vetoOutSignalBarsAhead = input.vetoOutSignalBarsAhead;
  const replaySignals = detectSignals(signalHistoryBars, { activeLastBar: false });

  let cash = decimal(input.initialBalance);
  let realizedPnl = decimal(0);
  let openTrade: ChartSignalReplayTrade | null = null;
  let openPositionCount = 0;
  let rejectedEntries = 0;
  let maxEquity = decimal(input.initialBalance);
  const closedTrades: ChartSignalReplayTrade[] = [];
  const timeline: ChartSignalReplayTimelineRow[] = [];

  for (let index = 0; index < bars.length; index += 1) {
    const bar = bars[index];
    const barTime = iso(bar);
    let rowDecision: ChartSignalReplayDecision = openTrade ? "HOLD" : "WAIT";
    let rowReasons: string[] = openTrade ? ["Simulated chart-signal position is open"] : ["No actionable chart signal"];
    let rowSignal: TradeCandidateSignal | null = null;
    let rowQuality: unknown | null = null;
    let rowAllocationPreview: unknown | null = null;
    let rowTrade: ChartSignalReplayTrade | null = openTrade;
    let rowUnrealizedPnl = decimal(0);

    const visibleSignals = replaySignals.filter((signal) => signal.time <= bar.time);
    const visibleBars = signalHistoryBars.filter((visibleBar) => visibleBar.time <= bar.time);

    if (openTrade) {
      const currentTrade: ChartSignalReplayTrade = openTrade;
      const mtm = markToMarket(currentTrade, bar);
      openTrade = { ...currentTrade, mae: mtm.mae, mfe: mtm.mfe };
      rowTrade = openTrade;
      rowUnrealizedPnl = mtm.unrealizedPnl;
      const exited = maybeExitTrade({ trade: openTrade, bar, barTime, forcedExitAt: session.forcedExitAt });
      if (exited) {
        rowDecision = exited.exitReason === "stop" ? "EXIT_STOP" : exited.exitReason === "target" ? "EXIT_TARGET" : "EXIT_TIME";
        rowReasons = [`Exited by ${exited.exitReason}`];
        realizedPnl = realizedPnl.plus(exited.realizedPnl);
        cash = cash.plus(decimal(exited.exitPrice ?? exited.entryPrice).mul(exited.quantity));
        closedTrades.push(exited);
        rowTrade = exited;
        rowUnrealizedPnl = decimal(0);
        openTrade = null;
        openPositionCount = 0;
      }
    } else {
      const decisionTime = new Date(bar.time * 1000 + entryIntervalMs);
      const quote = { ...buildReplayQuote({ symbol, bars: visibleBars, dailyBars }), updatedAt: decisionTime.toISOString() };
      const selection = selectChartEntrySignal(visibleSignals, visibleBars, { vetoSameBarOutSignal, vetoOutSignalBarsAhead });
      if (selection.action === "SELECTED") {
        rowSignal = selection.signal;
        const prices = derivePrices({ signal: selection.signal, quote, bars: visibleBars, profile: input.profile });
        const quality = evaluateChartSignalQuality({
          executionContext: "PAPER",
          signal: selection.signal,
          quote,
          bars: visibleBars,
          dailyBars: input.dailyBars,
          entryPrice: prices.entryPrice,
          stopPrice: prices.stopPrice,
          targetPrice: prices.targetPrice,
          // Provider bar timestamps identify candle opens; replay evaluates completed candles.
          asOf: decisionTime,
          entryInterval,
          profile: input.profile,
          minBars: DEFAULT_MIN_AUTONOMOUS_ENTRY_BARS,
        });
        rowQuality = quality;
        if (!quality.passed) {
          rowDecision = "REJECT";
          rowReasons = quality.rejectedReasons;
          rejectedEntries += 1;
        } else {
          const entry = buildEntryTrade({
            symbol,
            profile: input.profile,
            initialBalance: input.initialBalance,
            cashAvailable: cash,
            openPositionCount,
            signal: selection.signal,
            qualityScore: quality.score,
            prices,
            quote,
            dailyBars,
            asOf: decisionTime.toISOString(),
          });
          rowAllocationPreview = entry.allocationPreview;
          if ("rejectedReasonCodes" in entry) {
            rowDecision = "REJECT";
            rowReasons = entry.rejectedReasonCodes;
            rejectedEntries += 1;
          } else {
            rowDecision = "ENTER";
            rowReasons = selection.signal.reasons;
            openTrade = entry.trade;
            rowTrade = entry.trade;
            openPositionCount = 1;
            cash = Decimal.max(decimal(0), cash.sub(decimal(entry.trade.entryPrice).mul(entry.trade.quantity)));
          }
        }
      } else if (selection.signal) {
        rowSignal = selection.signal;
        rowDecision = selection.reason === "OUT_ONLY" || selection.reason === "OUT_SIGNAL_VETO" ? "WATCH" : "WAIT";
        rowReasons = [selection.reason];
      }
    }

    const equity = cash.plus(openTrade ? decimal(openTrade.quantity).mul(bar.close) : 0);
    maxEquity = Decimal.max(maxEquity, equity);
    timeline.push({
      index,
      barTime,
      decision: rowDecision,
      close: bar.close,
      visibleBars: index + 1,
      positionState: openTrade ? "OPEN" : closedTrades.length > 0 && rowDecision.toString().startsWith("EXIT") ? "CLOSED" : "FLAT",
      reasons: rowReasons,
      signal: rowSignal,
      quality: rowQuality,
      allocationPreview: rowAllocationPreview,
      trade: rowTrade,
      realizedPnl: money(realizedPnl),
      unrealizedPnl: money(rowUnrealizedPnl),
      cash: money(cash),
      equity: money(equity),
    });
  }

  const openTrades = openTrade ? [openTrade] : [];
  const trades = [...closedTrades, ...openTrades];
  const unrealizedPnl = openTrade && bars.at(-1) ? decimal(openTrade.quantity).mul(bars.at(-1)!.close).minus(decimal(openTrade.entryPrice).mul(openTrade.quantity)) : decimal(0);
  const endingEquity = cash.plus(openTrade && bars.at(-1) ? decimal(openTrade.quantity).mul(bars.at(-1)!.close) : 0);
  const wins = closedTrades.filter((trade) => Number(trade.realizedPnl) > 0).length;
  const losses = closedTrades.filter((trade) => Number(trade.realizedPnl) < 0).length;

  return {
    run: {
      mode: "chart-signal",
      profile: { id: input.profile.profileId, versionId: input.profile.profileVersionId, name: input.profile.name },
      symbol,
      date,
      interval: entryInterval,
      initialBalance: money(input.initialBalance),
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
    },
    timeline,
    trades,
    summary: {
      barsProcessed: bars.length,
      trades: trades.length,
      wins,
      losses,
      realizedPnl: money(realizedPnl),
      unrealizedPnl: money(unrealizedPnl),
      endingCash: money(cash),
      endingEquity: money(endingEquity),
      rejectedEntries,
      verdict: closedTrades.length === 0 ? "INCONCLUSIVE_SAMPLE" : realizedPnl.gt(0) ? "GOOD_DAY" : "BAD_DAY",
    },
  };
}

function replayDatePeriod(date: string): { period1: number; period2: number } {
  const start = Date.parse(`${date}T00:00:00.000Z`);
  const warmupStart = start - 5 * 24 * 60 * 60 * 1000;
  const end = start + 24 * 60 * 60 * 1000;
  return { period1: Math.floor(warmupStart / 1000), period2: Math.floor(end / 1000) };
}

async function getReplayIntradayBars(input: {
  marketDataService: ChartSignalReplayMarketDataService;
  symbol: string;
  date: string;
  entryInterval: string;
}): Promise<{ bars: Bar[]; meta?: unknown }> {
  if (input.marketDataService.getBarsForPeriod) {
    const { period1, period2 } = replayDatePeriod(input.date);
    return input.marketDataService.getBarsForPeriod(input.symbol, input.entryInterval, period1, period2);
  }
  return input.marketDataService.getBars(input.symbol, input.entryInterval, CHART_SIGNAL_REPLAY_INTRADAY_RANGE);
}

async function runChartSignalReplayForSymbol(input: {
  profile: TradingProfileSnapshot;
  symbol: string;
  date: string;
  initialBalance: string;
  deps: ChartSignalReplayDeps;
}): Promise<ChartSignalReplayResult> {
  const entryInterval = resolveAutonomousEntryInterval(input.profile);
  const [intraday, daily] = await Promise.all([
    getReplayIntradayBars({ marketDataService: input.deps.marketDataService, symbol: input.symbol, date: input.date, entryInterval }),
    input.deps.marketDataService.getBars(input.symbol, "1d", CHART_SIGNAL_REPLAY_DAILY_RANGE),
  ]);
  return buildChartSignalDayReplay({
    profile: input.profile,
    symbol: input.symbol,
    date: input.date,
    initialBalance: money(input.initialBalance),
    intradayBars: intraday.bars,
    dailyBars: daily.bars,
    startedAt: input.deps.now,
    detectSignals: input.deps.detectSignals,
    entryInterval,
    vetoSameBarOutSignal: input.deps.vetoSameBarOutSignal,
    vetoOutSignalBarsAhead: input.deps.vetoOutSignalBarsAhead,
  });
}

function buildChartSignalReplayBatchResult(input: {
  profile: TradingProfileSnapshot;
  symbols: string[];
  date: string;
  initialBalance: string;
  startedAt: Date;
  results: ChartSignalReplayResult[];
  errors: ChartSignalReplaySymbolError[];
}): ChartSignalReplayBatchResult {
  const realizedPnl = input.results.reduce((sum, result) => sum.plus(result.summary.realizedPnl), decimal(0));
  const unrealizedPnl = input.results.reduce((sum, result) => sum.plus(result.summary.unrealizedPnl), decimal(0));
  const endingEquity = decimal(input.initialBalance).plus(realizedPnl).plus(unrealizedPnl);
  const wins = input.results.reduce((sum, result) => sum + result.summary.wins, 0);
  const losses = input.results.reduce((sum, result) => sum + result.summary.losses, 0);
  const trades = input.results.reduce((sum, result) => sum + result.summary.trades, 0);
  const verdict = input.errors.length > 0
    ? input.results.length > 0 ? "PARTIAL_FAILURE" : "FAILED"
    : input.results.length === 0 || trades === 0 ? "INCONCLUSIVE_SAMPLE"
      : realizedPnl.gt(0) ? "GOOD_DAY" : "BAD_DAY";

  return {
    run: {
      mode: "chart-signal-batch",
      profile: { id: input.profile.profileId, versionId: input.profile.profileVersionId, name: input.profile.name },
      symbols: input.symbols,
      date: input.date,
      interval: resolveAutonomousEntryInterval(input.profile),
      initialBalance: money(input.initialBalance),
      startedAt: input.startedAt.toISOString(),
      completedAt: new Date().toISOString(),
    },
    results: input.results,
    errors: input.errors,
    summary: {
      symbols: input.symbols.length,
      succeeded: input.results.length,
      failed: input.errors.length,
      trades,
      wins,
      losses,
      realizedPnl: money(realizedPnl),
      unrealizedPnl: money(unrealizedPnl),
      endingEquity: money(endingEquity),
      verdict,
    },
  };
}

async function runChartSignalReplayForDate(input: {
  profile: TradingProfileSnapshot;
  symbols: string[];
  date: string;
  initialBalance: string;
  startedAt: Date;
  deps: ChartSignalReplayDeps;
}): Promise<ChartSignalReplaySingleDayRunResult | ChartSignalReplayError> {
  const settled = await Promise.all(input.symbols.map(async (symbol): Promise<ChartSignalReplayResult | ChartSignalReplaySymbolError> => {
    try {
      return await runChartSignalReplayForSymbol({
        profile: input.profile,
        symbol,
        date: input.date,
        initialBalance: input.initialBalance,
        deps: { ...input.deps, now: input.startedAt },
      });
    } catch (error) {
      return { symbol, outcome: "ERROR", message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined };
    }
  }));
  const results = settled.filter((result): result is ChartSignalReplayResult => !("outcome" in result));
  const errors = settled.filter((result): result is ChartSignalReplaySymbolError => "outcome" in result);

  if (input.symbols.length === 1 && errors.length === 1) return errors[0];
  if (input.symbols.length === 1 && results.length === 1) return results[0];
  return buildChartSignalReplayBatchResult({
    profile: input.profile,
    symbols: input.symbols,
    date: input.date,
    initialBalance: input.initialBalance,
    startedAt: input.startedAt,
    results,
    errors,
  });
}

function resultEndingEquity(result: ChartSignalReplaySingleDayRunResult): string {
  return result.summary.endingEquity;
}

function buildChartSignalReplayDateRangeResult(input: {
  profile: TradingProfileSnapshot;
  symbols: string[];
  dates: string[];
  initialBalance: string;
  startedAt: Date;
  days: ChartSignalReplayDateRangeDay[];
}): ChartSignalReplayDateRangeResult {
  const realizedPnl = input.days.reduce((sum, day) => sum.plus(day.result.summary.realizedPnl), decimal(0));
  const unrealizedPnl = input.days.reduce((sum, day) => sum.plus(day.result.summary.unrealizedPnl), decimal(0));
  const trades = input.days.reduce((sum, day) => sum + day.result.summary.trades, 0);
  const wins = input.days.reduce((sum, day) => sum + day.result.summary.wins, 0);
  const losses = input.days.reduce((sum, day) => sum + day.result.summary.losses, 0);
  const hasPartialFailure = input.days.some((day) => "errors" in day.result && day.result.errors.length > 0);
  const endingEquity = input.days.at(-1)?.endingEquity ?? money(input.initialBalance);
  const verdict = hasPartialFailure
    ? "PARTIAL_FAILURE"
    : input.days.length === 0 ? "FAILED"
      : trades === 0 ? "INCONCLUSIVE_SAMPLE"
        : decimal(endingEquity).gt(input.initialBalance) ? "GOOD_DAY" : "BAD_DAY";

  return {
    run: {
      mode: "chart-signal-date-range",
      profile: { id: input.profile.profileId, versionId: input.profile.profileVersionId, name: input.profile.name },
      symbols: input.symbols,
      dateFrom: input.dates[0] ?? "",
      dateTo: input.dates.at(-1) ?? "",
      dates: input.dates,
      interval: resolveAutonomousEntryInterval(input.profile),
      initialBalance: money(input.initialBalance),
      startedAt: input.startedAt.toISOString(),
      completedAt: new Date().toISOString(),
    },
    days: input.days,
    summary: {
      days: input.days.length,
      symbols: input.symbols.length,
      trades,
      wins,
      losses,
      realizedPnl: money(realizedPnl),
      unrealizedPnl: money(unrealizedPnl),
      endingEquity: money(endingEquity),
      verdict,
    },
  };
}

export async function runChartSignalReplayFromCli(
  args: ChartSignalReplayCliArgs,
  deps: ChartSignalReplayDeps,
): Promise<ChartSignalReplayCliRunResult | ChartSignalReplayError> {
  try {
    const profile = resolveChartSignalReplayProfile(args.profile, deps.cwd);
    const symbols = args.symbol;
    const startedAt = deps.now ?? new Date();
    const dates = getChartSignalReplayDates(args);

    const replayDeps = {
        ...deps,
        vetoSameBarOutSignal: args.vetoSameBarOutSignal,
        vetoOutSignalBarsAhead: args.vetoOutSignalBarsAhead,
      };
    if (dates.length <= 1) {
      return await runChartSignalReplayForDate({
        profile,
        symbols,
        date: dates[0] ?? args.date ?? "",
        initialBalance: money(args.balance),
        startedAt,
        deps: replayDeps,
      });
    }

    let currentBalance = decimal(args.balance);
    const days: ChartSignalReplayDateRangeDay[] = [];
    for (const date of dates) {
      const initialBalance = money(currentBalance);
      const result = await runChartSignalReplayForDate({ profile, symbols, date, initialBalance, startedAt, deps: replayDeps });
      if ("outcome" in result) return result;
      const endingEquity = resultEndingEquity(result);
      days.push({ date, initialBalance, endingEquity, result });
      currentBalance = decimal(endingEquity);
    }

    return buildChartSignalReplayDateRangeResult({ profile, symbols, dates, initialBalance: money(args.balance), startedAt, days });
  } catch (error) {
    return { outcome: "ERROR", message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined };
  }
}

export function formatChartSignalReplayJson(result: ChartSignalReplayCliRunResult): string {
  return JSON.stringify(result, null, 2);
}

function pad(value: string | number, width: number): string {
  return String(value).padStart(width);
}

function formatTorontoTime(value: string | null): string {
  if (!value) return "OPEN";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZoneName: "short",
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}:${part("second")} ${part("timeZoneName")}`;
}

export function formatChartSignalReplayPretty(result: ChartSignalReplayCliRunResult): string {
  if ("days" in result) {
    const lines: string[] = [];
    const header = `Chart-signal day replay range — ${result.run.symbols.join(", ")} ${result.run.dateFrom}..${result.run.dateTo} (${result.run.interval})`;
    lines.push(header);
    lines.push("=".repeat(header.length));
    lines.push(`Profile:        ${result.run.profile.name} (${result.run.profile.id})`);
    lines.push(`Initial equity: $${result.run.initialBalance}`);
    lines.push(`Days:           ${result.summary.days}`);
    lines.push(`Trades:         ${result.summary.trades}    Wins: ${result.summary.wins}    Losses: ${result.summary.losses}`);
    lines.push(`Realized P&L:   $${result.summary.realizedPnl}`);
    lines.push(`Unrealized P&L: $${result.summary.unrealizedPnl}`);
    lines.push(`Ending equity:  $${result.summary.endingEquity}`);
    lines.push(`Verdict:        ${result.summary.verdict}`);
    lines.push("");
    lines.push("Date summary");
    lines.push("------------");
    lines.push("  Date       | Init equity | Bars | Trades | Wins | Losses | Realized P&L | Ending equity | Verdict");
    lines.push("  -----------+-------------+------+--------+------+--------+--------------+---------------+--------------------");
    for (const day of result.days) {
      const dayResult = day.result;
      const barsProcessed = "results" in dayResult
        ? dayResult.results.reduce((sum, symbolResult) => sum + symbolResult.summary.barsProcessed, 0)
        : dayResult.summary.barsProcessed;
      lines.push(`  ${day.date} | ${pad(`$${day.initialBalance}`, 11)} | ${pad(barsProcessed, 4)} | ${pad(dayResult.summary.trades, 6)} | ${pad(dayResult.summary.wins, 4)} | ${pad(dayResult.summary.losses, 6)} | ${pad(`$${dayResult.summary.realizedPnl}`, 12)} | ${pad(`$${day.endingEquity}`, 13)} | ${dayResult.summary.verdict}`);
    }
    for (const day of result.days) {
      const dayResult = day.result;
      const trades = "results" in dayResult ? dayResult.results.flatMap((symbolResult) => symbolResult.trades) : dayResult.trades;
      lines.push("");
      lines.push(`Date ${day.date}`);
      lines.push("-".repeat(lines.at(-1)?.length ?? 0));
      lines.push(`Initial equity: $${day.initialBalance}    Ending equity: $${day.endingEquity}`);
      lines.push(`Trades: ${dayResult.summary.trades}    Wins: ${dayResult.summary.wins}    Losses: ${dayResult.summary.losses}    Realized P&L: $${dayResult.summary.realizedPnl}`);
      if ("results" in dayResult) {
        lines.push("Symbols:");
        for (const symbolResult of dayResult.results) {
          lines.push(`  ${symbolResult.run.symbol}: bars=${symbolResult.summary.barsProcessed} trades=${symbolResult.summary.trades} pnl=$${symbolResult.summary.realizedPnl} ending=$${symbolResult.summary.endingEquity} verdict=${symbolResult.summary.verdict}`);
        }
      } else {
        lines.push(`Bars: ${dayResult.summary.barsProcessed}`);
      }
      if (trades.length > 0) {
        lines.push("Trades:");
        for (const trade of trades) {
          lines.push(`  ${trade.symbol} entry=${formatTorontoTime(trade.entryAt)} exit=${formatTorontoTime(trade.exitAt)} qty=${trade.quantity} pnl=${trade.realizedPnl} reason=${trade.exitReason ?? "-"}`);
        }
      } else {
        lines.push("Trades: none");
      }
    }
    return lines.join("\n");
  }

  if ("results" in result) {
    const lines: string[] = [];
    const header = `Chart-signal day replay batch — ${result.run.symbols.join(", ")} ${result.run.date} (${result.run.interval})`;
    lines.push(header);
    lines.push("=".repeat(header.length));
    lines.push(`Profile:        ${result.run.profile.name} (${result.run.profile.id})`);
    lines.push(`Initial equity: $${result.run.initialBalance}`);
    lines.push(`Symbols:        ${result.summary.succeeded}/${result.summary.symbols} succeeded`);
    lines.push(`Trades:         ${result.summary.trades}    Wins: ${result.summary.wins}    Losses: ${result.summary.losses}`);
    lines.push(`Realized P&L:   $${result.summary.realizedPnl}`);
    lines.push(`Unrealized P&L: $${result.summary.unrealizedPnl}`);
    lines.push(`Ending equity:  $${result.summary.endingEquity}`);
    lines.push(`Verdict:        ${result.summary.verdict}`);
    lines.push("");
    lines.push("Symbol summary");
    lines.push("--------------");
    lines.push("  Symbol   | Bars | Trades | Wins | Losses | Realized P&L | Standalone ending | Verdict");
    lines.push("  ---------+------+--------+------+--------+--------------+-------------------+--------------------");
    for (const symbolResult of result.results) {
      lines.push(`  ${symbolResult.run.symbol.padEnd(8)} | ${pad(symbolResult.summary.barsProcessed, 4)} | ${pad(symbolResult.summary.trades, 6)} | ${pad(symbolResult.summary.wins, 4)} | ${pad(symbolResult.summary.losses, 6)} | ${pad(`$${symbolResult.summary.realizedPnl}`, 12)} | ${pad(`$${symbolResult.summary.endingEquity}`, 13)} | ${symbolResult.summary.verdict}`);
    }
    const trades = result.results.flatMap((symbolResult) => symbolResult.trades);
    if (trades.length > 0) {
      lines.push("");
      lines.push(`Trades (${trades.length})`);
      lines.push("--------");
      for (const trade of trades) {
        lines.push(`  ${trade.symbol} entry=${formatTorontoTime(trade.entryAt)} exit=${formatTorontoTime(trade.exitAt)} qty=${trade.quantity} pnl=${trade.realizedPnl} reason=${trade.exitReason ?? "-"}`);
      }
    }
    if (result.errors.length > 0) {
      lines.push("");
      lines.push("Errors");
      lines.push("------");
      for (const error of result.errors) lines.push(`  ${error.symbol}: ${error.message}`);
    }
    return lines.join("\n");
  }

  const lines: string[] = [];
  const header = `Chart-signal day replay — ${result.run.symbol} ${result.run.date} (${result.run.interval})`;
  lines.push(header);
  lines.push("=".repeat(header.length));
  lines.push(`Profile:        ${result.run.profile.name} (${result.run.profile.id})`);
  lines.push(`Initial equity: $${result.run.initialBalance}`);
  lines.push(`Bars:           ${result.summary.barsProcessed}`);
  lines.push("");
  lines.push("Timeline");
  lines.push("--------");
  lines.push("  # | Time                       | Decision    | Close      | Pos     | Equity     | Reason");
  lines.push("  --+----------------------------+-------------+------------+---------+------------+------------------------------");
  for (const row of result.timeline) {
    let reason = row.reasons[0] ?? "";
    if (row.decision === "ENTER" && row.trade) {
      reason = `${reason} entry=${row.trade.entryPrice} stop=${row.trade.stopPrice} target=${row.trade.targetPrice}`;
    } else if (row.decision.toString().startsWith("EXIT") && row.trade?.exitPrice) {
      reason = `${reason} @ ${row.trade.exitPrice}`;
    }
    lines.push(`  ${pad(row.index, 2)} | ${formatTorontoTime(row.barTime)} | ${pad(row.decision, 11)} | ${pad(money(row.close), 10)} | ${pad(row.positionState, 7)} | ${pad(row.equity, 10)} | ${reason}`);
  }
  lines.push("");
  lines.push("Summary");
  lines.push("-------");
  lines.push(`  Verdict:        ${result.summary.verdict}`);
  lines.push(`  Trades:         ${result.summary.trades}    Wins: ${result.summary.wins}    Losses: ${result.summary.losses}`);
  lines.push(`  Realized P&L:   $${result.summary.realizedPnl}`);
  lines.push(`  Unrealized P&L: $${result.summary.unrealizedPnl}`);
  lines.push(`  Ending equity:  $${result.summary.endingEquity}    Cash: $${result.summary.endingCash}`);
  if (result.trades.length > 0) {
    lines.push("");
    lines.push(`Trades (${result.trades.length})`);
    lines.push("--------");
    for (const trade of result.trades) {
      lines.push(`  ${trade.symbol} entry=${formatTorontoTime(trade.entryAt)} exit=${formatTorontoTime(trade.exitAt)} qty=${trade.quantity} pnl=${trade.realizedPnl} reason=${trade.exitReason ?? "-"}`);
    }
  }
  return lines.join("\n");
}

export const CHART_SIGNAL_REPLAY_USAGE = `Usage: pnpm --filter web exec tsx scripts/replay-chart-signal-day.ts [options]

Options:
  --profile=DEFAULT|<path>       Profile to replay. Default: DEFAULT.
  --symbol=<ticker>[,<ticker>]    Symbol(s) to replay, e.g. SHOP.TO,BB.TO. Repeatable.
  --date=<YYYY-MM-DD>            Completed XTSE session date. Use this OR --dateFrom/--dateTo.
  --dateFrom=<YYYY-MM-DD>        First completed XTSE session date for a multi-day replay.
  --dateTo=<YYYY-MM-DD>          Last completed XTSE session date for a multi-day replay.
  --balance=<cad>                Initial paper account equity in CAD.
  --json                         Emit JSON on stdout instead of pretty text.
  --vetoSameBarOutSignal=<bool>  When true (default), an in-signal on the same bar as any
                                 out-signal is vetoed. Set false to disable that veto
                                 (A/B test against the default defensive behavior).
  --vetoOutSignalBarsAhead=<n>   Maximum number of bars ahead of an in-signal at which a
                                 coherent out-signal will still veto entry. Default
                                 Infinity (any future out-signal vetoes). Set to 0 to
                                 disable the future-bar veto (same-bar still subject to
                                 --vetoSameBarOutSignal). A/B test against the default.
  --help, -h                     Print this message and exit.

Notes:
  - Fetches completed ${CHART_SIGNAL_REPLAY_INTERVAL} chart-signal bars for each replay date when the market data provider supports period-based requests; otherwise falls back to range ${CHART_SIGNAL_REPLAY_INTRADAY_RANGE}.
  - Fetches daily bars with range ${CHART_SIGNAL_REPLAY_DAILY_RANGE} for liquidity checks.
  - Does not run shadow/rules analysis or fetch news.

Example:
  pnpm --filter web exec tsx scripts/replay-chart-signal-day.ts --profile=DEFAULT --symbol=SHOP.TO,BB.TO --date=2026-09-15 --balance=100000 --json
  pnpm --filter web exec tsx scripts/replay-chart-signal-day.ts --profile=DEFAULT --symbol=SHOP.TO,BB.TO --dateFrom=2026-09-15 --dateTo=2026-09-17 --balance=100000
`;
