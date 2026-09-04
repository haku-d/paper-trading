import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    watchlist: { findFirst: vi.fn() },
  },
}));

import { prisma } from "@/lib/db";
import { getCurrentUserWatchlistSymbols } from "@/lib/trading-engine/watchlist-symbols";

const prismaMock = prisma as unknown as {
  watchlist: { findFirst: ReturnType<typeof vi.fn> };
};

describe("getCurrentUserWatchlistSymbols", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loads symbols from the current user's default watchlist in watchlist order", async () => {
    prismaMock.watchlist.findFirst.mockResolvedValue({
      items: [
        { symbol: "shop.to" },
        { symbol: "RY.TO" },
        { symbol: "SHOP.TO" },
      ],
    });

    const symbols = await getCurrentUserWatchlistSymbols("user-1", 25);

    expect(prismaMock.watchlist.findFirst).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      select: {
        items: {
          orderBy: { addedAt: "asc" },
          take: 25,
          select: { symbol: true },
        },
      },
    });
    expect(symbols).toEqual(["SHOP.TO", "RY.TO"]);
  });

  it("returns an empty list when the user has no watchlist", async () => {
    prismaMock.watchlist.findFirst.mockResolvedValue(null);

    await expect(getCurrentUserWatchlistSymbols("user-1")).resolves.toEqual([]);
  });
});
