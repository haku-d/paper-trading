import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { z } from "zod";
import {
  BacktestFillModelSchema,
  calculateBacktestMetrics,
  ReplayBacktestInputSchema,
  runReplayBacktest,
  splitWalkForwardSessions,
  type BacktestFillModel,
  type BacktestMetrics,
  type BacktestTradeResult,
  type ReplayBacktestInput,
} from "./backtesting";
import type { ForwardPerformanceTable } from "./forward-performance";
import {
  expandSessionRange,
  loadHistoricalReplay,
  type HistoricalReplayDeps,
  type HistoricalReplaySession,
  type HistoricalReplaySnapshot,
} from "./historical-replay";
import {
  DEFAULT_TRADING_PROFILE,
  resolveTradingProfileSnapshot,
  type TradingProfileSnapshot,
} from "./trading-profile";
import type { Bar, Quote } from "@/lib/market-data/types";

// ---------------------------------------------------------------------------
// Public types for the CLI result surface.
// ---------------------------------------------------------------------------

export interface BacktestCliWindowSummary {
  trainDateRange: string;
  testDateRange: string;
  metrics: BacktestMetrics;
}

export interface BacktestCliRunSummary {
  profile: { id: string; name: string };
  strategyVersionId: string;
  randomSeed: string;
  benchmark: "NONE" | "EQUAL_WEIGHT_UNIVERSE";
  interval: string;
  symbols: string[];
  dateRange: { from: string; to: string };
  sessionCount: number;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  signalsCount: number;
  rejectedSignals: number;
}

export interface BacktestCliResult {
  run: BacktestCliRunSummary;
  metrics: BacktestMetrics;
  forwardPerformance: ForwardPerformanceTable;
  trades: BacktestTradeResult[];
  perWindowMetrics?: BacktestCliWindowSummary[];
  /** Why the loader skipped a (session, symbol) pair (mandate or fetch failure). */
  skippedSymbols?: Array<{ sessionId: string; sessionDate: string; symbol: string; reason: string }>;
  /** (session, symbol) pairs where analyzers ran but no setup passed the quality gate. */
  rejectedSetups?: Array<{ sessionId: string; sessionDate: string; symbol: string; reason: string }>;
  /** Per-symbol bar window actually loaded from Yahoo (first/last bar date). */
  barCoverage?: Array<{ symbol: string; firstBarDate: string; lastBarDate: string }>;
}

export interface BacktestCliError {
  outcome: "ERROR";
  message: string;
  stack?: string;
}

export type BacktestCliArgs = z.infer<typeof BacktestCliArgsSchema>;

export interface BacktestCliMarketDataService {
  getQuote(symbol: string): Promise<Quote>;
  getBars(symbol: string, interval: string, range: string): Promise<{ bars: Bar[]; meta: { symbol: string } }>;
}

export interface BacktestCliDeps {
  marketDataService: BacktestCliMarketDataService;
  logger?: Pick<Console, "warn" | "error" | "info" | "log">;
  now?: Date;
  cwd?: string;
}

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");
const positiveBalance = z.number().finite().positive();
const profileRef = z.string().min(1);

export const BacktestCliArgsSchema = z.object({
  profile: profileRef.describe("Either 'DEFAULT' or a path to a profile JSON file"),
  balance: positiveBalance.describe("Initial account equity in CAD"),
  symbols: z.array(z.string().min(1)).min(1).describe("One or more ticker symbols (e.g. SHOP.TO)"),
  from: dateString.describe("Start of the date range (inclusive)"),
  to: dateString.describe("End of the date range (inclusive)"),
  interval: z.enum(["1m", "5m", "15m", "30m", "1h"]).default("5m"),
  walkForward: z.number().int().positive().optional(),
  fillModel: BacktestFillModelSchema.partial().optional(),
  randomSeed: z.string().min(1).optional(),
  strategyVersionId: z.string().min(1).default("rules-mvp-1"),
  benchmark: z.enum(["NONE", "EQUAL_WEIGHT_UNIVERSE"]).default("EQUAL_WEIGHT_UNIVERSE"),
  json: z.boolean().default(false),
  help: z.boolean().default(false),
}).strict();

/**
 * Resolve `--profile` into a `TradingProfileSnapshot`.
 * - `DEFAULT` → use `DEFAULT_TRADING_PROFILE` directly (no DB, no I/O).
 * - any other string → treat as a filesystem path, parse + validate the JSON.
 */
export function resolveProfile(profileRef: string, cwd: string = process.cwd()): TradingProfileSnapshot {
  if (profileRef === "DEFAULT") return DEFAULT_TRADING_PROFILE;
  const path = resolvePath(cwd, profileRef);
  if (!existsSync(path)) {
    throw new Error(
      `Profile file not found: ${profileRef} (resolved to ${path}). Use 'DEFAULT' or a path to a profile JSON.`,
    );
  }
  const raw = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Profile file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  // Allow either a bare TradingProfileSnapshot or `{ profile: TradingProfileSnapshot }`.
  const candidate = (typeof parsed === "object" && parsed !== null && "profile" in parsed)
    ? (parsed as { profile: unknown }).profile
    : parsed;
  return resolveTradingProfileSnapshot(candidate);
}

function nowIso(now: Date): string {
  return now.toISOString();
}

function pad(value: string | number, width: number): string {
  return String(value).padStart(width);
}

function money(value: string | number): string {
  return Number(value).toFixed(4);
}

/**
 * Pretty-print a single backtest result. Designed to fit a 100-column terminal.
 * Sections: header → run config → scalar metrics → forward performance → trades table.
 */
export function formatBacktestPretty(result: BacktestCliResult): string {
  const lines: string[] = [];
  const m = result.metrics;
  const header = `Backtest run — ${result.run.symbols.length} symbols × ${result.run.sessionCount} sessions (${result.run.interval})`;
  lines.push(header);
  lines.push("=".repeat(header.length));
  lines.push(`Profile:        ${result.run.profile.name} (${result.run.profile.id})`);
  lines.push(`Strategy:       ${result.run.strategyVersionId}`);
  lines.push(`Random seed:    ${result.run.randomSeed}`);
  lines.push(`Benchmark:      ${result.run.benchmark}`);
  lines.push(`Date range:     ${result.run.dateRange.from} → ${result.run.dateRange.to}`);
  lines.push(`Symbols:        ${result.run.symbols.join(", ")}`);
  lines.push(`Wall clock:     ${result.run.startedAt} → ${result.run.completedAt} (${result.run.durationMs}ms)`);
  lines.push(`Signals:        ${result.run.signalsCount} (rejected: ${result.run.rejectedSignals})`);
  lines.push("");

  lines.push("Metrics");
  lines.push("-------");
  lines.push(`  Trades:          ${pad(m.trades, 6)}    Wins:    ${pad(m.wins, 4)}    Losses:  ${pad(m.losses, 4)}`);
  lines.push(`  Closed trades:   ${pad(m.closedTrades, 6)}    Win rate: ${m.trades > 0 ? `${((m.wins / Math.max(1, m.closedTrades)) * 100).toFixed(2)}%` : "n/a"}`);
  lines.push(`  Expectancy:      $${money(m.expectancy).padStart(10)}    Profit factor: ${m.profitFactor}`);
  lines.push(`  Total P&L:       $${money(m.totalPnl).padStart(10)}    Max drawdown:  $${money(m.maxDrawdown)}`);
  lines.push(`  Exposure:        ${pad(m.exposureSeconds, 6)}s   Benchmark:     ${m.benchmarkReturnPct}%`);
  lines.push("");

  lines.push("Forward performance (avg return %)");
  lines.push("----------------------------------");
  lines.push("  Horizon | Trades | Avg return | Win rate | MAE      | MFE");
  lines.push("  --------+--------+------------+----------+----------+----------");
  for (const row of result.forwardPerformance.horizons) {
    lines.push(
      `  +${pad(row.horizonBars, 2)} bar${row.horizonBars === 1 ? " " : "s"} | ${pad(row.tradeCount, 6)} | ${pad(row.avgReturn, 10)} | ${pad(row.winRate, 8)} | ${pad(row.mae, 8)} | ${pad(row.mfe, 8)}`,
    );
  }
  lines.push("");

  if (result.trades.length > 0) {
    lines.push(`Trades (${result.trades.length})`);
    lines.push("--------");
    lines.push("  Symbol    | Status    | Entry       | Exit        | P&L        | R-mult | Reason | Hold (s)");
    lines.push("  ----------+-----------+-------------+-------------+------------+--------+--------+---------");
    for (const trade of result.trades.slice(0, 100)) {
      lines.push(
        `  ${pad(trade.symbol, 9)} | ${pad(trade.status, 9)} | ${pad(money(trade.plannedEntryPrice ?? "0"), 11)} | ${pad(money(trade.entryFillPrice ?? "0"), 11)} | ${pad(money(trade.realizedPnl ?? "0"), 10)} | ${pad(trade.rMultiple ?? "0", 6)} | ${pad(trade.exitReason ?? "-", 6)} | ${pad(trade.holdTimeSeconds ?? 0, 7)}`,
      );
    }
    if (result.trades.length > 100) {
      lines.push(`  ... ${result.trades.length - 100} more trades (use --json for full output)`);
    }
  }

  if (result.perWindowMetrics && result.perWindowMetrics.length > 0) {
    lines.push("");
    lines.push(`Walk-forward windows (${result.perWindowMetrics.length})`);
    lines.push("-------------------");
    for (const window of result.perWindowMetrics) {
      lines.push(
        `  train ${window.trainDateRange} → test ${window.testDateRange}: trades=${window.metrics.trades} closed=${window.metrics.closedTrades} pnl=$${money(window.metrics.totalPnl)} pf=${window.metrics.profitFactor}`,
      );
    }
  }

  // Surface skipped symbols so the user understands why signals = 0.
  // Aggregate by (symbol, reason) to surface the dominant failure mode.
  if (result.skippedSymbols && result.skippedSymbols.length > 0) {
    const bySymbol = new Map<string, { count: number; reason: string }>();
    for (const s of result.skippedSymbols) {
      const existing = bySymbol.get(s.symbol);
      if (existing) existing.count += 1;
      else bySymbol.set(s.symbol, { count: 1, reason: s.reason });
    }
    lines.push("");
    lines.push(`Skipped (${result.skippedSymbols.length} (session, symbol) pairs)`);
    lines.push("--------");
    lines.push("  Symbol    | Occurrences | Reason");
    lines.push("  ----------+-------------+------------------------------------------");
    for (const [symbol, info] of [...bySymbol.entries()].sort((a, b) => b[1].count - a[1].count)) {
      lines.push(`  ${pad(symbol, 9)} | ${pad(info.count, 11)} | ${info.reason}`);
    }
    if (result.signals === undefined || (result.run.signalsCount === 0 && bySymbol.size > 0)) {
      lines.push("");
      lines.push("  → 0 signals because every (session, symbol) pair was skipped before reaching the analyzer.");
      lines.push("    Common causes: profile mandate (price band, ADV, dollar volume), data fetch failures.");
      lines.push("    Loosen the profile (e.g. raise maxPriceCad) or switch to symbols inside the mandate band.");
    }
  }

  // Surface rejected setups (analyzer ran but no triggered setup, or setup was
  // rejected by the quality gate). Aggregate by reason so the user can see
  // which gate is preventing trades.
  if (result.rejectedSetups && result.rejectedSetups.length > 0) {
    const byReason = new Map<string, number>();
    for (const r of result.rejectedSetups) {
      byReason.set(r.reason, (byReason.get(r.reason) ?? 0) + 1);
    }
    lines.push("");
    lines.push(`Rejected setups (${result.rejectedSetups.length} (session, symbol) pairs)`);
    lines.push("------------------");
    lines.push("  Occurrences | Reason");
    lines.push("  ------------+------------------------------------------");
    for (const [reason, count] of [...byReason.entries()].sort((a, b) => b[1] - a[1])) {
      lines.push(`  ${pad(count, 11)} | ${reason}`);
    }
    if (result.run.signalsCount === 0 && result.rejectedSetups.length > 0) {
      lines.push("");
      lines.push("  → 0 signals because the analyzer ran on every (session, symbol) pair but no");
      lines.push("    triggered setup passed the quality gate. Loosen profile.quality thresholds");
      lines.push("    (e.g. lower minScore, relax minRewardRisk, expand entry window).");
    }
  }

  // Date-range coverage check: flag when the requested window extends beyond
  // the bars Yahoo actually returned. Catches the common "5m history is capped"
  // surprise.
  if (result.barCoverage && result.barCoverage.length > 0) {
    const requestedFrom = result.run.dateRange.from;
    const requestedTo = result.run.dateRange.to;
    const gaps: Array<{ symbol: string; requested: string; actual: string }> = [];
    for (const c of result.barCoverage) {
      if (!c.firstBarDate || !c.lastBarDate) continue;
      if (c.firstBarDate > requestedFrom || c.lastBarDate < requestedTo) {
        gaps.push({ symbol: c.symbol, requested: `${requestedFrom}\u2013${requestedTo}`, actual: `${c.firstBarDate}\u2013${c.lastBarDate}` });
      }
    }
    if (gaps.length > 0) {
      const missingHead = gaps.filter((g) => g.actual > g.requested ? false : g.actual.split("\u2013")[0] > g.requested.split("\u2013")[0]);
      const missingTail = gaps.filter((g) => {
        const aParts = g.actual.split("\u2013");
        const rParts = g.requested.split("\u2013");
        return aParts[1] < rParts[1];
      });
      const strictlyMissing = gaps.filter((g) => !g.actual.includes(g.requested));
      const shorterThanRequested = gaps.every((g) => {
        const aRange = new Date(g.actual.split("\u2013")[1]).getTime() - new Date(g.actual.split("\u2013")[0]).getTime();
        const rRange = new Date(g.requested.split("\u2013")[1]).getTime() - new Date(g.requested.split("\u2013")[0]).getTime();
        return aRange < rRange;
      });
      lines.push("");
      lines.push("Coverage (actual vs requested)");
      lines.push("-------------------------");
      lines.push("  Symbol    | Requested          | Bars cover");
      lines.push("  ----------+--------------------+--------------------");
      for (const g of gaps) {
        lines.push(`  ${pad(g.symbol, 9)} | ${pad(g.requested, 18)} | ${g.actual}`);
      }
      lines.push("");
      if (shorterThanRequested) {
        lines.push("  → Requested window is wider than what the data source returned.");
        lines.push("    Yahoo Finance's free 5m endpoint can return only a few days of intraday history");
        lines.push("    regardless of the '60d' range marker. Switch to a longer interval (15m / 1h)");
        lines.push("    for older dates, or shorten the --from / --to window.");
      } else {
        lines.push("  → Requested window is fully covered. No actual coverage gap detected.");
      }
    }
  }

  return lines.join("\n");
}

/** JSON-serializable representation of a single backtest result. */
export function formatBacktestJson(result: BacktestCliResult): string {
  return JSON.stringify(result, null, 2);
}

interface EngineRunOutput {
  run: ReplayBacktestInput;
  metrics: BacktestMetrics;
  forwardPerformance: ForwardPerformanceTable;
  trades: BacktestTradeResult[];
}

function runEngine(input: ReplayBacktestInput): EngineRunOutput {
  const parsed = ReplayBacktestInputSchema.parse(input);
  const result = runReplayBacktest(parsed);
  return {
    run: parsed,
    metrics: result.metrics,
    forwardPerformance: result.forwardPerformance,
    trades: result.trades,
  };
}

interface WindowSummary {
  trainDateRange: string;
  testDateRange: string;
  metrics: BacktestMetrics;
}

/**
 * Build the `ReplayBacktestInput` from a historical-replay snapshot by adding
 * `userId` / `accountId` overrides that the backtest pipeline doesn't strictly
 * need but `ReplayBacktestInputSchema` requires.
 *
 * The historical loader already produces a complete `ReplayBacktestInput`;
 * this function exists so the CLI can override the synthetic account id when
 * running walk-forward (the account id is encoded in the snapshot's risk
 * candidates).
 */
function buildResultFromSnapshot(args: {
  snapshot: HistoricalReplaySnapshot;
  benchmark: BacktestCliArgs["benchmark"];
  fillModel?: Partial<BacktestFillModel>;
  randomSeed: string;
  startedAt: Date;
}): BacktestCliResult {
  const input: ReplayBacktestInput = {
    ...args.snapshot.replayInput,
    config: {
      ...args.snapshot.replayInput.config,
      fillModel: (args.fillModel ?? {}) as BacktestFillModel,
      benchmark: args.benchmark,
      randomSeed: args.randomSeed,
    },
  };

  const engineOutput = runEngine(input);
  // Enrich skipped symbols with their session date for the CLI warning.
  const sessionDateBySessionId = new Map<string, string>(
    args.snapshot.replayInput.sessions.map((s) => [s.sessionId, s.sessionDate]),
  );
  return {
    run: {
      profile: { id: args.snapshot.replayInput.profile.profileId, name: args.snapshot.replayInput.profile.name },
      strategyVersionId: args.snapshot.replayInput.strategyVersionId,
      randomSeed: args.randomSeed,
      benchmark: args.benchmark,
      interval: args.snapshot.replayInput.config.datasetVersion.split("-")[1] ?? "5m",
      symbols: [...new Set(engineOutput.run.sessions.flatMap((s) => s.signals.map((sig) => sig.symbol)))],
      dateRange: { from: args.snapshot.replayInput.sessions[0]?.sessionDate ?? "", to: args.snapshot.replayInput.sessions.at(-1)?.sessionDate ?? "" },
      sessionCount: args.snapshot.replayInput.sessions.length,
      startedAt: args.startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - args.startedAt.getTime(),
      signalsCount: engineOutput.run.sessions.reduce((sum, s) => sum + s.signals.length, 0),
      rejectedSignals: engineOutput.trades.filter((t) => t.status === "REJECTED").length,
    },
    metrics: engineOutput.metrics,
    forwardPerformance: engineOutput.forwardPerformance,
    trades: engineOutput.trades,
    skippedSymbols: args.snapshot.skippedSymbols.map((s) => ({
      sessionId: s.sessionId,
      sessionDate: sessionDateBySessionId.get(s.sessionId) ?? "",
      symbol: s.symbol,
      reason: s.reason,
    })),
    rejectedSetups: args.snapshot.rejectedSetups.map((s) => ({
      sessionId: s.sessionId,
      sessionDate: sessionDateBySessionId.get(s.sessionId) ?? "",
      symbol: s.symbol,
      reason: s.reason,
    })),
    barCoverage: args.snapshot.coverageBySymbol,
  };
}

/**
 * Top-level entry point for the CLI. Pure: takes pre-parsed args + injected deps,
 * returns a result or error. The terminal wrapper (`run-backtest.ts`) handles
 * `process.argv` parsing, stdout/stderr routing, and exit codes.
 */
export async function runBacktestFromCli(
  args: BacktestCliArgs,
  deps: BacktestCliDeps,
): Promise<BacktestCliResult | BacktestCliError> {
  const startedAt = deps.now ?? new Date();
  const randomSeed = args.randomSeed ?? randomUUID();

  try {
    const profile = resolveProfile(args.profile, deps.cwd);
    const sessions: HistoricalReplaySession[] = expandSessionRange({
      from: args.from,
      to: args.to,
      symbols: args.symbols,
    });

    if (sessions.length === 0) {
      return { outcome: "ERROR", message: `No trading sessions in ${args.from} → ${args.to} (range too short or all weekends).` };
    }

    const historicalDeps: HistoricalReplayDeps = {
      marketDataService: deps.marketDataService,
      logger: deps.logger,
    };

    if (args.walkForward !== undefined) {
      // Walk-forward: split sessions into train/test windows, run each test window
      // independently, aggregate metrics. We replay only the test window each time
      // (train windows are not used to fit a new profile — that's a v2 concern).
      const allDates = [...new Set(sessions.map((s) => s.sessionDate))].sort();
      const sessionRecords = allDates.map((date) => ({ sessionDate: date }));
      const windows = splitWalkForwardSessions(sessionRecords, args.walkForward);

      const perWindow: WindowSummary[] = [];
      let aggregateTrades: BacktestTradeResult[] = [];
      for (const window of windows) {
        const windowDates = new Set(window.test.map((s) => s.sessionDate));
        const windowSessions = sessions.filter((s) => windowDates.has(s.sessionDate));
        const snapshot = await loadHistoricalReplay(
          {
            profile,
            sessions: windowSessions,
            interval: args.interval,
            randomSeed,
            now: deps.now ?? new Date(),
            strategyVersionId: args.strategyVersionId,
          },
          historicalDeps,
        );
        const result = buildResultFromSnapshot({
          snapshot,
          benchmark: args.benchmark,
          fillModel: args.fillModel,
          randomSeed,
          startedAt,
        });
        perWindow.push({
          trainDateRange: `${window.train[0]?.sessionDate ?? "?"} → ${window.train.at(-1)?.sessionDate ?? "?"}`,
          testDateRange: `${window.test[0]?.sessionDate ?? "?"} → ${window.test.at(-1)?.sessionDate ?? "?"}`,
          metrics: result.metrics,
        });
        aggregateTrades = aggregateTrades.concat(result.trades);
      }

      const aggregateMetrics = calculateBacktestMetrics(aggregateTrades, { benchmark: args.benchmark });
      const symbols = [...new Set(aggregateTrades.map((t) => t.symbol))];

      return {
        run: {
          profile: { id: profile.profileId, name: profile.name },
          strategyVersionId: args.strategyVersionId,
          randomSeed,
          benchmark: args.benchmark,
          interval: args.interval,
          symbols,
          dateRange: { from: args.from, to: args.to },
          sessionCount: sessions.length,
          startedAt: startedAt.toISOString(),
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - startedAt.getTime(),
          signalsCount: aggregateTrades.length,
          rejectedSignals: aggregateMetrics.rejectedSignals,
        },
        metrics: aggregateMetrics,
        forwardPerformance: { horizons: [] }, // walk-forward doesn't sweep forward perf (intentional scope cut)
        trades: aggregateTrades,
        perWindowMetrics: perWindow,
      };
    }

    const snapshot = await loadHistoricalReplay(
      {
        profile,
        sessions,
        interval: args.interval,
        randomSeed,
        now: deps.now ?? new Date(),
        strategyVersionId: args.strategyVersionId,
      },
      historicalDeps,
    );

    return buildResultFromSnapshot({
      snapshot,
      benchmark: args.benchmark,
      fillModel: args.fillModel,
      randomSeed,
      startedAt,
    });
  } catch (error) {
    return {
      outcome: "ERROR",
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    };
  }
}

/**
 * Parse `process.argv` into a `BacktestCliArgs` object. The return type is a
 * tagged union so callers can disambiguate via `kind` instead of inspecting
 * keys (the args schema itself has `help: boolean` as a field, which would
 * otherwise collide).
 */
export type ParsedBacktestCli =
  | { kind: "args"; args: BacktestCliArgs }
  | { kind: "help" }
  | { kind: "error"; message: string };

export function parseBacktestCliArgs(argv: readonly string[]): ParsedBacktestCli {
  const parsed = parseArgs(argv);
  if (parsed.kind === "help") return { kind: "help" };
  if (parsed.kind === "error") return { kind: "error", message: parsed.message };
  try {
    return { kind: "args", args: BacktestCliArgsSchema.parse(parsed.value) };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return { kind: "error", message: error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("\n") };
    }
    return { kind: "error", message: error instanceof Error ? error.message : String(error) };
  }
}

interface ParsedArgs {
  kind: "ok" | "help" | "error";
  value?: Record<string, unknown>;
  message?: string;
}

/**
 * Minimal `--key=value` parser. No third-party CLI library; supports
 * comma-separated lists for `--symbols=a,b,c`, and `--walkForward=N`.
 */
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
      out.symbols = raw.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
      if ((out.symbols as string[]).length === 0) return { kind: "error", message: "--symbols requires at least one symbol" };
      continue;
    }
    if (key === "balance" || key === "walkForward") {
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0) return { kind: "error", message: `--${key} must be a positive number, got: ${raw}` };
      out[key] = key === "walkForward" ? Math.floor(n) : n;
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

export const USAGE = `Usage: pnpm tsx apps/web/scripts/run-backtest.ts [options]

Options:
  --profile=DEFAULT|<path>     Profile to backtest against. 'DEFAULT' or a path to a JSON file.
  --balance=<cad>              Initial account equity in CAD (positive number).
  --symbols=<a,b,c>            Comma-separated list of symbols (e.g. SHOP.TO,RY.TO).
  --from=<YYYY-MM-DD>          Start of the date range (inclusive).
  --to=<YYYY-MM-DD>            End of the date range (inclusive).
  --interval=<1m|5m|15m|30m|1h>  Bar interval (default: 5m).
  --walkForward=<N>            If set, run anchored walk-forward with N train sessions per window.
  --benchmark=<NONE|EQUAL_WEIGHT_UNIVERSE>  Benchmark return mode (default: EQUAL_WEIGHT_UNIVERSE).
  --fillModel=<json>           Partial BacktestFillModel overrides as JSON, e.g. '{"spreadBps":15}'.
  --randomSeed=<seed>          Deterministic seed for signal-id generation (default: random UUID).
  --strategyVersionId=<id>     Strategy version id (default: rules-mvp-1).
  --json                       Emit JSON on stdout instead of pretty text.
  --help, -h                   Print this message and exit.

Examples:
  pnpm tsx apps/web/scripts/run-backtest.ts --profile=DEFAULT --balance=100000 \\
    --symbols=SHOP.TO,RY.TO --from=2026-09-01 --to=2026-09-08 --interval=5m
`;

// Re-export internal types so callers can build typed args without importing Zod directly.
export type PrettyArgs = {
  interval: string;
  symbols: string[];
  from: string;
  to: string;
  balance: number;
  profile: string;
};
