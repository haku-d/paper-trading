import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { buildAccountAccessWhere, canAccessAccountMode } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import { ShortTextSchema } from "@/lib/validations/common";

export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const accountWhere = buildAccountAccessWhere(requestAuth, "read");
  if (!accountWhere) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const accounts = await prisma.account.findMany({
    where: { ...accountWhere, active: true },
    select: {
      id: true,
      mode: true,
      name: true,
      currency: true,
      cashBalance: true,
      initialBalance: true,
      slippageBps: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { createdAt: "asc" },
  });

  return NextResponse.json({ accounts });
}

const CreateAccountSchema = z.object({
  name: ShortTextSchema(100, "Name"),
  mode: z.enum(["SANDBOX", "LIVE"]),
  initialBalance: z
    .number()
    .min(1000, "Initial balance must be at least $1,000")
    .max(10_000_000, "Initial balance cannot exceed $10,000,000")
    .optional(),
});

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`accounts:create:${requestAuth.userId}`, {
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

  const parsed = CreateAccountSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const { name, mode, initialBalance = 100_000 } = parsed.data;
  if (!canAccessAccountMode(requestAuth, mode, "write")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const balance = mode === "SANDBOX" ? initialBalance : 0;

  const account = await prisma.account.create({
    data: {
      userId: requestAuth.userId,
      mode,
      name,
      currency: "USD",
      cashBalance: balance,
      initialBalance: balance,
    },
    select: {
      id: true,
      mode: true,
      name: true,
      currency: true,
      cashBalance: true,
      initialBalance: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  return NextResponse.json({ account }, { status: 201 });
}
