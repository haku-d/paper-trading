import { describe, expect, it } from "vitest";
import type { NewsCrawlerConfig } from "@/lib/news/config";
import { NEWS_PROVIDER_ADAPTERS, getEnabledNewsProviderAdapters } from "@/lib/news/providers/registry";

function makeConfig(overrides: Partial<NewsCrawlerConfig> = {}): NewsCrawlerConfig {
  return {
    enabled: true,
    intervalMs: 15 * 60_000,
    limitPerProvider: 50,
    timeoutMs: 10_000,
    userAgent: "paper-trading-news-crawler/1.0",
    yahoo: {
      enabled: true,
      source: "api",
    },
    tradingEconomics: {
      enabled: true,
      homepageUrl: "https://tradingeconomics.com",
    },
    guruFocus: {
      enabled: false,
      newsUrl: null,
      authCookie: null,
    },
    reuters: {
      enabled: false,
      newsUrl: null,
      authCookie: null,
    },
    ...overrides,
  };
}

function keys(config: NewsCrawlerConfig): string[] {
  return getEnabledNewsProviderAdapters(config).map((adapter) => adapter.key);
}

describe("NEWS_PROVIDER_ADAPTERS", () => {
  it("registers all supported provider adapters", () => {
    expect(Object.keys(NEWS_PROVIDER_ADAPTERS).sort()).toEqual([
      "gurufocus",
      "reuters",
      "trading-economics",
      "yahoo",
    ]);
  });
});

describe("getEnabledNewsProviderAdapters", () => {
  it("returns Yahoo and Trading Economics by default", () => {
    expect(keys(makeConfig())).toEqual(["yahoo", "trading-economics"]);
  });

  it("excludes Yahoo when disabled", () => {
    expect(keys(makeConfig({ yahoo: { enabled: false, source: "api" } })))
      .toEqual(["trading-economics"]);
  });

  it("excludes Trading Economics when disabled", () => {
    expect(keys(makeConfig({ tradingEconomics: { enabled: false, homepageUrl: "https://tradingeconomics.com" } })))
      .toEqual(["yahoo"]);
  });

  it("enables GuruFocus only when enabled and a target URL is configured", () => {
    expect(keys(makeConfig({
      guruFocus: { enabled: true, newsUrl: null, authCookie: null },
    }))).not.toContain("gurufocus");

    expect(keys(makeConfig({
      guruFocus: { enabled: true, newsUrl: "https://www.gurufocus.com/news", authCookie: null },
    }))).toContain("gurufocus");
  });

  it("enables Reuters only when enabled and a target URL is configured", () => {
    expect(keys(makeConfig({
      reuters: { enabled: true, newsUrl: null, authCookie: "session=abc" },
    }))).not.toContain("reuters");

    expect(keys(makeConfig({
      reuters: { enabled: true, newsUrl: "https://www.reuters.com/markets/", authCookie: "session=abc" },
    }))).toContain("reuters");
  });

  it("preserves provider order for deterministic crawling", () => {
    expect(keys(makeConfig({
      guruFocus: { enabled: true, newsUrl: "https://www.gurufocus.com/news", authCookie: null },
      reuters: { enabled: true, newsUrl: "https://www.reuters.com/markets/", authCookie: "session=abc" },
    }))).toEqual(["yahoo", "trading-economics", "gurufocus", "reuters"]);
  });
});
