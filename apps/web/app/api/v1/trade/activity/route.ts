import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { getTradeActivityFeed } from "@/lib/trade-activity/events";

export const runtime = "nodejs";


export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const limit = Math.min(Math.max(Number(searchParams.get("limit") ?? 25), 1), 100);
  const account = await resolveAccount(requestAuth, request);
  const where = {
    userId: requestAuth.userId,
    ...(account ? { OR: [{ accountId: account.id }, { accountId: null }] } : {}),
  };

  return NextResponse.json(await getTradeActivityFeed(where, limit));
}
