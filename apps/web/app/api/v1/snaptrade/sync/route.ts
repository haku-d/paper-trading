// POST /api/v1/snaptrade/sync
// Called by the OAuth callback page after a brokerage is connected.
// Fetches authorizations from SnapTrade and promotes any pending DB records to active.

import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { snapTradeService } from "@/lib/services/snaptrade";
import { rateLimit } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const auth = await authenticateRequest(request);
  if (!auth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`snaptrade:sync:${auth.userId}`, {
    limit: 20,
    windowMs: 60_000,
  });
  if (limited) return limited;

  try {
    const connections = await snapTradeService.syncConnections(auth.userId);
    return NextResponse.json({ connections });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error("[POST /api/v1/snaptrade/sync]", detail);
    return NextResponse.json(
      { error: "Failed to sync connections" },
      { status: 500 },
    );
  }
}
