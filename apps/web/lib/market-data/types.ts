// ─────────────────────────────────────────────────────
// Shared TypeScript types for market data
// ─────────────────────────────────────────────────────

export type MarketState =
  | "REGULAR"
  | "PRE"
  | "PREPRE"
  | "POST"
  | "POSTPOST"
  | "CLOSED"
  | "HALTED";

export interface Quote {
  symbol: string;
  shortName: string;
  longName: string;
  price: number;
  previousClose: number;
  change: number;
  changePercent: number;
  open: number;
  high: number;
  low: number;
  volume: number;
  bidPrice?: number | null;
  askPrice?: number | null;
  avgVolume?: number;
  marketCap?: number;
  peRatio?: number | null;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  currency: string;
  exchange: string;
  exchangeName: string;
  marketState: MarketState;
  instrumentType?: string | null;
  preMarketPrice?: number | null;
  preMarketChange?: number | null;
  preMarketChangePercent?: number | null;
  postMarketPrice?: number | null;
  postMarketChange?: number | null;
  postMarketChangePercent?: number | null;
  updatedAt: string; // ISO date string
}

export interface Bar {
  time: number; // Unix timestamp in seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface BarMeta {
  symbol: string;
  currency: string;
  exchange: string;
  interval: string;
  range: string;
}

export interface SearchResult {
  symbol: string;
  shortName: string;
  longName: string;
  exchange: string;
  exchangeDisplay: string;
  quoteType: string;
  score: number;
}

export interface MostActiveSymbol {
  symbol: string;
  shortName: string;
  exchange: string;
  quoteType: string;
  volume: number;
  regularMarketPrice: number;
  regularMarketChange: number;
  regularMarketChangePercent: number;
  averageDailyVolume3Month: number;
  currency: string;
}

export interface MarketClock {
  isOpen: boolean;
  state: string;
  timezone: string;
  currentTime: string;
}

export interface NewsItem {
  uuid: string;
  title: string;
  publisher: string;
  link: string;
  publishedAt: string;
  thumbnailUrl?: string | null;
}

// ─────────────────────────────────────────────────────
// Watchlist types (used by client components)
// ─────────────────────────────────────────────────────

/** A single enriched item inside a watchlist detail response. */
export interface WatchlistDetailItem {
  id: string;
  symbol: string;
  addedAt: string;
  quote: Quote | null;
}

/**
 * Full watchlist with enriched items (returned by GET /api/v1/watchlists/:id).
 * Each item carries a live Quote when available.
 */
export interface WatchlistDetail {
  id: string;
  name: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
  items: WatchlistDetailItem[];
}

/**
 * Lightweight watchlist summary (returned by GET /api/v1/watchlists).
 * Contains only metadata and an item count — no individual items.
 */
export interface WatchlistSummary {
  id: string;
  name: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
  /** Total number of symbols in the watchlist. */
  symbolCount: number;
}
