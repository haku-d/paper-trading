// GET /api/v1/snaptrade/connections → list active connections with linked accounts

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { authenticateRequest } from "@/lib/auth/request-auth";

export async function GET(request: Request) {
  const auth = await authenticateRequest(request);
  if (!auth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const connections = await prisma.snapTradeConnection.findMany({
    where: { userId: auth.userId, status: { not: "removed" } },
    include: {
      accounts: {
        where: { active: true },
        select: {
          id: true,
          name: true,
          cashBalance: true,
          mode: true,
          currency: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  // Never expose the encrypted secret
  return NextResponse.json({
    connections: connections.map((c) => ({
      id: c.id,
      brokerage: c.brokerage,
      brokerageName: c.brokerageName,
      status: c.status,
      lastSyncedAt: c.lastSyncedAt,
      accounts: c.accounts,
    })),
  });
}
