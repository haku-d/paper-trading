import { existsSync, readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { z } from "zod";
import {
  DayReplayInputSchema,
  DayReplayIntervalSchema,
  buildDayReplayTimelineFromRules,
  type DayReplayInterval,
  type DayReplayResult,
  type DayReplayTimelineRow,
  type DayReplayTrade,
} from "./day-replay";
import { getXtseSession } from "./xtse-calendar";
import {
  DEFAULT_TRADING_PROFILE,
  resolveTradingProfileSnapshot,
  type TradingProfileSnapshot,
} from "./trading-profile";
import type { Bar } from "@/lib/market-data/types";
import { replayPaeSession, type PaeReplayVariantResult } from "./pae-replay";

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");
const positiveBalance = z.number().finite().positive();

export const ReplayTradingDayCliArgsSchema = z.object({
  profile: z.string().min(1).default("DEFAULT"),
  compareProfile: z.string().min(1).optional(),
  symbol: z.string().min(1).optional(),
  symbols: z.array(z.string().min(1)).optional(),
  date: dateString.optional(),
  from: dateString.optional(),
  to: dateString.optional(),
  balance: positiveBalance,
  interval: DayReplayIntervalSchema.default("5m"),
  json: z.boolean().default(false),
  help: z.boolean().default(false),
}).strict().superRefine((args, ctx) => {
  if (!args.symbol && (!args.symbols || args.symbols.length === 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["symbol"], message: "Provide --symbol=<ticker> or --symbols=<a,b,c>" });
  }
  if (!args.date && (!args.from || !args.to)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["date"], message: "Provide --date=YYYY-MM-DD or --from/--to" });
  }
  if (args.from && args.to && args.from > args.to) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: "--to must be on or after --from" });
  }
});

export type ReplayTradingDayCliArgs = z.infer<typeof ReplayTradingDayCliArgsSchema>;

export interface ReplayTradingDayMarketDataService {
  getBars(symbol: string, interval: string, range: string): Promise<{ bars: Bar[]; meta?: unknown }>;
}

export interface ReplayTradingDayCliDeps {
  marketDataService: ReplayTradingDayMarketDataService;
  now?: Date;
  cwd?: string;
}

export interface ReplayEfficiencyReport {
  totalTrades: number;
  wins: number;
  losses: number;
  realizedPnl: string;
  unrealizedPnl: string;
  maxDrawdown: string;
  maxAdverseExcursion: string;
  maxFavorableExcursion: string;
  rejectedEntriesByReason: Record<string, number>;
  dominantBlockers: Array<{ reason: string; count: number }>;
  timeSpent: {
    waitingSeconds: number;
    watchingSeconds: number;
    holdingSeconds: number;
  };
  verdict: "GOOD_DAY" | "BAD_DAY" | "INCONCLUSIVE_SAMPLE";
}

export type ReplayTradingDayCliResult = DayReplayResult & {
  report: ReplayEfficiencyReport;
  paeResearch: {
    status: "PROVISIONAL_OHLC_PROXY" | "UNAVAILABLE_INTERVAL" | "INELIGIBLE_UNIVERSE";
    reason?: string;
    variants: PaeReplayVariantResult[];
  };
};

export interface PaeVariantAggregate {
  signalsSelected: number;
  completedTrades: number;
  wins: number;
  losses: number;
  realizedPnl: string;
  expectancy: string;
  profitFactor: string;
  stateCounts: Record<string, number>;
  executionOutcomes: Record<string, number>;
}

export interface ReplayBatchAggregate {
  paeVariants: Record<string, PaeVariantAggregate>;
  totalRuns: number;
  symbols: string[];
  dates: string[];
  totalTrades: number;
  wins: number;
  losses: number;
  realizedPnl: string;
  unrealizedPnl: string;
  maxDrawdown: string;
  maxAdverseExcursion: string;
  maxFavorableExcursion: string;
  rejectedEntriesByReason: Record<string, number>;
  dominantBlockers: Array<{ reason: string; count: number }>;
  timeSpent: ReplayEfficiencyReport["timeSpent"];
  verdicts: Record<ReplayEfficiencyReport["verdict"], number>;
}

export interface ReplayProfileBatchResult {
  profile: { ref: string; id: string; versionId: string; name: string };
  runs: ReplayTradingDayCliResult[];
  aggregate: ReplayBatchAggregate;
}

export interface ReplayTradingDayBatchResult {
  mode: "batch" | "comparison";
  requested: {
    symbols: string[];
    dates: string[];
    interval: DayReplayInterval;
    initialBalance: string;
  };
  baseline: ReplayProfileBatchResult;
  candidate?: ReplayProfileBatchResult;
  deltas?: {
    realizedPnl: string;
    totalTrades: number;
    wins: number;
    losses: number;
  };
  errors: ReplayTradingDayCliError[];
}

export type ReplayTradingDayCliOutput = ReplayTradingDayCliResult | ReplayTradingDayBatchResult;

export interface ReplayTradingDayCliError {
  outcome: "ERROR";
  message: string;
  stack?: string;
}

export type ParsedReplayTradingDayCli =
  | { kind: "args"; args: ReplayTradingDayCliArgs }
  | { kind: "help" }
  | { kind: "error"; message: string };

interface ParsedArgs {
  kind: "ok" | "help" | "error";
  value?: Record<string, unknown>;
  message?: string;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const out: Record<string, unknown> = {};
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") return { kind: "help" };
    if (!arg.startsWith("--")) return { kind: "error", message: `Unexpected positional argument: ${arg}` };
    const eq = arg.indexOf("=");
    if (eq === -1) {
      const key = arg.slice(2);
      out[key] = true;
      continue;
    }
    const key = arg.slice(2, eq);
    const raw = arg.slice(eq + 1);
    if (key === "symbols") {
      out.symbols = raw.split(",").map((symbol) => symbol.trim()).filter((symbol) => symbol.length > 0);
      if ((out.symbols as string[]).length === 0) return { kind: "error", message: "--symbols requires at least one symbol" };
      continue;
    }
    if (key === "balance") {
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0) return { kind: "error", message: `--balance must be a positive number, got: ${raw}` };
      out.balance = n;
      continue;
    }
    if (key === "json") {
      out.json = raw === "true" || raw === "1";
      continue;
    }
    out[key] = raw;
  }
  return { kind: "ok", value: out };
}

export function parseReplayTradingDayCliArgs(argv: readonly string[]): ParsedReplayTradingDayCli {
  const parsed = parseArgs(argv);
  if (parsed.kind === "help") return { kind: "help" };
  if (parsed.kind === "error") return { kind: "error", message: parsed.message ?? "Invalid arguments" };
  try {
    return { kind: "args", args: ReplayTradingDayCliArgsSchema.parse(parsed.value) };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return { kind: "error", message: error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("\n") };
    }
    return { kind: "error", message: error instanceof Error ? error.message : String(error) };
  }
}

export function resolveReplayProfile(profileRef: string, cwd: string = process.cwd()): TradingProfileSnapshot {
  if (profileRef === "DEFAULT") return DEFAULT_TRADING_PROFILE;
  const path = resolvePath(cwd, profileRef);
  const workspacePath = resolvePath(cwd, "../..", profileRef);
  const profilePath = existsSync(path) ? path : existsSync(workspacePath) ? workspacePath : path;
  if (!existsSync(profilePath)) {
    throw new Error(`Profile file not found: ${profileRef} (resolved to ${path}). Use 'DEFAULT' or a path to a profile JSON.`);
  }
  const raw = readFileSync(profilePath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Profile file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const candidate = typeof parsed === "object" && parsed !== null && "profile" in parsed
    ? (parsed as { profile: unknown }).profile
    : parsed;
  return resolveTradingProfileSnapshot(candidate);
}

function intervalRange(interval: DayReplayInterval): string {
  return interval === "1m" ? "5d" : "60d";
}

function symbolsFromArgs(args: ReplayTradingDayCliArgs): string[] {
  return (args.symbols ?? (args.symbol ? [args.symbol] : [])).map((symbol) => symbol.toUpperCase());
}

function addUtcDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function datesFromArgs(args: ReplayTradingDayCliArgs): string[] {
  if (args.date) return [args.date];
  const from = new Date(`${args.from}T00:00:00.000Z`);
  const to = new Date(`${args.to}T00:00:00.000Z`);
  const dates: string[] = [];
  for (let cursor = from; cursor.getTime() <= to.getTime(); cursor = addUtcDays(cursor, 1)) {
    const key = dateKey(cursor);
    const session = sessionForDate(key);
    if (session.isMarketDay) dates.push(key);
  }
  return dates;
}

function sessionForDate(date: string) {
  return getXtseSession(new Date(`${date}T16:00:00.000Z`));
}

export function filterBarsToTorontoSession(bars: ReadonlyArray<Bar>, date: string): Bar[] {
  const session = sessionForDate(date);
  if (!session.openAt || !session.closeAt) return [];
  const openSeconds = Math.floor(session.openAt.getTime() / 1000);
  const closeSeconds = Math.floor(session.closeAt.getTime() / 1000);
  return [...bars]
    .filter((bar) => bar.time >= openSeconds && bar.time < closeSeconds)
    .sort((a, b) => a.time - b.time)
    .map((bar) => ({ ...bar }));
}

function torontoDateAndSlot(time: number): { date: string; slot: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(time * 1000));
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return {
    date: `${fields.year}-${fields.month}-${fields.day}`,
    slot: `${fields.hour}:${fields.minute}`,
  };
}

function evaluatePaeUniverseEligibility(symbol: string, dailyBars: ReadonlyArray<Bar>, date: string): { passed: boolean; reason: string } {
  const normalizedSymbol = symbol.toUpperCase();
  if (!normalizedSymbol.endsWith(".TO") || normalizedSymbol.endsWith(".V")) {
    return { passed: false, reason: "PAE_UNIVERSE_REQUIRES_TSX_COMMON_SHARE" };
  }
  const priorSessions = [...dailyBars]
    .filter((bar) => torontoDateAndSlot(bar.time).date < date)
    .sort((left, right) => left.time - right.time);
  if (priorSessions.length < 20) return { passed: false, reason: "PAE_UNIVERSE_REQUIRES_20_PRIOR_DAILY_BARS" };
  const lastClose = priorSessions.at(-1)!.close;
  if (lastClose < 5 || lastClose > 50) return { passed: false, reason: "PAE_LAST_PRIOR_CLOSE_OUTSIDE_CAD_5_TO_50" };
  const lastTwenty = priorSessions.slice(-20);
  if (lastTwenty.some((bar) => !(bar.close > 0 && bar.volume > 0))) {
    return { passed: false, reason: "PAE_UNIVERSE_INVALID_PRIOR_DAILY_VOLUME" };
  }
  const averageDollarVolume = lastTwenty.reduce((sum, bar) => sum + bar.close * bar.volume, 0) / 20;
  if (averageDollarVolume < 5_000_000) return { passed: false, reason: "PAE_ADV20_DOLLAR_VOLUME_BELOW_CAD_5M" };
  return { passed: true, reason: "PAE_TSX_UNIVERSE_ELIGIBLE" };
}

function priorSameSlotVolumes(
  allBars: ReadonlyArray<Bar>,
  sessionBars: ReadonlyArray<Bar>,
  date: string,
): Record<string, number[]> {
  const byDateAndSlot = new Map<string, Map<string, number>>();
  const priorDates = new Set<string>();
  for (const bar of allBars) {
    const { date: barDate, slot } = torontoDateAndSlot(bar.time + 300);
    if (barDate >= date) continue;
    priorDates.add(barDate);
    const slots = byDateAndSlot.get(barDate) ?? new Map<string, number>();
    slots.set(slot, bar.volume);
    byDateAndSlot.set(barDate, slots);
  }
  const dates = [...priorDates].sort().slice(-20);
  const result: Record<string, number[]> = {};
  for (const bar of sessionBars) {
    const { slot } = torontoDateAndSlot(bar.time + 300);
    if (result[slot]) continue;
    const volumes = dates.map((priorDate) => byDateAndSlot.get(priorDate)?.get(slot));
    if (volumes.length === 20 && volumes.every((volume): volume is number => Number.isFinite(volume) && (volume ?? 0) > 0)) {
      result[slot] = volumes;
    }
  }
  return result;
}

function pad(value: string | number, width: number): string {
  return String(value).padStart(width);
}

function money(value: string | number): string {
  return Number(value).toFixed(4);
}

function intervalSeconds(interval: DayReplayInterval): number {
  if (interval === "1h") return 3600;
  return Number(interval.slice(0, -1)) * 60;
}

function tradeFromRow(row: DayReplayTimelineRow): DayReplayTrade | null {
  const trade = row.trade as Record<string, unknown> | null;
  if (!trade || typeof trade !== "object") return null;
  const entryAt = typeof trade.entryFillAt === "string" ? trade.entryFillAt : typeof trade.entryAt === "string" ? trade.entryAt : null;
  const entryPrice = typeof trade.entryFillPrice === "string" ? trade.entryFillPrice : typeof trade.entryPrice === "string" ? trade.entryPrice : null;
  const quantity = typeof trade.filledQty === "string" ? trade.filledQty : typeof trade.quantity === "string" ? trade.quantity : null;
  if (!entryAt || !entryPrice || !quantity || typeof trade.id !== "string" || typeof trade.symbol !== "string") return null;
  if (row.positionState === "PENDING_ENTRY" && typeof trade.entryFillAt !== "string") return null;

  const exitAt = typeof trade.exitAt === "string" ? trade.exitAt : null;
  const exitReason = trade.exitReason === "stop" || trade.exitReason === "target" || trade.exitReason === "time" || trade.exitReason === "eod"
    ? trade.exitReason
    : exitAt ? null : "open";

  return {
    id: trade.id,
    symbol: trade.symbol,
    entryAt,
    entryPrice,
    quantity,
    exitAt,
    exitPrice: typeof trade.exitPrice === "string" ? trade.exitPrice : null,
    exitReason,
    realizedPnl: typeof trade.realizedPnl === "string" ? trade.realizedPnl : "0.0000",
    mae: typeof trade.mae === "string" ? trade.mae : "0.0000",
    mfe: typeof trade.mfe === "string" ? trade.mfe : "0.0000",
  };
}

function deriveTrades(timeline: DayReplayTimelineRow[]): DayReplayTrade[] {
  const byId = new Map<string, DayReplayTrade>();
  for (const row of timeline) {
    const trade = tradeFromRow(row);
    if (!trade) continue;
    const existing = byId.get(trade.id);
    if (!existing || trade.exitAt || trade.exitReason === "open") byId.set(trade.id, trade);
  }
  return [...byId.values()];
}

function aggregateReasons(rows: DayReplayTimelineRow[]): Array<{ reason: string; count: number }> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const reason of row.reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

function maxDrawdown(timeline: DayReplayTimelineRow[]): string {
  let peak = Number.NEGATIVE_INFINITY;
  let drawdown = 0;
  for (const row of timeline) {
    const equity = Number(row.equity);
    if (!Number.isFinite(equity)) continue;
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, Math.max(0, peak - equity));
  }
  return money(drawdown);
}

function verdictFor(trades: DayReplayTrade[]): ReplayEfficiencyReport["verdict"] {
  const closed = trades.filter((trade) => trade.exitAt);
  if (closed.length === 0) return "INCONCLUSIVE_SAMPLE";
  const realized = closed.reduce((sum, trade) => sum + Number(trade.realizedPnl), 0);
  if (realized > 0) return "GOOD_DAY";
  if (realized < 0) return "BAD_DAY";
  return "INCONCLUSIVE_SAMPLE";
}

export function buildReplayEfficiencyReport(timeline: DayReplayTimelineRow[], trades: DayReplayTrade[], interval: DayReplayInterval): ReplayEfficiencyReport {
  const rejectedEntriesByReason: Record<string, number> = {};
  for (const row of timeline.filter((entry) => entry.decision === "REJECT")) {
    for (const reason of row.reasons) rejectedEntriesByReason[reason] = (rejectedEntriesByReason[reason] ?? 0) + 1;
  }

  const seconds = intervalSeconds(interval);
  const closed = trades.filter((trade) => trade.exitAt);
  const realizedPnl = trades.reduce((sum, trade) => sum + Number(trade.realizedPnl), 0);
  const last = timeline.at(-1);
  const verdict = verdictFor(trades);

  return {
    totalTrades: trades.length,
    wins: closed.filter((trade) => Number(trade.realizedPnl) > 0).length,
    losses: closed.filter((trade) => Number(trade.realizedPnl) < 0).length,
    realizedPnl: money(realizedPnl),
    unrealizedPnl: last?.unrealizedPnl ?? "0.0000",
    maxDrawdown: maxDrawdown(timeline),
    maxAdverseExcursion: money(Math.min(0, ...trades.map((trade) => Number(trade.mae)))),
    maxFavorableExcursion: money(Math.max(0, ...trades.map((trade) => Number(trade.mfe)))),
    rejectedEntriesByReason,
    dominantBlockers: aggregateReasons(timeline.filter((row) => row.decision === "WAIT" || row.decision === "WATCH" || row.decision === "REJECT")).slice(0, 10),
    timeSpent: {
      waitingSeconds: timeline.filter((row) => row.decision === "WAIT").length * seconds,
      watchingSeconds: timeline.filter((row) => row.decision === "WATCH").length * seconds,
      holdingSeconds: timeline.filter((row) => row.decision === "HOLD").length * seconds,
    },
    verdict,
  };
}

function buildResult(input: {
  profile: TradingProfileSnapshot;
  symbol: string;
  date: string;
  interval: DayReplayInterval;
  initialBalance: string;
  startedAt: Date;
  completedAt: Date;
  timeline: DayReplayTimelineRow[];
  paeResearch: ReplayTradingDayCliResult["paeResearch"];
}): ReplayTradingDayCliResult {
  const trades = deriveTrades(input.timeline);
  const report = buildReplayEfficiencyReport(input.timeline, trades, input.interval);
  const last = input.timeline.at(-1);

  return {
    run: {
      profile: { id: input.profile.profileId, versionId: input.profile.profileVersionId, name: input.profile.name },
      symbol: input.symbol.toUpperCase(),
      date: input.date,
      interval: input.interval,
      initialBalance: input.initialBalance,
      startedAt: input.startedAt.toISOString(),
      completedAt: input.completedAt.toISOString(),
    },
    timeline: input.timeline,
    trades,
    paeResearch: input.paeResearch,
    summary: {
      barsProcessed: input.timeline.length,
      trades: trades.length,
      wins: report.wins,
      losses: report.losses,
      realizedPnl: report.realizedPnl,
      unrealizedPnl: report.unrealizedPnl,
      endingCash: last?.cash ?? input.initialBalance,
      endingEquity: last?.equity ?? input.initialBalance,
      maxDrawdown: report.maxDrawdown,
      rejectedEntries: input.timeline.filter((row) => row.decision === "REJECT").length,
      verdict: report.verdict,
    },
    report,
  };
}

function errorFromUnknown(error: unknown): ReplayTradingDayCliError {
  return {
    outcome: "ERROR",
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  };
}

function withCachedMarketData(deps: ReplayTradingDayCliDeps): ReplayTradingDayCliDeps {
  const cache = new Map<string, Promise<{ bars: Bar[]; meta?: unknown }>>();
  return {
    ...deps,
    marketDataService: {
      getBars(symbol, interval, range) {
        const key = `${symbol.toUpperCase()}|${interval}|${range}`;
        const cached = cache.get(key);
        if (cached) return cached;
        const request = deps.marketDataService.getBars(symbol, interval, range);
        cache.set(key, request);
        return request;
      },
    },
  };
}

async function runSingleReplay(
  args: ReplayTradingDayCliArgs,
  deps: ReplayTradingDayCliDeps,
  profile: TradingProfileSnapshot,
  symbol: string,
  date: string,
  startedAt: Date,
): Promise<ReplayTradingDayCliResult | ReplayTradingDayCliError> {
  try {
    const session = sessionForDate(date);
    if (!session.isMarketDay || !session.openAt || !session.closeAt) {
      return { outcome: "ERROR", message: `${date} is not an XTSE market day${session.reason ? ` (${session.reason})` : ""}.` };
    }
    if (startedAt.getTime() < session.closeAt.getTime()) {
      return { outcome: "ERROR", message: `Replay requires a completed session. ${date} closes at ${session.closeAt.toISOString()}.` };
    }

    const [intraday, daily] = await Promise.all([
      deps.marketDataService.getBars(symbol, args.interval, intervalRange(args.interval)),
      deps.marketDataService.getBars(symbol, "1d", "1y"),
    ]);
    const intradayBars = filterBarsToTorontoSession(intraday.bars, date);
    if (intradayBars.length === 0) {
      return { outcome: "ERROR", message: `No ${args.interval} bars found for ${symbol.toUpperCase()} during the ${date} XTSE session.` };
    }

    const replayInput = DayReplayInputSchema.parse({
      profile,
      symbol,
      date,
      interval: args.interval,
      initialBalance: money(args.balance),
      intradayBars,
      dailyBars: daily.bars,
    });
    const timeline = buildDayReplayTimelineFromRules(replayInput);
    const paeUniverse = evaluatePaeUniverseEligibility(symbol, daily.bars, date);
    const paeResearch = args.interval !== "5m"
      ? { status: "UNAVAILABLE_INTERVAL" as const, variants: [] }
      : {
        status: paeUniverse.passed ? "PROVISIONAL_OHLC_PROXY" as const : "INELIGIBLE_UNIVERSE" as const,
        reason: paeUniverse.reason,
        variants: replayPaeSession({
          symbol: symbol.toUpperCase(),
          // Provider bars are start-labeled; PAE decisions require completed end-labeled bars.
          bars: intradayBars.map((bar) => ({ ...bar, time: bar.time + 300 })),
          sessionOpen: intradayBars[0].open,
          priorSameSlotVolumes: priorSameSlotVolumes(intraday.bars, intradayBars, date),
          initialEquity: args.balance,
          fillModel: replayInput.fillModel,
          universeEligibility: paeUniverse,
        }),
      };
    return buildResult({
      profile,
      symbol,
      date,
      interval: args.interval,
      initialBalance: replayInput.initialBalance,
      startedAt,
      completedAt: new Date(),
      timeline,
      paeResearch,
    });
  } catch (error) {
    return errorFromUnknown(error);
  }
}

function mergeCounts(target: Record<string, number>, source: Record<string, number>): void {
  for (const [key, count] of Object.entries(source)) target[key] = (target[key] ?? 0) + count;
}

function sortedCounts(counts: Record<string, number>): Array<{ reason: string; count: number }> {
  return Object.entries(counts)
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

export function buildReplayBatchAggregate(runs: ReplayTradingDayCliResult[]): ReplayBatchAggregate {
  const rejectedEntriesByReason: Record<string, number> = {};
  const paeTotals = new Map<string, { signals: number; trades: number; wins: number; losses: number; pnl: number; grossProfit: number; grossLoss: number; states: Record<string, number>; outcomes: Record<string, number> }>();
  for (const run of runs) {
    for (const variant of run.paeResearch.variants) {
      const total = paeTotals.get(variant.variant) ?? { signals: 0, trades: 0, wins: 0, losses: 0, pnl: 0, grossProfit: 0, grossLoss: 0, states: {}, outcomes: {} };
      total.states[variant.state] = (total.states[variant.state] ?? 0) + 1;
      total.outcomes[variant.executionOutcome] = (total.outcomes[variant.executionOutcome] ?? 0) + 1;
      if (variant.state === "SIGNAL_SELECTED") total.signals += 1;
      if (variant.executionOutcome === "COMPLETED") {
        const pnl = variant.realizedPnl ?? 0;
        total.trades += 1;
        total.pnl += pnl;
        if (pnl > 0) { total.wins += 1; total.grossProfit += pnl; }
        else if (pnl < 0) { total.losses += 1; total.grossLoss += Math.abs(pnl); }
      }
      paeTotals.set(variant.variant, total);
    }
  }
  const paeVariants: Record<string, PaeVariantAggregate> = Object.fromEntries([...paeTotals].map(([variant, total]) => [variant, {
    signalsSelected: total.signals,
    completedTrades: total.trades,
    wins: total.wins,
    losses: total.losses,
    realizedPnl: money(total.pnl),
    expectancy: money(total.trades ? total.pnl / total.trades : 0),
    profitFactor: total.grossLoss > 0 ? (total.grossProfit / total.grossLoss).toFixed(4) : total.grossProfit > 0 ? "9999.0000" : "0.0000",
    stateCounts: total.states,
    executionOutcomes: total.outcomes,
  }]));
  const blockerCounts: Record<string, number> = {};
  const verdicts: Record<ReplayEfficiencyReport["verdict"], number> = {
    GOOD_DAY: 0,
    BAD_DAY: 0,
    INCONCLUSIVE_SAMPLE: 0,
  };
  const timeSpent = { waitingSeconds: 0, watchingSeconds: 0, holdingSeconds: 0 };

  for (const run of runs) {
    mergeCounts(rejectedEntriesByReason, run.report.rejectedEntriesByReason);
    for (const blocker of run.report.dominantBlockers) blockerCounts[blocker.reason] = (blockerCounts[blocker.reason] ?? 0) + blocker.count;
    verdicts[run.report.verdict] += 1;
    timeSpent.waitingSeconds += run.report.timeSpent.waitingSeconds;
    timeSpent.watchingSeconds += run.report.timeSpent.watchingSeconds;
    timeSpent.holdingSeconds += run.report.timeSpent.holdingSeconds;
  }

  return {
    paeVariants,
    totalRuns: runs.length,
    symbols: [...new Set(runs.map((run) => run.run.symbol))].sort(),
    dates: [...new Set(runs.map((run) => run.run.date))].sort(),
    totalTrades: runs.reduce((sum, run) => sum + run.report.totalTrades, 0),
    wins: runs.reduce((sum, run) => sum + run.report.wins, 0),
    losses: runs.reduce((sum, run) => sum + run.report.losses, 0),
    realizedPnl: money(runs.reduce((sum, run) => sum + Number(run.report.realizedPnl), 0)),
    unrealizedPnl: money(runs.reduce((sum, run) => sum + Number(run.report.unrealizedPnl), 0)),
    maxDrawdown: money(Math.max(0, ...runs.map((run) => Number(run.report.maxDrawdown)))),
    maxAdverseExcursion: money(Math.min(0, ...runs.map((run) => Number(run.report.maxAdverseExcursion)))),
    maxFavorableExcursion: money(Math.max(0, ...runs.map((run) => Number(run.report.maxFavorableExcursion)))),
    rejectedEntriesByReason,
    dominantBlockers: sortedCounts(blockerCounts).slice(0, 10),
    timeSpent,
    verdicts,
  };
}

async function runProfileBatch(input: {
  args: ReplayTradingDayCliArgs;
  deps: ReplayTradingDayCliDeps;
  profileRef: string;
  profile: TradingProfileSnapshot;
  symbols: string[];
  dates: string[];
  startedAt: Date;
}): Promise<{ batch: ReplayProfileBatchResult; errors: ReplayTradingDayCliError[] }> {
  const runs: ReplayTradingDayCliResult[] = [];
  const errors: ReplayTradingDayCliError[] = [];

  for (const date of input.dates) {
    for (const symbol of input.symbols) {
      const result = await runSingleReplay(input.args, input.deps, input.profile, symbol, date, input.startedAt);
      if ("outcome" in result) errors.push(result);
      else runs.push(result);
    }
  }

  return {
    batch: {
      profile: {
        ref: input.profileRef,
        id: input.profile.profileId,
        versionId: input.profile.profileVersionId,
        name: input.profile.name,
      },
      runs,
      aggregate: buildReplayBatchAggregate(runs),
    },
    errors,
  };
}

export async function runReplayTradingDayFromCli(
  args: ReplayTradingDayCliArgs,
  deps: ReplayTradingDayCliDeps,
): Promise<ReplayTradingDayCliOutput | ReplayTradingDayCliError> {
  const startedAt = deps.now ?? new Date();
  try {
    const symbols = symbolsFromArgs(args);
    const dates = datesFromArgs(args);
    if (symbols.length === 0) return { outcome: "ERROR", message: "Provide at least one symbol to replay." };
    if (dates.length === 0) return { outcome: "ERROR", message: "No XTSE market days found for the requested date range." };

    const cachedDeps = withCachedMarketData(deps);
    const baselineProfile = resolveReplayProfile(args.profile, deps.cwd);
    if (!args.compareProfile && symbols.length === 1 && dates.length === 1) {
      return runSingleReplay(args, cachedDeps, baselineProfile, symbols[0], dates[0], startedAt);
    }

    const baseline = await runProfileBatch({
      args,
      deps: cachedDeps,
      profileRef: args.profile,
      profile: baselineProfile,
      symbols,
      dates,
      startedAt,
    });
    const errors = [...baseline.errors];

    if (!args.compareProfile) {
      if (baseline.batch.runs.length === 0 && errors.length > 0) return errors[0];
      return {
        mode: "batch",
        requested: { symbols, dates, interval: args.interval, initialBalance: money(args.balance) },
        baseline: baseline.batch,
        errors,
      };
    }

    const candidateProfile = resolveReplayProfile(args.compareProfile, deps.cwd);
    const candidate = await runProfileBatch({
      args,
      deps: cachedDeps,
      profileRef: args.compareProfile,
      profile: candidateProfile,
      symbols,
      dates,
      startedAt,
    });
    errors.push(...candidate.errors);
    if (baseline.batch.runs.length === 0 && candidate.batch.runs.length === 0 && errors.length > 0) return errors[0];

    return {
      mode: "comparison",
      requested: { symbols, dates, interval: args.interval, initialBalance: money(args.balance) },
      baseline: baseline.batch,
      candidate: candidate.batch,
      deltas: {
        realizedPnl: money(Number(candidate.batch.aggregate.realizedPnl) - Number(baseline.batch.aggregate.realizedPnl)),
        totalTrades: candidate.batch.aggregate.totalTrades - baseline.batch.aggregate.totalTrades,
        wins: candidate.batch.aggregate.wins - baseline.batch.aggregate.wins,
        losses: candidate.batch.aggregate.losses - baseline.batch.aggregate.losses,
      },
      errors,
    };
  } catch (error) {
    return errorFromUnknown(error);
  }
}

export function formatReplayTradingDayJson(result: ReplayTradingDayCliOutput): string {
  return JSON.stringify(result, null, 2);
}

function appendAggregate(lines: string[], title: string, batch: ReplayProfileBatchResult): void {
  lines.push(title);
  lines.push("-".repeat(title.length));
  lines.push(`  Profile:        ${batch.profile.name} (${batch.profile.id})`);
  lines.push(`  Runs:           ${batch.aggregate.totalRuns}`);
  lines.push(`  Symbols:        ${batch.aggregate.symbols.join(", ") || "-"}`);
  lines.push(`  Dates:          ${batch.aggregate.dates.join(", ") || "-"}`);
  lines.push(`  Trades:         ${batch.aggregate.totalTrades}    Wins: ${batch.aggregate.wins}    Losses: ${batch.aggregate.losses}`);
  lines.push(`  Realized P&L:   $${money(batch.aggregate.realizedPnl)}`);
  lines.push(`  Unrealized P&L: $${money(batch.aggregate.unrealizedPnl)}`);
  lines.push(`  Max drawdown:   $${money(batch.aggregate.maxDrawdown)}`);
  lines.push(`  MAE / MFE:      $${money(batch.aggregate.maxAdverseExcursion)} / $${money(batch.aggregate.maxFavorableExcursion)}`);
  lines.push(`  Verdicts:       GOOD_DAY=${batch.aggregate.verdicts.GOOD_DAY} BAD_DAY=${batch.aggregate.verdicts.BAD_DAY} INCONCLUSIVE_SAMPLE=${batch.aggregate.verdicts.INCONCLUSIVE_SAMPLE}`);
  lines.push("  PAE event study (OHLC proxy; independent variants):");
  for (const [variant, metrics] of Object.entries(batch.aggregate.paeVariants).sort(([a], [b]) => a.localeCompare(b))) {
    const states = Object.entries(metrics.stateCounts).map(([state, count]) => `${state}=${count}`).join(",");
    const outcomes = Object.entries(metrics.executionOutcomes).map(([outcome, count]) => `${outcome}=${count}`).join(",");
    lines.push(`    ${variant}: signals=${metrics.signalsSelected} fills=${metrics.completedTrades} wins=${metrics.wins} losses=${metrics.losses} net=$${metrics.realizedPnl} expectancy=$${metrics.expectancy} PF=${metrics.profitFactor}`);
    lines.push(`      states: ${states}; execution: ${outcomes}`);
  }
}

function formatReplayTradingDayBatchPretty(result: ReplayTradingDayBatchResult): string {
  const lines: string[] = [];
  const header = result.mode === "comparison" ? "Trading replay profile comparison" : "Trading replay batch";
  lines.push(header);
  lines.push("=".repeat(header.length));
  lines.push(`Symbols:        ${result.requested.symbols.join(", ")}`);
  lines.push(`Dates:          ${result.requested.dates.join(", ")}`);
  lines.push(`Interval:       ${result.requested.interval}`);
  lines.push(`Initial equity: $${money(result.requested.initialBalance)} per independent run`);
  lines.push("");

  appendAggregate(lines, "Baseline aggregate", result.baseline);

  if (result.candidate && result.deltas) {
    lines.push("");
    appendAggregate(lines, "Candidate aggregate", result.candidate);
    lines.push("");
    lines.push("Candidate delta vs baseline");
    lines.push("---------------------------");
    lines.push(`  Realized P&L:   $${money(result.deltas.realizedPnl)}`);
    lines.push(`  Trades:         ${result.deltas.totalTrades >= 0 ? "+" : ""}${result.deltas.totalTrades}`);
    lines.push(`  Wins:           ${result.deltas.wins >= 0 ? "+" : ""}${result.deltas.wins}`);
    lines.push(`  Losses:         ${result.deltas.losses >= 0 ? "+" : ""}${result.deltas.losses}`);
  }

  if (result.baseline.aggregate.dominantBlockers.length > 0) {
    lines.push("");
    lines.push("Dominant blockers");
    lines.push("-----------------");
    for (const blocker of result.baseline.aggregate.dominantBlockers.slice(0, 5)) {
      lines.push(`  ${pad(blocker.count, 4)}  ${blocker.reason}`);
    }
  }

  if (result.errors.length > 0) {
    lines.push("");
    lines.push(`Run errors (${result.errors.length})`);
    lines.push("----------");
    for (const error of result.errors.slice(0, 10)) lines.push(`  - ${error.message}`);
  }

  return lines.join("\n");
}

export function formatReplayTradingDayPretty(result: ReplayTradingDayCliOutput): string {
  if ("mode" in result) return formatReplayTradingDayBatchPretty(result);

  const lines: string[] = [];
  const header = `Trading day replay — ${result.run.symbol} ${result.run.date} (${result.run.interval})`;
  lines.push(header);
  lines.push("=".repeat(header.length));
  lines.push(`Profile:        ${result.run.profile.name} (${result.run.profile.id})`);
  lines.push(`Initial equity: $${money(result.run.initialBalance)}`);
  lines.push(`Bars:           ${result.summary.barsProcessed}`);
  lines.push(`Wall clock:     ${result.run.startedAt} → ${result.run.completedAt}`);
  lines.push("");

  lines.push("Timeline");
  lines.push("--------");
  lines.push("  # | Time                 | Decision    | Close      | Pos           | P&L        | Equity     | Reason");
  lines.push("  --+----------------------+-------------+------------+---------------+------------+------------+------------------------------");
  for (const row of result.timeline) {
    const time = row.barTime.slice(11, 19);
    const reason = row.reasons[0] ?? "";
    lines.push(`  ${pad(row.index, 2)} | ${row.barTime.slice(0, 10)} ${time} | ${pad(row.decision, 11)} | ${pad(money(row.close), 10)} | ${pad(row.positionState, 13)} | ${pad(money(Number(row.realizedPnl) || Number(row.unrealizedPnl)), 10)} | ${pad(money(row.equity), 10)} | ${reason}`);
  }
  lines.push("");

  lines.push("Summary");
  lines.push("-------");
  lines.push(`  Verdict:        ${result.report.verdict}`);
  lines.push(`  Trades:         ${result.report.totalTrades}    Wins: ${result.report.wins}    Losses: ${result.report.losses}`);
  lines.push(`  Realized P&L:   $${money(result.report.realizedPnl)}`);
  lines.push(`  Unrealized P&L: $${money(result.report.unrealizedPnl)}`);
  lines.push(`  Ending equity:  $${money(result.summary.endingEquity)}    Cash: $${money(result.summary.endingCash)}`);
  lines.push(`  Max drawdown:   $${money(result.report.maxDrawdown)}`);
  lines.push(`  MAE / MFE:      $${money(result.report.maxAdverseExcursion)} / $${money(result.report.maxFavorableExcursion)}`);
  lines.push(`  Time waiting:   ${result.report.timeSpent.waitingSeconds}s    watching: ${result.report.timeSpent.watchingSeconds}s    holding: ${result.report.timeSpent.holdingSeconds}s`);

  lines.push("");
  lines.push(`PAE v1.2 research (${result.paeResearch.status})`);
  lines.push("-----------------------------");
  if (result.paeResearch.reason) lines.push(`  Eligibility: ${result.paeResearch.reason}`);
  for (const variant of result.paeResearch.variants) {
    const summary = variant.executionOutcome === "COMPLETED"
      ? `qty=${variant.quantity} pnl=$${money(variant.realizedPnl ?? 0)} R=${(variant.rMultiple ?? 0).toFixed(2)} ${variant.exitReason}`
      : variant.executionOutcome;
    lines.push(`  ${pad(variant.variant, 13)} ${pad(variant.state, 16)} ${pad(summary, 52)} ${variant.reason}`);
  }
  if (result.paeResearch.status === "PROVISIONAL_OHLC_PROXY") {
    lines.push("  Provisional only: bar-open quote proxy, synthetic costs, stop-first OHLC exits; not quote-level PAE evidence.");
  }

  if (Object.keys(result.report.rejectedEntriesByReason).length > 0) {
    lines.push("");
    lines.push("Rejected entries by reason");
    lines.push("--------------------------");
    for (const [reason, count] of Object.entries(result.report.rejectedEntriesByReason).sort((a, b) => b[1] - a[1])) {
      lines.push(`  ${pad(count, 4)}  ${reason}`);
    }
  }

  if (result.trades.length > 0) {
    lines.push("");
    lines.push(`Trades (${result.trades.length})`);
    lines.push("--------");
    lines.push("  Symbol    | Entry               | Exit                | Qty        | P&L        | MAE        | MFE        | Reason");
    lines.push("  ----------+---------------------+---------------------+------------+------------+------------+------------+--------");
    for (const trade of result.trades) {
      lines.push(`  ${pad(trade.symbol, 9)} | ${trade.entryAt.slice(0, 19)} | ${trade.exitAt?.slice(0, 19) ?? "OPEN".padEnd(19)} | ${pad(trade.quantity, 10)} | ${pad(money(trade.realizedPnl), 10)} | ${pad(money(trade.mae), 10)} | ${pad(money(trade.mfe), 10)} | ${trade.exitReason ?? "-"}`);
    }
  } else if (result.report.dominantBlockers.length > 0) {
    lines.push("");
    lines.push("No trades opened — dominant blockers");
    lines.push("------------------------------------");
    for (const blocker of result.report.dominantBlockers.slice(0, 5)) {
      lines.push(`  ${pad(blocker.count, 4)}  ${blocker.reason}`);
    }
  }

  return lines.join("\n");
}

export const REPLAY_TRADING_DAY_USAGE = `Usage: pnpm --filter web exec tsx scripts/replay-trading-day.ts [options]

Options:
  --profile=DEFAULT|<path>       Baseline profile to replay unchanged. Default: DEFAULT.
  --compareProfile=DEFAULT|<path> Candidate profile to replay on the same bars.
  --symbol=<ticker>              Symbol to replay, e.g. SHOP.TO.
  --symbols=<a,b,c>              Comma-separated symbols for batch replay.
  --date=<YYYY-MM-DD>            Completed XTSE session date.
  --from=<YYYY-MM-DD>            First completed XTSE session date for batch replay.
  --to=<YYYY-MM-DD>              Last completed XTSE session date for batch replay.
  --balance=<cad>                Initial paper account equity in CAD.
  --interval=<1m|5m|15m|30m|1h>  Bar interval. Default: 5m.
  --json                         Emit JSON on stdout instead of pretty text.
  --help, -h                     Print this message and exit.

Examples:
  pnpm --filter web exec tsx scripts/replay-trading-day.ts --profile=apps/web/trading-profile/v18.json --symbol=SHOP.TO --date=2026-09-15 --balance=100000 --interval=5m
  pnpm --filter web exec tsx scripts/replay-trading-day.ts --profile=apps/web/trading-profile/v18.json --symbols=SHOP.TO,RY.TO --from=2026-09-14 --to=2026-09-18 --balance=100000 --interval=5m
  pnpm --filter web exec tsx scripts/replay-trading-day.ts --profile=apps/web/trading-profile/v18.json --compareProfile=apps/web/trading-profile/v19.json --symbols=SHOP.TO,RY.TO --from=2026-09-14 --to=2026-09-18 --balance=100000 --interval=5m
`;
