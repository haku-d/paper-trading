import { NextResponse } from "next/server";
import { z } from "zod";
import { canAccessAccountMode } from "@/lib/auth/account-access";
import { authenticateRequest } from "@/lib/auth/request-auth";
import { resolveAccount } from "@/lib/auth/resolve-account";
import { listEngineDecisions } from "@/lib/trading-engine/dashboard";

const QuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(20),
  outcome: z.enum(["PASS", "REJECT"]).optional(),
  symbol: z.string().min(1).optional(),
});

export async function GET(request: Request) {
  const requestAuth = await authenticateRequest(request);
  if (!requestAuth?.userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const account = await resolveAccount(requestAuth, request);
  if (!account) return NextResponse.json({ error: "Trading account not found" }, { status: 404 });
  if (!canAccessAccountMode(requestAuth, account.mode, "read")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const parsed = QuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams.entries()));
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation failed", details: parsed.error.flatten() }, { status: 422 });
  }

  return NextResponse.json(await listEngineDecisions({ accountId: account.id, ...parsed.data }));
}
