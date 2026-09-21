import { auth } from "@/auth";
import { NextResponse } from "next/server";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { BarAggregator, getIntervalSeconds } from "@/lib/market-data/bar-aggregator";
import { checkPriceAlertsForQuotes } from "@/lib/services/price-alerts";
import { SymbolSchema } from "@/lib/validations/common";

const QUOTE_POLL_INTERVAL_MS = 15_000;
const MAX_SYMBOLS_PER_STREAM = 50;

function parseSymbols(request: Request): string[] {
  const { searchParams } = new URL(request.url);
  return Array.from(
    new Set(
      (searchParams.get("symbols") ?? "")
        .split(",")
        .map((symbol) => SymbolSchema.safeParse(symbol))
        .filter((result) => result.success)
        .map((result) => result.data),
    ),
  ).slice(0, MAX_SYMBOLS_PER_STREAM);
}

function parseIntervals(request: Request): string[] {
  const { searchParams } = new URL(request.url);
  return Array.from(
    new Set(
      (searchParams.get("intervals") ?? "")
        .split(",")
        .map((interval) => interval.trim())
        .filter((interval) => interval.length > 0 && getIntervalSeconds(interval) !== null),
    ),
  );
}

// GET /api/v1/market/stream?symbols=AAPL,MSFT,...&intervals=1m,5m
// Server-Sent Events — streams live quote updates every 15 seconds and,
// when `intervals` is provided, aggregated bar updates per interval.
export async function GET(request: Request) {
  // Auth must be checked BEFORE creating the stream
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const symbols = parseSymbols(request);

  if (symbols.length === 0) {
    return NextResponse.json(
      { error: "symbols query parameter is required" },
      { status: 400 }
    );
  }

  const intervals = parseIntervals(request);
  const aggregators = new Map<string, BarAggregator>();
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

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (data: string) => {
        try {
          controller.enqueue(encoder.encode(data));
        } catch {
          // controller may already be closed
        }
      };

      const cleanup = () => {
        clearInterval(intervalId);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      const emitQuotesAndBars = (quotes: Awaited<ReturnType<typeof marketDataService.getQuotes>>) => {
        for (const quote of quotes) {
          send(`data: ${JSON.stringify({ type: "quote", data: quote })}\n\n`);
          if (intervals.length > 0) {
            for (const interval of intervals) {
              const aggregator = getAggregator(interval);
              if (!aggregator) continue;
              const update = aggregator.applyQuote(quote);
              if (update) {
                send(
                  `data: ${JSON.stringify({
                    type: "bar",
                    data: {
                      symbol: update.symbol,
                      interval: update.interval,
                      bar: update.bar,
                      isNew: update.isNew,
                    },
                  })}\n\n`,
                );
              }
            }
          }
        }
      };

      // Send initial quotes immediately so the client doesn't wait 15s
      try {
        const initialQuotes = await marketDataService.getQuotes(symbols);
        emitQuotesAndBars(initialQuotes);
        const alerts = await checkPriceAlertsForQuotes(
          session.user.id,
          initialQuotes,
        );
        for (const alert of alerts) {
          send(`data: ${JSON.stringify({ type: "alert", data: alert })}\n\n`);
        }
      } catch (err) {
        console.warn("[SSE] Initial quote fetch failed:", err);
      }

      // Poll every 15 seconds
      const intervalId = setInterval(async () => {
        if (request.signal.aborted) {
          cleanup();
          return;
        }

        try {
          const quotes = await marketDataService.getQuotes(symbols);
          emitQuotesAndBars(quotes);
          const alerts = await checkPriceAlertsForQuotes(
            session.user.id,
            quotes,
          );
          for (const alert of alerts) {
            send(`data: ${JSON.stringify({ type: "alert", data: alert })}\n\n`);
          }
        } catch (err) {
          console.warn("[SSE] Polling quote fetch failed:", err);
        }
      }, QUOTE_POLL_INTERVAL_MS);

      // Clean up when the client disconnects
      request.signal.addEventListener("abort", cleanup);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}