// POST /api/v1/accounts/sandbox/reset
// Wipes all positions, orders (+ fills via cascade), transactions, and equity
// snapshots for the caller's sandbox account, then restores cash to the
// configured initialBalance.

import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";

export async function POST() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`accounts:sandbox-reset:${session.user.id}`, {
    limit: 5,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const account = await prisma.account.findFirst({
    where: { userId: session.user.id, mode: "SANDBOX", active: true },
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
