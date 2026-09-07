import { NextResponse } from "next/server";
import { canAccessAccountMode, canAccessEngineAdministration } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { createTelemetryContext } from "@/lib/trading-engine/observability";
import { testFireEngineAlerts } from "@/lib/trading-engine/reconciliation";

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canAccessEngineAdministration(requestAuth)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const account = await resolveAccount(requestAuth, request);
  if (!account) return NextResponse.json({ error: "Trading account not found" }, { status: 404 });
  if (!canAccessAccountMode(requestAuth, account.mode, "write")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const context = createTelemetryContext({ correlationId: request.headers.get("x-correlation-id") });
  const result = await testFireEngineAlerts({ accountId: account.id, correlationId: context.correlationId });
  return NextResponse.json(result, { status: 202 });
}
