import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(),
    newsProvider: {
      upsert: vi.fn(),
      update: vi.fn(),
    },
    newsProviderCursor: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
    newsArticle: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    newsArticleInstrument: {
      createMany: vi.fn(),
    },
  },
}));

import { prisma } from "@/lib/db";
import {
  ensureNewsProvider,
  markNewsProviderRun,
  persistNewsArticle,
  readNewsProviderCursor,
  updateNewsProviderCursor,
} from "@/lib/news/persistence";
import type { NormalizedNewsArticle } from "@/lib/news/normalize";

const prismaMock = vi.mocked(prisma) as unknown as {
  $transaction: ReturnType<typeof vi.fn>;
  newsProvider: {
    upsert: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  newsProviderCursor: {
    findUnique: ReturnType<typeof vi.fn>;
    upsert: ReturnType<typeof vi.fn>;
  };
  newsArticle: {
    findUnique: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  newsArticleInstrument: {
    createMany: ReturnType<typeof vi.fn>;
  };
};

const provider = {
  id: "provider-1",
  key: "yahoo",
  name: "Yahoo News",
  enabled: true,
  baseUrl: null,
  lastRunAt: null,
  lastError: null,
};

function makeArticle(overrides: Partial<NormalizedNewsArticle> = {}): NormalizedNewsArticle {
  return {
    providerKey: "yahoo",
    externalId: "external-1",
    url: "https://example.com/news/nvidia-ai-chip-demand",
    canonicalUrl: "https://example.com/news/nvidia-ai-chip-demand",
    title: "Nvidia rises on AI chip demand",
    summary: "AI accelerator demand remains strong.",
    bodySnippet: "Data center revenue improved.",
    author: "Reporter Name",
    sourceName: "Yahoo Finance",
    imageUrl: "https://example.com/image.jpg",
    language: "en",
    publishedAt: new Date("2026-09-24T12:00:00.000Z"),
    hash: "a".repeat(64),
    symbols: ["NVDA"],
    raw: { id: "raw-1" },
    ...overrides,
  };
}

describe("news persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockImplementation(async (callback) => callback({
      newsArticle: prismaMock.newsArticle,
      newsArticleInstrument: prismaMock.newsArticleInstrument,
    }));
  });

  it("ensures a provider row exists", async () => {
    prismaMock.newsProvider.upsert.mockResolvedValue(provider);

    const result = await ensureNewsProvider({ key: "yahoo", name: "Yahoo News", baseUrl: "https://news.yahoo.com" });

    expect(result).toBe(provider);
    expect(prismaMock.newsProvider.upsert).toHaveBeenCalledWith({
      where: { key: "yahoo" },
      create: {
        key: "yahoo",
        name: "Yahoo News",
        enabled: true,
        baseUrl: "https://news.yahoo.com",
      },
      update: {
        name: "Yahoo News",
        enabled: true,
        baseUrl: "https://news.yahoo.com",
      },
    });
  });

  it("reads provider cursors", async () => {
    prismaMock.newsProviderCursor.findUnique.mockResolvedValue({ cursorValue: "cursor-1" });

    await expect(readNewsProviderCursor({ providerId: "provider-1", cursorKey: "latest" }))
      .resolves.toBe("cursor-1");
  });

  it("updates provider cursors", async () => {
    prismaMock.newsProviderCursor.upsert.mockResolvedValue({});

    await updateNewsProviderCursor({ providerId: "provider-1", cursorKey: "latest", cursorValue: "cursor-2" });

    expect(prismaMock.newsProviderCursor.upsert).toHaveBeenCalledWith({
      where: {
        providerId_cursorKey: {
          providerId: "provider-1",
          cursorKey: "latest",
        },
      },
      create: { providerId: "provider-1", cursorKey: "latest", cursorValue: "cursor-2" },
      update: { cursorValue: "cursor-2" },
    });
  });

  it("inserts a new article and instrument rows in a transaction", async () => {
    prismaMock.newsArticle.findUnique.mockResolvedValue(null);
    prismaMock.newsArticle.create.mockResolvedValue({ id: "article-1" });
    prismaMock.newsArticleInstrument.createMany.mockResolvedValue({ count: 1 });

    const result = await persistNewsArticle({
      provider,
      article: makeArticle(),
      sectors: ["ai", "semiconductor"],
      topics: ["ai"],
      instruments: [
        { symbol: "NVDA", name: "NVIDIA", confidence: 0.95, matchReason: "ticker_exact" },
      ],
      relevanceScore: 0.9,
    });

    expect(result).toEqual({ inserted: true, articleId: "article-1" });
    expect(prismaMock.$transaction).toHaveBeenCalledOnce();
    expect(prismaMock.newsArticle.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        providerId: "provider-1",
        providerKey: "yahoo",
        title: "Nvidia rises on AI chip demand",
        sectors: ["ai", "semiconductor"],
        topics: ["ai"],
        relevanceScore: 0.9,
      }),
      select: { id: true },
    }));
    expect(prismaMock.newsArticleInstrument.createMany).toHaveBeenCalledWith({
      data: [{
        articleId: "article-1",
        symbol: "NVDA",
        name: "NVIDIA",
        confidence: 0.95,
        matchReason: "ticker_exact",
      }],
      skipDuplicates: true,
    });
  });

  it("skips exact duplicate article hashes", async () => {
    prismaMock.newsArticle.findUnique.mockResolvedValue({ id: "existing-article" });

    const result = await persistNewsArticle({
      provider,
      article: makeArticle(),
      sectors: ["ai"],
      topics: ["ai"],
      instruments: [],
      relevanceScore: 0.5,
    });

    expect(result).toEqual({ inserted: false, articleId: "existing-article" });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.newsArticle.create).not.toHaveBeenCalled();
    expect(prismaMock.newsArticleInstrument.createMany).not.toHaveBeenCalled();
  });

  it("records provider run errors", async () => {
    prismaMock.newsProvider.update.mockResolvedValue({ ...provider, lastError: "boom" });

    await markNewsProviderRun({ providerId: "provider-1", lastError: "boom" });

    expect(prismaMock.newsProvider.update).toHaveBeenCalledWith({
      where: { id: "provider-1" },
      data: {
        lastRunAt: expect.any(Date),
        lastError: "boom",
      },
    });
  });
});
