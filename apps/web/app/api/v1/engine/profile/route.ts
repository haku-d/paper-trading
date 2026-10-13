import { NextResponse } from "next/server";
import { z } from "zod";
import { canAccessAccountMode, canAccessEngineAdministration } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { rateLimit } from "@/lib/rate-limit";
import { RuntimeTradingProfileSnapshotSchema } from "@/lib/trading-engine/trading-profile";
import { TradingProfileIdentityError, unwrapTradingProfileImport } from "@/lib/trading-engine/trading-profile-identity";
import {
  createDraftTradingProfileVersion,
  getEditableTradingProfile,
  type TradingProfileRecord,
} from "@/lib/trading-engine/trading-profile-repository";

const SaveTradingProfileSchema = z.object({
  profile: RuntimeTradingProfileSnapshotSchema,
});

function profileResponse(record: TradingProfileRecord, account: { id: string; mode: "SANDBOX" | "LIVE" }) {
  return {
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
  };
}

export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const account = await resolveAccount(requestAuth, request);
  if (!account) {
    return NextResponse.json({ error: "Trading account not found" }, { status: 404 });
  }
  if (!canAccessAccountMode(requestAuth, account.mode, "read")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const record = await getEditableTradingProfile({
    userId: requestAuth.userId,
    accountId: account.id,
    actorId: requestAuth.userId,
  });

  return NextResponse.json(profileResponse(record, account));
}

export async function PUT(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`engine:profile:${requestAuth.userId}`, {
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

  try {
    unwrapTradingProfileImport(body);
  } catch (error) {
    if (error instanceof TradingProfileIdentityError) {
      return NextResponse.json({ error: "Validation failed", details: error.message }, { status: 422 });
    }
    throw error;
  }

  const parsed = SaveTradingProfileSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  let record;
  try {
    record = await createDraftTradingProfileVersion({
      userId: requestAuth.userId,
      accountId: account.id,
      snapshot: parsed.data.profile,
      actorId: requestAuth.userId,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Validation failed", details: error.flatten() }, { status: 422 });
    }
    throw error;
  }

  return NextResponse.json(profileResponse(record, account), { status: 201 });
}
