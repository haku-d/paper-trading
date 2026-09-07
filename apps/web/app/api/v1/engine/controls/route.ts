import { NextResponse } from "next/server";
import { z } from "zod";
import { canAccessAccountMode, canAccessEngineAdministration } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { pauseEngineForAccount, resumeEngineForAccount } from "@/lib/trading-engine/dashboard";

const BodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("PAUSE"), reason: z.string().min(3).max(500) }).strict(),
  z.object({ action: z.literal("EMERGENCY_STOP"), reason: z.string().min(3).max(500) }).strict(),
  z.object({ action: z.literal("RESUME") }).strict(),
]);

export async function POST(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canAccessEngineAdministration(requestAuth)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const account = await resolveAccount(requestAuth, request);
  if (!account) return NextResponse.json({ error: "Trading account not found" }, { status: 404 });
  if (!canAccessAccountMode(requestAuth, account.mode, "write")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation failed", details: parsed.error.flatten() }, { status: 422 });
  }

  if (parsed.data.action === "PAUSE" || parsed.data.action === "EMERGENCY_STOP") {
    const killSwitch = await pauseEngineForAccount({
      accountId: account.id,
      reason: parsed.data.reason,
      actorId: requestAuth.userId,
      reasonCode: parsed.data.action === "EMERGENCY_STOP" ? "ENGINE_EMERGENCY_STOP" : "ENGINE_ACCOUNT_PAUSED",
    });
    return NextResponse.json({ action: parsed.data.action, killSwitch: { id: killSwitch.id, reasonCode: killSwitch.reasonCode } }, { status: 201 });
  }

  const cleared = await resumeEngineForAccount({ accountId: account.id, actorId: requestAuth.userId });
  return NextResponse.json({ action: "RESUME", cleared: cleared.count });
}
