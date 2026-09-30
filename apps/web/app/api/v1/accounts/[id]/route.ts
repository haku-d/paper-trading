// PATCH /api/v1/accounts/[id] — update name, currency, slippage, or initial balance

import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { buildAccountAccessWhere, canAccessAccountMode } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { rateLimit } from "@/lib/rate-limit";
import { RouteIdSchema, ShortTextSchema } from "@/lib/validations/common";

const UpdateAccountSchema = z.object({
  name: ShortTextSchema(100, "Name").optional(),
  currency: z.enum(["CAD", "USD"]).optional(),
  slippageBps: z
    .number()
    .int()
    .min(0, "Slippage cannot be negative")
    .max(500, "Slippage cannot exceed 500 bps")
    .optional(),
  initialBalance: z
    .number()
    .min(1000, "Initial balance must be at least $1,000")
    .max(10_000_000, "Initial balance cannot exceed $10,000,000")
    .optional(),
});

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`accounts:update:${requestAuth.userId}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const parsedId = RouteIdSchema.safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid account id" }, { status: 400 });
  }
  const id = parsedId.data;
  if (requestAuth.accountId && requestAuth.accountId !== id) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  const accountWhere = buildAccountAccessWhere(requestAuth, "write");
  if (!accountWhere) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const account = await prisma.account.findFirst({
    where: { ...accountWhere, id, active: true },
  });
  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }
  if (!canAccessAccountMode(requestAuth, account.mode, "write")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = UpdateAccountSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const { name, currency, slippageBps, initialBalance } = parsed.data;
  if (name === undefined && currency === undefined && slippageBps === undefined && initialBalance === undefined) {
    return NextResponse.json({ error: "No fields to update" }, { status: 400 });
  }

  const updateData: Record<string, unknown> = {};
  if (name !== undefined) updateData.name = name;
  // currency, slippage, and initial balance are sandbox-only concepts
  if (currency !== undefined && account.mode === "SANDBOX") {
    updateData.currency = currency;
  }
  if (slippageBps !== undefined && account.mode === "SANDBOX") {
    updateData.slippageBps = slippageBps;
  }
  if (initialBalance !== undefined && account.mode === "SANDBOX") {
    updateData.initialBalance = initialBalance;
  }

  const updated = await prisma.account.update({
    where: { id: account.id },
    data: updateData,
    select: {
      id: true,
      mode: true,
      name: true,
      currency: true,
      cashBalance: true,
      initialBalance: true,
      slippageBps: true,
    },
  });

  return NextResponse.json({ account: updated });
}
