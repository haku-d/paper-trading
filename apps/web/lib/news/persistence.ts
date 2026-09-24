import { prisma } from "@/lib/db";
import type { NewsProviderKey, NewsTopicKey } from "./config";
import type { NewsInstrumentMatch } from "./classify/instruments";
import type { NormalizedNewsArticle } from "./normalize";

type NewsProviderRecord = {
  id: string;
  key: string;
  name: string;
  enabled: boolean;
  baseUrl: string | null;
  lastRunAt: Date | null;
  lastError: string | null;
};

type NewsProviderDelegate = {
  upsert(args: unknown): Promise<NewsProviderRecord>;
  update(args: unknown): Promise<NewsProviderRecord>;
};

type NewsProviderCursorDelegate = {
  findUnique(args: unknown): Promise<{ cursorValue: string | null } | null>;
  upsert(args: unknown): Promise<unknown>;
};

type NewsArticleDelegate = {
  findUnique(args: unknown): Promise<{ id: string } | null>;
  create(args: unknown): Promise<{ id: string }>;
};

type NewsArticleInstrumentDelegate = {
  createMany(args: unknown): Promise<unknown>;
};

type NewsTransactionClient = {
  newsArticle: NewsArticleDelegate;
  newsArticleInstrument: NewsArticleInstrumentDelegate;
};

type NewsPersistenceClient = NewsTransactionClient & {
  newsProvider: NewsProviderDelegate;
  newsProviderCursor: NewsProviderCursorDelegate;
  $transaction<T>(callback: (tx: NewsTransactionClient) => Promise<T>): Promise<T>;
};

function newsClient(): NewsPersistenceClient {
  return prisma as unknown as NewsPersistenceClient;
}

function newsProviderDelegate(): NewsProviderDelegate {
  return newsClient().newsProvider;
}

function newsProviderCursorDelegate(): NewsProviderCursorDelegate {
  return newsClient().newsProviderCursor;
}

function newsArticleDelegate(): NewsArticleDelegate {
  return newsClient().newsArticle;
}

export type PersistNewsArticleInput = {
  provider: NewsProviderRecord;
  article: NormalizedNewsArticle;
  sectors: NewsTopicKey[];
  topics: NewsTopicKey[];
  instruments: NewsInstrumentMatch[];
  relevanceScore: number;
};

export async function ensureNewsProvider(input: {
  key: NewsProviderKey;
  name: string;
  enabled?: boolean;
  baseUrl?: string | null;
}): Promise<NewsProviderRecord> {
  return newsProviderDelegate().upsert({
    where: { key: input.key },
    create: {
      key: input.key,
      name: input.name,
      enabled: input.enabled ?? true,
      baseUrl: input.baseUrl ?? null,
    },
    update: {
      name: input.name,
      enabled: input.enabled ?? true,
      baseUrl: input.baseUrl ?? null,
    },
  });
}

export async function readNewsProviderCursor(input: {
  providerId: string;
  cursorKey: string;
}): Promise<string | null> {
  const cursor = await newsProviderCursorDelegate().findUnique({
    where: {
      providerId_cursorKey: {
        providerId: input.providerId,
        cursorKey: input.cursorKey,
      },
    },
    select: { cursorValue: true },
  });

  return cursor?.cursorValue ?? null;
}

export async function updateNewsProviderCursor(input: {
  providerId: string;
  cursorKey: string;
  cursorValue: string | null;
}): Promise<void> {
  await newsProviderCursorDelegate().upsert({
    where: {
      providerId_cursorKey: {
        providerId: input.providerId,
        cursorKey: input.cursorKey,
      },
    },
    create: input,
    update: { cursorValue: input.cursorValue },
  });
}

export async function markNewsProviderRun(input: {
  providerId: string;
  lastError?: string | null;
}): Promise<void> {
  await newsProviderDelegate().update({
    where: { id: input.providerId },
    data: {
      lastRunAt: new Date(),
      lastError: input.lastError ?? null,
    },
  });
}

export async function persistNewsArticle(input: PersistNewsArticleInput): Promise<{ inserted: boolean; articleId: string | null }> {
  const existing = await newsArticleDelegate().findUnique({
    where: { hash: input.article.hash },
    select: { id: true },
  });

  if (existing) {
    return { inserted: false, articleId: existing.id };
  }

  const article = await newsClient().$transaction(async (tx) => {
    const created = await tx.newsArticle.create({
      data: {
        providerId: input.provider.id,
        providerKey: input.article.providerKey,
        externalId: input.article.externalId,
        canonicalUrl: input.article.canonicalUrl,
        url: input.article.url,
        title: input.article.title,
        summary: input.article.summary,
        bodySnippet: input.article.bodySnippet,
        author: input.article.author,
        sourceName: input.article.sourceName,
        imageUrl: input.article.imageUrl,
        language: input.article.language,
        publishedAt: input.article.publishedAt,
        hash: input.article.hash,
        sectors: input.sectors,
        topics: input.topics,
        relevanceScore: input.relevanceScore,
        raw: input.article.raw,
      },
      select: { id: true },
    });

    if (input.instruments.length > 0) {
      await tx.newsArticleInstrument.createMany({
        data: input.instruments.map((instrument) => ({
          articleId: created.id,
          symbol: instrument.symbol,
          name: instrument.name,
          confidence: instrument.confidence,
          matchReason: instrument.matchReason,
        })),
        skipDuplicates: true,
      });
    }

    return created;
  });

  return { inserted: true, articleId: article.id };
}
