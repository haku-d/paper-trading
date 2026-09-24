import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    newsArticle: {
      findMany: vi.fn(),
    },
    newsProvider: {
      findMany: vi.fn(),
    },
  },
}));

import { prisma } from "@/lib/db";
import { getNewsSymbolSearchAliases, listNewsArticles } from "@/lib/news/queries";

const prismaMock = vi.mocked(prisma) as unknown as {
  newsArticle: {
    findMany: ReturnType<typeof vi.fn>;
  };
};

describe("getNewsSymbolSearchAliases", () => {
  it("searches both exchange-qualified and base symbols for known exchange suffixes", () => {
    expect(getNewsSymbolSearchAliases("MU.TO")).toEqual(["MU.TO", "MU"]);
    expect(getNewsSymbolSearchAliases("ATH.TO")).toEqual(["ATH.TO", "ATH"]);
    expect(getNewsSymbolSearchAliases("shop.to")).toEqual(["SHOP.TO", "SHOP"]);
  });

  it("keeps non-exchange dot symbols exact to avoid class-share false positives", () => {
    expect(getNewsSymbolSearchAliases("BRK.B")).toEqual(["BRK.B"]);
  });
});

describe("listNewsArticles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.newsArticle.findMany.mockResolvedValue([]);
  });

  it("queries base-symbol news for exchange-qualified symbols like MU.TO", async () => {
    await listNewsArticles({ symbol: "MU.TO", limit: 10 });

    expect(prismaMock.newsArticle.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        instruments: {
          some: { symbol: { in: ["MU.TO", "MU"] } },
        },
      }),
      take: 10,
    }));
  });

  it("uses sector fallback when symbol and sector are both supplied", async () => {
    await listNewsArticles({ symbol: "ATH.TO", sector: "oil", limit: 10 });

    expect(prismaMock.newsArticle.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: [
          { instruments: { some: { symbol: { in: ["ATH.TO", "ATH"] } } } },
          { sectors: { has: "oil" } },
        ],
      }),
      take: 10,
    }));
  });
});
