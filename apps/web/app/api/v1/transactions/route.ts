import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { canAccessAccountMode } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";

export async function GET(req: NextRequest) {
  const requestAuth = await authenticateRequest(req);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const account = await resolveAccount(requestAuth, req);

  if (!account) {
    return NextResponse.json({ transactions: [] });
  }
  if (!canAccessAccountMode(requestAuth, account.mode, "read")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const searchParams = req.nextUrl.searchParams;
  const limit = parseInt(searchParams.get("limit") ?? "50", 10);
  const cursor = searchParams.get("cursor");

  const transactions = await prisma.transaction.findMany({
    where: { accountId: account.id },
    orderBy: { occurredAt: "desc" },
    take: limit,
    ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
  });

  return NextResponse.json({
    transactions: transactions.map((t) => ({
      id: t.id,
      type: t.type,
      symbol: t.symbol,
      qty: t.qty != null ? Number(t.qty) : null,
      price: t.price != null ? Number(t.price) : null,
      amount: Number(t.amount),
      balance: Number(t.balance),
      description: t.description,
      occurredAt: t.occurredAt.toISOString(),
    })),
  });
}
