import { auth } from "@/auth";
import { NextResponse } from "next/server";
import { marketDataService } from "@/lib/market-data/market-data-service";
import { checkPriceAlertsForQuotes } from "@/lib/services/price-alerts";
import { SymbolSchema } from "@/lib/validations/common";

// GET /api/v1/market/stream?symbols=AAPL,MSFT,...
// Server-Sent Events — streams live quote updates every 15 seconds
export async function GET(request: Request) {
  // Auth must be checked BEFORE creating the stream
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const symbolsParam = searchParams.get("symbols") ?? "";

  const symbols = symbolsParam
    .split(",")
    .map((s) => SymbolSchema.safeParse(s))
    .filter((result) => result.success)
    .map((result) => result.data)
    .filter(Boolean)
    .slice(0, 50);

  if (symbols.length === 0) {
    return NextResponse.json(
      { error: "symbols query parameter is required" },
      { status: 400 }
    );
  }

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

      // Send initial quotes immediately so the client doesn't wait 15s
      try {
        const initialQuotes = await marketDataService.getQuotes(symbols);
        for (const quote of initialQuotes) {
          send(`data: ${JSON.stringify({ type: "quote", data: quote })}\n\n`);
        }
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
          for (const quote of quotes) {
            send(`data: ${JSON.stringify({ type: "quote", data: quote })}\n\n`);
          }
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
      }, 15_000);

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
