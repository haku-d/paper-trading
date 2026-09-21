import {
  experimental_upgradeWebSocket,
  type WebSocketData,
} from "@vercel/functions";
import { auth } from "@/auth";
import { NextResponse } from "next/server";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { BarAggregator, getIntervalSeconds } from "@/lib/market-data/bar-aggregator";
import { checkPriceAlertsForQuotes } from "@/lib/services/price-alerts";
import { SymbolSchema } from "@/lib/validations/common";

export const runtime = "nodejs";
export const maxDuration = 300;

const QUOTE_POLL_INTERVAL_MS = 15_000;
const MAX_SYMBOLS_PER_STREAM = 50;

type MarketStreamMessage =
  | { type: "quote"; data: unknown }
  | { type: "bar"; data: { symbol: string; interval: string; bar: unknown; isNew: boolean } }
  | { type: "alert"; data: unknown }
  | { type: "pong"; data: { timestamp: string } };

type MarketStreamClientMessage = {
  type?: "subscribe";
  symbols?: unknown;
  intervals?: unknown;
  subscribe?: unknown;
} | null;

function parseSymbolValues(values: unknown): string[] {
  const rawSymbols = Array.isArray(values)
    ? values
    : typeof values === "string"
      ? values.split(",")
      : [];

  return Array.from(
    new Set(
      rawSymbols
        .map((symbol) => SymbolSchema.safeParse(symbol))
        .filter((result) => result.success)
        .map((result) => result.data),
    ),
  ).slice(0, MAX_SYMBOLS_PER_STREAM);
}

function parseIntervalValues(values: unknown): string[] {
  const raw = Array.isArray(values)
    ? values
    : typeof values === "string"
      ? values.split(",")
      : [];
  return Array.from(
    new Set(
      raw
        .map((interval) => (typeof interval === "string" ? interval.trim() : ""))
        .filter((interval) => interval.length > 0 && getIntervalSeconds(interval) !== null),
    ),
  );
}

function parseSymbols(request: Request): string[] {
  const { searchParams } = new URL(request.url);
  return parseSymbolValues(searchParams.get("symbols") ?? "");
}

function parseIntervalsFromRequest(request: Request): string[] {
  const { searchParams } = new URL(request.url);
  return parseIntervalValues(searchParams.get("intervals") ?? "");
}

type SubscribeParseResult = { symbols: string[]; intervals: string[] } | null;

function parseSubscribeMessage(message: string): SubscribeParseResult {
  try {
    const payload = JSON.parse(message) as MarketStreamClientMessage;
    if (!payload || typeof payload !== "object") return null;

    const symbols = parseSymbolValues(payload.symbols ?? payload.subscribe);
    if (symbols.length === 0) return null;
    const intervals = parseIntervalValues(payload.intervals);
    return { symbols, intervals };
  } catch {
    return null;
  }
}

function serializeMessage(message: MarketStreamMessage): string {
  return JSON.stringify(message);
}

// GET /api/v1/market/ws?symbols=AAPL,MSFT,...
// Vercel WebSocket route for live market quote + aggregated bar updates.
// Source: https://vercel.com/docs/functions/websockets#next.js
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const initialSymbols = parseSymbols(request);
  if (initialSymbols.length === 0) {
    return NextResponse.json(
      { error: "symbols query parameter is required" },
      { status: 400 },
    );
  }

  return experimental_upgradeWebSocket((ws) => {
    let closed = false;
    let symbols = initialSymbols;
    let intervals = parseIntervalsFromRequest(request);
    const aggregators = new Map<string, BarAggregator>();
    let intervalId: ReturnType<typeof setInterval> | null = null;

    const getAggregator = (interval: string): BarAggregator | null => {
      let aggregator = aggregators.get(interval);
      if (!aggregator) {
        const seconds = getIntervalSeconds(interval);
        if (!seconds) return null;
        aggregator = new BarAggregator(interval);
        aggregators.set(interval, aggregator);
      }
      return aggregator;
    };

    const send = (message: MarketStreamMessage) => {
      if (closed) return;

      try {
        ws.send(serializeMessage(message));
      } catch {
        closed = true;
      }
    };

    const pollQuotes = async () => {
      if (closed) return;

      try {
        const quotes = await marketDataService.getQuotes(symbols);

        for (const quote of quotes) {
          send({ type: "quote", data: quote });

          if (intervals.length > 0) {
            for (const interval of intervals) {
              const aggregator = getAggregator(interval);
              if (!aggregator) continue;
              const update = aggregator.applyQuote(quote);
              if (update) {
                send({
                  type: "bar",
                  data: {
                    symbol: update.symbol,
                    interval: update.interval,
                    bar: update.bar,
                    isNew: update.isNew,
                  },
                });
              }
            }
          }
        }

        const alerts = await checkPriceAlertsForQuotes(session.user.id, quotes);
        for (const alert of alerts) {
          send({ type: "alert", data: alert });
        }
      } catch (err) {
        console.warn("[market/ws] Quote polling failed:", err);
      }
    };

    const cleanup = () => {
      closed = true;
      if (intervalId) {
        clearInterval(intervalId);
        intervalId = null;
      }
    };

    ws.on("message", (data: WebSocketData) => {
      const message = typeof data === "string" ? data : data.toString();
      if (message === "ping") {
        send({ type: "pong", data: { timestamp: new Date().toISOString() } });
        return;
      }

      const parsed = parseSubscribeMessage(message);
      if (parsed) {
        const symbolsChanged =
          parsed.symbols.length !== symbols.length ||
          parsed.symbols.some((symbol, index) => symbols[index] !== symbol);
        const intervalsChanged =
          parsed.intervals.length !== intervals.length ||
          parsed.intervals.some((interval, index) => intervals[index] !== interval);

        symbols = parsed.symbols;
        intervals = parsed.intervals;

        if (intervalsChanged) {
          // Drop aggregators whose interval is no longer subscribed and reset
          // any symbol state we're keeping around — simpler than tracking a
          // per-(symbol, interval) map and the cost is one lost bar at most.
          for (const interval of Array.from(aggregators.keys())) {
            if (!intervals.includes(interval)) {
              aggregators.delete(interval);
            }
          }
        }

        if (symbolsChanged || intervalsChanged) {
          void pollQuotes();
        }
      }
    });

    ws.on("close", cleanup);
    ws.on("error", cleanup);

    void pollQuotes();
    intervalId = setInterval(() => void pollQuotes(), QUOTE_POLL_INTERVAL_MS);
  });
}