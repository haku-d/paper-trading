// GET /api/v1/orders/:id/fills — get all fills for an order

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { buildAccountAccessWhere } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Params) {
  const requestAuth = await authenticateRequest(_req);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;

  const accountWhere = buildAccountAccessWhere(requestAuth, "read");
  if (!accountWhere) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const order = await prisma.order.findFirst({
    where: { id, account: accountWhere },
    include: { fills: { orderBy: { filledAt: "asc" } } },
  });

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  return NextResponse.json({ fills: order.fills });
}
