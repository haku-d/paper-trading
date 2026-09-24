import { resolveNewsCrawlerConfig } from "@/lib/news/config";
import type { NewsProviderAdapter, NewsProviderFetchContext, NewsProviderFetchResult, RawNewsItem } from "./types";

const DEFAULT_SOURCE_NAME = "Reuters";
const MIN_HEADLINE_LENGTH = 20;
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
  if (/^(login|sign in|register|subscribe|privacy|terms|contact|world|business|markets)$/i.test(text)) return false;
  if (/\.(png|jpe?g|gif|svg|webp|pdf)$/i.test(href)) return false;
  if (/mailto:|javascript:/i.test(href)) return false;
  return /world|business|markets|technology|legal|breakingviews|article|news/i.test(href) || /\b(stocks|market|oil|gold|chip|ai|semiconductor|shares|earnings|economy|central bank)\b/i.test(text);
}

function extractTimestampNearby(html: string, anchorIndex: number): Date | undefined {
  const before = html.slice(Math.max(0, anchorIndex - 700), anchorIndex);
  const beforeMatches = Array.from(before.matchAll(/datetime\s*=\s*["']([^"']+)["']/gi));
  const nearestBefore = beforeMatches.at(-1)?.[1];
  if (nearestBefore) {
    const date = new Date(nearestBefore);
    if (!Number.isNaN(date.getTime())) return date;
  }

  const after = html.slice(anchorIndex, Math.min(html.length, anchorIndex + 500));
  const afterMatch = after.match(/datetime\s*=\s*["']([^"']+)["']/i);
  if (!afterMatch) return undefined;
  const date = new Date(afterMatch[1]);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function isReutersBlockedPage(html: string): boolean {
  const lowerHtml = html.toLowerCase();
  const text = normalizeText(html).toLowerCase();
  return (
    /sign in to continue|log in to continue|subscribe to continue|access denied|captcha|verify you are human|too many requests/.test(text) ||
    /cloudflare|cf-challenge|g-recaptcha|data-testid=["']sign-in/.test(lowerHtml)
  );
}

export function parseReutersListingPage(html: string, pageUrl: string): RawNewsItem[] {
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
      providerKey: "reuters",
      externalId: url,
      url,
      canonicalUrl: url,
      title,
      sourceName: DEFAULT_SOURCE_NAME,
      publishedAt: extractTimestampNearby(html, match.index ?? 0),
      raw: { href, title },
    });

    if (items.size >= MAX_HEADLINES_PER_FETCH) break;
  }

  return Array.from(items.values());
}

async function fetchReutersPage(context: NewsProviderFetchContext, pageUrl: string, authCookie: string | null): Promise<string> {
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

    if (response.status === 401 || response.status === 403 || response.status === 429) {
      throw new Error(`Reuters access failed with ${response.status}`);
    }
    if (!response.ok) {
      throw new Error(`Reuters request failed with ${response.status}`);
    }

    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

export const reutersNewsProvider: NewsProviderAdapter = {
  key: "reuters",
  name: DEFAULT_SOURCE_NAME,
  enabledByDefault: false,
  async fetchLatest(context): Promise<NewsProviderFetchResult> {
    const config = resolveNewsCrawlerConfig();
    if (!config.reuters.newsUrl) {
      throw new Error("Reuters news URL is not configured");
    }

    const html = await fetchReutersPage(context, config.reuters.newsUrl, config.reuters.authCookie);
    if (isReutersBlockedPage(html)) {
      throw new Error("Reuters returned a login, challenge, rate-limit, or blocked page");
    }

    const cursorDate = context.cursor ? new Date(context.cursor) : context.since;
    const hasValidCursor = cursorDate instanceof Date && !Number.isNaN(cursorDate.getTime());
    const items = parseReutersListingPage(html, config.reuters.newsUrl)
      .filter((item) => !hasValidCursor || !(item.publishedAt instanceof Date) || item.publishedAt > cursorDate)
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
