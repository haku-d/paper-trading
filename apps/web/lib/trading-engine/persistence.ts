import { prisma } from "@/lib/db";
import {
  type AnalysisInterval,
  type AnalysisRange,
  type AnalyzeStockResponse,
  type EntryPlannerInput,
} from "@/lib/validations/analysis";
import { type Bar, type Quote } from "@/lib/market-data/types";
import {
  QUALITY_REJECTION_REASONS,
  type HardGateContext,
  type RulesBasedDecisionEvidence,
} from "@/lib/trading-engine/rules-analysis";
import { type RuntimeTradingProfileSnapshot } from "@/lib/trading-engine/trading-profile";
import {
  publishTradeActivityEvent,
  serializeTradeActivityEvent,
  type TradingEngineAnalysisRecord,
} from "@/lib/trade-activity/events";

export const TRADING_ENGINE_STRATEGY_VERSION = "rules-mvp-1";
export const SIGNAL_COOLDOWN_MS = 30 * 60 * 1000;

const ACTIVE_ENTRY_STATUSES = [
  "PENDING_NEW",
  "ACCEPTED",
  "OPEN",
  "PARTIALLY_FILLED",
  "PENDING_CANCEL",
  "PENDING_REPLACE",
] as const;

export const TRADING_ENGINE_REASON_CATALOG_VERSION = "quality-reasons-v1";

const QUALITY_REASON_CODES = {
  [QUALITY_REJECTION_REASONS.mandateUniverseEligibilityFailed]: "MANDATE_UNIVERSE_ELIGIBILITY_FAILED",
  [QUALITY_REJECTION_REASONS.dataStaleMissingOrContradictory]: "DATA_STALE_MISSING_OR_CONTRADICTORY",
  [QUALITY_REJECTION_REASONS.duplicateSignal]: "DUPLICATE_SIGNAL",
  [QUALITY_REJECTION_REASONS.openPositionExists]: "OPEN_POSITION_EXISTS",
  [QUALITY_REJECTION_REASONS.activeEntryOrPlanExists]: "ACTIVE_ENTRY_OR_PLAN_EXISTS",
  [QUALITY_REJECTION_REASONS.signalCooldownActive]: "SIGNAL_COOLDOWN_ACTIVE",
  [QUALITY_REJECTION_REASONS.noTriggeredSetup]: "NO_TRIGGERED_SETUP",
  [QUALITY_REJECTION_REASONS.noScannerPassed]: "NO_SCANNER_PASSED",
  [QUALITY_REJECTION_REASONS.scoreUnavailable]: "SCORE_UNAVAILABLE",
  [QUALITY_REJECTION_REASONS.scoreBelowThreshold]: "SCORE_BELOW_THRESHOLD",
  [QUALITY_REJECTION_REASONS.spreadUnavailable]: "SPREAD_UNAVAILABLE",
  [QUALITY_REJECTION_REASONS.spreadTooWide]: "SPREAD_TOO_WIDE",
  [QUALITY_REJECTION_REASONS.entryWindowClosed]: "ENTRY_WINDOW_CLOSED",
  [QUALITY_REJECTION_REASONS.plannerContextMissing]: "PLANNER_CONTEXT_MISSING",
  [QUALITY_REJECTION_REASONS.atr14UnavailableForStopDistance]: "ATR14_UNAVAILABLE_FOR_STOP_DISTANCE",
  [QUALITY_REJECTION_REASONS.plannerRewardRiskInvalid]: "PLANNER_REWARD_RISK_INVALID",
  [QUALITY_REJECTION_REASONS.rewardRiskBelow2R]: "REWARD_RISK_BELOW_2R",
  [QUALITY_REJECTION_REASONS.rewardCentsBelowMinimum]: "REWARD_CENTS_BELOW_MINIMUM",
  [QUALITY_REJECTION_REASONS.stopCentsBelowMinimum]: "STOP_CENTS_BELOW_MINIMUM",
  [QUALITY_REJECTION_REASONS.stopDistanceOutsideAtrRange]: "STOP_DISTANCE_OUTSIDE_ATR_RANGE",
  [QUALITY_REJECTION_REASONS.entryChaseExceedsAtrLimit]: "ENTRY_CHASE_EXCEEDS_ATR_LIMIT",
  [QUALITY_REJECTION_REASONS.resistanceHeadroomBelow2R]: "RESISTANCE_HEADROOM_BELOW_2R",
} as const satisfies Record<string, string>;

interface TradingEngineAnalysisModel {
  findUnique(args: unknown): Promise<{ id: string; qualityPassed: boolean } | null>;
  findFirst(args: unknown): Promise<{ id: string } | null>;
  upsert(args: unknown): Promise<TradingEngineAnalysisRecord>;
}

function tradingEngineAnalysisModel(): TradingEngineAnalysisModel {
  return (prisma as unknown as { tradingEngineAnalysis: TradingEngineAnalysisModel }).tradingEngineAnalysis;
}

function isPublishableTradingEngineAnalysis(value: TradingEngineAnalysisRecord): boolean {
  return value.generatedAt instanceof Date && value.barTime instanceof Date;
}

export function getLatestBarTime(bars: Bar[]): Date | null {
  const latest = bars.at(-1);
  if (!latest) return null;
  return new Date(latest.time * 1000);
}

export async function buildTradingEngineHardGateContext(input: {
  userId: string;
  accountId?: string | null;
  symbol: string;
  latestBarTime: Date | null;
}): Promise<{ accountId: string | null; hardGateContext: HardGateContext }> {
  const account = input.accountId === undefined
    ? await prisma.account.findFirst({
        where: {
          userId: input.userId,
          active: true,
        },
        select: { id: true, mode: true },
        orderBy: { createdAt: "asc" },
      })
    : input.accountId
      ? await prisma.account.findFirst({
          where: {
            id: input.accountId,
            userId: input.userId,
            active: true,
          },
          select: { id: true, mode: true },
        })
      : null;

  const accountId = account?.id ?? null;
  const cooldownSince = new Date(Date.now() - SIGNAL_COOLDOWN_MS);
  const [position, activeEntry, duplicateSignal, cooldownSignal] = await Promise.all([
    accountId
      ? prisma.position.findUnique({
          where: { accountId_symbol: { accountId, symbol: input.symbol } },
          select: { quantity: true },
        })
      : Promise.resolve(null),
    accountId
      ? prisma.order.findFirst({
          where: {
            accountId,
            symbol: input.symbol,
            side: { in: ["BUY"] },
            status: { in: [...ACTIVE_ENTRY_STATUSES] },
          },
          select: { id: true },
        })
      : Promise.resolve(null),
    input.latestBarTime
      ? tradingEngineAnalysisModel().findUnique({
          where: {
            userId_symbol_strategyVersion_barTime: {
              userId: input.userId,
              symbol: input.symbol,
              strategyVersion: TRADING_ENGINE_STRATEGY_VERSION,
              barTime: input.latestBarTime,
            },
          },
          select: { id: true, qualityPassed: true },
        })
      : Promise.resolve(null),
    tradingEngineAnalysisModel().findFirst({
      where: {
        userId: input.userId,
        symbol: input.symbol,
        strategyVersion: TRADING_ENGINE_STRATEGY_VERSION,
        qualityPassed: true,
        generatedAt: { gte: cooldownSince },
        ...(input.latestBarTime ? { NOT: { barTime: input.latestBarTime } } : {}),
      },
      select: { id: true },
      orderBy: { generatedAt: "desc" },
    }),
  ]);

  return {
    accountId,
    hardGateContext: {
      hasOpenPosition: Boolean(position && Number(position.quantity) !== 0),
      hasActivePlanOrEntry: Boolean(activeEntry),
      hasDuplicateSignal: Boolean(duplicateSignal?.qualityPassed),
      isInCooldown: Boolean(cooldownSignal),
      isSandboxAccount: account?.mode === "SANDBOX",
    },
  };
}

function extractQualitySummary(analysis: AnalyzeStockResponse): { passed: boolean; reasons: string[]; score: number | null } {
  const qualityLine = analysis.riskManagement[0] ?? "";
  const passed = qualityLine.startsWith("Quality gate passed");
  const scoreMatch = analysis.summary.match(/Quality gate (?:PASS|REJECT)(?: with score )?(\d+)?\/100/i);
  const score = scoreMatch?.[1] ? Number(scoreMatch[1]) : null;
  const rejectedText = qualityLine.startsWith("Quality gate rejected: ")
    ? qualityLine.replace("Quality gate rejected: ", "").replace(/\.$/, "")
    : "";

  return {
    passed,
    reasons: rejectedText ? rejectedText.split("; ").filter(Boolean) : [],
    score: Number.isFinite(score) ? score : null,
  };
}

function stableTextHash(value: string): string {
  let hash = 0;
  for (const char of value) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return hash.toString(36).toUpperCase().padStart(7, "0");
}

export function qualityReasonCode(reason: string): string {
  return QUALITY_REASON_CODES[reason as keyof typeof QUALITY_REASON_CODES]
    ?? `UNMAPPED_QUALITY_REASON_${stableTextHash(reason)}`;
}

function boundaryReasonCode(boundary: string, reason: string): string {
  return `${boundary}_${stableTextHash(reason)}`;
}

function buildDecisionReasonCodes(decisionEvidence: RulesBasedDecisionEvidence | undefined, qualityReasons: string[]) {
  return {
    catalogVersion: TRADING_ENGINE_REASON_CATALOG_VERSION,
    mandate: decisionEvidence?.mandate?.reasons.map((reason) => boundaryReasonCode("MANDATE", reason)) ?? [],
    dataQuality: decisionEvidence?.dataQuality?.reasons.map((reason) => boundaryReasonCode("DATA", reason)) ?? [],
    scannerHits: Object.fromEntries(
      decisionEvidence?.scannerHits.map((hit) => [
        hit.scanner,
        hit.reasons.map((reason) => boundaryReasonCode(`SCANNER_${hit.scanner.toUpperCase()}`, reason)),
      ]) ?? [],
    ),
    setupSignals: Object.fromEntries(
      decisionEvidence?.setupSignals.map((signal) => [
        signal.setup,
        signal.reasons.map((reason) => boundaryReasonCode(`SETUP_${signal.setup.toUpperCase()}`, reason)),
      ]) ?? [],
    ),
    quality: qualityReasons.map(qualityReasonCode),
  };
}

function buildInputSummary(input: {
  range?: AnalysisRange;
  interval?: AnalysisInterval;
  planner?: EntryPlannerInput;
  quote: Quote;
  bars: Bar[];
  dailyBars?: Bar[];
  news?: unknown[];
  decisionEvidence?: RulesBasedDecisionEvidence;
  qualityReasons: string[];
  tradingProfile?: RuntimeTradingProfileSnapshot;
}) {
  const latestBarTime = getLatestBarTime(input.bars);

  return {
    request: {
      range: input.range ?? null,
      interval: input.interval ?? null,
      planner: input.planner ?? null,
    },
    quote: input.quote,
    bars: input.bars,
    dailyBars: input.dailyBars ?? [],
    news: input.news ?? [],
    decisionEvidence: input.decisionEvidence ?? null,
    tradingProfile: input.tradingProfile ?? null,
    summary: {
      quoteUpdatedAt: input.quote.updatedAt,
      latestBarTime: latestBarTime?.toISOString() ?? null,
      barsUsed: input.bars.length,
      dailyBarsUsed: input.dailyBars?.length ?? 0,
      newsUsed: input.news?.length ?? 0,
    },
    reasonCodes: buildDecisionReasonCodes(input.decisionEvidence, input.qualityReasons),
  };
}

export async function persistTradingEngineAnalysis(input: {
  userId: string;
  accountId: string | null;
  symbol: string;
  range?: AnalysisRange;
  interval?: AnalysisInterval;
  planner?: EntryPlannerInput;
  quote: Quote;
  bars: Bar[];
  dailyBars?: Bar[];
  news?: unknown[];
  decisionEvidence?: RulesBasedDecisionEvidence;
  analysis: AnalyzeStockResponse;
  tradingProfile?: RuntimeTradingProfileSnapshot;
}): Promise<TradingEngineAnalysisRecord | null> {
  const latestBarTime = getLatestBarTime(input.bars);
  if (!latestBarTime) return null;

  const quality = extractQualitySummary(input.analysis);
  const quoteUpdatedAtMs = Date.parse(input.quote.updatedAt);
  const quoteUpdatedAt = Number.isFinite(quoteUpdatedAtMs) ? new Date(quoteUpdatedAtMs) : null;
  const inputSummary = buildInputSummary({
    range: input.range,
    interval: input.interval,
    planner: input.planner,
    quote: input.quote,
    bars: input.bars,
    dailyBars: input.dailyBars,
    news: input.news,
    decisionEvidence: input.decisionEvidence,
    qualityReasons: quality.reasons,
    tradingProfile: input.tradingProfile,
  });

  const persistedAnalysis = await tradingEngineAnalysisModel().upsert({
    where: {
      userId_symbol_strategyVersion_barTime: {
        userId: input.userId,
        symbol: input.symbol,
        strategyVersion: TRADING_ENGINE_STRATEGY_VERSION,
        barTime: latestBarTime,
      },
    },
    create: {
      userId: input.userId,
      accountId: input.accountId,
      symbol: input.symbol,
      strategyVersion: TRADING_ENGINE_STRATEGY_VERSION,
      barTime: latestBarTime,
      generatedAt: new Date(input.analysis.generatedAt),
      quoteUpdatedAt,
      recommendation: input.analysis.recommendation,
      confidence: input.analysis.confidence,
      qualityPassed: quality.passed,
      qualityReasons: quality.reasons,
      score: quality.score,
      analysis: input.analysis,
      inputSummary,
    },
    update: {
      accountId: input.accountId,
      generatedAt: new Date(input.analysis.generatedAt),
      quoteUpdatedAt,
      recommendation: input.analysis.recommendation,
      confidence: input.analysis.confidence,
      qualityPassed: quality.passed,
      qualityReasons: quality.reasons,
      score: quality.score,
      analysis: input.analysis,
      inputSummary,
    },
  });

  if (isPublishableTradingEngineAnalysis(persistedAnalysis)) {
    publishTradeActivityEvent(
      input.userId,
      serializeTradeActivityEvent(persistedAnalysis),
    );
  }

  return persistedAnalysis;
}
