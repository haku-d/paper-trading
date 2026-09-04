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

export const MAX_BARS_FOR_RULES_ENGINE = 120;
export const MAX_DAILY_BARS_FOR_MANDATE = 20;
export const MAX_NEWS_FOR_RULES_ENGINE = 8;

export type ShadowAnalysisInput = {
  userId: string;
  symbol: string;
  range?: AnalysisRange;
  interval?: AnalysisInterval;
  planner?: EntryPlannerInput;
};

export async function runShadowAnalysisForSymbol(input: ShadowAnalysisInput) {
  const range = input.range ?? "1mo";
  const interval = input.interval ?? "5m";

  const [quote, barsResult, dailyBarsResult, news] = await Promise.all([
    marketDataService.getQuote(input.symbol),
    marketDataService.getBars(input.symbol, interval, range),
    marketDataService.getBars(input.symbol, "1d", "1mo"),
    marketDataService.getNews(input.symbol, MAX_NEWS_FOR_RULES_ENGINE),
  ]);

  const bars = barsResult.bars.slice(-MAX_BARS_FOR_RULES_ENGINE);
  const dailyBars = dailyBarsResult.bars.slice(-MAX_DAILY_BARS_FOR_MANDATE);
  const cappedNews = news.slice(0, MAX_NEWS_FOR_RULES_ENGINE);

  const { accountId, hardGateContext } = await buildTradingEngineHardGateContext({
    userId: input.userId,
    symbol: input.symbol,
    latestBarTime: getLatestBarTime(bars),
  });

  const { analysis, decisionEvidence } = generateRulesBasedStockAnalysisWithEvidence({
    symbol: input.symbol,
    quote,
    bars,
    dailyBars,
    news: cappedNews,
    interval,
    planner: input.planner,
    hardGateContext,
  });

  await persistTradingEngineAnalysis({
    userId: input.userId,
    accountId,
    symbol: input.symbol,
    range,
    interval,
    planner: input.planner,
    quote,
    bars,
    dailyBars,
    news: cappedNews,
    decisionEvidence,
    analysis,
  });

  return {
    analysis,
    dataContext: {
      symbol: input.symbol,
      range,
      interval,
      barsUsed: bars.length,
      newsUsed: cappedNews.length,
      quoteUpdatedAt: quote.updatedAt,
    },
  };
}
