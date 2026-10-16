import { NextResponse } from "next/server";
import { z } from "zod";
import { canAccessAccountMode, canAccessEngineAdministration } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { rateLimit } from "@/lib/rate-limit";
import {
  ROSS_CAMERON_TSX_MOMENTUM_ACTIVATION_READY,
  ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID,
} from "@/lib/trading-engine/trading-profile";
import {
  activateTradingProfileVersion,
  getTradingProfileVersion,
} from "@/lib/trading-engine/trading-profile-repository";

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

  const requestedVersion = await getTradingProfileVersion({
    userId: requestAuth.userId,
    accountId: account.id,
    versionId: parsed.data.versionId,
  });
  if (!requestedVersion) {
    return NextResponse.json({ error: "Trading profile version not found" }, { status: 404 });
  }

  if (requestedVersion.snapshot.strategyId === ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID) {
    if (account.mode !== "SANDBOX" || account.currency !== "CAD") {
      return NextResponse.json(
        { error: "The TSX momentum profile requires a CAD sandbox account" },
        { status: 409 },
      );
    }
    if (!ROSS_CAMERON_TSX_MOMENTUM_ACTIVATION_READY) {
      return NextResponse.json(
        { error: "The TSX momentum profile is not ready for activation" },
        { status: 409 },
      );
    }
  }

  const record = await activateTradingProfileVersion({
    userId: requestAuth.userId,
    accountId: account.id,
    versionId: parsed.data.versionId,
  });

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
