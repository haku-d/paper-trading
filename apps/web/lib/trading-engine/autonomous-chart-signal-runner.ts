import { prisma } from "@/lib/db";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { type Bar, type BarMeta, type Quote } from "@/lib/market-data/types";
import { type EntryPlannerInput } from "@/lib/validations/analysis";
import { monitorAccountDailyLoss, type DailyLossMonitorResult } from "./daily-loss-monitor";
import {
  executeAutonomousPaperEntryFromChartSignal,
  executeAutonomousPaperExitFromChartSignal,
  type AutonomousPaperLifecycleResult,
} from "./autonomous-paper-engine";
import {
  classifyChartEntrySequence,
  evaluateChartSignalQuality,
  selectChartEntrySignal,
  type ChartEntrySequenceState,
  type ChartSignalQualityDecision,
} from "./chart-signal-entry";
import { detectTradeCandidateSignals, type TradeCandidateSignal } from "./trade-candidate-markers";
import {
  DEFAULT_AUTONOMOUS_ENTRY_INTERVAL,
  DEFAULT_TRADING_PROFILE,
  TRADING_PROFILE_V2_SCHEMA_VERSION,
  RuntimeTradingProfileSnapshotSchema,
  type AutonomousEntryInterval,
  type RuntimeTradingProfileSnapshot,
} from "./trading-profile";
import { getOrCreateActiveTradingProfile, type TradingProfileRecord } from "./trading-profile-repository";
import { STRATEGY_CONTRACT_VERSION } from "./pipeline-contracts";
import { getXtseSession, type XtseSession } from "./xtse-calendar";
import { areChartBarsValid, CHART_QUOTE_FUTURE_TOLERANCE_MS } from "./chart-market-snapshot";
import { calculateChartAtr14 as calculateAtr14, CHART_ATR_MIN_BARS } from "./chart-entry-volatility";

export const AUTONOMOUS_ENTRY_INTERVAL = DEFAULT_AUTONOMOUS_ENTRY_INTERVAL;
export const AUTONOMOUS_ENTRY_RANGE = "1d";
export const AUTONOMOUS_DAILY_RANGE = "3mo";
export const AUTONOMOUS_ENTRY_INTERVAL_MS = 5 * 60 * 1000;
export const DEFAULT_MIN_AUTONOMOUS_ENTRY_BARS = CHART_ATR_MIN_BARS;

export type AutonomousChartSignalDataSkipReason =
  | "MARKET_CLOSED"
  | "PROVIDER_ERROR"
  | "BARS_INVALID"
  | "INSUFFICIENT_BARS";

export type AutonomousChartSignalDataResult =
  | {
      outcome: "LOADED";
      symbol: string;
      quote: Quote;
      bars: Bar[];
      rawBars: Bar[];
      dailyBars: Bar[];
      barMeta: BarMeta;
      dailyBarMeta: BarMeta;
      session: XtseSession;
      asOf: Date;
    }
  | {
      outcome: "SKIPPED";
      symbol: string;
      reason: AutonomousChartSignalDataSkipReason;
      error?: string;
      barsUsed?: number;
      session?: XtseSession;
      asOf: Date;
    };

export type LoadAutonomousChartSignalDataOptions = {
  symbol: string;
  asOf?: Date;
  range?: string;
  dailyRange?: string;
  minBars?: number;
  entryInterval?: AutonomousEntryInterval;
  enforceMarketOpen?: boolean;
};

export type GuardedAutonomousChartSignalEntryResult =
  | {
      outcome: "DAILY_LOSS_HALTED";
      symbol: string;
      dailyLoss: Extract<DailyLossMonitorResult, { outcome: "HALTED" }>;
    }
  | {
      outcome: "DAILY_LOSS_UNAVAILABLE";
      symbol: string;
      dailyLoss: Extract<DailyLossMonitorResult, { outcome: "SKIPPED" }>;
    }
  | {
      outcome: "EXECUTED";
      symbol: string;
      dailyLoss: Extract<DailyLossMonitorResult, { outcome: "OK" }>;
      lifecycle: AutonomousPaperLifecycleResult | null;
    };

export type ExecuteAutonomousChartSignalEntryWithGuardOptions = {
  userId: string;
  accountId: string;
  symbol: string;
  analysisId: string;
  signal: TradeCandidateSignal;
  quality: ChartSignalQualityDecision;
  quote: Quote;
  bars: Bar[];
  dailyBars?: Bar[];
  planner?: EntryPlannerInput;
  tradingProfile: RuntimeTradingProfileSnapshot;
  asOf?: Date;
  sessionId?: string;
  enabled?: boolean;
};

export type RunAutonomousChartSignalForSymbolOptions = {
  userId: string;
  accountId?: string | null;
  symbol: string;
  tradingProfile?: RuntimeTradingProfileSnapshot;
  /** Pinned record takes precedence over tradingProfile and skips active-profile resolution. */
  runtimeProfile?: TradingProfileRecord;
  asOf?: Date;
  sessionId?: string;
  sequenceState?: ChartEntrySequenceState;
  enforceMarketOpen?: boolean;
};

export type AutonomousChartSignalRunnerResult =
  | { outcome: "ENTRY_CREATED"; symbol: string; signal: TradeCandidateSignal; lifecycle: Extract<AutonomousPaperLifecycleResult, { outcome: "ENTRY_CREATED" }> }
  | { outcome: "EXIT_CREATED"; symbol: string; signal: TradeCandidateSignal; lifecycle: Extract<AutonomousPaperLifecycleResult, { outcome: "EXIT_CREATED" }> }
  | { outcome: "NO_SIGNAL"; symbol: string; reason: string; signals?: TradeCandidateSignal[] }
  | { outcome: "SEQUENCE_IGNORED"; symbol: string; signal: TradeCandidateSignal; sequenceOutcome: string; reason: string }
  | { outcome: "QUALITY_REJECTED"; symbol: string; signal: TradeCandidateSignal; quality: ChartSignalQualityDecision }
  | { outcome: "RISK_REJECTED"; symbol: string; signal: TradeCandidateSignal; lifecycle: Extract<AutonomousPaperLifecycleResult, { outcome: "RISK_REJECTED" }> }
  | { outcome: "PLANNING_REJECTED"; symbol: string; signal: TradeCandidateSignal; lifecycle: Extract<AutonomousPaperLifecycleResult, { outcome: "PLANNING_REJECTED" }> }
  | { outcome: "BLOCKED"; symbol: string; signal?: TradeCandidateSignal; reasonCodes: string[] }
  | { outcome: "ERROR"; symbol: string; error: string };

type SequencePrisma = Omit<typeof prisma, "order" | "position" | "tradeEpisode" | "tradePlanRecord" | "strategyVersion" | "scoreCardRecord" | "qualityDecisionRecord"> & {
  order: { count(args: unknown): Promise<number> };
  position: { findUnique(args: unknown): Promise<{ quantity: { toString(): string } | string | number } | null> };
  tradeEpisode: { count(args: unknown): Promise<number> };
  tradePlanRecord: { count(args: unknown): Promise<number> };
  strategyVersion: { upsert(args: unknown): Promise<{ id: string }> };
  scoreCardRecord: { upsert(args: unknown): Promise<{ id: string }> };
  qualityDecisionRecord: { upsert(args: unknown): Promise<{ id: string }> };
};

function db(): SequencePrisma {
  return prisma as unknown as SequencePrisma;
}

function latestBarTime(bars: Bar[], fallback: Date) {
  const latest = [...bars].sort((left, right) => right.time - left.time)[0];
  return latest ? new Date(latest.time * 1000) : fallback;
}

function strategyVersionName(key: string): string {
  if (key === "chart-signal-v1") return "Chart Signal V1";
  return key;
}

async function ensureChartSignalStrategyVersion(key = "chart-signal-v1"): Promise<{ id: string }> {
  return db().strategyVersion.upsert({
    where: { key },
    create: {
      id: key,
      key,
      name: strategyVersionName(key),
      schemaVersion: STRATEGY_CONTRACT_VERSION,
      config: {},
      active: true,
    },
    update: { active: true },
    select: { id: true },
  });
}

async function persistAutonomousScanDecision(input: {
  profile: RuntimeTradingProfileSnapshot;
  symbol: string;
  barTime: Date;
  decidedAt: Date;
  outcome: "PASS" | "REJECT";
  reasonCodes: string[];
  score?: number | null;
  scoreFactors?: unknown;
  inputSnapshot?: Record<string, unknown>;
}): Promise<void> {
  const strategyVersion = await ensureChartSignalStrategyVersion();
  const scoreCard = typeof input.score === "number"
    ? await db().scoreCardRecord.upsert({
      where: {
        profileVersionId_strategyVersionId_symbol_barTime: {
          profileVersionId: input.profile.profileVersionId,
          strategyVersionId: strategyVersion.id,
          symbol: input.symbol,
          barTime: input.barTime,
        },
      },
      create: {
        profileVersionId: input.profile.profileVersionId,
        strategyVersionId: strategyVersion.id,
        symbol: input.symbol,
        barTime: input.barTime,
        total: input.score,
        factors: (input.scoreFactors ?? []) as never,
      },
      update: {
        total: input.score,
        factors: (input.scoreFactors ?? []) as never,
      },
      select: { id: true },
    })
    : null;

  await db().qualityDecisionRecord.upsert({
    where: {
      profileVersionId_strategyVersionId_symbol_barTime: {
        profileVersionId: input.profile.profileVersionId,
        strategyVersionId: strategyVersion.id,
        symbol: input.symbol,
        barTime: input.barTime,
      },
    },
    create: {
      scoreCardId: scoreCard?.id ?? null,
      profileVersionId: input.profile.profileVersionId,
      strategyVersionId: strategyVersion.id,
      outcome: input.outcome,
      symbol: input.symbol,
      barTime: input.barTime,
      decidedAt: input.decidedAt,
      reasonCodes: input.reasonCodes,
      inputSnapshot: input.inputSnapshot ?? {},
    },
    update: {
      scoreCardId: scoreCard?.id ?? undefined,
      outcome: input.outcome,
      decidedAt: input.decidedAt,
      reasonCodes: input.reasonCodes,
      inputSnapshot: input.inputSnapshot ?? {},
    },
    select: { id: true },
  });
}

export function autonomousEntryIntervalMs(interval: AutonomousEntryInterval): number {
  switch (interval) {
    case "2m": return 2 * 60 * 1000;
    case "5m": return 5 * 60 * 1000;
  }
}

export function resolveAutonomousEntryInterval(profile: RuntimeTradingProfileSnapshot): AutonomousEntryInterval {
  return profile.autonomous.entryInterval;
}

export function getCompletedAutonomousEntryBars(
  barsInput: readonly Bar[],
  asOf: Date,
  session: XtseSession = getXtseSession(asOf),
  entryInterval: AutonomousEntryInterval = AUTONOMOUS_ENTRY_INTERVAL,
): Bar[] {
  const sorted = [...barsInput].sort((left, right) => left.time - right.time);
  if (!session.isOpen) return sorted;

  const asOfMs = asOf.getTime();
  const intervalMs = autonomousEntryIntervalMs(entryInterval);
  return sorted.filter((bar) => bar.time * 1000 + intervalMs <= asOfMs);
}

export async function executeAutonomousChartSignalEntryWithDailyLossGuard(
  options: ExecuteAutonomousChartSignalEntryWithGuardOptions,
): Promise<GuardedAutonomousChartSignalEntryResult> {
  const asOf = options.asOf ?? new Date();
  const dailyLoss = await monitorAccountDailyLoss({
    accountId: options.accountId,
    profile: options.tradingProfile,
    now: asOf,
  });

  if (dailyLoss.outcome === "HALTED") {
    return { outcome: "DAILY_LOSS_HALTED", symbol: options.symbol, dailyLoss };
  }

  if (dailyLoss.outcome === "SKIPPED") {
    return { outcome: "DAILY_LOSS_UNAVAILABLE", symbol: options.symbol, dailyLoss };
  }

  const lifecycle = await executeAutonomousPaperEntryFromChartSignal({
    ...options,
    asOf,
  });
  return { outcome: "EXECUTED", symbol: options.symbol, dailyLoss, lifecycle };
}

function finiteEvidenceNumber(signal: TradeCandidateSignal, keys: string[]): number | null {
  for (const key of keys) {
    const value = signal.evidence[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  }
  return null;
}


function deriveRunnerChartSignalPrices(input: {
  signal: TradeCandidateSignal;
  quote: Quote;
  bars: readonly Bar[];
  profile: RuntimeTradingProfileSnapshot;
}): { entryPrice: number; stopPrice: number; targetPrice: number } {
  const latestBar = input.bars.at(-1);
  const entryPrice = input.quote.price > 0 ? input.quote.price : latestBar?.close ?? 0;
  const atr14 = calculateAtr14(input.bars);
  const minimumStopDistance = Math.max(
    entryPrice * input.profile.quality.minStopBps / 10_000,
    atr14 && atr14 > 0 ? atr14 * input.profile.quality.minStopAtrMultiple : 0,
  );
  const fallbackStopDistance = Math.max(entryPrice * 0.02, minimumStopDistance);
  const evidenceStop = finiteEvidenceNumber(input.signal, ["compressedLow", "support", "sma", "vwap", "low"]);
  const evidenceStopDistance = evidenceStop && evidenceStop < entryPrice ? entryPrice - evidenceStop : null;
  const stopDistance = Math.max(evidenceStopDistance ?? fallbackStopDistance, minimumStopDistance);
  const stopPrice = Math.max(0.01, entryPrice - stopDistance);
  const targetPrice = entryPrice + stopDistance * input.profile.quality.minRewardRisk;
  return { entryPrice, stopPrice, targetPrice };
}

function latestActionableOutSignal(signals: readonly TradeCandidateSignal[], bars: readonly Bar[]): TradeCandidateSignal | null {
  const latestBar = bars.at(-1);
  if (!latestBar) return null;
  return [...signals]
    .filter((signal) =>
      signal.direction === "out"
      && signal.strength !== "watch"
      && (signal.time === latestBar.time || signal.barIndex === bars.length - 1)
    )
    .sort((left, right) => right.time - left.time || right.confidence - left.confidence)[0] ?? null;
}

function signalLogFields(signal: TradeCandidateSignal) {
  return {
    markerId: signal.id,
    direction: signal.direction,
    strength: signal.strength,
    confidence: signal.confidence,
    markerTime: signal.time,
    barIndex: signal.barIndex,
  };
}

export async function loadAutonomousChartSignalSequenceState(input: {
  accountId: string;
  symbol: string;
}): Promise<ChartEntrySequenceState> {
  const [activeEntryOrders, activePlans, openTrades, position] = await Promise.all([
    db().order.count({
      where: {
        accountId: input.accountId,
        symbol: input.symbol,
        side: "BUY",
        status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED", "PENDING_REPLACE"] },
      },
    }),
    db().tradePlanRecord.count({
      where: {
        accountId: input.accountId,
        symbol: input.symbol,
        status: "PLANNED",
      },
    }),
    db().tradeEpisode.count({
      where: {
        accountId: input.accountId,
        symbol: input.symbol,
        status: "OPEN",
      },
    }),
    db().position.findUnique({
      where: { accountId_symbol: { accountId: input.accountId, symbol: input.symbol } },
      select: { quantity: true },
    }),
  ]);

  return {
    hasActiveEntryOrder: activeEntryOrders > 0,
    hasActivePlan: activePlans > 0,
    hasOpenTrade: openTrades > 0,
    hasOpenPosition: position ? Number(position.quantity) > 0 : false,
  };
}

export async function loadAutonomousChartSignalData(
  options: LoadAutonomousChartSignalDataOptions,
): Promise<AutonomousChartSignalDataResult> {
  const asOf = options.asOf ?? new Date();
  const session = getXtseSession(asOf);
  const symbol = options.symbol.trim().toUpperCase();

  if ((options.enforceMarketOpen ?? true) && !session.isOpen) {
    return { outcome: "SKIPPED", symbol, reason: "MARKET_CLOSED", session, asOf };
  }

  try {
    const entryInterval = options.entryInterval ?? AUTONOMOUS_ENTRY_INTERVAL;
    const [quote, barsResult, dailyBarsResult] = await Promise.all([
      marketDataService.getQuote(symbol),
      marketDataService.getBars(symbol, entryInterval, options.range ?? AUTONOMOUS_ENTRY_RANGE),
      marketDataService.getBars(symbol, "1d", options.dailyRange ?? AUTONOMOUS_DAILY_RANGE),
    ]);

    if (!areChartBarsValid(barsResult.bars) || barsResult.bars.some((bar) => bar.time * 1000 > asOf.getTime() + CHART_QUOTE_FUTURE_TOLERANCE_MS)) {
      return { outcome: "SKIPPED", symbol, reason: "BARS_INVALID", session, asOf };
    }
    const bars = getCompletedAutonomousEntryBars(barsResult.bars, asOf, session, entryInterval);
    const minBars = Math.max(options.minBars ?? DEFAULT_MIN_AUTONOMOUS_ENTRY_BARS, CHART_ATR_MIN_BARS);
    if (bars.length < minBars) {
      return {
        outcome: "SKIPPED",
        symbol,
        reason: "INSUFFICIENT_BARS",
        barsUsed: bars.length,
        session,
        asOf,
      };
    }

    return {
      outcome: "LOADED",
      symbol,
      quote,
      bars,
      rawBars: barsResult.bars,
      dailyBars: dailyBarsResult.bars,
      barMeta: barsResult.meta,
      dailyBarMeta: dailyBarsResult.meta,
      session,
      asOf,
    };
  } catch (error) {
    return {
      outcome: "SKIPPED",
      symbol,
      reason: "PROVIDER_ERROR",
      error: error instanceof Error ? error.message : String(error),
      session,
      asOf,
    };
  }
}

export async function runAutonomousChartSignalForSymbol(
  options: RunAutonomousChartSignalForSymbolOptions,
): Promise<AutonomousChartSignalRunnerResult> {
  const symbol = options.symbol.trim().toUpperCase();
  const asOf = options.asOf ?? new Date();

  if (!options.accountId) {
    return { outcome: "BLOCKED", symbol, reasonCodes: ["ACCOUNT_REQUIRED"] };
  }

  try {
    if (options.runtimeProfile && (
      options.runtimeProfile.profile.userId !== options.userId
      || options.runtimeProfile.profile.accountId !== options.accountId
      || options.runtimeProfile.profile.id !== options.runtimeProfile.snapshot.profileId
      || options.runtimeProfile.version.id !== options.runtimeProfile.snapshot.profileVersionId
      || options.runtimeProfile.version.profileId !== options.runtimeProfile.snapshot.profileId
    )) {
      return { outcome: "BLOCKED", symbol, reasonCodes: ["RUNTIME_PROFILE_OWNERSHIP_MISMATCH"] };
    }
    if (options.runtimeProfile && (
      options.runtimeProfile.version.schemaVersion !== options.runtimeProfile.snapshot.schemaVersion
      || !RuntimeTradingProfileSnapshotSchema.safeParse(options.runtimeProfile.snapshot).success
    )) {
      return { outcome: "BLOCKED", symbol, reasonCodes: ["RUNTIME_PROFILE_SCHEMA_INVALID"] };
    }
    const profile = options.runtimeProfile?.snapshot ?? options.tradingProfile ?? (await getOrCreateActiveTradingProfile({
      userId: options.userId,
      accountId: options.accountId,
      actorId: options.userId,
    })).snapshot;
    const entryInterval = resolveAutonomousEntryInterval(profile);
    const data = await loadAutonomousChartSignalData({
      symbol,
      asOf,
      entryInterval,
      enforceMarketOpen: options.enforceMarketOpen,
    });
    if (data.outcome === "SKIPPED") {
      await persistAutonomousScanDecision({
        profile,
        symbol,
        barTime: asOf,
        decidedAt: asOf,
        outcome: "REJECT",
        reasonCodes: [data.reason],
        inputSnapshot: { outcome: "NO_SIGNAL", reason: data.reason, error: data.error ?? null },
      });
      return { outcome: "NO_SIGNAL", symbol, reason: data.reason };
    }

    const signals = detectTradeCandidateSignals(data.bars, { activeLastBar: false });
    const sequenceState = options.sequenceState ?? await loadAutonomousChartSignalSequenceState({
      accountId: options.accountId,
      symbol,
    });
    const exitSignal = latestActionableOutSignal(signals, data.bars);
    if (exitSignal && (sequenceState.hasOpenTrade || sequenceState.hasOpenPosition)) {
      console.debug("[AutonomousChartSignalRunner] Exit signal selected", {
        symbol,
        ...signalLogFields(exitSignal),
      });
      const lifecycle = await executeAutonomousPaperExitFromChartSignal({
        userId: options.userId,
        accountId: options.accountId,
        symbol,
        signal: exitSignal,
        asOf,
      });
      if (lifecycle.outcome === "EXIT_CREATED") return { outcome: "EXIT_CREATED", symbol, signal: exitSignal, lifecycle };
      if (lifecycle.outcome === "BLOCKED") return { outcome: "BLOCKED", symbol, signal: exitSignal, reasonCodes: lifecycle.reasonCodes };
      return { outcome: "ERROR", symbol, error: `Unsupported exit lifecycle outcome: ${lifecycle.outcome}` };
    }

    // This runner only implements v1 entries; a disabled or bypassed v2
    // dispatcher must not execute v1 with v2 configuration. Keep exits above.
    if (profile.schemaVersion === TRADING_PROFILE_V2_SCHEMA_VERSION) {
      return { outcome: "BLOCKED", symbol, reasonCodes: ["V2_PROFILE_REQUIRES_V2_RUNNER"] };
    }

    const selection = selectChartEntrySignal(signals, data.bars);
    if (selection.action === "SKIPPED") {
      console.debug("[AutonomousChartSignalRunner] Signal skipped", {
        symbol,
        reason: selection.reason,
        ...(selection.signal ? signalLogFields(selection.signal) : {}),
      });
      await persistAutonomousScanDecision({
        profile,
        symbol,
        barTime: latestBarTime(data.bars, asOf),
        decidedAt: asOf,
        outcome: "REJECT",
        reasonCodes: [selection.reason],
        inputSnapshot: { outcome: "NO_SIGNAL", reason: selection.reason, signalsDetected: signals.length },
      });
      return { outcome: "NO_SIGNAL", symbol, reason: selection.reason, signals };
    }

    console.debug("[AutonomousChartSignalRunner] Signal selected", {
      symbol,
      ...signalLogFields(selection.signal),
    });

    const sequence = classifyChartEntrySequence(selection.signal, sequenceState);
    if (sequence.outcome !== "ENTER") {
      console.debug("[AutonomousChartSignalRunner] Sequence ignored", {
        symbol,
        ...signalLogFields(selection.signal),
        sequenceOutcome: sequence.outcome,
        reason: sequence.reason,
      });
      await persistAutonomousScanDecision({
        profile,
        symbol,
        barTime: new Date(selection.signal.time * 1000),
        decidedAt: asOf,
        outcome: "REJECT",
        reasonCodes: [sequence.reason],
        inputSnapshot: { outcome: "SEQUENCE_IGNORED", sequenceOutcome: sequence.outcome, signal: selection.signal },
      });
      return {
        outcome: "SEQUENCE_IGNORED",
        symbol,
        signal: selection.signal,
        sequenceOutcome: sequence.outcome,
        reason: sequence.reason,
      };
    }

    const prices = deriveRunnerChartSignalPrices({
      signal: selection.signal,
      quote: data.quote,
      bars: data.bars,
      profile,
    });
    const account = await prisma.account.findFirst({
      where: { id: options.accountId, userId: options.userId },
      select: { mode: true },
    });
    const quality = evaluateChartSignalQuality({
      executionContext: account?.mode === "SANDBOX" ? "SANDBOX" : "LIVE",
      signal: selection.signal,
      quote: data.quote,
      bars: data.bars,
      dailyBars: data.dailyBars,
      entryPrice: prices.entryPrice,
      stopPrice: prices.stopPrice,
      targetPrice: prices.targetPrice,
      asOf,
      profile,
      minBars: DEFAULT_MIN_AUTONOMOUS_ENTRY_BARS,
      entryInterval,
    });
    if (!quality.passed) {
      console.debug("[AutonomousChartSignalRunner] Quality rejected", {
        symbol,
        ...signalLogFields(selection.signal),
        rejectedReasons: quality.rejectedReasons,
      });
      await persistAutonomousScanDecision({
        profile,
        symbol,
        barTime: new Date(selection.signal.time * 1000),
        decidedAt: asOf,
        outcome: "REJECT",
        reasonCodes: quality.rejectedReasons,
        score: quality.score,
        scoreFactors: quality.factors,
        inputSnapshot: { outcome: "QUALITY_REJECTED", signal: selection.signal },
      });
      return { outcome: "QUALITY_REJECTED", symbol, signal: selection.signal, quality };
    }

    const guarded = await executeAutonomousChartSignalEntryWithDailyLossGuard({
      userId: options.userId,
      accountId: options.accountId,
      symbol,
      analysisId: `chart-signal:${symbol}:${selection.signal.time}`,
      signal: selection.signal,
      quality,
      quote: data.quote,
      bars: data.bars,
      dailyBars: data.dailyBars,
      tradingProfile: profile,
      asOf,
      sessionId: options.sessionId,
      enabled: true,
    });

    if (guarded.outcome !== "EXECUTED") {
      console.debug("[AutonomousChartSignalRunner] Entry blocked", {
        symbol,
        ...signalLogFields(selection.signal),
        lifecycleOutcome: guarded.outcome,
      });
      await persistAutonomousScanDecision({
        profile,
        symbol,
        barTime: new Date(selection.signal.time * 1000),
        decidedAt: asOf,
        outcome: "REJECT",
        reasonCodes: [guarded.outcome],
        score: quality.score,
        scoreFactors: quality.factors,
        inputSnapshot: { outcome: "BLOCKED", blockedBy: guarded.outcome, signal: selection.signal },
      });
      return {
        outcome: "BLOCKED",
        symbol,
        signal: selection.signal,
        reasonCodes: [guarded.outcome],
      };
    }

    const lifecycle = guarded.lifecycle;
    console.debug("[AutonomousChartSignalRunner] Symbol completed", {
      symbol,
      ...signalLogFields(selection.signal),
      sequenceOutcome: sequence.outcome,
      lifecycleOutcome: lifecycle?.outcome ?? "NO_ENTRY",
    });

    if (!lifecycle) return { outcome: "NO_SIGNAL", symbol, reason: "ENTRYPOINT_RETURNED_NULL", signals };
    if (lifecycle.outcome === "ENTRY_CREATED") return { outcome: "ENTRY_CREATED", symbol, signal: selection.signal, lifecycle };
    if (lifecycle.outcome === "RISK_REJECTED") return { outcome: "RISK_REJECTED", symbol, signal: selection.signal, lifecycle };
    if (lifecycle.outcome === "PLANNING_REJECTED") return { outcome: "PLANNING_REJECTED", symbol, signal: selection.signal, lifecycle };
    if (lifecycle.outcome === "BLOCKED") return { outcome: "BLOCKED", symbol, signal: selection.signal, reasonCodes: lifecycle.reasonCodes };
    if (lifecycle.outcome === "DISABLED") return { outcome: "BLOCKED", symbol, signal: selection.signal, reasonCodes: ["AUTONOMOUS_ENTRY_DISABLED"] };
    return { outcome: "ERROR", symbol, error: `Unsupported lifecycle outcome: ${String((lifecycle as { outcome: string }).outcome)}` };
  } catch (error) {
    return { outcome: "ERROR", symbol, error: error instanceof Error ? error.message : String(error) };
  }
}
