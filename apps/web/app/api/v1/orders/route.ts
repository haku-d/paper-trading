// GET  /api/v1/orders  — list orders with optional filters
// POST /api/v1/orders  — place a new order

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { PlaceOrderSchema } from "@/lib/validations/order";
import { fillEngine } from "@/lib/trading/fill-engine";
import { liveOrderEngine } from "@/lib/trading/live-order-engine";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { rateLimit } from "@/lib/rate-limit";
import { SymbolSchema } from "@/lib/validations/common";

// ─── GET ─────────────────────────────────────────────

export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const status = searchParams.get("status"); // e.g. "open" | "filled" | "canceled"
  const parsedSymbol = searchParams.get("symbol")
    ? SymbolSchema.safeParse(searchParams.get("symbol"))
    : null;
  if (parsedSymbol && !parsedSymbol.success) {
    return NextResponse.json({ error: "Invalid symbol" }, { status: 400 });
  }
  const symbol = parsedSymbol?.data;
  const limit = Math.min(parseInt(searchParams.get("limit") ?? "50"), 200);

  const account = await resolveAccount(requestAuth, request);

  if (!account) {
    return NextResponse.json({ orders: [] });
  }

  // Map friendly status string to DB enum values
  const statusFilter: string[] | undefined = (() => {
    if (!status) return undefined;
    if (status === "open")
      return ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"];
    if (status === "filled") return ["FILLED"];
    if (status === "canceled")
      return ["CANCELED", "DONE_FOR_DAY", "EXPIRED", "REJECTED"];
    return undefined;
  })();

  try {
    const orders = await prisma.order.findMany({
      where: {
        accountId: account.id,
        ...(statusFilter && { status: { in: statusFilter as never[] } }),
        ...(symbol && { symbol }),
      },
      orderBy: { submittedAt: "desc" },
      take: limit,
      select: {
        id: true,
        clientOrderId: true,
        symbol: true,
        side: true,
        orderType: true,
        timeInForce: true,
        qty: true,
        notional: true,
        filledQty: true,
        filledAvgPrice: true,
        limitPrice: true,
        stopPrice: true,
        status: true,
        statusMessage: true,
        extendedHours: true,
        submittedAt: true,
        acceptedAt: true,
        filledAt: true,
        canceledAt: true,
      },
    });

    return NextResponse.json({ orders });
  } catch (err) {
    console.error("[GET /api/v1/orders]", err);
    return NextResponse.json(
      { error: "Failed to fetch orders" },
      { status: 500 },
    );
  }
}

// ─── POST ────────────────────────────────────────────

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`orders:create:${requestAuth.userId}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (limited) return limited;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = PlaceOrderSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const input = parsed.data;

  // Find the user's sandbox account
  const account = await resolveAccount(requestAuth, request);

  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  // ── Buying-power / position checks (sandbox only) ──
  // LIVE accounts: SnapTrade's impact check handles brokerage-side validation
  if (account.mode !== "LIVE") {
    // ── Buying-power check for buy orders ─────────────
    const isBuy = input.side === "BUY" || input.side === "BUY_TO_COVER";
    if (isBuy) {
      const cashBalance = Number(account.cashBalance);
      let estimatedCost: number;

      if (input.notional) {
        estimatedCost = input.notional;
      } else if (input.qty) {
        if (input.type === "MARKET") {
          const cachedQuote = await prisma.quoteCache.findUnique({
            where: { symbol: input.symbol },
          });
          const estimatedPrice = cachedQuote
            ? Number(cachedQuote.lastPrice) * 1.01
            : 0;
          estimatedCost = estimatedPrice > 0 ? input.qty * estimatedPrice : 0;
        } else {
          estimatedCost =
            input.qty * (input.limit_price ?? input.stop_price ?? 0);
        }
      } else {
        estimatedCost = 0;
      }

      if (estimatedCost > 0 && cashBalance < estimatedCost) {
        return NextResponse.json(
          { error: "Insufficient buying power", cashBalance, estimatedCost },
          { status: 422 },
        );
      }
    }

    // ── Sell-side: verify position exists ──────────────
    if (input.side === "SELL" && input.qty) {
      const position = await prisma.position.findUnique({
        where: {
          accountId_symbol: { accountId: account.id, symbol: input.symbol },
        },
      });
      const held = position ? Number(position.quantity) : 0;
      if (held < input.qty) {
        return NextResponse.json(
          { error: "Insufficient shares", held, requested: input.qty },
          { status: 422 },
        );
      }
    }
  }

  // ── Create the Order record ─────────────────────────
  try {
    const order = await prisma.order.create({
      data: {
        accountId: account.id,
        symbol: input.symbol,
        side: input.side,
        orderType: input.type,
        timeInForce: input.time_in_force,
        extendedHours: input.extended_hours,
        qty: input.qty ?? null,
        notional: input.notional ?? null,
        limitPrice: input.limit_price ?? null,
        stopPrice: input.stop_price ?? null,
        trailPercent: input.trail_percent ?? null,
        trailPrice: input.trail_price ?? null,
        status: "PENDING_NEW",
      },
    });

    // Fire-and-forget: process asynchronously so the response returns quickly
    const engine = account.mode === "LIVE" ? liveOrderEngine : fillEngine;
    engine.processNewOrder(order.id).catch((err) => {
      console.error(
        `[POST /api/v1/orders] processNewOrder error for ${order.id}:`,
        err,
      );
    });

    return NextResponse.json({ order }, { status: 201 });
  } catch (err) {
    console.error("[POST /api/v1/orders]", err);
    return NextResponse.json(
      { error: "Failed to create order" },
      { status: 500 },
    );
  }
}

// ─── DELETE (cancel all open orders) ─────────────────

export async function DELETE(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`orders:cancel-all:${requestAuth.userId}`, {
    limit: 20,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const { searchParams } = new URL(request.url);
  const parsedSymbol = searchParams.get("symbol")
    ? SymbolSchema.safeParse(searchParams.get("symbol"))
    : null;
  if (parsedSymbol && !parsedSymbol.success) {
    return NextResponse.json({ error: "Invalid symbol" }, { status: 400 });
  }
  const symbol = parsedSymbol?.data;

  const account = await resolveAccount(requestAuth, request);

  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  try {
    const result = await prisma.order.updateMany({
      where: {
        accountId: account.id,
        status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] },
        ...(symbol && { symbol }),
      },
      data: { status: "CANCELED", canceledAt: new Date() },
    });

    return NextResponse.json({ canceledCount: result.count });
  } catch (err) {
    console.error("[DELETE /api/v1/orders]", err);
    return NextResponse.json(
      { error: "Failed to cancel orders" },
      { status: 500 },
    );
  }
}
