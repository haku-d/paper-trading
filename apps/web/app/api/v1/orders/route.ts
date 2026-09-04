// GET  /api/v1/orders  — list orders with optional filters
// POST /api/v1/orders  — place a new order

import { NextResponse } from "next/server";
import { Decimal } from "@prisma/client/runtime/library";
import { prisma } from "@/lib/db";
import { PlaceOrderSchema } from "@/lib/validations/order";

import { authenticateRequest } from "@/lib/auth/request-auth";
import { canAccessAccountMode } from "@/lib/auth/account-access";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { releaseOrderReservation, reserveCash, reserveShares } from "@/lib/trading/reservations";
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

  if (!canAccessAccountMode(requestAuth, account.mode, "read")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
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

  if (!canAccessAccountMode(requestAuth, account.mode, "write")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const isBuy = input.side === "BUY" || input.side === "BUY_TO_COVER";
  const isSell = input.side === "SELL";
  let reservedCash = new Decimal(0);
  let reservedQty = new Decimal(0);

  // ── Reservation sizing (sandbox only) ───────────────
  // LIVE accounts: SnapTrade's impact check handles brokerage-side validation.
  if (account.mode !== "LIVE") {
    if (isBuy) {
      if (input.notional) {
        reservedCash = new Decimal(input.notional).toDecimalPlaces(4);
      } else if (input.qty) {
        if (input.type === "MARKET") {
          const cachedQuote = await prisma.quoteCache.findUnique({
            where: { symbol: input.symbol },
          });
          const estimatedPrice = cachedQuote
            ? new Decimal(cachedQuote.lastPrice).mul("1.01")
            : new Decimal(0);
          reservedCash = estimatedPrice.gt(0)
            ? new Decimal(input.qty).mul(estimatedPrice).toDecimalPlaces(4)
            : new Decimal(0);
        } else {
          reservedCash = new Decimal(input.qty)
            .mul(input.limit_price ?? input.stop_price ?? 0)
            .toDecimalPlaces(4);
        }
      }
    }

    if (isSell && input.qty) {
      reservedQty = new Decimal(input.qty).toDecimalPlaces(8);
    }
  }

  // ── Create the Order record ─────────────────────────
  try {
    const order = await prisma.$transaction(async (tx) => {
      if (account.mode !== "LIVE") {
        if (reservedCash.gt(0)) {
          const reserved = await reserveCash(account.id, reservedCash, tx);
          if (!reserved) {
            throw new Error("INSUFFICIENT_BUYING_POWER");
          }
        }

        if (reservedQty.gt(0)) {
          const reserved = await reserveShares(account.id, input.symbol, reservedQty, tx);
          if (!reserved) {
            throw new Error("INSUFFICIENT_SHARES");
          }
        }
      }

      return tx.order.create({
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
        reservedCash,
        reservedQty,
        status: "PENDING_NEW",
      } as never,
      });
    });

    return NextResponse.json({ order }, { status: 201 });
  } catch (err) {
    if ((err as Error).message === "INSUFFICIENT_BUYING_POWER") {
      return NextResponse.json(
        {
          error: "Insufficient buying power",
          requestedReservation: Number(reservedCash),
        },
        { status: 422 },
      );
    }
    if ((err as Error).message === "INSUFFICIENT_SHARES") {
      return NextResponse.json(
        { error: "Insufficient shares", requested: Number(reservedQty) },
        { status: 422 },
      );
    }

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

  if (!canAccessAccountMode(requestAuth, account.mode, "write")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  if (account.mode === "LIVE") {
    return NextResponse.json(
      { error: "Bulk cancel is not supported for live accounts" },
      { status: 501 },
    );
  }

  try {
    const orders = await prisma.order.findMany({
      where: {
        accountId: account.id,
        status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] },
        ...(symbol && { symbol }),
      },
    });

    const result = await prisma.$transaction(async (tx) => {
      let canceledCount = 0;
      for (const order of orders) {
        const canceled = await tx.order.updateMany({
          where: {
            id: order.id,
            status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] },
          },
          data: { status: "CANCELED", canceledAt: new Date() },
        });
        if (canceled.count === 1) {
          await releaseOrderReservation(order, tx);
          canceledCount += 1;
        }
      }
      return { count: canceledCount };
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
