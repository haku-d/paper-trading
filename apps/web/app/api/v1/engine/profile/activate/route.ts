import { NextResponse } from "next/server";
import { z } from "zod";
import { canAccessAccountMode, canAccessEngineAdministration } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { rateLimit } from "@/lib/rate-limit";
import { activateTradingProfileVersion } from "@/lib/trading-engine/trading-profile-repository";
import { TradingProfileIdentityError } from "@/lib/trading-engine/trading-profile-identity";

const ActivateTradingProfileVersionSchema = z.object({
  versionId: z.string().min(1),
});

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`engine:profile:activate:${requestAuth.userId}`, {
    limit: 20,
    windowMs: 60_000,
  });
  if (limited) return limited;
  if (!canAccessEngineAdministration(requestAuth)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const account = await resolveAccount(requestAuth, request);
  if (!account) {
    return NextResponse.json({ error: "Trading account not found" }, { status: 404 });
  }
  if (!canAccessAccountMode(requestAuth, account.mode, "write")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = ActivateTradingProfileVersionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  let record;
  try {
    record = await activateTradingProfileVersion({
      userId: requestAuth.userId,
      accountId: account.id,
      versionId: parsed.data.versionId,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Validation failed", details: error.flatten() }, { status: 422 });
    }
    if (error instanceof TradingProfileIdentityError) {
      return NextResponse.json({ error: "Validation failed", details: error.message }, { status: 422 });
    }
    throw error;
  }

  if (!record) {
    return NextResponse.json({ error: "Trading profile version not found" }, { status: 404 });
  }

  return NextResponse.json({
    profile: record.snapshot,
    version: {
      id: record.version.id,
      number: record.version.version,
      status: record.version.status,
      createdAt: record.version.createdAt.toISOString(),
      activatedAt: record.version.activatedAt?.toISOString() ?? null,
    },
    account: {
      id: account.id,
      mode: account.mode,
    },
  });
}
