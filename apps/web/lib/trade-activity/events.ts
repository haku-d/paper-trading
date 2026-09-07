import { prisma } from "@/lib/db";

const TRADE_ACTIVITY_HISTORY_LIMIT = 25;

type AnalysisJson = {
  summary?: unknown;
  technicalSetup?: unknown;
  entryConsiderations?: unknown;
  riskManagement?: unknown;
  warnings?: unknown;
};

export type TradingEngineAnalysisRecord = {
  id: string;
  symbol: string;
  accountId: string | null;
  strategyVersion: string;
  barTime: Date;
  generatedAt: Date;
  quoteUpdatedAt: Date | null;
  recommendation: string;
  confidence: string;
  qualityPassed: boolean;
  qualityReasons: unknown;
  score: number | null;
  analysis: unknown;
  inputSummary: unknown;
};

export type TradeActivityEvent = {
  id: string;
  type: "quality_passed" | "quality_rejected";
  symbol: string;
  accountId: string | null;
  strategyVersion: string;
  generatedAt: string;
  barTime: string;
  quoteUpdatedAt: string | null;
  recommendation: string;
  confidence: string;
  qualityPassed: boolean;
  qualityReasons: string[];
  score: number | null;
  summary: string | null;
  scannerLines: string[];
  setupLines: string[];
  riskLines: string[];
  warnings: string[];
  inputSummary: unknown;
};

export type TradeActivitySummary = {
  decisions: number;
  passed: number;
  rejected: number;
};

export type TradeActivityFeed = {
  events: TradeActivityEvent[];
  summary: TradeActivitySummary;
};

export type TradeActivityWhere = {
  userId: string;
  OR?: Array<{ accountId: string } | { accountId: null }>;
};

type TradeActivitySubscriber = (event: TradeActivityEvent) => void;

const subscribers = new Map<string, Set<TradeActivitySubscriber>>();
const recentEventsByUser = new Map<string, TradeActivityEvent[]>();

function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function asAnalysisJson(value: unknown): AnalysisJson {
  return typeof value === "object" && value !== null ? (value as AnalysisJson) : {};
}

function addRecentEvent(userId: string, event: TradeActivityEvent) {
  const existing = recentEventsByUser.get(userId) ?? [];
  recentEventsByUser.set(
    userId,
    [event, ...existing.filter((item) => item.id !== event.id)].slice(0, TRADE_ACTIVITY_HISTORY_LIMIT),
  );
}

export function serializeTradeActivityEvent(analysis: TradingEngineAnalysisRecord): TradeActivityEvent {
  const analysisJson = asAnalysisJson(analysis.analysis);

  return {
    id: analysis.id,
    type: analysis.qualityPassed ? "quality_passed" : "quality_rejected",
    symbol: analysis.symbol,
    accountId: analysis.accountId ?? null,
    strategyVersion: analysis.strategyVersion,
    generatedAt: analysis.generatedAt.toISOString(),
    barTime: analysis.barTime.toISOString(),
    quoteUpdatedAt: analysis.quoteUpdatedAt?.toISOString() ?? null,
    recommendation: analysis.recommendation,
    confidence: analysis.confidence,
    qualityPassed: analysis.qualityPassed,
    qualityReasons: toStringArray(analysis.qualityReasons),
    score: analysis.score,
    summary: typeof analysisJson.summary === "string" ? analysisJson.summary : null,
    scannerLines: toStringArray(analysisJson.technicalSetup),
    setupLines: toStringArray(analysisJson.entryConsiderations),
    riskLines: toStringArray(analysisJson.riskManagement),
    warnings: toStringArray(analysisJson.warnings),
    inputSummary: analysis.inputSummary,
  };
}

const tradeActivitySelect = {
  id: true,
  symbol: true,
  accountId: true,
  strategyVersion: true,
  barTime: true,
  generatedAt: true,
  quoteUpdatedAt: true,
  recommendation: true,
  confidence: true,
  qualityPassed: true,
  qualityReasons: true,
  score: true,
  analysis: true,
  inputSummary: true,
} as const;

export async function getTradeActivityFeed(where: TradeActivityWhere, limit = TRADE_ACTIVITY_HISTORY_LIMIT): Promise<TradeActivityFeed> {
  const cappedLimit = Math.min(Math.max(limit, 1), TRADE_ACTIVITY_HISTORY_LIMIT);

  const [analyses, totalDecisions, passedDecisions] = await Promise.all([
    prisma.tradingEngineAnalysis.findMany({
      where,
      orderBy: { generatedAt: "desc" },
      take: cappedLimit,
      select: tradeActivitySelect,
    }),
    prisma.tradingEngineAnalysis.count({ where }),
    prisma.tradingEngineAnalysis.count({ where: { ...where, qualityPassed: true } }),
  ]);

  return {
    events: analyses.map(serializeTradeActivityEvent),
    summary: {
      decisions: totalDecisions,
      passed: passedDecisions,
      rejected: totalDecisions - passedDecisions,
    },
  };
}

export async function getTradeActivityEventsAfter(where: TradeActivityWhere, after: Date, limit = TRADE_ACTIVITY_HISTORY_LIMIT): Promise<TradeActivityEvent[]> {
  const analyses = await prisma.tradingEngineAnalysis.findMany({
    where: {
      ...where,
      generatedAt: { gt: after },
    },
    orderBy: { generatedAt: "asc" },
    take: Math.min(Math.max(limit, 1), TRADE_ACTIVITY_HISTORY_LIMIT),
    select: tradeActivitySelect,
  });

  return analyses.map(serializeTradeActivityEvent);
}

export function subscribeToTradeActivity(userId: string, subscriber: TradeActivitySubscriber) {
  const userSubscribers = subscribers.get(userId) ?? new Set<TradeActivitySubscriber>();
  userSubscribers.add(subscriber);
  subscribers.set(userId, userSubscribers);

  return () => {
    userSubscribers.delete(subscriber);
    if (userSubscribers.size === 0) {
      subscribers.delete(userId);
    }
  };
}

export function publishTradeActivityEvent(userId: string, event: TradeActivityEvent) {
  addRecentEvent(userId, event);
  const userSubscribers = subscribers.get(userId);
  if (!userSubscribers) return;

  for (const subscriber of userSubscribers) {
    subscriber(event);
  }
}

export function getRecentPublishedTradeActivityEvents(userId: string) {
  return recentEventsByUser.get(userId) ?? [];
}
