import { randomUUID } from "node:crypto";
import type { AnalysisInterval } from "@/lib/validations/analysis";
import type { ForwardPerformanceBar } from "./forward-performance";
import {
  deriveDefaultEntryPlanner,
  evaluateMandateEligibility,
  generateRulesBasedStockAnalysisWithEvidence,
  getTorontoSessionDate,
  type SetupSignal,
} from "./rules-analysis";
import { BacktestFillModelSchema, type ReplayBacktestInput, type ReplaySession, type ReplaySignal } from "./backtesting";
import { STRATEGY_CONTRACT_VERSION } from "./pipeline-contracts";
import {
  DEFAULT_TRADING_PROFILE,
  type TradingProfileSnapshot,
} from "./trading-profile";
import type { Bar, Quote } from "@/lib/market-data/types";

/**
 * History loader for the replay/backtest pipeline.
 *
 * - Reuses `marketDataService` (Yahoo Finance via the existing adapter).
 * - Reuses `generateRulesBasedStockAnalysisWithEvidence` so the live rules
 *   engine is the same code path that decides whether a bar is signal-worthy.
 * - Synthesizes a `ReplaySignal.outcome` by walking forward `observationBars`
 *   from the trigger bar — no lookahead, entry-bar volume only.
 *
 * All async failures for a single (session, symbol) are caught and logged so
 * one bad symbol does not abort the whole backtest.
 */

export const HISTORICAL_REPLAY_INTERVAL = "5m";
export const HISTORICAL_REPLAY_DAILY_RANGE = "3mo";
export const HISTORICAL_REPLAY_NEWS_LIMIT = 8;
const DEFAULT_MAX_BARS_FOR_ANALYSIS = 120;

export interface HistoricalReplaySession {
  sessionId: string;
  sessionDate: string; // YYYY-MM-DD
  symbols: string[];
}

export interface HistoricalReplayInput {
  profile: TradingProfileSnapshot;
  sessions: HistoricalReplaySession[];
  /** Earliest session date, used to fetch one batch of daily bars per symbol. */
  dailyBarsLookbackDays?: number;
  /** Maximum intraday bars to retain per symbol (default: 120, matching shadow analysis). */
  maxBars?: number;
  /** Bar interval to use; default `5m` mirrors the live decision cadence. */
  interval?: AnalysisInterval;
  /** Deterministic random seed for signal-id generation. */
  randomSeed: string;
  /** Wall-clock anchor for `asOf` and `universeSnapshotAt`. */
  now: Date;
  /** Strategy version stamped into each signal; defaults to `rules-mvp-1`. */
  strategyVersionId?: string;
}

export interface HistoricalReplayDeps {
  marketDataService: Pick<
    HistoricalReplayMarketDataService,
    "getQuote" | "getBars"
  >;
  logger?: Pick<Console, "warn" | "error">;
}

export interface HistoricalReplayMarketDataService {
  getQuote(symbol: string): Promise<Quote>;
  getBars(symbol: string, interval: string, range: string): Promise<{ bars: Bar[]; meta: { symbol: string } }>;
}

/** Translate a daily-bar lookback in days into a Yahoo-style range string. */
export function dailyBarsRange(lookbackDays: number): string {
  if (lookbackDays <= 30) return "1mo";
  if (lookbackDays <= 90) return "3mo";
  if (lookbackDays <= 180) return "6mo";
  if (lookbackDays <= 365) return "1y";
  if (lookbackDays <= 730) return "2y";
  return "5y";
}

/** Snapshot of everything `runReplayBacktest` needs to replay a session. */
export interface HistoricalReplaySnapshot {
  replayInput: ReplayBacktestInput;
  signalsBySession: Record<string, ReplaySignal[]>;
  barsBySymbol: Record<string, ForwardPerformanceBar[]>;
  skippedSymbols: Array<{ sessionId: string; symbol: string; reason: string }>;
  /** Symbols that passed mandate filtering but were rejected by the analyzer's quality gate. */
  rejectedSetups: Array<{ sessionId: string; symbol: string; reason: string }>;
  /** Per-symbol first/last available bar date — used to detect coverage gaps. */
  coverageBySymbol: Array<{ symbol: string; firstBarDate: string; lastBarDate: string }>;
}

const LOOKBACK_RANGE_FOR_INTERVAL: Record<string, string> = {
  "1m": "5d",
  "5m": "60d",
  "15m": "60d",
  "30m": "60d",
  "1h": "730d",
};

function rangeForInterval(interval: AnalysisInterval): string {
  return LOOKBACK_RANGE_FOR_INTERVAL[interval] ?? "60d";
}

function isoFromBarTimeSeconds(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

function pickUniverseSnapshotAt(sessionDate: string, now: Date): string {
  // Snapshot the universe at session start so `universeSnapshotAt ≤ barTime`
  // for every bar in the session.
  const candidate = new Date(`${sessionDate}T00:00:00.000Z`);
  if (Number.isNaN(candidate.getTime())) return now.toISOString();
  return candidate.toISOString();
}

/**
 * Synthesize the trade outcome by walking forward `observationBars` bars from
 * the trigger bar. If any intra-bar low between the trigger bar and the exit
 * bar breaches the planned stop, the trade exits at the stop on the first
 * bar that breaches it. Otherwise the exit is at the close of bar
 * `triggerIndex + observationBars` (or the last available bar, whichever is
 * earlier).
 *
 * `availableVolumeShares` uses the **entry bar's volume only** to avoid
 * lookahead into future bars.
 */
function synthesizeOutcomeFromBars(args: {
  bars: Bar[];
  triggerBarIndex: number;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  observationBars: number;
  exitAtBase: Date;
}): { entryPrice: string; exitPrice: string; exitAt: string; exitReason: "stop" | "target" | "time"; availableVolumeShares: number } {
  const { bars, triggerBarIndex, entryPrice, stopPrice, targetPrice, observationBars, exitAtBase } = args;
  const lastIndex = bars.length - 1;
  const targetIndex = Math.min(triggerBarIndex + observationBars, lastIndex);

  for (let index = triggerBarIndex + 1; index <= targetIndex; index += 1) {
    const bar = bars[index];
    if (bar.low <= stopPrice) {
      return {
        entryPrice: entryPrice.toFixed(4),
        exitPrice: stopPrice.toFixed(4),
        exitAt: isoFromBarTimeSeconds(bar.time),
        exitReason: "stop",
        availableVolumeShares: bars[triggerBarIndex].volume,
      };
    }
    if (bar.high >= targetPrice) {
      return {
        entryPrice: entryPrice.toFixed(4),
        exitPrice: targetPrice.toFixed(4),
        exitAt: isoFromBarTimeSeconds(bar.time),
        exitReason: "target",
        availableVolumeShares: bars[triggerBarIndex].volume,
      };
    }
  }

  const exitBar = bars[targetIndex];
  return {
    entryPrice: entryPrice.toFixed(4),
    exitPrice: exitBar.close.toFixed(4),
    exitAt: isoFromBarTimeSeconds(exitBar.time),
    exitReason: "time",
    availableVolumeShares: bars[triggerBarIndex].volume,
  };
}

/**
 * Map the rules-analysis setup signal state (lowercase) to the contract enum
 * (uppercase) used by `SetupSignalContractSchema`.
 */
function contractState(state: SetupSignal["state"]): "WATCHING" | "ARMED" | "TRIGGERED" | "INVALIDATED" {
  if (state === "triggered") return "TRIGGERED";
  if (state === "watching") return "WATCHING";
  return "INVALIDATED";
}

/**
 * Map a setup name (lowercase, snake_case) to the contract enum (uppercase).
 * Mirrors the constants used by `pipeline-contracts.ts:143`.
 */
function contractSetup(setup: SetupSignal["setup"]): "BREAKOUT" | "BREAKOUT_RETEST" | "VWAP_RECLAIM" | "TREND_PULLBACK" | "RANGE_BREAK" {
  switch (setup) {
    case "breakout":
      return "BREAKOUT";
    case "breakout_retest":
      return "BREAKOUT_RETEST";
    case "vwap_reclaim":
      return "VWAP_RECLAIM";
    case "pullback_in_trend":
      return "TREND_PULLBACK";
    case "range_break_compression":
      return "RANGE_BREAK";
  }
}

interface SessionSymbolResult {
  sessionId: string;
  symbol: string;
  signals: ReplaySignal[];
  intradayBars: Bar[];
  mandateFailureReason?: string;
  qualityRejectionReason?: string;
}

/**
 * Compute the latest bar's session date in Toronto time, used to determine
 * which session a bar belongs to for the per-day slicing.
 */
function barSessionDateInToronto(seconds: number): string {
  const date = new Date(seconds * 1000);
  return getTorontoSessionDate(date);
}

/**
 * Load every signal the rules engine would have generated for one
 * `(session, symbol)` pair, plus the trimmed intraday bars needed by the
 * forward-performance sweep.
 *
 * The bars are passed in already sliced to the session's window (the most
 * recent `maxBars` bars up to and including the last bar of `sessionDate`).
 * The caller's outer loop is responsible for fetching + slicing.
 */
async function loadSessionSymbolSignals(args: {
  deps: HistoricalReplayDeps;
  profile: TradingProfileSnapshot;
  session: HistoricalReplaySession;
  symbol: string;
  dailyBars: Bar[];
  intradayBars: Bar[];
  interval: AnalysisInterval;
  anchoredNow: Date;
  strategyVersionId: string;
  randomSeed: string;
}): Promise<SessionSymbolResult | null> {
  const { deps, profile, session, symbol, dailyBars, intradayBars, interval, anchoredNow, strategyVersionId, randomSeed } = args;
  const logger = deps.logger ?? console;

  try {
    const quote = await deps.marketDataService.getQuote(symbol);

    // Build a backtest-tuned profile: entry window covers the whole day so the
    // entry-window gate doesn't reject observations of historical bars.
    const backtestProfile: TradingProfileSnapshot = {
      ...profile,
      session: {
        ...profile.session,
        entryStartMinutes: 0,
        entryEndMinutes: 23 * 60 + 59,
      },
    };

    const mandate = evaluateMandateEligibility({
      symbol,
      quote: { ...quote, updatedAt: anchoredNow.toISOString() },
      bars: intradayBars,
      dailyBars,
      news: [],
      interval,
      mandateInterval: interval,
      tradingProfile: backtestProfile,
      now: anchoredNow,
    });

    if (!mandate.passed) {
      // Record the single most relevant failure reason for the user.
      const reasons = mandate.reasons;
      const failureReason =
        reasons.find((r) => r.startsWith("Price is outside")) ??
        reasons.find((r) => r.startsWith("ADV20 is below") || r.startsWith("Median dollar volume is below")) ??
        reasons.find((r) => r.startsWith("Currency is not")) ??
        reasons.find((r) => r.startsWith("Instrument is not")) ??
        reasons.find((r) => r.startsWith("Fewer than")) ??
        reasons.find((r) => r.startsWith("Symbol is not")) ??
        reasons.find((r) => !r.includes("is at least") && !r.includes("is eligible") && !r.includes("is within") && !r.includes("common share") && !r.includes("long-only") && !r.includes("intraday")) ??
        "mandate failed";
      return { sessionId: session.sessionId, symbol, signals: [], intradayBars, mandateFailureReason: failureReason };
    }

    const planner = deriveDefaultEntryPlanner(intradayBars, quote, backtestProfile);
    const analysis = generateRulesBasedStockAnalysisWithEvidence({
      symbol,
      quote: { ...quote, updatedAt: anchoredNow.toISOString() },
      bars: intradayBars,
      dailyBars,
      news: [],
      interval,
      mandateInterval: interval,
      planner,
      // Hard-gate context: treat every backtest as sandbox so the spread gate
      // tolerates Yahoo's free endpoint, which often returns null bid/ask.
      hardGateContext: { isSandboxAccount: true },
      tradingProfile: backtestProfile,
      now: anchoredNow,
      backtest: true,
    } as Parameters<typeof generateRulesBasedStockAnalysisWithEvidence>[0] & { backtest: boolean });

    if (!analysis.decisionEvidence.quality?.passed) {
      const rejected = analysis.decisionEvidence.quality?.rejectedReasons ?? [];
      const qualityRejectionReason =
        rejected.length > 0 ? rejected.join("|") : "quality gate failed";
      return { sessionId: session.sessionId, symbol, signals: [], intradayBars, qualityRejectionReason };
    }

    const triggered = analysis.decisionEvidence.setupSignals.filter(
      (signal) => signal.state === "triggered",
    );
    if (triggered.length === 0) {
      return { sessionId: session.sessionId, symbol, signals: [], intradayBars, qualityRejectionReason: "no triggered setup" };
    }

    const universeSnapshotAt = pickUniverseSnapshotAt(session.sessionDate, anchoredNow);
    const observationBars = Math.max(1, profile.observation.windowBars);
    const signals: ReplaySignal[] = [];

    for (const setup of triggered) {
      const triggerPrice = Number(setup.evidence.close ?? quote.price);
      const atr14 = Number(setup.evidence.atr14 ?? triggerPrice * 0.02);
      const stopPrice = Math.max(0.01, triggerPrice - atr14);
      const risk = Math.max(0.01, triggerPrice - stopPrice);
      const targetPrice = triggerPrice + risk * profile.quality.minRewardRisk;

      const triggerBarIndex = intradayBars.findIndex((bar) => bar.close >= triggerPrice && bar.time >= Math.floor(new Date(`${session.sessionDate}T13:30:00.000Z`).getTime() / 1000));
      if (triggerBarIndex === -1) continue;

      const outcome = synthesizeOutcomeFromBars({
        bars: intradayBars,
        triggerBarIndex,
        entryPrice: triggerPrice,
        stopPrice,
        targetPrice,
        observationBars,
        exitAtBase: anchoredNow,
      });

      const triggerBar = intradayBars[triggerBarIndex];
      const barTime = isoFromBarTimeSeconds(triggerBar.time);
      const expiresAt = new Date((triggerBar.time + observationBars * 5 * 60) * 1000).toISOString();

      signals.push({
        signalId: `${randomSeed}-${session.sessionDate}-${symbol}-${setup.setup}-${triggerBar.time}`,
        qualityDecisionId: `quality-${session.sessionId}-${symbol}-${triggerBar.time}`,
        symbol,
        sessionId: session.sessionId,
        universeSnapshotAt,
        barTime,
        asOf: anchoredNow.toISOString(),
        universeIncluded: true,
        risk: {
          candidate: {
            analysisId: `analysis-${session.sessionId}-${symbol}-${triggerBar.time}`,
            userId: `backtest-${randomSeed}`,
            accountId: `acct-${randomSeed}`,
            symbol,
            strategyVersion: strategyVersionId,
            profileVersionId: profile.profileVersionId,
            barTime,
            qualityPassed: true,
            score: Math.round((analysis.decisionEvidence.quality?.scoreCard?.total ?? 0) / Math.max(1, analysis.decisionEvidence.quality?.scoreCard?.max ?? 100) * 100),
          },
          account: {
            id: `acct-${randomSeed}`,
            currency: "CAD",
            equity: "100000.0000",
            cashAvailable: "100000.0000",
          },
          proposedTrade: {
            symbol,
            direction: "long",
            entryPrice: outcome.entryPrice,
            stopPrice: stopPrice.toFixed(4),
            targetPrice: targetPrice.toFixed(4),
            latestPrice: triggerPrice.toFixed(4),
            estimatedSlippageBps: profile.risk.maxSlippageBps ?? 0,
          },
          portfolio: {
            openPositionCount: 0,
            openRiskAmount: "0.0000",
            grossExposureAmount: "0.0000",
            symbolExposureAmount: "0.0000",
            sectorExposureAmount: "0.0000",
            dayRealizedPnl: "0.0000",
            currentDrawdownPct: 0,
            consecutiveLosses: 0,
          },
          liquidity: {
            averageDailyVolumeShares: Math.max(1, intradayBars.slice(-20).reduce((sum, bar) => sum + bar.volume, 0) / 20),
          },
          controls: {
            killSwitchActive: false,
            inputsStale: false,
          },
          profile,
          asOf: anchoredNow.toISOString(),
        },
        planning: {
          signal: {
            contractVersion: STRATEGY_CONTRACT_VERSION,
            signalId: `${randomSeed}-${session.sessionDate}-${symbol}-${setup.setup}-${triggerBar.time}`,
            profileVersionId: profile.profileVersionId,
            strategyVersionId,
            setup: contractSetup(setup.setup),
            direction: "LONG",
            symbol,
            barTime,
            state: contractState(setup.state),
            triggerPrice: outcome.entryPrice,
            invalidationPrice: stopPrice.toFixed(4),
            targetPrice: targetPrice.toFixed(4),
            expiresAt,
            evidence: setup.reasons.map((reason) => ({
              code: `SETUP_${setup.setup.toUpperCase()}_${contractState(setup.state)}`,
              passed: setup.state === "triggered",
              message: reason,
              measured: setup.evidence as Record<string, number | boolean | string | null>,
            })),
          },
          qualityDecisionId: `quality-${session.sessionId}-${symbol}-${triggerBar.time}`,
          market: {
            currentPrice: triggerPrice.toFixed(4),
          },
          execution: {
            tickSize: "0.01",
            lotSize: 1,
            entryLimitPrice: outcome.entryPrice,
          },
        },
        outcome: {
          entryPrice: outcome.entryPrice,
          exitPrice: outcome.exitPrice,
          exitAt: outcome.exitAt,
          exitReason: outcome.exitReason,
          availableVolumeShares: outcome.availableVolumeShares,
        },
      });
    }

    return { sessionId: session.sessionId, symbol, signals, intradayBars };
  } catch (error) {
    logger.warn?.(
      `[HistoricalReplay] Skipping ${symbol} on ${session.sessionDate}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/**
 * Build a complete `ReplayBacktestInput` from historical bars.
 *
 * - One `ReplaySession` per session date, carrying every symbol's signals.
 * - `barsBySymbol` populated with the trimmed intraday bars so the
 *   forward-performance sweep and benchmark return both work.
 * - All timestamps are in UTC; the `getTorontoSessionDate()` rule is
 *   implicit because `quote.price` and the `evaluateMandateEligibility`
 *   call use the same `now` the live engine uses.
 */
export async function loadHistoricalReplay(
  input: HistoricalReplayInput,
  deps: HistoricalReplayDeps,
): Promise<HistoricalReplaySnapshot> {
  const profile = input.profile ?? DEFAULT_TRADING_PROFILE;
  const interval = input.interval ?? HISTORICAL_REPLAY_INTERVAL;
  const maxBars = input.maxBars ?? DEFAULT_MAX_BARS_FOR_ANALYSIS;
  const strategyVersionId = input.strategyVersionId ?? "rules-mvp-1";
  const lookbackDays = input.dailyBarsLookbackDays ?? 90;

  // Cache daily bars per symbol across sessions — they don't change day-to-day.
  const dailyBarsBySymbol = new Map<string, Bar[]>();
  const uniqueSymbols = new Set<string>();
  for (const session of input.sessions) for (const symbol of session.symbols) uniqueSymbols.add(symbol);

  await Promise.all(
    [...uniqueSymbols].map(async (symbol) => {
      try {
        const result = await deps.marketDataService.getBars(symbol, "1d", dailyBarsRange(lookbackDays));
        dailyBarsBySymbol.set(symbol, [...result.bars].sort((a, b) => a.time - b.time));
      } catch (error) {
        deps.logger?.warn?.(
          `[HistoricalReplay] Failed to fetch daily bars for ${symbol}: ${error instanceof Error ? error.message : String(error)}`,
        );
        dailyBarsBySymbol.set(symbol, []);
      }
    }),
  );

  // Cache intraday bars per symbol across sessions — they don't change between
  // session iterations either.
  const allIntradayBarsBySymbol = new Map<string, Bar[]>();
  await Promise.all(
    [...uniqueSymbols].map(async (symbol) => {
      try {
        const result = await deps.marketDataService.getBars(symbol, interval, rangeForInterval(interval));
        allIntradayBarsBySymbol.set(symbol, [...result.bars].sort((a, b) => a.time - b.time));
      } catch (error) {
        deps.logger?.warn?.(
          `[HistoricalReplay] Failed to fetch intraday bars for ${symbol}: ${error instanceof Error ? error.message : String(error)}`,
        );
        allIntradayBarsBySymbol.set(symbol, []);
      }
    }),
  );

  const signalsBySession: Record<string, ReplaySignal[]> = {};
  const barsBySymbol: Record<string, ForwardPerformanceBar[]> = {};
  const skippedSymbols: HistoricalReplaySnapshot["skippedSymbols"] = [];
  const rejectedSetups: HistoricalReplaySnapshot["rejectedSetups"] = [];

  for (const session of input.sessions) {
    signalsBySession[session.sessionId] = [];
    const results = await Promise.all(
      session.symbols.map((symbol) => {
        // Per-day slicing: only include bars whose session date (Toronto time) is
        // on or before the requested session date, then take the trailing
        // `maxBars` so the analyzer sees recent context plus today's bars.
        const allBars = allIntradayBarsBySymbol.get(symbol) ?? [];
        const perDayBars = allBars.filter(
          (bar) => barSessionDateInToronto(bar.time) <= session.sessionDate,
        );
        const lastBarSeconds = perDayBars.at(-1)?.time;
        const anchoredNow = lastBarSeconds
          ? new Date(lastBarSeconds * 1000)
          : input.now;
        // Show user-visible warning when Yahoo didn't return any bars for this day.
        if (perDayBars.length === 0) {
          deps.logger?.warn?.(
            `[HistoricalReplay] No intraday bars available for ${symbol} on ${session.sessionDate} (last fetched bar was ${allBars.length > 0 ? new Date(allBars.at(-1)!.time * 1000).toISOString().slice(0, 10) : "none"}); skipping.`,
          );
        }
        const intradayBars = perDayBars.slice(-maxBars);
        return loadSessionSymbolSignals({
          deps,
          profile,
          session,
          symbol,
          dailyBars: dailyBarsBySymbol.get(symbol) ?? [],
          intradayBars,
          interval,
          anchoredNow,
          strategyVersionId,
          randomSeed: input.randomSeed,
        });
      }),
    );

    for (const result of results) {
      if (!result) {
        skippedSymbols.push({
          sessionId: session.sessionId,
          symbol: "(unknown)",
          reason: "load failed",
        });
        continue;
      }
      if (result.mandateFailureReason) {
        skippedSymbols.push({
          sessionId: session.sessionId,
          symbol: result.symbol,
          reason: result.mandateFailureReason,
        });
      } else if (result.qualityRejectionReason) {
        rejectedSetups.push({
          sessionId: session.sessionId,
          symbol: result.symbol,
          reason: result.qualityRejectionReason,
        });
      }
      signalsBySession[session.sessionId].push(...result.signals);
      // Track the full intraday bar set across all sessions for benchmark + forward-performance.
      // The `result.intradayBars` slice is already subset to the per-session date range.
      const previous = barsBySymbol[result.symbol];
      const merged = previous ? [...previous, ...result.intradayBars] : result.intradayBars;
      barsBySymbol[result.symbol] = merged
        .sort((a, b) => a.time - b.time)
        .map((bar) => ({ time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume }));
    }
  }

  const replaySessions: ReplaySession[] = input.sessions.map((session) => ({
    sessionId: session.sessionId,
    sessionDate: session.sessionDate,
    signals: (signalsBySession[session.sessionId] ?? []).sort((a, b) =>
      `${a.asOf}:${a.signalId}`.localeCompare(`${b.asOf}:${b.signalId}`),
    ),
  }));

  const replayInput: ReplayBacktestInput = {
    userId: `backtest-${input.randomSeed}`,
    accountId: `acct-${input.randomSeed}`,
    profile,
    strategyVersionId,
    config: {
      datasetVersion: `historical-${interval}-${input.now.toISOString().slice(0, 10)}-${input.randomSeed}`,
      engineVersion: "engine-v1",
      randomSeed: input.randomSeed,
      fillModel: BacktestFillModelSchema.parse({}),
      benchmark: "EQUAL_WEIGHT_UNIVERSE",
    },
    sessions: replaySessions,
    barsBySymbol,
  };

  // Detect date-range gaps: requested sessions that fall OUTSIDE the window
  // of available intraday bars (typical when Yahoo's free 5m endpoint caps
  // at a few days even though the range says "60d"). Sourced from the
  // outer-loop cache so we report the actual fetched window, not the
  // per-session slice.
  const coverageBySymbol: HistoricalReplaySnapshot["coverageBySymbol"] = [];
  for (const [symbol, bars] of Object.entries(barsBySymbol)) {
    const fullBars = allIntradayBarsBySymbol.get(symbol) ?? [];
    if (fullBars.length === 0) {
      coverageBySymbol.push({ symbol, firstBarDate: "", lastBarDate: "" });
      continue;
    }
    const firstBarDate = new Date(fullBars[0].time * 1000).toISOString().slice(0, 10);
    const lastBarDate = new Date(fullBars[fullBars.length - 1].time * 1000).toISOString().slice(0, 10);
    coverageBySymbol.push({ symbol, firstBarDate, lastBarDate });
  }

  return { replayInput, signalsBySession, barsBySymbol, skippedSymbols, rejectedSetups, coverageBySymbol };
}

/**
 * Convenience: build a session list from a `[from, to]` date range for a
 * fixed symbol universe. Excludes weekends as a coarse filter (real
 * session-day detection lives in the engine via `evaluateMandateEligibility`).
 */
export function expandSessionRange(args: {
  from: string;
  to: string;
  symbols: string[];
  sessionIdPrefix?: string;
}): HistoricalReplaySession[] {
  const start = new Date(`${args.from}T00:00:00.000Z`);
  const end = new Date(`${args.to}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return [];
  const prefix = args.sessionIdPrefix ?? "session";
  const sessions: HistoricalReplaySession[] = [];
  for (let cursor = new Date(start); cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    const day = cursor.getUTCDay();
    if (day === 0 || day === 6) continue;
    const sessionDate = cursor.toISOString().slice(0, 10);
    sessions.push({
      sessionId: `${prefix}-${sessionDate}`,
      sessionDate,
      symbols: [...args.symbols],
    });
  }
  return sessions;
}

export const __testing = {
  synthesizeOutcomeFromBars,
  pickUniverseSnapshotAt,
  rangeForInterval,
  DEFAULT_MAX_BARS_FOR_ANALYSIS,
  HISTORICAL_REPLAY_INTERVAL,
};

/**
 * Exposed so callers can mint deterministic signal ids without importing
 * `node:crypto` themselves.
 */
export const generateRunId = (): string => randomUUID();
