import { NextResponse } from "next/server";
import { canAccessAccountMode } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { getTradingProfileVersion, type TradingProfileRecord } from "@/lib/trading-engine/trading-profile-repository";

function profileResponse(record: TradingProfileRecord, account: { id: string; mode: "SANDBOX" | "LIVE" }) {
  return {
    profile: record.snapshot,
    version: {
      id: record.version.id,
      number: record.version.version,
      status: record.version.status,
      createdAt: record.version.createdAt.toISOString(),
      activatedAt: record.version.activatedAt?.toISOString() ?? null,
      archivedAt: record.version.archivedAt?.toISOString() ?? null,
    },
    account: {
      id: account.id,
      mode: account.mode,
    },
  };
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ versionId: string }> },
) {
  const { versionId } = await params;
  if (!versionId) {
    return NextResponse.json({ error: "Version id is required" }, { status: 400 });
  }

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

  const record = await getTradingProfileVersion({
    userId: requestAuth.userId,
    accountId: account.id,
    versionId,
  });
  if (!record) {
    return NextResponse.json({ error: "Trading profile version not found" }, { status: 404 });
  }

  return NextResponse.json(profileResponse(record, account));
}
