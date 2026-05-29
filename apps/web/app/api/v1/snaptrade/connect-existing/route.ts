// POST /api/v1/snaptrade/connect-existing
// For SnapTrade personal-key plans where a user was already registered:
// Body: { snapTradeUserId: string, snapTradeUserSecret: string, broker?: string }
// Returns: { redirectURI: string }

import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { snapTradeService } from "@/lib/services/snaptrade";
import { z } from "zod";

const ExistingUserSchema = z.object({
  snapTradeUserId: z.string().min(1, "SnapTrade user ID is required"),
  snapTradeUserSecret: z.string().min(1, "SnapTrade user secret is required"),
  broker: z.string().optional(),
  callbackUrl: z.string().url().optional(),
});

export async function POST(request: Request) {
  const auth = await authenticateRequest(request);
  if (!auth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const parsed = ExistingUserSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.errors[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  try {
    const redirectURI = await snapTradeService.getLoginPortalUrlForExistingUser(
      auth.userId,
      parsed.data.snapTradeUserId,
      parsed.data.snapTradeUserSecret,
      { broker: parsed.data.broker, customRedirect: parsed.data.callbackUrl },
    );
    return NextResponse.json({ redirectURI });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error("[POST /api/v1/snaptrade/connect-existing]", detail);
    return NextResponse.json(
      {
        error: "Failed to connect with existing SnapTrade credentials",
        ...(process.env.NODE_ENV !== "production" && { detail }),
      },
      { status: 500 },
    );
  }
}
