import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { canAccessAccountMode } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";

type Period = "1d" | "1w" | "1m" | "3m" | "1y" | "all";

function getStartDate(period: Period): Date | null {
  const now = Date.now();
  switch (period) {
    case "1d":
      return new Date(now - 24 * 60 * 60 * 1000);
    case "1w":
      return new Date(now - 7 * 24 * 60 * 60 * 1000);
    case "1m":
      return new Date(now - 30 * 24 * 60 * 60 * 1000);
    case "3m":
      return new Date(now - 90 * 24 * 60 * 60 * 1000);
    case "1y":
      return new Date(now - 365 * 24 * 60 * 60 * 1000);
    case "all":
      return null;
    default:
      return new Date(now - 30 * 24 * 60 * 60 * 1000);
  }
}

export async function GET(req: NextRequest) {
  const requestAuth = await authenticateRequest(req);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const account = await resolveAccount(requestAuth, req);

  if (!account) {
    return NextResponse.json({ snapshots: [] });
  }
  if (!canAccessAccountMode(requestAuth, account.mode, "read")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const searchParams = req.nextUrl.searchParams;
  const period = (searchParams.get("period") ?? "1m") as Period;
  const startDate = getStartDate(period);

  const where = startDate
    ? { accountId: account.id, snapshotAt: { gte: startDate } }
    : { accountId: account.id };

  const snapshots = await prisma.equitySnapshot.findMany({
    where,
    orderBy: { snapshotAt: "asc" },
  });

  return NextResponse.json({
    snapshots: snapshots.map((s) => ({
      equity: Number(s.equity),
      cash: Number(s.cash),
      marketValue: Number(s.marketValue),
      snapshotAt: s.snapshotAt.toISOString(),
    })),
  });
}
