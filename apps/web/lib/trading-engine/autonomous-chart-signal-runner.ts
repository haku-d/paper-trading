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
  ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID,
  type AutonomousEntryInterval,
  type TradingProfileSnapshot,
} from "./trading-profile";
import { getOrCreateActiveTradingProfile } from "./trading-profile-repository";
import { STRATEGY_CONTRACT_VERSION } from "./pipeline-contracts";
import { getXtseSession, type XtseSession } from "./xtse-calendar";
import { areChartBarsValid, CHART_QUOTE_FUTURE_TOLERANCE_MS } from "./chart-market-snapshot";
import { calculateChartAtr14 as calculateAtr14, CHART_ATR_MIN_BARS } from "./chart-entry-volatility";
import { evaluateIntradayVolumeSurge } from "./intraday-volume-surge";
import { evaluateMomentumEvidence, type MomentumProviderEvidenceInput } from "./momentum-provider-evidence";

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
  tradingProfile: TradingProfileSnapshot;
  asOf?: Date;
  sessionId?: string;
  enabled?: boolean;
};

export type AutonomousChartSignalEntryCandidate = {
  outcome: "ENTRY_CANDIDATE";
  symbol: string;
  signal: TradeCandidateSignal;
  execution: ExecuteAutonomousChartSignalEntryWithGuardOptions;
  ranking: {
    lane: "MAIN" | "TEST";
    volumeSurge: number | null;
    sessionGainPercent: number | null;
  };
};

export type RunAutonomousChartSignalForSymbolOptions = {
  userId: string;
  accountId?: string | null;
  symbol: string;
  tradingProfile?: TradingProfileSnapshot;
  asOf?: Date;
  sessionId?: string;
  sequenceState?: ChartEntrySequenceState;
  momentumProviderEvidence?: MomentumProviderEvidenceInput;
  enforceMarketOpen?: boolean;
  /** Return a fully checked candidate without submitting an entry order. */
  deferEntryExecution?: boolean;
};

export type AutonomousChartSignalRunnerResult =
  | AutonomousChartSignalEntryCandidate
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

function buildCandidateAuditSnapshot(input: {
  signal: TradeCandidateSignal;
  profile: TradingProfileSnapshot;
  outcome: string;
  additional?: Record<string, unknown>;
}): Record<string, unknown> {
  return {
    outcome: input.outcome,
    signal: input.signal,
    evidence: input.signal.evidence,
    lane: input.profile.strategyId !== ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID
      ? "NOT_APPLICABLE"
      : input.signal.evidence.momentumLane === "MAIN" || input.signal.evidence.momentumLane === "TEST"
        ? input.signal.evidence.momentumLane
        : "UNAVAILABLE",
    pattern: input.signal.id,
    ranking: {
      volumeSurge: finiteEvidenceNumber(input.signal, ["volumeSurge"]),
      sessionGainPercent: finiteEvidenceNumber(input.signal, ["sessionGainPercent", "intradayGainPercent"]),
      expectancyR: null,
      expectancySampleCount: 0,
      fallback: "pattern_priority_then_volume_surge_then_session_gain",
    },
    riskBudget: {
      status: "PENDING_ALLOCATION",
      configuredRiskPct: input.profile.risk.riskPerTradePct,
      dollarAmount: null,
      effectiveRiskPct: null,
      maxRiskPct: 2,
    },
    capBinding: { status: "NOT_ALLOCATED", binding: null },
    ...input.additional,
  };
}

async function persistAutonomousScanDecision(input: {
  profile: TradingProfileSnapshot;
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

export function resolveAutonomousEntryInterval(profile: TradingProfileSnapshot): AutonomousEntryInterval {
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

export function executeCollectedAutonomousChartSignalEntry(
  candidate: AutonomousChartSignalEntryCandidate,
): Promise<GuardedAutonomousChartSignalEntryResult> {
  return executeAutonomousChartSignalEntryWithDailyLossGuard(candidate.execution);
}

export async function persistAutonomousCandidateRanking(input: {
  candidate: AutonomousChartSignalEntryCandidate;
  rank: number;
  candidateCount: number;
  selected: boolean;
}): Promise<void> {
  const { candidate } = input;
  await persistAutonomousScanDecision({
    profile: candidate.execution.tradingProfile,
    symbol: candidate.symbol,
    barTime: new Date(candidate.signal.time * 1000),
    decidedAt: candidate.execution.asOf ?? new Date(),
    outcome: input.selected ? "PASS" : "REJECT",
    reasonCodes: input.selected ? [] : ["NOT_SELECTED_BY_SIGNAL_RANKING"],
    score: candidate.execution.quality.score,
    scoreFactors: candidate.execution.quality.factors,
    inputSnapshot: {
      outcome: input.selected ? "SELECTED_BY_SIGNAL_RANKING" : "NOT_SELECTED_BY_SIGNAL_RANKING",
      signal: candidate.signal,
      evidence: candidate.signal.evidence,
      lane: candidate.ranking.lane,
      pattern: candidate.signal.id,
      ranking: {
        rank: input.rank,
        candidateCount: input.candidateCount,
        volumeSurge: candidate.ranking.volumeSurge,
        sessionGainPercent: candidate.ranking.sessionGainPercent,
        expectancyR: null,
        expectancySampleCount: 0,
        fallback: "pattern_priority_then_volume_surge_then_session_gain",
      },
      riskBudget: {
        status: "PENDING_ALLOCATION",
        configuredRiskPct: candidate.execution.tradingProfile.risk.riskPerTradePct,
        dollarAmount: null,
        effectiveRiskPct: null,
        maxRiskPct: 2,
      },
      capBinding: { status: "NOT_ALLOCATED", binding: null },
    },
  });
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
  profile: TradingProfileSnapshot;
}): { entryPrice: number; stopPrice: number; targetPrice: number } {
  const latestBar = input.bars.at(-1);
  const entryPrice = input.quote.price > 0 ? input.quote.price : latestBar?.close ?? 0;
  const atr14 = calculateAtr14(input.bars);
  const minimumStopDistance = Math.max(
    entryPrice * input.profile.quality.minStopBps / 10_000,
    atr14 && atr14 > 0 ? atr14 * input.profile.quality.minStopAtrMultiple : 0,
  );
  const fallbackStopDistance = Math.max(entryPrice * 0.02, minimumStopDistance);
  const evidenceStop = finiteEvidenceNumber(input.signal, ["patternLow", "low"]);
  const isMomentumV3 = input.profile.strategyId === ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID;
  const evidenceStopDistance = evidenceStop && evidenceStop < entryPrice ? entryPrice - evidenceStop : null;
  const stopDistance = isMomentumV3
    ? evidenceStopDistance ?? 0
    : Math.max(evidenceStopDistance ?? fallbackStopDistance, minimumStopDistance);
  const stopPrice = isMomentumV3
    ? evidenceStop ?? entryPrice
    : Math.max(0.01, entryPrice - stopDistance);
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
    const profile = options.tradingProfile ?? (await getOrCreateActiveTradingProfile({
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
        inputSnapshot: buildCandidateAuditSnapshot({
          signal: selection.signal,
          profile,
          outcome: "SEQUENCE_IGNORED",
          additional: { sequenceOutcome: sequence.outcome },
        }),
      });
      return {
        outcome: "SEQUENCE_IGNORED",
        symbol,
        signal: selection.signal,
        sequenceOutcome: sequence.outcome,
        reason: sequence.reason,
      };
    }

    if (profile.strategyId === ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID) {
      const providerEvidence = evaluateMomentumEvidence({
        ...(options.momentumProviderEvidence ?? {
          news: null,
          primaryFloat: null,
          secondaryFloat: null,
          maxNewsAgeMs: 0,
          maxFloatAgeMs: 0,
        }),
        now: asOf,
      });
      if (providerEvidence.lane === "BLOCKED") {
        const reason = providerEvidence.reasonCode ?? "MOMENTUM_PROVIDER_EVIDENCE_UNAVAILABLE";
        await persistAutonomousScanDecision({
          profile,
          symbol,
          barTime: new Date(selection.signal.time * 1000),
          decidedAt: asOf,
          outcome: "REJECT",
          reasonCodes: [reason],
          inputSnapshot: buildCandidateAuditSnapshot({
            signal: selection.signal,
            profile,
            outcome: "PROVIDER_EVIDENCE_REJECTED",
            additional: { reason, momentumProviderEvidence: providerEvidence },
          }),
        });
        return { outcome: "NO_SIGNAL", symbol, reason };
      }
      selection.signal.evidence.momentumLane = providerEvidence.lane;
      selection.signal.evidence.floatShares = providerEvidence.floatShares;
      selection.signal.evidence.floatDisagreementRatio = providerEvidence.floatDisagreementRatio;
      selection.signal.evidence.newsSource = providerEvidence.newsSource;
      selection.signal.evidence.newsAsOf = providerEvidence.newsAsOf;
      selection.signal.evidence.primaryFloatSource = providerEvidence.primaryFloatSource;
      selection.signal.evidence.primaryFloatAsOf = providerEvidence.primaryFloatAsOf;
      selection.signal.evidence.secondaryFloatSource = providerEvidence.secondaryFloatSource;
      selection.signal.evidence.secondaryFloatAsOf = providerEvidence.secondaryFloatAsOf;

      const currentBar = data.bars[selection.signal.barIndex];
      const volumeSurge = currentBar
        ? evaluateIntradayVolumeSurge({
            currentBar,
            priorBars: data.bars.slice(0, selection.signal.barIndex),
            asOf,
            interval: entryInterval,
          })
        : null;
      if (!volumeSurge || volumeSurge.status !== "CONFIRMED") {
        const reason = volumeSurge?.reasonCode ?? "INTRADAY_VOLUME_SURGE_CURRENT_BAR_INVALID";
        await persistAutonomousScanDecision({
          profile,
          symbol,
          barTime: new Date(selection.signal.time * 1000),
          decidedAt: asOf,
          outcome: "REJECT",
          reasonCodes: [reason],
          inputSnapshot: buildCandidateAuditSnapshot({
            signal: selection.signal,
            profile,
            outcome: "INTRADAY_VOLUME_SURGE_REJECTED",
            additional: { reason, volumeSurge },
          }),
        });
        return { outcome: "NO_SIGNAL", symbol, reason };
      }
      selection.signal.evidence.volumeSurge = volumeSurge.relativeVolume;
      selection.signal.evidence.volumeSurgeSampleCount = volumeSurge.sampleCount;
      selection.signal.evidence.volumeSurgeMedianVolume = volumeSurge.medianVolume;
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
        inputSnapshot: buildCandidateAuditSnapshot({
          signal: selection.signal,
          profile,
          outcome: "QUALITY_REJECTED",
          additional: { quality },
        }),
      });
      return { outcome: "QUALITY_REJECTED", symbol, signal: selection.signal, quality };
    }

    const execution: ExecuteAutonomousChartSignalEntryWithGuardOptions = {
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
    };
    if (options.deferEntryExecution) {
      const dailyLoss = await monitorAccountDailyLoss({
        accountId: options.accountId,
        profile,
        now: asOf,
      });
      if (dailyLoss.outcome !== "OK") {
        const reason = dailyLoss.outcome === "HALTED" ? "DAILY_LOSS_HALTED" : "DAILY_LOSS_UNAVAILABLE";
        await persistAutonomousScanDecision({
          profile,
          symbol,
          barTime: new Date(selection.signal.time * 1000),
          decidedAt: asOf,
          outcome: "REJECT",
          reasonCodes: [reason],
          score: quality.score,
          scoreFactors: quality.factors,
          inputSnapshot: buildCandidateAuditSnapshot({
            signal: selection.signal,
            profile,
            outcome: "BLOCKED",
            additional: { dailyLoss },
          }),
        });
        return { outcome: "BLOCKED", symbol, signal: selection.signal, reasonCodes: [reason] };
      }
      const candidate: AutonomousChartSignalEntryCandidate = {
        outcome: "ENTRY_CANDIDATE",
        symbol,
        signal: selection.signal,
        execution,
        ranking: {
          lane: selection.signal.evidence.momentumLane === "TEST" ? "TEST" : "MAIN",
          volumeSurge: finiteEvidenceNumber(selection.signal, ["volumeSurge"]),
          sessionGainPercent: finiteEvidenceNumber(selection.signal, ["sessionGainPercent", "intradayGainPercent"]),
        },
      };
      await persistAutonomousCandidateRanking({ candidate, rank: 1, candidateCount: 1, selected: true });
      return candidate;
    }

    const guarded = await executeAutonomousChartSignalEntryWithDailyLossGuard(execution);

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
        inputSnapshot: buildCandidateAuditSnapshot({
          signal: selection.signal,
          profile,
          outcome: "BLOCKED",
          additional: { blockedBy: guarded.outcome },
        }),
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
