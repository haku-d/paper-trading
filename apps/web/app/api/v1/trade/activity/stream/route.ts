import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import {
  getTradeActivityFeed,
  subscribeToTradeActivity,
  type TradeActivityEvent,
} from "@/lib/trade-activity/events";

export const runtime = "nodejs";

const HEARTBEAT_MS = 25_000;
const RECONCILE_MS = 1_000;

function createActivityWhere(userId: string, accountId: string | null | undefined) {
  return {
    userId,
    ...(accountId ? { OR: [{ accountId }, { accountId: null }] } : {}),
  };
}

function getEventVersion(event: TradeActivityEvent) {
  return JSON.stringify({
    generatedAt: event.generatedAt,
    recommendation: event.recommendation,
    qualityPassed: event.qualityPassed,
    qualityReasons: event.qualityReasons,
    score: event.score,
    summary: event.summary,
    scannerLines: event.scannerLines,
    setupLines: event.setupLines,
    riskLines: event.riskLines,
    warnings: event.warnings,
  });
}

export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const account = await resolveAccount(requestAuth, request);
  const where = createActivityWhere(requestAuth.userId, account?.id);
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (eventName: string, payload: unknown) => {
        try {
          controller.enqueue(
            encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`),
          );
        } catch {
          // The client may have disconnected while an event was being sent.
        }
      };

      const sendDecision = (event: TradeActivityEvent) => {
        if (account?.id && event.accountId !== account.id && event.accountId !== null) return;
        send("decision", event);
      };

      const eventVersions = new Map<string, string>();

      const sendNewDecision = (event: TradeActivityEvent) => {
        const version = getEventVersion(event);
        if (eventVersions.get(event.id) === version) return;
        eventVersions.set(event.id, version);
        sendDecision(event);
      };

      const unsubscribe = subscribeToTradeActivity(requestAuth.userId, sendNewDecision);
      const heartbeatId = setInterval(() => send("heartbeat", { at: new Date().toISOString() }), HEARTBEAT_MS);
      const reconcileId = setInterval(() => {
        getTradeActivityFeed(where, 100)
          .then((feed) => {
            send("summary", feed.summary);
            for (const event of feed.events) sendNewDecision(event);
          })
          .catch((error) => console.warn("[trade/activity/stream] Reconcile failed:", error));
      }, RECONCILE_MS);

      const cleanup = () => {
        unsubscribe();
        clearInterval(heartbeatId);
        clearInterval(reconcileId);
        try {
          controller.close();
        } catch {
          // Stream is already closed.
        }
      };

      request.signal.addEventListener("abort", cleanup);

      try {
        const snapshot = await getTradeActivityFeed(where, 100);
        for (const event of snapshot.events) {
          eventVersions.set(event.id, getEventVersion(event));
        }
        send("snapshot", snapshot);
      } catch (error) {
        console.warn("[trade/activity/stream] Initial snapshot failed:", error);
        send("error", { error: "Failed to load initial activity" });
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
