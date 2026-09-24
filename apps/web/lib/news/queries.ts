import { prisma } from "@/lib/db";
import { resolveNewsCrawlerConfig, type NewsProviderKey, type NewsTopicKey } from "./config";

type NewsArticleQueryArgs = {
  sector?: NewsTopicKey;
  symbol?: string;
  provider?: NewsProviderKey;
  since?: Date;
  limit: number;
  minRelevance?: number;
};

type NewsArticleDelegate = {
  findMany(args: unknown): Promise<unknown[]>;
};

type NewsProviderDelegate = {
  findMany(args: unknown): Promise<unknown[]>;
};

function newsArticleDelegate(): NewsArticleDelegate {
  return (prisma as unknown as { newsArticle: NewsArticleDelegate }).newsArticle;
}

function newsProviderDelegate(): NewsProviderDelegate {
  return (prisma as unknown as { newsProvider: NewsProviderDelegate }).newsProvider;
}

const EXCHANGE_SUFFIXES_WITH_BASE_EQUIVALENTS = new Set([
  "TO",
  "V",
  "NE",
  "CN",
  "AX",
  "L",
  "HK",
]);

export function getNewsSymbolSearchAliases(symbol: string): string[] {
  const normalized = symbol.trim().toUpperCase();
  if (!normalized) return [];

  const aliases = new Set([normalized]);
  const suffixMatch = normalized.match(/^(.+)\.([A-Z]{1,4})$/);
  if (suffixMatch && EXCHANGE_SUFFIXES_WITH_BASE_EQUIVALENTS.has(suffixMatch[2])) {
    aliases.add(suffixMatch[1]);
  }

  return Array.from(aliases);
}

export async function listNewsArticles(input: NewsArticleQueryArgs): Promise<unknown[]> {
  const symbolAliases = input.symbol ? getNewsSymbolSearchAliases(input.symbol) : [];
  const instrumentFilter = symbolAliases.length > 0
    ? { instruments: { some: { symbol: { in: symbolAliases } } } }
    : null;
  const sectorFilter = input.sector ? { sectors: { has: input.sector } } : null;

  return newsArticleDelegate().findMany({
    where: {
      ...(input.provider ? { providerKey: input.provider } : {}),
      ...(input.since ? { publishedAt: { gte: input.since } } : {}),
      ...(typeof input.minRelevance === "number" ? { relevanceScore: { gte: input.minRelevance } } : {}),
      ...(instrumentFilter && sectorFilter
        ? { OR: [instrumentFilter, sectorFilter] }
        : instrumentFilter ?? sectorFilter ?? {}),
    },
    orderBy: [
      { publishedAt: "desc" },
      { discoveredAt: "desc" },
    ],
    take: input.limit,
    include: {
      instruments: {
        orderBy: { confidence: "desc" },
      },
    },
  });
}

export async function listNewsProviderStatus(): Promise<unknown[]> {
  return newsProviderDelegate().findMany({
    orderBy: { key: "asc" },
    select: {
      key: true,
      name: true,
      enabled: true,
      baseUrl: true,
      lastRunAt: true,
      lastError: true,
      updatedAt: true,
    },
  });
}

export function getNewsCrawlerStatus() {
  const config = resolveNewsCrawlerConfig();
  return {
    enabled: config.enabled,
    intervalMs: config.intervalMs,
    limitPerProvider: config.limitPerProvider,
    providers: {
      yahoo: config.yahoo.enabled,
      tradingEconomics: config.tradingEconomics.enabled,
      guruFocus: config.guruFocus.enabled && Boolean(config.guruFocus.newsUrl),
      reuters: config.reuters.enabled && Boolean(config.reuters.newsUrl),
    },
  };
}
