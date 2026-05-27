// POST /api/v1/snaptrade/connect
// Body: { broker?: string, reconnect?: string }
// Returns: { redirectURI: string }

import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { snapTradeService } from "@/lib/services/snaptrade";
import { z } from "zod";

const ConnectSchema = z.object({
  broker: z.string().optional(),
  reconnect: z.string().optional(),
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

  const parsed = ConnectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  try {
    const redirectURI = await snapTradeService.getLoginPortalUrl(
      auth.userId,
      parsed.data,
    );
    return NextResponse.json({ redirectURI });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error("[POST /api/v1/snaptrade/connect]", detail, err);
    return NextResponse.json(
      {
        error: "Failed to generate SnapTrade login URL",
        // expose detail in non-production environments to aid debugging
        ...(process.env.NODE_ENV !== "production" && { detail }),
      },
      { status: 500 },
    );
  }
}
