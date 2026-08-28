import {
  experimental_upgradeWebSocket,
  type WebSocketData,
} from "@vercel/functions";
import { auth } from "@/auth";
import { NextResponse } from "next/server";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { checkPriceAlertsForQuotes } from "@/lib/services/price-alerts";
import { SymbolSchema } from "@/lib/validations/common";

export const runtime = "nodejs";
export const maxDuration = 300;

const QUOTE_POLL_INTERVAL_MS = 15_000;
const MAX_SYMBOLS_PER_STREAM = 50;

type MarketStreamMessage =
  | { type: "quote"; data: unknown }
  | { type: "alert"; data: unknown }
  | { type: "pong"; data: { timestamp: string } };

function parseSymbols(request: Request): string[] {
  const { searchParams } = new URL(request.url);
  const symbolsParam = searchParams.get("symbols") ?? "";

  return symbolsParam
    .split(",")
    .map((symbol) => SymbolSchema.safeParse(symbol))
    .filter((result) => result.success)
    .map((result) => result.data)
    .slice(0, MAX_SYMBOLS_PER_STREAM);
}

function serializeMessage(message: MarketStreamMessage): string {
  return JSON.stringify(message);
}

// GET /api/v1/market/ws?symbols=AAPL,MSFT,...
// Vercel WebSocket route for live market quote updates.
// Source: https://vercel.com/docs/functions/websockets#next.js
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const symbols = parseSymbols(request);
  if (symbols.length === 0) {
    return NextResponse.json(
      { error: "symbols query parameter is required" },
      { status: 400 },
    );
  }

  return experimental_upgradeWebSocket((ws) => {
    let closed = false;
    let intervalId: ReturnType<typeof setInterval> | null = null;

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
      }
    });

    ws.on("close", cleanup);
    ws.on("error", cleanup);

    void pollQuotes();
    intervalId = setInterval(() => void pollQuotes(), QUOTE_POLL_INTERVAL_MS);
  });
}
