import { prisma } from "@/lib/db";

export async function getCurrentUserWatchlistSymbols(userId: string, limit = 50): Promise<string[]> {
  const watchlist = await prisma.watchlist.findFirst({
    where: { userId },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    select: {
      items: {
        orderBy: { addedAt: "asc" },
        take: limit,
        select: { symbol: true },
      },
    },
  });

  const seen = new Set<string>();
  const symbols: string[] = [];

  for (const item of watchlist?.items ?? []) {
    const symbol = item.symbol.trim().toUpperCase();
    if (!symbol || seen.has(symbol)) continue;
    seen.add(symbol);
    symbols.push(symbol);
  }

  return symbols;
}
