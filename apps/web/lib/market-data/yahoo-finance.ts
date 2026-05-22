// ─────────────────────────────────────────────────────
// Yahoo Finance HTTP client (server-side only)
// Uses query1 with automatic fallback to query2
// ─────────────────────────────────────────────────────

import type { Bar, BarMeta, MarketClock, MarketState, NewsItem, Quote, SearchResult } from "./types";
import crypto from "node:crypto";

const PRIMARY_BASE = "https://query1.finance.yahoo.com";
const FALLBACK_BASE = "https://query2.finance.yahoo.com";

const REQUEST_HEADERS: HeadersInit = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "application/json, */*",
  "Accept-Language": "en-US,en;q=0.9",
};

// ─────────────────────────────────────────────────────
// Raw Yahoo Finance response types
// ─────────────────────────────────────────────────────

export interface YahooChartMeta {
  symbol: string;
  currency?: string;
  exchangeName?: string;
  fullExchangeName?: string;
  timezone?: string;
  exchangeTimezoneName?: string;
  regularMarketPrice?: number;
  regularMarketChange?: number;
  regularMarketChangePercent?: number;
  regularMarketOpen?: number;
  regularMarketDayHigh?: number;
  regularMarketDayLow?: number;
  regularMarketVolume?: number;
  previousClose?: number;
  chartPreviousClose?: number;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  averageDailyVolume3Month?: number;
  marketCap?: number;
  trailingPE?: number;
  shortName?: string;
  longName?: string;
  marketState?: string;
  preMarketPrice?: number;
  preMarketChange?: number;
  preMarketChangePercent?: number;
  postMarketPrice?: number;
  postMarketChange?: number;
  postMarketChangePercent?: number;
  dataGranularity?: string;
  range?: string;
  instrumentType?: string;
}

interface YahooChartQuoteIndicator {
  open: (number | null)[];
  high: (number | null)[];
  low: (number | null)[];
  close: (number | null)[];
  volume: (number | null)[];
}

interface YahooChartResult {
  meta: YahooChartMeta;
  timestamp?: number[];
  indicators: {
    quote: YahooChartQuoteIndicator[];
    adjclose?: Array<{ adjclose: (number | null)[] }>;
  };
}

export interface YahooChartResponse {
  chart: {
    result: YahooChartResult[] | null;
    error: { code: string; description: string } | null;
  };
}

interface YahooSearchQuote {
  symbol: string;
  shortName?: string;
  longName?: string;
  exchange?: string;
  exchDisp?: string;
  quoteType?: string;
  score?: number;
}

interface YahooSearchResponse {
  quotes: YahooSearchQuote[];
  news?: Array<{
    uuid?: string;
    title?: string;
    publisher?: string;
    link?: string;
    providerPublishTime?: number;
    thumbnail?: { resolutions?: Array<{ url?: string }> };
  }>;
}

// ─────────────────────────────────────────────────────
// Core HTTP helper
// ─────────────────────────────────────────────────────

async function fetchWithFallback(path: string): Promise<Response> {
  const options: RequestInit = {
    headers: REQUEST_HEADERS,
    cache: "no-store",
  };

  let primaryError: unknown;
  try {
    const res = await fetch(`${PRIMARY_BASE}${path}`, options);
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${PRIMARY_BASE}${path}`);
    return res;
  } catch (err) {
    primaryError = err;
  }

  try {
    const res = await fetch(`${FALLBACK_BASE}${path}`, options);
    if (!res.ok)
      throw new Error(`HTTP ${res.status} from fallback ${FALLBACK_BASE}${path}`);
    return res;
  } catch (fallbackErr) {
    // Throw the primary error so callers get the more meaningful message
    throw primaryError ?? fallbackErr;
  }
}

// ─────────────────────────────────────────────────────
// fetchChart — raw chart API call
// ─────────────────────────────────────────────────────

export async function fetchChart(
  symbol: string,
  interval: string,
  range: string
): Promise<YahooChartResponse> {
  const encoded = encodeURIComponent(symbol);
  const path = `/v8/finance/chart/${encoded}?interval=${interval}&range=${range}&includePrePost=true`;
  const res = await fetchWithFallback(path);
  const data = (await res.json()) as YahooChartResponse;
  return data;
}

// ─────────────────────────────────────────────────────
// Meta → Quote mapper
// ─────────────────────────────────────────────────────

function metaToQuote(meta: YahooChartMeta): Quote {
  const price = meta.regularMarketPrice ?? 0;
  const previousClose = meta.previousClose ?? meta.chartPreviousClose ?? 0;
  const change = meta.regularMarketChange ?? price - previousClose;
  // Yahoo returns changePercent as a raw percentage value (e.g. 1.23 = 1.23%)
  const changePercent = meta.regularMarketChangePercent ?? 0;

  const marketState = (meta.marketState as MarketState | undefined) ?? "CLOSED";

  return {
    symbol: meta.symbol,
    shortName: meta.shortName ?? meta.symbol,
    longName: meta.longName ?? meta.shortName ?? meta.symbol,
    price,
    previousClose,
    change,
    changePercent,
    open: meta.regularMarketOpen ?? 0,
    high: meta.regularMarketDayHigh ?? 0,
    low: meta.regularMarketDayLow ?? 0,
    volume: meta.regularMarketVolume ?? 0,
    avgVolume: meta.averageDailyVolume3Month,
    marketCap: meta.marketCap,
    peRatio: meta.trailingPE ?? null,
    fiftyTwoWeekHigh: meta.fiftyTwoWeekHigh,
    fiftyTwoWeekLow: meta.fiftyTwoWeekLow,
    currency: meta.currency ?? "USD",
    exchange: meta.exchangeName ?? "",
    exchangeName: meta.fullExchangeName ?? meta.exchangeName ?? "",
    marketState,
    preMarketPrice: meta.preMarketPrice ?? null,
    preMarketChange: meta.preMarketChange ?? null,
    preMarketChangePercent: meta.preMarketChangePercent ?? null,
    postMarketPrice: meta.postMarketPrice ?? null,
    postMarketChange: meta.postMarketChange ?? null,
    postMarketChangePercent: meta.postMarketChangePercent ?? null,
    updatedAt: new Date().toISOString(),
  };
}

// ─────────────────────────────────────────────────────
// getQuote — fetch a single quote
// ─────────────────────────────────────────────────────

export async function getQuote(symbol: string): Promise<Quote> {
  const data = await fetchChart(symbol, "1d", "1d");

  if (data.chart.error) {
    throw new Error(
      `Yahoo Finance error for ${symbol}: ${data.chart.error.description}`
    );
  }
  if (!data.chart.result || data.chart.result.length === 0) {
    throw new Error(`No data returned for symbol: ${symbol}`);
  }

  return metaToQuote(data.chart.result[0].meta);
}

// ─────────────────────────────────────────────────────
// getQuotes — fetch multiple quotes sequentially (max 20)
// ─────────────────────────────────────────────────────

export async function getQuotes(symbols: string[]): Promise<Quote[]> {
  const limited = symbols.slice(0, 20);
  const results: Quote[] = [];

  for (const symbol of limited) {
    try {
      const quote = await getQuote(symbol);
      results.push(quote);
    } catch (err) {
      // Log but do not throw — return partial results
      console.warn(`[yahoo-finance] Failed to fetch quote for ${symbol}:`, err);
    }
  }

  return results;
}

// ─────────────────────────────────────────────────────
// getBars — fetch OHLCV bars for a symbol
// ─────────────────────────────────────────────────────

export async function getBars(
  symbol: string,
  interval: string,
  range: string
): Promise<{ bars: Bar[]; meta: BarMeta }> {
  const data = await fetchChart(symbol, interval, range);

  if (data.chart.error) {
    throw new Error(
      `Yahoo Finance error for ${symbol}: ${data.chart.error.description}`
    );
  }
  if (!data.chart.result || data.chart.result.length === 0) {
    throw new Error(`No chart data returned for symbol: ${symbol}`);
  }

  const result = data.chart.result[0];
  const { meta, timestamp, indicators } = result;
  const quoteIndicator = indicators.quote[0];

  const bars: Bar[] = [];

  if (timestamp && quoteIndicator) {
    for (let i = 0; i < timestamp.length; i++) {
      const open = quoteIndicator.open[i];
      const high = quoteIndicator.high[i];
      const low = quoteIndicator.low[i];
      const close = quoteIndicator.close[i];
      const volume = quoteIndicator.volume[i];

      // Skip bars with null OHLC data
      if (open == null || high == null || low == null || close == null) continue;

      bars.push({
        time: timestamp[i],
        open,
        high,
        low,
        close,
        volume: volume ?? 0,
      });
    }
  }

  return {
    bars,
    meta: {
      symbol: meta.symbol,
      currency: meta.currency ?? "USD",
      exchange: meta.exchangeName ?? "",
      interval: meta.dataGranularity ?? interval,
      range: meta.range ?? range,
    },
  };
}

// ─────────────────────────────────────────────────────
// searchSymbols — search Yahoo Finance for symbols
// ─────────────────────────────────────────────────────

export async function searchSymbols(query: string): Promise<SearchResult[]> {
  const encoded = encodeURIComponent(query);
  const path = `/v1/finance/search?q=${encoded}&quotesCount=10&newsCount=0&listsCount=0&enableFuzzyQuery=true&region=US&lang=en-US`;

  const res = await fetchWithFallback(path);
  const data = (await res.json()) as YahooSearchResponse;

  if (!Array.isArray(data.quotes)) return [];

  return data.quotes
    .filter((q) => q.symbol) // skip entries without a symbol
    .map((q) => ({
      symbol: q.symbol,
      shortName: q.shortName ?? q.symbol,
      longName: q.longName ?? q.shortName ?? q.symbol,
      exchange: q.exchange ?? "",
      exchangeDisplay: q.exchDisp ?? q.exchange ?? "",
      quoteType: q.quoteType ?? "EQUITY",
      score: q.score ?? 0,
    }));
}

// ─────────────────────────────────────────────────────
// getMarketClock — determine current NYSE market state
// Uses ^GSPC (S&P 500) as the reference symbol
// ─────────────────────────────────────────────────────

export async function getMarketClock(
  symbol: string = "^GSPC"
): Promise<MarketClock> {
  const data = await fetchChart(symbol, "1d", "1d");

  const meta = data.chart.result?.[0]?.meta;
  const marketState = (meta?.marketState as MarketState | undefined) ?? "CLOSED";
  const timezone =
    meta?.exchangeTimezoneName ?? meta?.timezone ?? "America/New_York";

  return {
    isOpen: marketState === "REGULAR",
    state: marketState,
    timezone,
    currentTime: new Date().toISOString(),
  };
}

export async function getNews(symbol: string, limit = 10): Promise<NewsItem[]> {
  const encoded = encodeURIComponent(symbol);
  const safeLimit = Math.max(1, Math.min(limit, 50));
  const path = `/v1/finance/search?q=${encoded}&quotesCount=0&newsCount=${safeLimit}&listsCount=0&enableFuzzyQuery=false&region=US&lang=en-US`;

  const res = await fetchWithFallback(path);
  const data = (await res.json()) as YahooSearchResponse;

  if (!Array.isArray(data.news)) return [];

  return data.news
    .filter((n) => n.title && n.link)
    .map((n) => ({
      uuid: n.uuid ?? crypto.randomUUID(),
      title: n.title ?? "",
      publisher: n.publisher ?? "",
      link: n.link ?? "",
      publishedAt: n.providerPublishTime
        ? new Date(n.providerPublishTime * 1000).toISOString()
        : new Date().toISOString(),
      thumbnailUrl: n.thumbnail?.resolutions?.[0]?.url ?? null,
    }));
}
