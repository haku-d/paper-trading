import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { UpdatePriceAlertSchema } from "@/lib/validations/alert";
import { rateLimit } from "@/lib/rate-limit";
import { RouteIdSchema } from "@/lib/validations/common";

type Params = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Params) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`alerts:update:${requestAuth.userId}`, {
    limit: 60,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const parsedId = RouteIdSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid alert id" }, { status: 400 });
  }
  const id = parsedId.data;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = UpdatePriceAlertSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const existing = await prisma.priceAlert.findFirst({
    where: { id, userId: requestAuth.userId },
  });
  if (!existing) {
    return NextResponse.json({ error: "Alert not found" }, { status: 404 });
  }

  const alert = await prisma.priceAlert.update({
    where: { id },
    data:
      parsed.data.triggered === false
        ? { triggered: false, triggeredAt: null }
        : parsed.data,
  });

  return NextResponse.json({ alert });
}

export async function DELETE(request: Request, { params }: Params) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`alerts:delete:${requestAuth.userId}`, {
    limit: 60,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const parsedId = RouteIdSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid alert id" }, { status: 400 });
  }
  const id = parsedId.data;
  const existing = await prisma.priceAlert.findFirst({
    where: { id, userId: requestAuth.userId },
  });
  if (!existing) {
    return NextResponse.json({ error: "Alert not found" }, { status: 404 });
  }

  await prisma.priceAlert.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
