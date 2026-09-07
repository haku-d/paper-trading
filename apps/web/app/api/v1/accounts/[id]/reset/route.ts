// POST /api/v1/accounts/[id]/reset — wipe all trading data and restore cash

import { NextResponse } from "next/server";
import { buildAccountAccessWhere } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { RouteIdSchema } from "@/lib/validations/common";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`accounts:reset:${requestAuth.userId}`, {
    limit: 5,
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
  if (account.mode !== "SANDBOX") {
    return NextResponse.json(
      { error: "Only sandbox accounts can be reset" },
      { status: 400 },
    );
  }

  const initialBalance = account.initialBalance;

  await prisma.$transaction(async (tx) => {
    await tx.position.deleteMany({ where: { accountId: account.id } });
    await tx.order.deleteMany({ where: { accountId: account.id } });
    await tx.transaction.deleteMany({ where: { accountId: account.id } });
    await tx.equitySnapshot.deleteMany({ where: { accountId: account.id } });

    await tx.account.update({
      where: { id: account.id },
      data: { cashBalance: initialBalance },
    });

    await tx.transaction.create({
      data: {
        accountId: account.id,
        type: "DEPOSIT",
        amount: initialBalance,
        balance: initialBalance,
        description: "Account reset — initial deposit",
      },
    });
  });

  return NextResponse.json({ success: true, cashBalance: Number(initialBalance) });
}
