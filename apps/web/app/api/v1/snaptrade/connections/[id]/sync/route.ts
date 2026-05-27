// POST /api/v1/snaptrade/connections/:id/sync → force sync all accounts for a connection

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { snapTradeService } from "@/lib/services/snaptrade";

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params) {
  const auth = await authenticateRequest(request);
  if (!auth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;

  const connection = await prisma.snapTradeConnection.findFirst({
    where: { id, userId: auth.userId },
    include: { accounts: { where: { active: true } } },
  });
  if (!connection) {
    return NextResponse.json({ error: "Connection not found" }, { status: 404 });
  }

  const results = await Promise.allSettled(
    connection.accounts.map((acct) =>
      snapTradeService.syncAccount(auth.userId, acct.id),
    ),
  );

  const errors = results
    .filter((r) => r.status === "rejected")
    .map((r) => (r as PromiseRejectedResult).reason?.message as string);

  return NextResponse.json({
    ok: true,
    syncedAccounts: connection.accounts.length,
    errors,
  });
}
