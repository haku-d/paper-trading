// DELETE /api/v1/snaptrade/connections/:id → disconnect brokerage

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { snapTradeService } from "@/lib/services/snaptrade";
import { rateLimit } from "@/lib/rate-limit";
import { RouteIdSchema } from "@/lib/validations/common";

type Params = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, { params }: Params) {
  const auth = await authenticateRequest(request);
  if (!auth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`snaptrade:disconnect:${auth.userId}`, {
    limit: 10,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const parsedId = RouteIdSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid connection id" }, { status: 400 });
  }
  const id = parsedId.data;

  const connection = await prisma.snapTradeConnection.findFirst({
    where: { id, userId: auth.userId },
  });
  if (!connection) {
    return NextResponse.json({ error: "Connection not found" }, { status: 404 });
  }

  try {
    await snapTradeService.deleteConnection(auth.userId, connection.authorizationId);
  } catch (err) {
    console.error("[DELETE /api/v1/snaptrade/connections/:id]", err);
    return NextResponse.json({ error: "Failed to disconnect" }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
