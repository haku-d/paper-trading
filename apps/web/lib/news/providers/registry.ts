import type { NewsCrawlerConfig, NewsProviderKey } from "@/lib/news/config";
import { guruFocusNewsProvider } from "./gurufocus";
import { reutersNewsProvider } from "./reuters";
import { tradingEconomicsNewsProvider } from "./trading-economics";
import type { NewsProviderAdapter } from "./types";
import { yahooNewsProvider } from "./yahoo";

export const NEWS_PROVIDER_ADAPTERS: Record<NewsProviderKey, NewsProviderAdapter> = {
  yahoo: yahooNewsProvider,
  "trading-economics": tradingEconomicsNewsProvider,
  gurufocus: guruFocusNewsProvider,
  reuters: reutersNewsProvider,
};

export function getEnabledNewsProviderAdapters(config: NewsCrawlerConfig): NewsProviderAdapter[] {
  const enabled: NewsProviderAdapter[] = [];

  if (config.yahoo.enabled) enabled.push(NEWS_PROVIDER_ADAPTERS.yahoo);
  if (config.tradingEconomics.enabled) enabled.push(NEWS_PROVIDER_ADAPTERS["trading-economics"]);
  if (config.guruFocus.enabled && config.guruFocus.newsUrl) enabled.push(NEWS_PROVIDER_ADAPTERS.gurufocus);
  if (config.reuters.enabled && config.reuters.newsUrl) enabled.push(NEWS_PROVIDER_ADAPTERS.reuters);

  return enabled;
}
