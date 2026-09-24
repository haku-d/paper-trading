import { createNewsArticleHash, normalizeNewsUrl } from "./dedupe";
import type { RawNewsItem } from "./providers/types";

export type NormalizedNewsArticle = {
  providerKey: RawNewsItem["providerKey"];
  externalId?: string;
  url: string;
  canonicalUrl?: string;
  title: string;
  summary?: string;
  bodySnippet?: string;
  author?: string;
  sourceName?: string;
  imageUrl?: string;
  language: string;
  publishedAt?: Date;
  hash: string;
  symbols: string[];
  raw?: unknown;
};

function cleanOptionalText(value: string | undefined): string | undefined {
  const trimmed = value?.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
  return trimmed || undefined;
}

function normalizeSymbols(symbols: string[] | undefined): string[] {
  return Array.from(new Set((symbols ?? [])
    .map((symbol) => symbol.trim().toUpperCase())
    .filter(Boolean)));
}

function normalizePublishedAt(value: RawNewsItem["publishedAt"]): Date | undefined {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function normalizeRawNewsItem(item: RawNewsItem): NormalizedNewsArticle | null {
  const title = cleanOptionalText(item.title);
  if (!title) return null;

  let url: string;
  let canonicalUrl: string | undefined;

  try {
    url = normalizeNewsUrl(item.url);
    canonicalUrl = item.canonicalUrl ? normalizeNewsUrl(item.canonicalUrl) : undefined;
  } catch {
    return null;
  }

  const normalized: Omit<NormalizedNewsArticle, "hash"> = {
    providerKey: item.providerKey,
    externalId: cleanOptionalText(item.externalId),
    url,
    canonicalUrl,
    title,
    summary: cleanOptionalText(item.summary),
    bodySnippet: cleanOptionalText(item.bodySnippet),
    author: cleanOptionalText(item.author),
    sourceName: cleanOptionalText(item.sourceName),
    imageUrl: cleanOptionalText(item.imageUrl),
    language: "en",
    publishedAt: normalizePublishedAt(item.publishedAt),
    symbols: normalizeSymbols(item.symbols),
    raw: item.raw,
  };

  return {
    ...normalized,
    hash: createNewsArticleHash(normalized),
  };
}
