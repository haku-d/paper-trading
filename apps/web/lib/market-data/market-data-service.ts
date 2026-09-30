// ─────────────────────────────────────────────────────
// MarketDataService — caching layer over Yahoo Finance
// QuoteCache TTL: 15 seconds
// ─────────────────────────────────────────────────────

import { prisma } from "@/lib/db";
import {
  getQuote as yahooGetQuote,
  getQuotes as yahooGetQuotes,
  getBars as yahooGetBars,
  getBarsForPeriod as yahooGetBarsForPeriod,
  searchSymbols as yahooSearch,
  getMarketClock as yahooGetMarketClock,
  getNews as yahooGetNews,
  getMostActiveSymbols as yahooGetMostActiveSymbols,
  getDayGainersSymbols as yahooGetDayGainersSymbols,
  screenSymbols as yahooScreenSymbols,
  type ScreenSymbolsOptions,
} from "./yahoo-finance";
import type {
  Bar,
  BarMeta,
  MarketClock,
  MarketState,
  MostActiveSymbol,
  NewsItem,
  Quote,
  SearchResult,
} from "./types";
import type { QuoteCache } from "@prisma/client";

// 15-second cache TTL
const CACHE_TTL_MS = 15_000;

// ─────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────

function inferCurrencyFromSymbol(symbol: string): string {
  return symbol.toUpperCase().endsWith(".TO") ? "CAD" : "USD";
}

function roundCachedPrice(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function reconstructPreviousClose(cached: QuoteCache): number {
  const price = Number(cached.lastPrice);
  const change = cached.changeAmt != null ? Number(cached.changeAmt) : null;
  if (Number.isFinite(price) && change !== null && Number.isFinite(change)) {
    const previousClose = price - change;
    if (previousClose > 0) return roundCachedPrice(previousClose);
  }

  const changePercent = cached.changePct != null ? Number(cached.changePct) : null;
  if (Number.isFinite(price) && changePercent !== null && Number.isFinite(changePercent)) {
    const divisor = 1 + changePercent / 100;
    if (divisor > 0) {
      const previousClose = price / divisor;
      if (previousClose > 0) return roundCachedPrice(previousClose);
    }
  }

  return 0;
}

/**
 * Build a Quote from cached price fields.
 * Non-price fields (shortName, exchange, etc.) use the symbol or empty
 * strings because the QuoteCache schema only stores price data.
 * The caller is responsible for understanding that cache-sourced quotes
 * have limited metadata but accurate price data.
 */
function buildQuoteFromCache(cached: QuoteCache): Quote {
  return {
    symbol: cached.symbol,
    shortName: cached.shortName ?? cached.symbol,
    longName: cached.shortName ?? cached.symbol,
    price: Number(cached.lastPrice),
    previousClose: reconstructPreviousClose(cached),
    change: cached.changeAmt != null ? Number(cached.changeAmt) : 0,
    changePercent: cached.changePct != null ? Number(cached.changePct) : 0,
    open: 0,
    high: 0,
    low: 0,
    volume: cached.volume != null ? Number(cached.volume) : 0,
    bidPrice: cached.bidPrice != null ? Number(cached.bidPrice) : null,
    askPrice: cached.askPrice != null ? Number(cached.askPrice) : null,
    currency: inferCurrencyFromSymbol(cached.symbol),
    exchange: "",
    exchangeName: "",
    marketState: "REGULAR" as MarketState,
    instrumentType: null,
    updatedAt: cached.updatedAt.toISOString(),
  };
}

/**
 * Upsert a Quote into the QuoteCache table.
 * Only price-critical fields are stored per the schema.
 */
async function upsertCache(symbol: string, quote: Quote): Promise<void> {
  try {
    const volume =
      quote.volume != null && isFinite(quote.volume)
        ? BigInt(Math.round(quote.volume))
        : null;

    // Only store shortName when it differs from the symbol (i.e. a real name was returned)
    const shortName =
      quote.shortName && quote.shortName !== symbol
        ? quote.shortName
        : undefined;

    await prisma.quoteCache.upsert({
      where: { symbol },
      create: {
        symbol,
        shortName,
        lastPrice: quote.price,
        changeAmt: quote.change,
        changePct: quote.changePercent,
        volume,
        bidPrice: quote.bidPrice ?? null,
        askPrice: quote.askPrice ?? null,
      },
      update: {
        ...(shortName !== undefined ? { shortName } : {}),
        lastPrice: quote.price,
        changeAmt: quote.change,
        changePct: quote.changePercent,
        volume,
        bidPrice: quote.bidPrice ?? null,
        askPrice: quote.askPrice ?? null,
      },
    });
  } catch (err) {
    // Cache write failures are non-fatal
    console.warn(
      `[market-data-service] Failed to upsert cache for ${symbol}:`,
      err,
    );
  }
}

// ─────────────────────────────────────────────────────
// MarketDataService
// ─────────────────────────────────────────────────────

export class MarketDataService {
  /**
   * Get a single quote. Checks the QuoteCache first (15s TTL).
   * On a cache miss, fetches from Yahoo Finance and updates the cache.
   */
  async getQuote(symbol: string): Promise<Quote> {
    try {
      const cached = await prisma.quoteCache.findUnique({ where: { symbol } });
      if (cached && Date.now() - cached.updatedAt.getTime() < CACHE_TTL_MS) {
        return buildQuoteFromCache(cached);
      }
    } catch (err) {
      console.warn(
        `[market-data-service] Cache read failed for ${symbol}:`,
        err,
      );
    }

    // Cache miss or stale — fetch from Yahoo
    const quote = await yahooGetQuote(symbol);
    await upsertCache(symbol, quote);
    return quote;
  }

  /**
   * Get multiple quotes with batch cache lookup.
   * Fresh cache entries are served immediately; stale/missing ones are
   * fetched from Yahoo Finance in batches of 20.
   */
  async getQuotes(symbols: string[]): Promise<Quote[]> {
    if (symbols.length === 0) return [];

    const now = Date.now();
    const staleSymbols: string[] = [];
    const cacheHits = new Map<string, Quote>();

    // Batch cache lookup
    try {
      const cached = await prisma.quoteCache.findMany({
        where: { symbol: { in: symbols } },
      });

      const cachedMap = new Map(cached.map((c) => [c.symbol, c]));

      for (const symbol of symbols) {
        const entry = cachedMap.get(symbol);
        if (entry && now - entry.updatedAt.getTime() < CACHE_TTL_MS) {
          cacheHits.set(symbol, buildQuoteFromCache(entry));
        } else {
          staleSymbols.push(symbol);
        }
      }
    } catch (err) {
      // On cache failure, treat all symbols as stale
      console.warn("[market-data-service] Batch cache read failed:", err);
      staleSymbols.push(...symbols);
    }

    // Fetch stale symbols from Yahoo Finance in batches of 20
    const yahooResults = new Map<string, Quote>();
    for (let i = 0; i < staleSymbols.length; i += 20) {
      const batch = staleSymbols.slice(i, i + 20);
      const quotes = await yahooGetQuotes(batch);
      for (const quote of quotes) {
        yahooResults.set(quote.symbol, quote);
        // Fire-and-forget cache update
        upsertCache(quote.symbol, quote).catch(() => {});
      }
    }

    // Reconstruct in original symbol order
    const result: Quote[] = [];
    for (const symbol of symbols) {
      const quote = cacheHits.get(symbol) ?? yahooResults.get(symbol);
      if (quote) result.push(quote);
    }

    return result;
  }

  /**
   * Get OHLCV bars for a symbol. No caching — historical data is fetched
   * fresh from Yahoo Finance on every call.
   */
  async getBars(
    symbol: string,
    interval: string,
    range: string,
  ): Promise<{ bars: Bar[]; meta: BarMeta }> {
    return yahooGetBars(symbol, interval, range);
  }

  async getBarsForPeriod(
    symbol: string,
    interval: string,
    period1: number,
    period2: number,
  ): Promise<{ bars: Bar[]; meta: BarMeta }> {
    return yahooGetBarsForPeriod(symbol, interval, period1, period2);
  }

  /**
   * Search for symbols. No caching.
   */
  async searchSymbols(query: string): Promise<SearchResult[]> {
    return yahooSearch(query);
  }

  /**
   * Get the current market clock state. No caching.
   */
  async getMarketClock(): Promise<MarketClock> {
    return yahooGetMarketClock();
  }

  async getNews(symbol: string, limit = 10): Promise<NewsItem[]> {
    return yahooGetNews(symbol, limit);
  }

  async getMostActiveSymbols(limit = 50): Promise<MostActiveSymbol[]> {
    return yahooGetMostActiveSymbols(limit);
  }

  async getDayGainersSymbols(limit = 50): Promise<MostActiveSymbol[]> {
    return yahooGetDayGainersSymbols(limit);
  }

  /**
   * Run Yahoo's custom screener with arbitrary sort + price-range filters.
   * Used when callers (e.g. the watchlist scanner) need to constrain the
   * universe by the trading profile's mandate price band before doing the
   * TSX-specific post-filter.
   */
  async screenSymbols(options: ScreenSymbolsOptions = {}): Promise<MostActiveSymbol[]> {
    return yahooScreenSymbols(options);
  }
}

export const marketDataService = new MarketDataService();
