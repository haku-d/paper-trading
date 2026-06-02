import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { CreatePriceAlertSchema } from "@/lib/validations/alert";
import { rateLimit } from "@/lib/rate-limit";

export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const alerts = await prisma.priceAlert.findMany({
    where: { userId: requestAuth.userId },
    orderBy: [{ triggered: "asc" }, { createdAt: "desc" }],
    select: {
      id: true,
      symbol: true,
      condition: true,
      threshold: true,
      note: true,
      triggered: true,
      triggeredAt: true,
      createdAt: true,
    },
  });

  return NextResponse.json({ alerts });
}

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`alerts:create:${requestAuth.userId}`, {
    limit: 20,
    windowMs: 60_000,
  });
  if (limited) return limited;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = CreatePriceAlertSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const alert = await prisma.priceAlert.create({
    data: {
      userId: requestAuth.userId,
      symbol: parsed.data.symbol,
      condition: parsed.data.condition,
      threshold: parsed.data.threshold,
      note: parsed.data.note,
    },
  });

  return NextResponse.json({ alert }, { status: 201 });
}
