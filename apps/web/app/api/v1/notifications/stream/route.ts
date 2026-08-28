import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { checkOpenPriceAlertsForUser } from "@/lib/services/price-alerts";
import { NextResponse } from "next/server";

const POLL_MS = 15_000;
const LOOKBACK_MS = 5 * 60_000;

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const encoder = new TextEncoder();
  const userId = session.user.id;
  let lastSeen = new Date(Date.now() - LOOKBACK_MS);

  const stream = new ReadableStream({
    async start(controller) {
      const send = (payload: unknown) => {
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(payload)}\n\n`),
          );
        } catch {
          // closed stream
        }
      };

      const poll = async () => {
        const since = lastSeen;
        lastSeen = new Date();

        await checkOpenPriceAlertsForUser(userId);

        const [alerts, fills] = await Promise.all([
          prisma.priceAlert.findMany({
            where: {
              userId,
              triggered: true,
              triggeredAt: { gt: since },
            },
            select: {
              id: true,
              symbol: true,
              condition: true,
              threshold: true,
              note: true,
              triggeredAt: true,
            },
          }),
          prisma.order.findMany({
            where: {
              account: { userId },
              status: "FILLED",
              filledAt: { gt: since },
            },
            select: {
              id: true,
              symbol: true,
              side: true,
              qty: true,
              filledQty: true,
              filledAvgPrice: true,
              filledAt: true,
            },
          }),
        ]);

        for (const alert of alerts) {
          send({ type: "alert", data: alert });
        }
        for (const fill of fills) {
          send({ type: "order_fill", data: fill });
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

      await poll().catch((err) =>
        console.warn("[notifications/stream] Initial poll failed:", err),
      );

      const intervalId = setInterval(() => {
        if (request.signal.aborted) {
          cleanup();
          return;
        }
        poll().catch((err) =>
          console.warn("[notifications/stream] Poll failed:", err),
        );
      }, POLL_MS);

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
