import { marketDataService } from "@/lib/market-data/market-data-service";
import {
  type AnalysisInterval,
  type AnalysisRange,
  type EntryPlannerInput,
} from "@/lib/validations/analysis";
import { generateRulesBasedStockAnalysisWithEvidence } from "./rules-analysis";
import {
  buildTradingEngineHardGateContext,
  getLatestBarTime,
  persistTradingEngineAnalysis,
} from "./persistence";
import { getOrCreateActiveTradingProfile } from "./trading-profile-repository";

export const MAX_BARS_FOR_RULES_ENGINE = 120;
export const DECISION_BARS_INTERVAL: AnalysisInterval = "5m";
export const MAX_DAILY_BARS_FOR_MANDATE = 20;
export const DAILY_BARS_LOOKBACK_RANGE_FOR_MANDATE = "3mo";
export const MARKET_TIME_ZONE = "America/Toronto";
export const MAX_NEWS_FOR_RULES_ENGINE = 8;

export type ShadowAnalysisInput = {
  userId: string;
  accountId?: string | null;
  symbol: string;
  range?: AnalysisRange;
  interval?: AnalysisInterval;
  planner?: EntryPlannerInput;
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

export function getCompletedDailyBarsForMandate<T extends { time: number }>(
  bars: T[],
  marketState: string | undefined,
  now = new Date(),
): T[] {
  const sortedBars = [...bars].sort((a, b) => a.time - b.time);
  const shouldExcludeCurrentSession = marketState ? activeSessionStates.has(marketState) : true;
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

  const mandateBars = mandateBarsResult.bars.slice(-MAX_BARS_FOR_RULES_ENGINE);
  const bars = (decisionBarsResult?.bars ?? mandateBarsResult.bars).slice(-MAX_BARS_FOR_RULES_ENGINE);
  const latestDecisionBarAt = getLatestBarTime(bars);
  const dailyBars = getCompletedDailyBarsForMandate(dailyBarsResult.bars, quote.marketState);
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

  const { analysis, decisionEvidence } = generateRulesBasedStockAnalysisWithEvidence({
    symbol: input.symbol,
    quote,
    bars,
    dailyBars,
    news: cappedNews,
    interval: DECISION_BARS_INTERVAL,
    planner: input.planner,
    hardGateContext,
    tradingProfile,
  });

  await persistTradingEngineAnalysis({
    userId: input.userId,
    accountId,
    symbol: input.symbol,
    range,
    interval: DECISION_BARS_INTERVAL,
    planner: input.planner,
    quote,
    bars,
    dailyBars,
    news: cappedNews,
    decisionEvidence,
    analysis,
    tradingProfile,
  });

  return {
    analysis,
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
