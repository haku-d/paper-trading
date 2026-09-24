import { resolveNewsCrawlerConfig } from "@/lib/news/config";
import type { NewsProviderAdapter, NewsProviderFetchContext, NewsProviderFetchResult, RawNewsItem } from "./types";

const DEFAULT_SOURCE_NAME = "GuruFocus";
const MIN_HEADLINE_LENGTH = 18;
const MAX_HEADLINES_PER_FETCH = 100;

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

function normalizeText(value: string): string {
  return decodeHtmlEntities(stripTags(value)).replace(/\s+/g, " ").trim();
}

function normalizeUrl(value: string, baseUrl: string): string | null {
  try {
    const url = new URL(value, baseUrl);
    if (!/^https?:$/.test(url.protocol)) return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function isLikelyHeadline(text: string, href: string): boolean {
  if (text.length < MIN_HEADLINE_LENGTH) return false;
  if (!/[a-z]/i.test(text) || !/\s/.test(text)) return false;
  if (/^(login|sign in|subscribe|pricing|privacy|terms|contact|portfolio)$/i.test(text)) return false;
  if (/\.(png|jpe?g|gif|svg|webp|pdf)$/i.test(href)) return false;
  if (/mailto:|javascript:/i.test(href)) return false;
  return /news|stock|market|guru|insider|invest|article|stocks|value/i.test(href) || /\b(stock|stocks|market|shares|earnings|investor|guru|insider|portfolio|dividend|value)\b/i.test(text);
}

function extractSymbols(text: string): string[] {
  const symbols = new Set<string>();
  for (const match of text.matchAll(/\b(?:NYSE|NASDAQ|AMEX|OTCMKTS):\s*([A-Z][A-Z0-9.-]{0,9})\b/g)) {
    symbols.add(match[1]);
  }
  for (const match of text.matchAll(/\$([A-Z][A-Z0-9.-]{0,9})\b/g)) {
    symbols.add(match[1]);
  }
  return Array.from(symbols);
}

export function isGuruFocusBlockedPage(html: string): boolean {
  const text = normalizeText(html).toLowerCase();
  return (
    /please log in|sign in to continue|access denied|captcha|verify you are human|enable javascript/.test(text) ||
    /cloudflare|cf-challenge|g-recaptcha/.test(html.toLowerCase())
  );
}

export function parseGuruFocusHeadlinePage(html: string, pageUrl: string): RawNewsItem[] {
  const items = new Map<string, RawNewsItem>();
  const anchorPattern = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;

  for (const match of html.matchAll(anchorPattern)) {
    const href = match[1];
    const title = normalizeText(match[2]);
    if (!isLikelyHeadline(title, href)) continue;

    const url = normalizeUrl(href, pageUrl);
    if (!url) continue;

    const key = `${url}\n${title.toLowerCase()}`;
    if (items.has(key)) continue;

    items.set(key, {
      providerKey: "gurufocus",
      externalId: url,
      url,
      canonicalUrl: url,
      title,
      sourceName: DEFAULT_SOURCE_NAME,
      symbols: extractSymbols(`${title} ${href}`),
      raw: { href, title },
    });

    if (items.size >= MAX_HEADLINES_PER_FETCH) break;
  }

  return Array.from(items.values());
}

async function fetchGuruFocusPage(context: NewsProviderFetchContext, pageUrl: string, authCookie: string | null): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), context.timeoutMs);

  try {
    const response = await fetch(pageUrl, {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": context.userAgent,
        ...(authCookie ? { Cookie: authCookie } : {}),
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`GuruFocus request failed with ${response.status}`);
    }

    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

export const guruFocusNewsProvider: NewsProviderAdapter = {
  key: "gurufocus",
  name: DEFAULT_SOURCE_NAME,
  enabledByDefault: false,
  async fetchLatest(context): Promise<NewsProviderFetchResult> {
    const config = resolveNewsCrawlerConfig();
    if (!config.guruFocus.newsUrl) {
      throw new Error("GuruFocus news URL is not configured");
    }

    const html = await fetchGuruFocusPage(context, config.guruFocus.newsUrl, config.guruFocus.authCookie);
    if (isGuruFocusBlockedPage(html)) {
      throw new Error("GuruFocus returned a login, challenge, or blocked page");
    }

    return {
      items: parseGuruFocusHeadlinePage(html, config.guruFocus.newsUrl).slice(0, context.limit),
      nextCursor: null,
    };
  },
};
