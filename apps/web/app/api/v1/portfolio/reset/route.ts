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

  const limited = rateLimit(`portfolio:reset:${requestAuth.userId}`, {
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

  // Delete all related records
  await prisma.position.deleteMany({ where: { accountId: account.id } });

  // Delete orders and fills (if those models exist and are related)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const orderDelete = (prisma as any).order?.deleteMany ?? (async () => {});
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const fillDelete = (prisma as any).fill?.deleteMany ?? (async () => {});
  await Promise.all([
    (prisma as any).order?.deleteMany?.({ where: { accountId: account.id } }) ?? Promise.resolve(),
    (prisma as any).fill?.deleteMany?.({ where: { accountId: account.id } }) ?? Promise.resolve(),
    prisma.transaction.deleteMany({ where: { accountId: account.id } }),
    prisma.equitySnapshot.deleteMany({ where: { accountId: account.id } }),
  ]);

  // Reset cash balance to initial
  const initialBalance = account.initialBalance;
  await prisma.account.update({
    where: { id: account.id },
    data: { cashBalance: initialBalance },
  });

  const occurredAt = new Date();

  // Create a DEPOSIT transaction for the reset
  await prisma.transaction.create({
    data: {
      accountId: account.id,
      type: "DEPOSIT",
      amount: initialBalance,
      balance: initialBalance,
      description: "Sandbox account reset",
      occurredAt,
    },
  });

  // Create initial equity snapshot
  await prisma.equitySnapshot.create({
    data: {
      accountId: account.id,
      equity: Number(initialBalance),
      cash: Number(initialBalance),
      marketValue: 0,
      snapshotAt: occurredAt,
    },
  });

  return NextResponse.json({
    message: "Sandbox reset successful",
    cashBalance: Number(initialBalance),
  });
}
