import { resolveNewsCrawlerConfig } from "@/lib/news/config";
import type { NewsProviderAdapter, NewsProviderFetchContext, NewsProviderFetchResult, RawNewsItem } from "./types";

const DEFAULT_HOMEPAGE_URL = "https://tradingeconomics.com";
const MIN_HEADLINE_LENGTH = 24;
const MAX_HEADLINES_PER_FETCH = 100;
const EXCLUDED_TEXT = new Set([
  "login",
  "sign in",
  "subscribe",
  "calendar",
  "markets",
  "countries",
  "indicators",
  "forecast",
  "download",
  "api",
]);

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function stripTags(value: string): string {
  return value
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
}

function normalizeHeadlineText(value: string): string {
  return decodeHtmlEntities(stripTags(value))
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeTradingEconomicsUrl(value: string, homepageUrl: string): string | null {
  try {
    const url = new URL(value, homepageUrl);
    if (!/^https?:$/.test(url.protocol)) return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function isLikelyHeadline(text: string, href: string): boolean {
  const normalized = text.toLowerCase();
  if (text.length < MIN_HEADLINE_LENGTH) return false;
  if (EXCLUDED_TEXT.has(normalized)) return false;
  if (/^(login|sign in|subscribe|privacy|terms|contact)$/i.test(text)) return false;
  if (/\.(png|jpe?g|gif|svg|webp|pdf)$/i.test(href)) return false;
  if (/mailto:|javascript:/i.test(href)) return false;
  return /[a-z]/i.test(text) && /\s/.test(text);
}

export function parseTradingEconomicsHomepageHeadlines(html: string, homepageUrl = DEFAULT_HOMEPAGE_URL): RawNewsItem[] {
  const items = new Map<string, RawNewsItem>();
  const anchorPattern = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;

  for (const match of html.matchAll(anchorPattern)) {
    const href = match[1];
    const text = normalizeHeadlineText(match[2]);
    if (!isLikelyHeadline(text, href)) continue;

    const url = normalizeTradingEconomicsUrl(href, homepageUrl);
    if (!url) continue;

    const key = `${url}\n${text.toLowerCase()}`;
    if (items.has(key)) continue;

    items.set(key, {
      providerKey: "trading-economics",
      externalId: url,
      url,
      canonicalUrl: url,
      title: text,
      sourceName: "Trading Economics",
      raw: { href, title: text },
    });

    if (items.size >= MAX_HEADLINES_PER_FETCH) break;
  }

  return Array.from(items.values());
}

async function fetchHomepage(context: NewsProviderFetchContext, homepageUrl: string): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), context.timeoutMs);

  try {
    const response = await fetch(homepageUrl, {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": context.userAgent,
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Trading Economics homepage request failed with ${response.status}`);
    }

    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

export const tradingEconomicsNewsProvider: NewsProviderAdapter = {
  key: "trading-economics",
  name: "Trading Economics",
  enabledByDefault: true,
  async fetchLatest(context): Promise<NewsProviderFetchResult> {
    const config = resolveNewsCrawlerConfig();
    const homepageUrl = config.tradingEconomics.homepageUrl || DEFAULT_HOMEPAGE_URL;
    const html = await fetchHomepage(context, homepageUrl);
    const items = parseTradingEconomicsHomepageHeadlines(html, homepageUrl).slice(0, context.limit);

    return {
      items,
      nextCursor: null,
    };
  },
};
