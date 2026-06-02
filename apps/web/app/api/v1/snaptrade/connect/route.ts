// POST /api/v1/snaptrade/connect
// Body: { broker?: string, reconnect?: string, callbackUrl?: string }
// Returns: { redirectURI: string }

import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { snapTradeService } from "@/lib/services/snaptrade";
import { z } from "zod";
import { rateLimit } from "@/lib/rate-limit";
import { RouteIdSchema, ShortTextSchema } from "@/lib/validations/common";

const ConnectSchema = z.object({
  broker: ShortTextSchema(64, "Broker").optional(),
  reconnect: RouteIdSchema.optional(),
  callbackUrl: z.string().url().optional(),
});

export async function POST(request: Request) {
  const auth = await authenticateRequest(request);
  if (!auth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`snaptrade:connect:${auth.userId}`, {
    limit: 10,
    windowMs: 60_000,
  });
  if (limited) return limited;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const parsed = ConnectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  try {
    const redirectURI = await snapTradeService.getLoginPortalUrl(auth.userId, {
      broker: parsed.data.broker,
      reconnect: parsed.data.reconnect,
      customRedirect: parsed.data.callbackUrl,
    });
    return NextResponse.json({ redirectURI });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error("[POST /api/v1/snaptrade/connect]", detail, err);
    return NextResponse.json(
      {
        error: "Failed to generate SnapTrade login URL",
        ...(process.env.NODE_ENV !== "production" && { detail }),
      },
      { status: 500 },
    );
  }
}
