import { marketDataService } from "@/lib/market-data/market-data-service";
import type { MostActiveSymbol } from "@/lib/market-data/types";

function isTsxCommonShare(candidate: MostActiveSymbol): boolean {
  const symbol = candidate.symbol.toUpperCase();
  const exchange = candidate.exchange.toUpperCase();
  const quoteType = candidate.quoteType.toUpperCase();
  const currency = candidate.currency.toUpperCase();

  return symbol.endsWith(".TO")
    && !symbol.endsWith(".V")
    && (exchange === "TOR" || exchange === "TSX" || exchange === "XTSE" || exchange === "")
    && quoteType === "EQUITY"
    && (currency === "CAD" || currency === "");
}

export async function getMostActiveMarketSymbols(limit = 50): Promise<string[]> {
  const candidates = await marketDataService.getMostActiveSymbols(Math.max(limit * 3, limit));
  const seen = new Set<string>();
  const symbols: string[] = [];

  for (const candidate of candidates) {
    const symbol = candidate.symbol.trim().toUpperCase();
    if (!symbol || seen.has(symbol) || !isTsxCommonShare({ ...candidate, symbol })) continue;

    seen.add(symbol);
    symbols.push(symbol);
    if (symbols.length >= limit) break;
  }

  return symbols;
}
