import type { NewsProviderAdapter, NewsProviderFetchContext, NewsProviderFetchResult, RawNewsItem } from "./types";

type YahooNewsResponse = {
  news?: YahooNewsItem[];
};

type YahooNewsItem = {
  uuid?: string;
  title?: string;
  publisher?: string;
  link?: string;
  providerPublishTime?: number;
  thumbnail?: {
    resolutions?: Array<{ url?: string }>;
  };
  relatedTickers?: string[];
};

function buildYahooSearchUrl(context: NewsProviderFetchContext): string {
  const url = new URL("https://query1.finance.yahoo.com/v1/finance/search");
  url.searchParams.set("q", context.query);
  url.searchParams.set("quotesCount", "0");
  url.searchParams.set("newsCount", String(context.limit));
  url.searchParams.set("enableFuzzyQuery", "false");
  url.searchParams.set("quotesQueryId", "tss_match_phrase_query");
  url.searchParams.set("multiQuoteQueryId", "multi_quote_single_token_query");
  url.searchParams.set("newsQueryId", "news_cie_vespa");
  url.searchParams.set("enableCb", "true");
  url.searchParams.set("enableNavLinks", "false");
  url.searchParams.set("enableEnhancedTrivialQuery", "true");
  return url.toString();
}

function dateFromUnixSeconds(value: number | undefined): Date | undefined {
  if (!value || !Number.isFinite(value)) return undefined;
  const date = new Date(value * 1000);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function dateFromCursor(value: string | null | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function firstThumbnailUrl(item: YahooNewsItem): string | undefined {
  return item.thumbnail?.resolutions?.find((resolution) => resolution.url)?.url;
}

function mapYahooNewsItem(item: YahooNewsItem): RawNewsItem | null {
  if (!item.title || !item.link) return null;

  return {
    providerKey: "yahoo",
    externalId: item.uuid,
    url: item.link,
    canonicalUrl: item.link,
    title: item.title,
    sourceName: item.publisher || "Yahoo Finance",
    imageUrl: firstThumbnailUrl(item),
    publishedAt: dateFromUnixSeconds(item.providerPublishTime),
    symbols: item.relatedTickers,
    raw: item,
  };
}

async function fetchYahooJson(context: NewsProviderFetchContext): Promise<YahooNewsResponse> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), context.timeoutMs);

  try {
    const response = await fetch(buildYahooSearchUrl(context), {
      headers: {
        Accept: "application/json",
        "User-Agent": context.userAgent,
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Yahoo news request failed with ${response.status}`);
    }

    return await response.json() as YahooNewsResponse;
  } finally {
    clearTimeout(timeout);
  }
}

export const yahooNewsProvider: NewsProviderAdapter = {
  key: "yahoo",
  name: "Yahoo News",
  enabledByDefault: true,
  async fetchLatest(context): Promise<NewsProviderFetchResult> {
    const response = await fetchYahooJson(context);
    const cursorDate = dateFromCursor(context.cursor) ?? context.since;
    const items = (response.news ?? [])
      .map(mapYahooNewsItem)
      .filter((item): item is RawNewsItem => Boolean(item))
      .filter((item) => {
        if (!cursorDate || !(item.publishedAt instanceof Date)) return true;
        return item.publishedAt > cursorDate;
      })
      .sort((left, right) => {
        const leftTime = left.publishedAt instanceof Date ? left.publishedAt.getTime() : 0;
        const rightTime = right.publishedAt instanceof Date ? right.publishedAt.getTime() : 0;
        return rightTime - leftTime;
      })
      .slice(0, context.limit);

    const latestPublishedAt = items.reduce<Date | undefined>((latest, item) => {
      if (!(item.publishedAt instanceof Date)) return latest;
      if (!latest || item.publishedAt > latest) return item.publishedAt;
      return latest;
    }, undefined);

    return {
      items,
      nextCursor: latestPublishedAt?.toISOString() ?? context.cursor ?? null,
    };
  },
};
