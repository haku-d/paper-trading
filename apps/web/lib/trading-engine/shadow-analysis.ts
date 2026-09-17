import { marketDataService } from "@/lib/market-data/market-data-service";
import {
  type AnalysisInterval,
  type AnalysisRange,
  type EntryPlannerInput,
} from "@/lib/validations/analysis";
import {
  deriveDefaultEntryPlanner,
  evaluateEarlyEntryOverride,
  generateRulesBasedStockAnalysisWithEvidence,
} from "./rules-analysis";
import {
  buildTradingEngineHardGateContext,
  getLatestBarTime,
  persistTradingEngineAnalysis,
} from "./persistence";
import { getOrCreateActiveTradingProfile } from "./trading-profile-repository";
import { getXtseSession } from "./xtse-calendar";
import {
  executeAutonomousPaperEntryFromAnalysis,
  type AutonomousPaperLifecycleResult,
} from "./autonomous-paper-engine";

export const MAX_BARS_FOR_RULES_ENGINE = 120;
export const DECISION_BARS_INTERVAL: AnalysisInterval = "5m";
export const MAX_DAILY_BARS_FOR_MANDATE = 20;
export const DAILY_BARS_LOOKBACK_RANGE_FOR_MANDATE = "3mo";
export const MARKET_TIME_ZONE = "America/Toronto";
export const MAX_NEWS_FOR_RULES_ENGINE = 8;

const DECISION_BAR_INTERVAL_MS = 5 * 60 * 1000;

export type ShadowAnalysisInput = {
  userId: string;
  accountId?: string | null;
  symbol: string;
  range?: AnalysisRange;
  interval?: AnalysisInterval;
  planner?: EntryPlannerInput;
  autonomousPaperEngine?: boolean;
  now?: Date;
};

const activeSessionStates = new Set(["PRE", "PREPRE", "REGULAR"]);

function formatDateInTimeZone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;

  return year && month && day ? `${year}-${month}-${day}` : date.toISOString().slice(0, 10);
}

function isCurrentSessionDailyBar(barTimeSeconds: number, now: Date): boolean {
  const barDate = new Date(barTimeSeconds * 1000);
  const currentMarketDate = formatDateInTimeZone(now, MARKET_TIME_ZONE);
  const barMarketDate = formatDateInTimeZone(barDate, MARKET_TIME_ZONE);
  const currentUtcDate = now.toISOString().slice(0, 10);
  const barUtcDate = barDate.toISOString().slice(0, 10);

  return barMarketDate === currentMarketDate || barUtcDate === currentUtcDate;
}

export function getCompletedDecisionBars<T extends { time: number }>(
  bars: T[],
  marketState: string | undefined,
  now = new Date(),
): T[] {
  const sortedBars = [...bars].sort((a, b) => a.time - b.time);
  const sessionOpen = getXtseSession(now).isOpen;
  if (!sessionOpen && marketState !== "REGULAR") return sortedBars;

  return sortedBars.filter((bar) => bar.time * 1000 + DECISION_BAR_INTERVAL_MS <= now.getTime());
}

export function getCompletedDailyBarsForMandate<T extends { time: number }>(
  bars: T[],
  marketState: string | undefined,
  now = new Date(),
): T[] {
  const sortedBars = [...bars].sort((a, b) => a.time - b.time);
  const shouldExcludeCurrentSession = getXtseSession(now).isOpen
    || (marketState ? activeSessionStates.has(marketState) : true);
  const completedBars = shouldExcludeCurrentSession
    ? sortedBars.filter((bar) => !isCurrentSessionDailyBar(bar.time, now))
    : sortedBars;

  return completedBars.slice(-MAX_DAILY_BARS_FOR_MANDATE);
}

export async function runShadowAnalysisForSymbol(input: ShadowAnalysisInput) {
  const range = input.range ?? "1mo";
  const mandateInterval = input.interval ?? DECISION_BARS_INTERVAL;
  const usesSameBarsForMandateAndDecision = mandateInterval === DECISION_BARS_INTERVAL;

  const [quote, mandateBarsResult, decisionBarsResult, dailyBarsResult, news] = await Promise.all([
    marketDataService.getQuote(input.symbol),
    marketDataService.getBars(input.symbol, mandateInterval, range),
    usesSameBarsForMandateAndDecision
      ? Promise.resolve(null)
      : marketDataService.getBars(input.symbol, DECISION_BARS_INTERVAL, range),
    marketDataService.getBars(input.symbol, "1d", DAILY_BARS_LOOKBACK_RANGE_FOR_MANDATE),
    marketDataService.getNews(input.symbol, MAX_NEWS_FOR_RULES_ENGINE),
  ]);

  const evaluatedAt = input.now ?? new Date();
  const mandateBars = mandateBarsResult.bars.slice(-MAX_BARS_FOR_RULES_ENGINE);
  const bars = getCompletedDecisionBars(
    decisionBarsResult?.bars ?? mandateBarsResult.bars,
    quote.marketState,
    evaluatedAt,
  ).slice(-MAX_BARS_FOR_RULES_ENGINE);
  const latestDecisionBarAt = getLatestBarTime(bars);
  const dailyBars = getCompletedDailyBarsForMandate(dailyBarsResult.bars, quote.marketState, evaluatedAt);
  const cappedNews = news.slice(0, MAX_NEWS_FOR_RULES_ENGINE);

  const { accountId, hardGateContext } = await buildTradingEngineHardGateContext({
    userId: input.userId,
    accountId: input.accountId,
    symbol: input.symbol,
    latestBarTime: latestDecisionBarAt,
  });
  const tradingProfile = accountId
    ? (await getOrCreateActiveTradingProfile({
        userId: input.userId,
        accountId,
        actorId: input.userId,
      })).snapshot
    : undefined;

  const derivedPlanner = input.planner ?? deriveDefaultEntryPlanner(bars, quote, tradingProfile);

  const { analysis, decisionEvidence } = generateRulesBasedStockAnalysisWithEvidence({
    symbol: input.symbol,
    quote,
    bars,
    dailyBars,
    news: cappedNews,
    interval: DECISION_BARS_INTERVAL,
    mandateInterval,
    planner: derivedPlanner,
    hardGateContext,
    tradingProfile,
    now: evaluatedAt,
  });

  const persistedAnalysis = await persistTradingEngineAnalysis({
    userId: input.userId,
    accountId,
    symbol: input.symbol,
    range,
    interval: DECISION_BARS_INTERVAL,
    planner: derivedPlanner,
    quote,
    bars,
    dailyBars,
    news: cappedNews,
    decisionEvidence,
    analysis,
    tradingProfile,
  });

  const asOf = evaluatedAt;
  const session = getXtseSession(asOf);

  const earlyEntry = evaluateEarlyEntryOverride(decisionEvidence, tradingProfile);
  const autonomousEntryEligible = Boolean(decisionEvidence.quality?.passed || earlyEntry.allowed);

  let autonomousEntry: AutonomousPaperLifecycleResult | null = null;
  if (
    input.autonomousPaperEngine &&
    accountId &&
    tradingProfile &&
    persistedAnalysis?.id &&
    analysis.recommendation === "bullish" &&
    autonomousEntryEligible
  ) {
    if (!session.isOpen) {
      console.log(
        `[ShadowAnalysis] Market clock closed for ${input.symbol} (${session.status}); skipping autonomous paper entry`,
      );
    } else {
      try {
        autonomousEntry = await executeAutonomousPaperEntryFromAnalysis({
          userId: input.userId,
          accountId,
          symbol: input.symbol,
          analysisId: persistedAnalysis.id,
          decisionEvidence,
          quote,
          bars,
          dailyBars,
          planner: derivedPlanner,
          tradingProfile,
          asOf,
          enabled: true,
        });

        if (autonomousEntry?.outcome === "ENTRY_CREATED") {
          console.log(
            `[ShadowAnalysis] Autonomous paper entry created for ${input.symbol}: trade ${autonomousEntry.tradeId}, order ${autonomousEntry.entryOrderId}`,
          );
        } else if (autonomousEntry) {
          console.log(
            `[ShadowAnalysis] Autonomous paper entry ${autonomousEntry.outcome} for ${input.symbol}`,
          );
        }
      } catch (error) {
        console.error(`[ShadowAnalysis] Failed to execute autonomous paper entry for ${input.symbol}:`, error);
      }
    }
  }

  return {
    analysis,
    autonomousEntry,
    dataContext: {
      symbol: input.symbol,
      mandateData: {
        range,
        interval: mandateInterval,
        barsUsed: mandateBars.length,
        purpose: "mandate_eligibility",
      },
      decisionData: {
        interval: DECISION_BARS_INTERVAL,
        purpose: "scanner_setup_and_trade_decision",
        barsUsed: bars.length,
        latestBarAt: latestDecisionBarAt?.toISOString() ?? null,
      },
      quote: {
        updatedAt: quote.updatedAt,
      },
      newsUsed: cappedNews.length,
    },
  };
}
