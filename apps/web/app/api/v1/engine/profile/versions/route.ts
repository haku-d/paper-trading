import { NextResponse } from "next/server";
import { z } from "zod";
import { canAccessAccountMode, canAccessEngineAdministration } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { rateLimit } from "@/lib/rate-limit";
import {
  ROSS_CAMERON_TSX_MOMENTUM_PROFILE,
  ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID,
  TradingProfileSnapshotSchema,
} from "@/lib/trading-engine/trading-profile";
import { createDraftTradingProfileVersion, listTradingProfileVersions } from "@/lib/trading-engine/trading-profile-repository";

const CreateTradingProfileVersionSchema = z.union([
  z.object({ profile: TradingProfileSnapshotSchema }).strict(),
  z.object({ preset: z.literal("ROSS_CAMERON_TSX_MOMENTUM.v3") }).strict(),
]);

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

  const result = await listTradingProfileVersions({
    userId: requestAuth.userId,
    accountId: account.id,
  });

  if (!result) {
    return NextResponse.json({
      profile: null,
      versions: [],
      account: { id: account.id, mode: account.mode },
    });
  }

  return NextResponse.json({
    profile: {
      id: result.profile.id,
      name: result.profile.name,
    },
    versions: result.versions.map((version) => ({
      id: version.id,
      number: version.number,
      status: version.status,
      createdAt: version.createdAt.toISOString(),
      activatedAt: version.activatedAt?.toISOString() ?? null,
      archivedAt: version.archivedAt?.toISOString() ?? null,
      updatedAt: version.updatedAt.toISOString(),
    })),
    account: { id: account.id, mode: account.mode },
  });
}

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = rateLimit(`engine:profile:versions:${requestAuth.userId}`, {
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

  const parsed = CreateTradingProfileVersionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const snapshot = "preset" in parsed.data ? ROSS_CAMERON_TSX_MOMENTUM_PROFILE : parsed.data.profile;
  if (
    snapshot.strategyId === ROSS_CAMERON_TSX_MOMENTUM_STRATEGY_ID
    && (account.mode !== "SANDBOX" || account.currency !== "CAD")
  ) {
    return NextResponse.json(
      { error: "The TSX momentum profile requires a CAD sandbox account" },
      { status: 409 },
    );
  }

  const record = await createDraftTradingProfileVersion({
    userId: requestAuth.userId,
    accountId: account.id,
    snapshot,
    actorId: requestAuth.userId,
  });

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
  }, { status: 201 });
}
