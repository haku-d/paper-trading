// POST /api/webhooks/snaptrade
// SnapTrade signs requests with HMAC-SHA256: header "Signature" = HMAC(consumerKey, rawBody)

import { NextResponse } from "next/server";
import { createHash, createHmac } from "crypto";
import { prisma } from "@/lib/db";
import { snapTradeService } from "@/lib/services/snaptrade";
import { rateLimit, requestRateLimitKey } from "@/lib/rate-limit";
import {
  markProviderExecutionEventProcessed,
  recordProviderExecutionEvent,
} from "@/lib/trading-engine/durable-jobs";

function verifySignature(rawBody: string, signature: string): boolean {
  const expected = createHmac("sha256", process.env.SNAPTRADE_CONSUMER_KEY!)
    .update(rawBody)
    .digest("base64");
  return expected === signature;
}

export async function POST(request: Request) {
  const limited = rateLimit(requestRateLimitKey(request, "webhooks:snaptrade"), {
    limit: 120,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const rawBody = await request.text();
  const signature = request.headers.get("Signature") ?? "";

  if (process.env.SNAPTRADE_CONSUMER_KEY && !verifySignature(rawBody, signature)) {
    console.warn("[SnapTrade Webhook] Invalid signature — request rejected");
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let event: { type: string; [key: string]: unknown };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  console.log(`[SnapTrade Webhook] Event: ${event.type}`);

  try {
    switch (event.type) {
      case "CONNECTION_ADDED":
        await handleConnectionAdded(event);
        break;
      case "CONNECTION_REMOVED":
        await handleConnectionRemoved(event);
        break;
      case "ACCOUNT_HOLDINGS_UPDATED":
        await handleHoldingsUpdated(event);
        break;
      case "ORDER_EXECUTED":
        await handleOrderExecuted(event);
        break;
      default:
        break;
    }
  } catch (err) {
    console.error("[SnapTrade Webhook] Handler error:", err);
    // Return 200 regardless — SnapTrade retries on non-2xx
    return NextResponse.json({ ok: true, warning: "Handler error" });
  }

  return NextResponse.json({ ok: true });
}

// ── Event handlers ─────────────────────────────────────

async function handleConnectionAdded(event: Record<string, unknown>) {
  const snapUserId = event.userId as string;
  const auth = event.authorization as Record<string, unknown>;

  if (!snapUserId || !auth?.id) return;

  const pending = await prisma.snapTradeConnection.findFirst({
    where: { snapTradeUserId: snapUserId },
  });
  if (!pending) {
    console.warn(`[Webhook:CONNECTION_ADDED] No pending record for snapUserId=${snapUserId}`);
    return;
  }

  // Promote pending → active
  await prisma.snapTradeConnection.update({
    where: { id: pending.id },
    data: {
      authorizationId: auth.id as string,
      brokerage: (auth.brokerage_slug as string) ?? "",
      brokerageName: (auth.brokerage_name as string) ?? "",
      status: "active",
    },
  });

  // Create linked accounts
  const accounts = (event.accounts as Array<{
    id: string;
    name: string;
    currency?: string;
  }>) ?? [];

  for (const extAcct of accounts) {
    const existing = await prisma.account.findFirst({
      where: { externalAcctId: extAcct.id },
    });
    if (!existing) {
      await prisma.account.create({
        data: {
          userId: pending.userId,
          mode: "LIVE",
          name: extAcct.name ?? "Live Account",
          currency: extAcct.currency ?? "USD",
          cashBalance: 0,
          initialBalance: 0,
          snapTradeCxnId: pending.id,
          externalAcctId: extAcct.id,
          active: true,
        },
      });
    }
  }

  // Initial sync for all newly linked live accounts
  const liveAccounts = await prisma.account.findMany({
    where: { userId: pending.userId, mode: "LIVE", active: true },
  });
  for (const acct of liveAccounts) {
    snapTradeService.syncAccount(pending.userId, acct.id).catch(console.error);
  }
}

async function handleConnectionRemoved(event: Record<string, unknown>) {
  const authorizationId = event.authorizationId as string;
  if (!authorizationId) return;

  await prisma.snapTradeConnection.updateMany({
    where: { authorizationId },
    data: { status: "removed" },
  });

  const conn = await prisma.snapTradeConnection.findFirst({
    where: { authorizationId },
    include: { accounts: true },
  });
  if (conn) {
    await prisma.account.updateMany({
      where: { snapTradeCxnId: conn.id },
      data: { active: false },
    });
  }
}

async function handleHoldingsUpdated(event: Record<string, unknown>) {
  const userId = event.userId as string;
  const externalAcctId = event.accountId as string;
  if (!userId || !externalAcctId) return;

  const account = await prisma.account.findFirst({
    where: { externalAcctId, mode: "LIVE" },
  });
  if (account) {
    snapTradeService.syncAccount(userId, account.id).catch(console.error);
  }
}

const TERMINAL_ORDER_STATUSES = [
  "FILLED",
  "CANCELED",
  "REJECTED",
  "REPLACED",
  "EXPIRED",
  "DONE_FOR_DAY",
] as const;

function stableEventHash(event: Record<string, unknown>): string {
  return createHash("sha256")
    .update(JSON.stringify(event, Object.keys(event).sort()))
    .digest("hex");
}

function snapTradeProviderEventId(event: Record<string, unknown>): string {
  const explicitId = event.event_id ?? event.eventId ?? event.id;
  if (typeof explicitId === "string" && explicitId.length > 0) return explicitId;

  const brokerageOrderId = typeof event.brokerage_order_id === "string" ? event.brokerage_order_id : "unknown-order";
  const eventType = typeof event.type === "string" ? event.type : "unknown-type";
  return `${eventType}:${brokerageOrderId}:${stableEventHash(event)}`;
}

async function handleOrderExecuted(event: Record<string, unknown>) {
  const brokerageOrderId = event.brokerage_order_id as string;
  const status = event.status as string;
  if (!brokerageOrderId) return;

  const providerEventId = snapTradeProviderEventId(event);
  const providerEvent = await recordProviderExecutionEvent({
    provider: "snaptrade",
    providerEventId,
    eventType: "ORDER_EXECUTED",
    externalOrderId: brokerageOrderId,
    payload: event,
  });
  if (providerEvent.processedAt) return;

  const order = await prisma.order.findFirst({
    where: { externalOrderId: brokerageOrderId, account: { mode: "LIVE" } },
  });
  if (!order) {
    await markProviderExecutionEventProcessed({ provider: "snaptrade", providerEventId });
    return;
  }

  if ((TERMINAL_ORDER_STATUSES as readonly string[]).includes(order.status)) {
    await markProviderExecutionEventProcessed({ provider: "snaptrade", providerEventId });
    return;
  }

  const mappedStatus = mapSnapTradeOrderStatus(status);
  const updated = await prisma.order.updateMany({
    where: {
      id: order.id,
      account: { mode: "LIVE" },
      status: { notIn: [...TERMINAL_ORDER_STATUSES] },
    },
    data: {
      status: mappedStatus,
      filledQty: (event.filled_quantity as number) ?? order.filledQty,
      filledAvgPrice: (event.execution_price as number) ?? order.filledAvgPrice,
      filledAt: mappedStatus === "FILLED" ? new Date() : order.filledAt,
    },
  });

  if (updated.count === 1) {
    await markProviderExecutionEventProcessed({ provider: "snaptrade", providerEventId });
  }
}

function mapSnapTradeOrderStatus(
  snapStatus: string,
): "OPEN" | "FILLED" | "CANCELED" | "REJECTED" | "PARTIALLY_FILLED" {
  switch (snapStatus?.toUpperCase()) {
    case "EXECUTED":
    case "FILLED":
      return "FILLED";
    case "PARTIAL":
      return "PARTIALLY_FILLED";
    case "CANCELED":
    case "CANCELLED":
      return "CANCELED";
    case "REJECTED":
    case "FAILED":
      return "REJECTED";
    default:
      return "OPEN";
  }
}
