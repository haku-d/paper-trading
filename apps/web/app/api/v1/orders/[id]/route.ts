// GET    /api/v1/orders/:id  — get order detail
// PATCH  /api/v1/orders/:id  — replace/modify an open order
// DELETE /api/v1/orders/:id  — cancel an order

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { ReplaceOrderSchema } from "@/lib/validations/order";
import { buildAccountAccessWhere } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { liveOrderEngine } from "@/lib/trading/live-order-engine";
import { releaseOrderReservation } from "@/lib/trading/reservations";
import { rateLimit } from "@/lib/rate-limit";
import { RouteIdSchema } from "@/lib/validations/common";

type Params = { params: Promise<{ id: string }> };

// ─── GET ─────────────────────────────────────────────

export async function GET(_req: Request, { params }: Params) {
  const requestAuth = await authenticateRequest(_req);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsedId = RouteIdSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid order id" }, { status: 400 });
  }
  const id = parsedId.data;

  const accountWhere = buildAccountAccessWhere(requestAuth, "read");
  if (!accountWhere) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const order = await prisma.order.findFirst({
    where: { id, account: accountWhere },
    include: { fills: true },
  });

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  return NextResponse.json({ order });
}

// ─── PATCH (replace/modify) ───────────────────────────

export async function PATCH(request: Request, { params }: Params) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`orders:replace:${requestAuth.userId}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const parsedId = RouteIdSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid order id" }, { status: 400 });
  }
  const id = parsedId.data;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = ReplaceOrderSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const input = parsed.data;

  const accountWhere = buildAccountAccessWhere(requestAuth, "write");
  if (!accountWhere) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const order = await prisma.order.findFirst({
    where: { id, account: accountWhere },
    include: { account: true },
  });

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  if (order.account.mode === "LIVE") {
    return NextResponse.json(
      { error: "Live order replacement is not supported" },
      { status: 501 },
    );
  }

  const cancellable = ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"];
  if (!cancellable.includes(order.status)) {
    return NextResponse.json(
      { error: `Cannot modify order with status ${order.status}` },
      { status: 422 },
    );
  }

  // Cancel the old order, release its reservation, and create a replacement.
  const replaced = await prisma.$transaction(async (tx) => {
    const canceled = await tx.order.updateMany({
      where: {
        id,
        status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] },
      },
      data: { status: "REPLACED", canceledAt: new Date() },
    });
    if (canceled.count !== 1) {
      throw new Error("ORDER_ALREADY_FINALIZED");
    }
    await releaseOrderReservation(order, tx);

    return tx.order.create({
    data: {
      accountId: order.accountId,
      symbol: order.symbol,
      side: order.side,
      orderType: order.orderType,
      timeInForce: input.time_in_force ?? order.timeInForce,
      extendedHours: order.extendedHours,
      qty: input.qty ?? order.qty,
      notional: order.notional,
      limitPrice: input.limit_price ?? order.limitPrice,
      stopPrice: input.stop_price ?? order.stopPrice,
      trailPercent: order.trailPercent,
      trailPrice: order.trailPrice,
        reservedCash: 0,
        reservedQty: 0,
        status: "OPEN",
        acceptedAt: new Date(),
      } as never,
    });
  });

  return NextResponse.json({ order: replaced });
}

// ─── DELETE (cancel) ──────────────────────────────────

export async function DELETE(_req: Request, { params }: Params) {
  const requestAuth = await authenticateRequest(_req);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`orders:cancel:${requestAuth.userId}`, {
    limit: 60,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const parsedId = RouteIdSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid order id" }, { status: 400 });
  }
  const id = parsedId.data;

  const accountWhere = buildAccountAccessWhere(requestAuth, "write");
  if (!accountWhere) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const order = await prisma.order.findFirst({
    where: { id, account: accountWhere },
    include: { account: true },
  });

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  const cancellable = ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"];
  if (!cancellable.includes(order.status)) {
    return NextResponse.json(
      { error: `Cannot cancel order with status ${order.status}` },
      { status: 422 },
    );
  }

  if (order.account?.mode === "LIVE") {
    // Route through live engine — calls SnapTrade and updates DB
    try {
      await liveOrderEngine.cancelOrder(order.id);
    } catch (err) {
      console.error("[DELETE /api/v1/orders/:id] live cancelOrder error:", err);
      return NextResponse.json(
        { error: (err as Error).message ?? "Failed to cancel live order" },
        { status: 500 },
      );
    }
    const updated = await prisma.order.findUnique({ where: { id } });
    return NextResponse.json({ order: updated });
  }

  const updated = await prisma.$transaction(async (tx) => {
    const canceled = await tx.order.updateMany({
      where: {
        id,
        status: { in: ["PENDING_NEW", "ACCEPTED", "OPEN", "PARTIALLY_FILLED"] },
      },
      data: { status: "CANCELED", canceledAt: new Date() },
    });
    if (canceled.count !== 1) {
      throw new Error("ORDER_ALREADY_FINALIZED");
    }
    await releaseOrderReservation(order, tx);
    return tx.order.findUnique({ where: { id } });
  });

  return NextResponse.json({ order: updated });
}
