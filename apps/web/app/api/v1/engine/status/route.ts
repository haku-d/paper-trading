import { NextResponse } from "next/server";
import { canAccessAccountMode } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { getEngineDashboardStatus, getEngineFunnel, getEngineStrategyMetrics, listEngineKillSwitches } from "@/lib/trading-engine/dashboard";

export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const account = await resolveAccount(requestAuth, request);
  if (!account) return NextResponse.json({ error: "Trading account not found" }, { status: 404 });
  if (!canAccessAccountMode(requestAuth, account.mode, "read")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const [status, funnel, killSwitches, metrics] = await Promise.all([
    getEngineDashboardStatus({ account: { id: account.id, mode: account.mode } }),
    getEngineFunnel({ accountId: account.id }),
    listEngineKillSwitches({ accountId: account.id }),
    getEngineStrategyMetrics({ accountId: account.id }),
  ]);

  return NextResponse.json({ ...status, funnel, killSwitches, metrics });
}
