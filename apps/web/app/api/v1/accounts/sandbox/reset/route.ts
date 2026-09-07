// POST /api/v1/accounts/sandbox/reset
// Wipes all positions, orders (+ fills via cascade), transactions, and equity
// snapshots for the caller's sandbox account, then restores cash to the
// configured initialBalance.

import { NextResponse } from "next/server";
import { buildAccountAccessWhere } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`accounts:sandbox-reset:${requestAuth.userId}`, {
    limit: 5,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const accountWhere = buildAccountAccessWhere(requestAuth, "write");
  if (!accountWhere) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const account = await prisma.account.findFirst({
    where: { ...accountWhere, mode: "SANDBOX", active: true },
  });

  if (!account) {
    return NextResponse.json({ error: "Sandbox account not found" }, { status: 404 });
  }

  const initialBalance = account.initialBalance;

  await prisma.$transaction(async (tx) => {
    // Remove all trading activity (fills cascade from orders)
    await tx.position.deleteMany({ where: { accountId: account.id } });
    await tx.order.deleteMany({ where: { accountId: account.id } });
    await tx.transaction.deleteMany({ where: { accountId: account.id } });
    await tx.equitySnapshot.deleteMany({ where: { accountId: account.id } });

    // Restore cash to the configured initial balance
    await tx.account.update({
      where: { id: account.id },
      data: { cashBalance: initialBalance },
    });

    // Seed the ledger with the initial deposit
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

  return NextResponse.json({
    success: true,
    cashBalance: Number(initialBalance),
  });
}
