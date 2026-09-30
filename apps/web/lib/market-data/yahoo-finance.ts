// ─────────────────────────────────────────────────────
// Yahoo Finance HTTP client (server-side only)
// Uses query1 with automatic fallback to query2
// ─────────────────────────────────────────────────────

import type { Bar, BarMeta, MarketClock, MarketState, MostActiveSymbol, NewsItem, Quote, SearchResult } from "./types";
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
  bid?: number;
  ask?: number;
  previousClose?: number;
  chartPreviousClose?: number;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  averageDailyVolume3Month?: number;
  marketCap?: number;
  trailingPE?: number;
  shortName?: string;
  longName?: string;
  /**
   * Server-reported market state ("REGULAR" | "PRE" | "POST" | "CLOSED" | …).
   * Deprecated by Yahoo's chart API — most responses no longer include it, so
   * we compute the state ourselves from `currentTradingPeriod` instead.
   */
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
  /**
   * Unix seconds at which the most recent regular-market tick landed. Useful
   * to detect stale data and to compute market state from periods.
   */
  regularMarketTime?: number;
  /**
   * Trading windows for the most recent session. Yahoo returns absolute unix
   * seconds for each window in the exchange's local time, so we can compute
   * whether "now" falls inside pre / regular / post without trusting the
   * (frequently missing) `marketState` string.
   */
  currentTradingPeriod?: {
    pre?: { start: number; end: number; timezone?: string; gmtoffset?: number };
    regular?: { start: number; end: number; timezone?: string; gmtoffset?: number };
    post?: { start: number; end: number; timezone?: string; gmtoffset?: number };
  };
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

interface YahooScreenerQuote {
  symbol?: string;
  shortName?: string;
  exchange?: string;
  quoteType?: string;
  regularMarketVolume?: { raw?: number } | number;
  regularMarketPrice?: { raw?: number } | number;
  regularMarketChange?: { raw?: number } | number;
  regularMarketChangePercent?: { raw?: number } | number;
  averageDailyVolume3Month?: { raw?: number } | number;
  currency?: string;
}

interface YahooScreenerResponse {
  finance?: {
    result?: Array<{
      quotes?: YahooScreenerQuote[];
    }>;
    error?: { code?: string; description?: string } | null;
  };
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

export async function fetchChartForPeriod(
  symbol: string,
  interval: string,
  period1: number,
  period2: number
): Promise<YahooChartResponse> {
  const encoded = encodeURIComponent(symbol);
  const path = `/v8/finance/chart/${encoded}?interval=${interval}&period1=${period1}&period2=${period2}&includePrePost=true`;
  const res = await fetchWithFallback(path);
  const data = (await res.json()) as YahooChartResponse;
  return data;
}

// ─────────────────────────────────────────────────────
// Meta → Quote mapper
// ─────────────────────────────────────────────────────

/**
 * Derive the current market state from Yahoo's `currentTradingPeriod` windows
 * (pre / regular / post) using a caller-supplied "now" timestamp. The chart
 * API used to expose `meta.marketState` but stopped populating it for most
 * symbols in 2025; without this helper the clock and per-quote `marketState`
 * would always fall back to "CLOSED" and miss the entire pre/regular/post
 * distinction. We deliberately prefer our own computation so we don't trust
 * a stale `marketState` if Yahoo ever ships one again.
 */
export function computeMarketState(
  meta: YahooChartMeta,
  nowMs: number = Date.now(),
): MarketState {
  const period = meta.currentTradingPeriod;
  if (!period) {
    // No windows to compare against — fall back to the deprecated field if
    // Yahoo ever ships it; otherwise stay conservative.
    const legacy = meta.marketState as MarketState | undefined;
    return legacy ?? "CLOSED";
  }

  const nowSec = Math.floor(nowMs / 1000);

  // POST overlaps the overnight rollover into the next day, so we test POST
  // first to avoid incorrectly labelling late-night post-market as "next
  // day's pre-market". Real same-day windows never overlap.
  if (period.post && nowSec >= period.post.start && nowSec < period.post.end) {
    return "POST";
  }
  if (period.regular && nowSec >= period.regular.start && nowSec < period.regular.end) {
    return "REGULAR";
  }
  if (period.pre && nowSec >= period.pre.start && nowSec < period.pre.end) {
    return "PRE";
  }
  return "CLOSED";
}

function metaToQuote(meta: YahooChartMeta): Quote {
  const price = meta.regularMarketPrice ?? 0;
  const previousClose = meta.previousClose ?? meta.chartPreviousClose ?? 0;
  const change = meta.regularMarketChange ?? price - previousClose;
  // Yahoo returns changePercent as a raw percentage value (e.g. 1.23 = 1.23%).
  // Some chart responses omit it or return 0 while price/change values are present,
  // so compute it from previous close as a fallback.
  const computedChangePercent = previousClose ? (change / previousClose) * 100 : 0;
  const changePercent =
    meta.regularMarketChangePercent && meta.regularMarketChangePercent !== 0
      ? meta.regularMarketChangePercent
      : computedChangePercent;

  const marketState = computeMarketState(meta);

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
    bidPrice: meta.bid ?? null,
    askPrice: meta.ask ?? null,
    avgVolume: meta.averageDailyVolume3Month,
    marketCap: meta.marketCap,
    peRatio: meta.trailingPE ?? null,
    fiftyTwoWeekHigh: meta.fiftyTwoWeekHigh,
    fiftyTwoWeekLow: meta.fiftyTwoWeekLow,
    currency: meta.currency ?? "USD",
    exchange: meta.exchangeName ?? "",
    exchangeName: meta.fullExchangeName ?? meta.exchangeName ?? "",
    marketState,
    instrumentType: meta.instrumentType ?? null,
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

function barsFromChartResponse(input: {
  data: YahooChartResponse;
  symbol: string;
  interval: string;
  range: string;
}): { bars: Bar[]; meta: BarMeta } {
  if (input.data.chart.error) {
    throw new Error(
      `Yahoo Finance error for ${input.symbol}: ${input.data.chart.error.description}`
    );
  }
  if (!input.data.chart.result || input.data.chart.result.length === 0) {
    throw new Error(`No chart data returned for symbol: ${input.symbol}`);
  }

  const result = input.data.chart.result[0];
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
      interval: meta.dataGranularity ?? input.interval,
      range: meta.range ?? input.range,
    },
  };
}

export async function getBars(
  symbol: string,
  interval: string,
  range: string
): Promise<{ bars: Bar[]; meta: BarMeta }> {
  const data = await fetchChart(symbol, interval, range);
  return barsFromChartResponse({ data, symbol, interval, range });
}

export async function getBarsForPeriod(
  symbol: string,
  interval: string,
  period1: number,
  period2: number
): Promise<{ bars: Bar[]; meta: BarMeta }> {
  const data = await fetchChartForPeriod(symbol, interval, period1, period2);
  return barsFromChartResponse({ data, symbol, interval, range: `${period1}:${period2}` });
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

function rawYahooNumber(value: { raw?: number } | number | undefined): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const raw = value?.raw;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
}

function mapScreenerQuotes(quotes: YahooScreenerQuote[]): MostActiveSymbol[] {
  return quotes
    .filter((quote) => quote.symbol)
    .map((quote) => ({
      symbol: quote.symbol!,
      shortName: quote.shortName ?? quote.symbol!,
      exchange: quote.exchange ?? "",
      quoteType: quote.quoteType ?? "EQUITY",
      volume: rawYahooNumber(quote.regularMarketVolume),
      regularMarketPrice: rawYahooNumber(quote.regularMarketPrice),
      regularMarketChange: rawYahooNumber(quote.regularMarketChange),
      regularMarketChangePercent: rawYahooNumber(quote.regularMarketChangePercent),
      averageDailyVolume3Month: rawYahooNumber(quote.averageDailyVolume3Month),
      currency: quote.currency ?? "",
    }));
}

export async function getMostActiveSymbols(limit = 50): Promise<MostActiveSymbol[]> {
  const count = Math.max(1, Math.min(limit, 100));
  const path = `/v1/finance/screener/predefined/saved?scrIds=most_actives_ca&count=${count}&region=CA&lang=en-CA`;
  const res = await fetchWithFallback(path);
  const data = (await res.json()) as YahooScreenerResponse;

  if (data.finance?.error) {
    throw new Error(
      `Yahoo Finance screener error: ${data.finance.error.description ?? data.finance.error.code ?? "unknown error"}`,
    );
  }

  return mapScreenerQuotes(data.finance?.result?.[0]?.quotes ?? []);
}

/**
 * Fetch Canadian top day-gainers (intraday %, descending) from the Yahoo
 * Finance predefined screener. Mirrors {@link getMostActiveSymbols} but uses
 * `scrIds=day_gainers_ca` instead.
 */
export async function getDayGainersSymbols(limit = 50): Promise<MostActiveSymbol[]> {
  const count = Math.max(1, Math.min(limit, 100));
  const path = `/v1/finance/screener/predefined/saved?scrIds=day_gainers_ca&count=${count}&region=CA&lang=en-CA`;
  const res = await fetchWithFallback(path);
  const data = (await res.json()) as YahooScreenerResponse;

  if (data.finance?.error) {
    throw new Error(
      `Yahoo Finance screener error: ${data.finance.error.description ?? data.finance.error.code ?? "unknown error"}`,
    );
  }

  return mapScreenerQuotes(data.finance?.result?.[0]?.quotes ?? []);
}

/**
 * Yahoo Finance custom screener (POST/GET `/v1/finance/screener`). Unlike
 * the predefined screens, this endpoint accepts a JSON `query` payload with
 * comparison operands (GT/LT/BETWEEN, etc.) on numeric fields like
 * `regularMarketPrice.fmt`. Use this when you need server-side filtering
 * (price range, market cap floor, etc.) that the predefined screens cannot
 * express.
 */
export type ScreenerSortField =
  | "dayvolume"
  | "percentchange"
  | "intradaymarketcap"
  | "marketcap"
  | "ytdreturn"
  | "last"
  | "changepercent"
  | "change"
  | "volume";

export type ScreenerSortType = "DESC" | "ASC";

export type ScreenSymbolsOptions = {
  /**
   * Region for the predefined screener preset. Only `"CA"` is wired up
   * today (the only Canadian preset Yahoo exposes). Other regions fall
   * back to `getMostActiveSymbols` semantics with no client-side effect.
   */
  region?: string;
  /**
   * Locale hint forwarded to the predefined screener (e.g. `"en-CA"`).
   * Yahoo currently ignores it on the predefined endpoint; retained for
   * parity with the upstream API contract.
   */
  lang?: string;
  /**
   * Field used to order the returned quotes. The default `"dayvolume"`
   * is honoured natively by the predefined endpoint; other fields are
   * applied client-side on top of the predefined result set.
   */
  sortField?: ScreenerSortField;
  /** Sort direction. Applied client-side unless `sortField` is `"dayvolume"` and the underlying preset already returns DESC order. */
  sortType?: ScreenerSortType;
  /**
   * Maximum number of quotes to return. The predefined endpoint caps
   * the upper bound at 100 (the largest predefined screen size); larger
   * values are clamped. Anything below 1 is treated as 1.
   */
  count?: number;
  /**
   * Inclusive lower bound on `regularMarketPrice`. Applied as a
   * client-side post-filter on the predefined result set.
   */
  priceMin?: number;
  /**
   * Inclusive upper bound on `regularMarketPrice`. Applied as a
   * client-side post-filter on the predefined result set.
   */
  priceMax?: number;
};

export async function screenSymbols(options: ScreenSymbolsOptions = {}): Promise<MostActiveSymbol[]> {
  const sortField = options.sortField ?? "dayvolume";
  const sortType: ScreenerSortType = options.sortType ?? "DESC";
  // Predefined screens (most_actives_ca etc.) cap at 100. Fetch the full
  // universe once and apply sort + price filters client-side so we can
  // return the requested count even when the upstream preset is smaller.
  const fetchCount = Math.max(1, Math.min(options.count ?? 50, 100));
  const count = Math.max(1, Math.min(options.count ?? 50, 250));

  // Yahoo's anonymous accessible screener surface today is the
  // `/predefined/saved` endpoint; the custom `/v1/finance/screener`
  // route requires Yahoo session/crumb auth we cannot mint server-side.
  // Anchor on the Canadian most-actives preset (sorted by dayvolume DESC)
  // and apply any extra sorting/filtering client-side.
  const presets: Record<string, string> = {
    CA: "most_actives_ca",
  };
  const region = options.region ?? "CA";
  const lang = options.lang ?? (region === "CA" ? "en-CA" : "en-US");
  const scrIds = presets[region] ?? "most_actives_ca";

  const params = new URLSearchParams({
    scrIds,
    count: String(fetchCount),
    region,
    lang,
  });

  const path = `/v1/finance/screener/predefined/saved?${params.toString()}`;
  const res = await fetchWithFallback(path);
  const data = (await res.json()) as YahooScreenerResponse;

  if (data.finance?.error) {
    throw new Error(
      `Yahoo Finance screener error: ${data.finance.error.description ?? data.finance.error.code ?? "unknown error"}`,
    );
  }

  const quotes = mapScreenerQuotes(data.finance?.result?.[0]?.quotes ?? []);

  const filtered = quotes.filter((q) => {
    if (typeof options.priceMin === "number" && Number.isFinite(options.priceMin)
        && q.regularMarketPrice < options.priceMin) {
      return false;
    }
    if (typeof options.priceMax === "number" && Number.isFinite(options.priceMax)
        && q.regularMarketPrice >= options.priceMax) {
      return false;
    }
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    const cmp = compareBySortField(a, b, sortField);
    return sortType === "ASC" ? cmp : -cmp;
  });

  return sorted.slice(0, count);
}

function compareBySortField(a: MostActiveSymbol, b: MostActiveSymbol, field: ScreenerSortField): number {
  switch (field) {
    case "dayvolume":
    case "volume":
      return a.volume - b.volume;
    case "percentchange":
    case "changepercent":
      return a.regularMarketChangePercent - b.regularMarketChangePercent;
    case "change":
      return a.regularMarketChange - b.regularMarketChange;
    case "last":
      return a.regularMarketPrice - b.regularMarketPrice;
    case "intradaymarketcap":
    case "marketcap":
    case "ytdreturn":
    default:
      // Fall back to a stable, documented order (current preset's order).
      return 0;
  }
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
  if (!meta) {
    // Without meta we can't even anchor a timezone — fall back to a safe
    // "closed" answer rather than fabricating a state from nothing.
    return {
      isOpen: false,
      state: "CLOSED",
      timezone: "America/New_York",
      currentTime: new Date().toISOString(),
    };
  }
  const marketState = computeMarketState(meta);
  const timezone =
    meta.exchangeTimezoneName ?? meta.timezone ?? "America/New_York";

  return {
    isOpen: marketState === "REGULAR",
    state: marketState,
    timezone,
    currentTime: new Date().toISOString(),
  };
}

const COMPANY_NAME_STOP_WORDS = new Set([
  "adr",
  "class",
  "co",
  "com",
  "common",
  "company",
  "corp",
  "corporation",
  "etf",
  "holding",
  "holdings",
  "inc",
  "incorporated",
  "limited",
  "ltd",
  "new",
  "ordinary",
  "plc",
  "shares",
  "stock",
  "the",
  "trust",
]);

function normalizeNewsText(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function getCompanyNameCandidates(symbol: string, quote: Quote | null): string[] {
  if (!quote) return [];

  const normalizedSymbol = symbol.toUpperCase();
  return [quote.longName, quote.shortName]
    .map((name) => name?.trim())
    .filter((name): name is string => Boolean(name) && name.toUpperCase() !== normalizedSymbol);
}

function getCompanyMatchTokens(names: string[]): string[] {
  const tokens = new Set<string>();

  for (const name of names) {
    for (const token of normalizeNewsText(name).split(" ")) {
      if (token.length < 3 || COMPANY_NAME_STOP_WORDS.has(token)) continue;
      tokens.add(token);
    }
  }

  return [...tokens];
}

function mapNewsItem(item: NonNullable<YahooSearchResponse["news"]>[number]): NewsItem {
  return {
    uuid: item.uuid ?? crypto.randomUUID(),
    title: item.title ?? "",
    publisher: item.publisher ?? "",
    link: item.link ?? "",
    publishedAt: item.providerPublishTime
      ? new Date(item.providerPublishTime * 1000).toISOString()
      : new Date().toISOString(),
    thumbnailUrl: item.thumbnail?.resolutions?.[0]?.url ?? null,
  };
}

function isNewsRelatedToSymbol(
  item: NewsItem,
  symbol: string,
  companyTokens: string[],
): boolean {
  const text = normalizeNewsText(`${item.title} ${item.link}`);
  const words = new Set(text.split(" "));
  const normalizedSymbol = normalizeNewsText(symbol);

  if (normalizedSymbol.length >= 3 && words.has(normalizedSymbol)) {
    return true;
  }

  return companyTokens.some((token) => words.has(token));
}

export async function getNews(symbol: string, limit = 10): Promise<NewsItem[]> {
  const safeLimit = Math.max(1, Math.min(limit, 50));
  const candidateLimit = Math.min(50, Math.max(safeLimit, safeLimit * 3));

  let quote: Quote | null = null;
  try {
    quote = await getQuote(symbol);
  } catch {
    // Fall back to a ticker-only search if quote metadata is unavailable.
  }

  const companyNames = getCompanyNameCandidates(symbol, quote);
  const companyTokens = getCompanyMatchTokens(companyNames);
  const query = companyNames[0] ? `${companyNames[0]} stock` : symbol;
  const encoded = encodeURIComponent(query);
  const path = `/v1/finance/search?q=${encoded}&quotesCount=0&newsCount=${candidateLimit}&listsCount=0&enableFuzzyQuery=false&region=US&lang=en-US`;

  const res = await fetchWithFallback(path);
  const data = (await res.json()) as YahooSearchResponse;

  if (!Array.isArray(data.news)) return [];

  const candidates = data.news.filter((n) => n.title && n.link).map(mapNewsItem);

  if (companyTokens.length === 0) {
    return candidates.slice(0, safeLimit);
  }

  return candidates
    .filter((item) => isNewsRelatedToSymbol(item, symbol, companyTokens))
    .slice(0, safeLimit);
}
