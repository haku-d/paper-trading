export const NEWS_TOPICS = {
  oil: {
    label: "Oil",
    queries: [
      "oil prices",
      "crude oil",
      "WTI crude",
      "Brent crude",
      "OPEC",
      "energy stocks",
      "Exxon Chevron oil",
    ],
  },
  gold: {
    label: "Gold",
    queries: [
      "gold prices",
      "gold futures",
      "precious metals",
      "safe haven gold",
      "inflation gold",
      "GLD ETF",
    ],
  },
  ai: {
    label: "AI",
    queries: [
      "artificial intelligence stocks",
      "AI chips",
      "generative AI",
      "OpenAI Microsoft Nvidia",
      "Google AI",
      "Apple AI",
    ],
  },
  semiconductor: {
    label: "Semiconductor",
    queries: [
      "semiconductor stocks",
      "chip stocks",
      "memory chips",
      "foundry TSMC",
      "Micron stock",
      "MU stock news",
      "Nvidia stock news",
      "AMD stock news",
      "Intel stock news",
      "Broadcom stock news",
    ],
  },
  technologyServices: {
    label: "Technology Services",
    queries: [
      "technology services stocks",
      "software services stocks",
      "cloud computing stocks",
      "IT services stocks",
      "enterprise software stocks",
      "Microsoft stock news",
      "Alphabet stock news",
      "Meta stock news",
      "Salesforce stock news",
      "ServiceNow stock news",
    ],
  },
} as const;

export type NewsTopicKey = keyof typeof NEWS_TOPICS;

export const NEWS_TOPIC_KEYS = Object.keys(NEWS_TOPICS) as NewsTopicKey[];

export type NewsProviderKey = "yahoo" | "trading-economics" | "gurufocus" | "reuters";

export type NewsCrawlerConfig = {
  enabled: boolean;
  intervalMs: number;
  limitPerProvider: number;
  timeoutMs: number;
  userAgent: string;
  yahoo: {
    enabled: boolean;
    source: "api" | "feed";
  };
  tradingEconomics: {
    enabled: boolean;
    homepageUrl: string;
  };
  guruFocus: {
    enabled: boolean;
    newsUrl: string | null;
    authCookie: string | null;
  };
  reuters: {
    enabled: boolean;
    newsUrl: string | null;
    authCookie: string | null;
  };
};

function booleanFromEnv(value: string | undefined, defaultValue: boolean): boolean {
  if (value == null || value.trim() === "") return defaultValue;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function integerFromEnv(value: string | undefined, defaultValue: number): number {
  if (value == null || value.trim() === "") return defaultValue;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultValue;
}

function optionalStringFromEnv(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function yahooSourceFromEnv(value: string | undefined): "api" | "feed" {
  return value?.trim().toLowerCase() === "feed" ? "feed" : "api";
}

export function resolveNewsCrawlerConfig(env: NodeJS.ProcessEnv = process.env): NewsCrawlerConfig {
  return {
    enabled: booleanFromEnv(env.NEWS_CRAWLER_ENABLED, false),
    intervalMs: integerFromEnv(env.NEWS_CRAWLER_INTERVAL_MS, 15 * 60_000),
    limitPerProvider: integerFromEnv(env.NEWS_CRAWLER_LIMIT_PER_PROVIDER, 50),
    timeoutMs: integerFromEnv(env.NEWS_CRAWLER_TIMEOUT_MS, 10_000),
    userAgent: env.NEWS_CRAWLER_USER_AGENT?.trim() || "paper-trading-news-crawler/1.0",
    yahoo: {
      enabled: booleanFromEnv(env.NEWS_PROVIDER_YAHOO_ENABLED, true),
      source: yahooSourceFromEnv(env.YAHOO_NEWS_SOURCE),
    },
    tradingEconomics: {
      enabled: booleanFromEnv(env.NEWS_PROVIDER_TRADING_ECONOMICS_ENABLED, true),
      homepageUrl: env.TRADING_ECONOMICS_HOMEPAGE_URL?.trim() || "https://tradingeconomics.com",
    },
    guruFocus: {
      enabled: booleanFromEnv(env.NEWS_PROVIDER_GURUFOCUS_ENABLED, false),
      newsUrl: optionalStringFromEnv(env.GURUFOCUS_NEWS_URL),
      authCookie: optionalStringFromEnv(env.GURUFOCUS_AUTH_COOKIE),
    },
    reuters: {
      enabled: booleanFromEnv(env.NEWS_PROVIDER_REUTERS_ENABLED, false),
      newsUrl: optionalStringFromEnv(env.REUTERS_NEWS_URL),
      authCookie: optionalStringFromEnv(env.REUTERS_AUTH_COOKIE),
    },
  };
}
