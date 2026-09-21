import { type Bar, type Quote } from "./types";

// ─────────────────────────────────────────────────────
// Server-side bar aggregation for the market stream.
//
// Converts a stream of Quote ticks into rolling Bar
// updates per interval, mirroring the client-side
// `applyQuoteToBars` logic so the chart can be driven
// directly from the websocket instead of re-aggregating
// in every browser tab.
// ─────────────────────────────────────────────────────

export type BarUpdate = {
  symbol: string;
  interval: string;
  bar: Bar;
  /** True when the update represents a newly-opened interval. */
  isNew: boolean;
};

export class BarAggregator {
  private readonly intervalSeconds: number;
  private readonly state = new Map<string, Bar>();

  constructor(interval: string) {
    const seconds = getIntervalSeconds(interval);
    if (seconds === null) {
      throw new Error(`Unsupported bar interval: ${interval}`);
    }
    this.intervalSeconds = seconds;
  }

  /** Apply a quote to the per-symbol rolling bar. Returns an update when the
   *  bar's state changed; `null` when the quote was out-of-order or invalid. */
  applyQuote(quote: Quote): BarUpdate | null {
    if (!Number.isFinite(quote.price)) return null;

    const symbol = quote.symbol.toUpperCase();
    const quoteTime = getQuoteTimeSeconds(quote);
    const barTime = Math.floor(quoteTime / this.intervalSeconds) * this.intervalSeconds;
    const previous = this.state.get(symbol);
    const volume = Number.isFinite(quote.volume) ? quote.volume : 0;

    if (!previous) {
      const seeded: Bar = {
        time: barTime,
        open: quote.price,
        high: quote.price,
        low: quote.price,
        close: quote.price,
        volume,
      };
      this.state.set(symbol, seeded);
      return {
        symbol,
        interval: this.intervalLabel,
        bar: seeded,
        isNew: true,
      };
    }

    if (barTime === previous.time) {
      const updated: Bar = {
        time: previous.time,
        open: previous.open,
        high: Math.max(previous.high, quote.price),
        low: Math.min(previous.low, quote.price),
        close: quote.price,
        volume: Math.max(previous.volume, volume),
      };
      this.state.set(symbol, updated);
      return {
        symbol,
        interval: this.intervalLabel,
        bar: updated,
        isNew: false,
      };
    }

    if (barTime > previous.time) {
      const rolled: Bar = {
        time: barTime,
        open: previous.close,
        high: Math.max(previous.close, quote.price),
        low: Math.min(previous.close, quote.price),
        close: quote.price,
        volume,
      };
      this.state.set(symbol, rolled);
      return {
        symbol,
        interval: this.intervalLabel,
        bar: rolled,
        isNew: true,
      };
    }

    // Quote timestamp is older than the current bar — out-of-order, skip.
    return null;
  }

  /** Clear aggregation state for one symbol, or all symbols when omitted. */
  reset(symbol?: string): void {
    if (symbol) {
      this.state.delete(symbol.toUpperCase());
    } else {
      this.state.clear();
    }
  }

  private get intervalLabel(): string {
    return BarAggregator.intervalSecondsToLabel(this.intervalSeconds);
  }

  private static intervalSecondsToLabel(seconds: number): string {
    switch (seconds) {
      case 60:
        return "1m";
      case 120:
        return "2m";
      case 300:
        return "5m";
      case 900:
        return "15m";
      case 1800:
        return "30m";
      case 3600:
        return "1h";
      case 5400:
        return "90m";
      case 86400:
        return "1d";
      default:
        return `${seconds}s`;
    }
  }
}

// ─────────────────────────────────────────────────────
// Pure helpers — exported so server routes and tests can
// share the same interval / timestamp math.
// ─────────────────────────────────────────────────────

export function getIntervalSeconds(interval: string): number | null {
  switch (interval) {
    case "1m":
      return 60;
    case "2m":
      return 120;
    case "5m":
      return 300;
    case "15m":
      return 900;
    case "30m":
      return 1800;
    case "60m":
    case "1h":
      return 3600;
    case "90m":
      return 5400;
    case "1d":
      return 86400;
    default:
      return null;
  }
}

export function getQuoteTimeSeconds(quote: Quote): number {
  const parsed = Date.parse(quote.updatedAt);
  return Number.isFinite(parsed)
    ? Math.floor(parsed / 1000)
    : Math.floor(Date.now() / 1000);
}